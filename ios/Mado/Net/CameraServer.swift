import Foundation
import Network
import QuartzCore

/// iPhone 側の WebSocket サーバー (SPEC 2・4)。ws://<iPhone>:8765/ で待ち受け、Bonjour で _mado._tcp を告知する。
/// PC のサーバーが接続してくる。接続は 2 本:
/// - main: 録画断片・ack・設定・状態。最初に {type:"channel", name:"main"} が来る (来なければ main とみなす)
/// - preview: ライブ映像 (kind 0x03) だけ。最初に {type:"channel", name:"preview"} が来る
/// 録画の大きな断片の後ろでプレビューが待たされないよう、TCP を分けている。同じ PC から同じ種類の新しい接続が来たら古い方を閉じる。
/// 有線 (接続元が自分自身) は平文のまま。Wi-Fi は保存した鍵で暗号化した接続だけを受け、相手を確かめるまで何も送らない (SPEC 4.1)。
final class CameraServer {
    static let port: NWEndpoint.Port = 8765
    private let port: NWEndpoint.Port
    static let maxInFlight = 4
    /// プレビューで ack を待たずに送ってよいフレーム数 (これを超えたら捨てる = 遅延を貯めない)
    static let previewWindow = 3
    /// 相手を確かめ終わるまでの時間と、同時に受ける数 (Wi-Fi)
    static let handshakeTimeout: TimeInterval = 5
    static let maxHandshakes = 4
    /// 6 桁の有効時間、続けて間違えてよい回数、そのあと受け付けない時間
    static let codeLifetime: TimeInterval = 120
    static let maxWrongCodes = 5
    static let lockTime: TimeInterval = 60

    /// 1 本の接続。cipher があれば送受信とも暗号化する
    private final class Peer {
        let c: NWConnection
        let loopback: Bool
        /// 有線とみなすか (自分自身からの平文の接続)
        var usb = false
        var cipher: Noise.Transport?
        /// Wi-Fi: 使っている鍵と、ハンドシェイクで言ったチャンネル
        var saved: SavedPC?
        var channel: String?
        var pcId: String?
        /// ペアリング: 6 桁の確かめと、有線・ペアリングで渡した鍵 (pair-ok を待っている)
        var check: Pairing.Check?
        var pc: (id: String, name: String)?
        var offered: SavedPC?
        init(_ c: NWConnection) {
            self.c = c
            var h = ""
            if case .hostPort(let host, _) = c.endpoint { h = "\(host)" }
            #if os(iOS)
            loopback = h == "::1" || h.hasPrefix("127.") || h.hasPrefix("::ffff:127.")
            #else
            loopback = h.hasPrefix("127.") || h.hasPrefix("::ffff:127.")   // Mac で動かすテスト: ::1 からを Wi-Fi に見立てる
            #endif
        }
    }

    private let queue = DispatchQueue(label: "mado.net")
    private var listener: NWListener?
    private var conn: Peer?
    private var previewConn: Peer?
    /// まだ相手を確かめていない接続
    private var pending: [ObjectIdentifier: Peer] = [:]
    /// ペアリング中の接続 (1 つだけ)
    private var pairingPeer: Peer?
    private var pairingAllowed = false
    private var recording = false
    private var wrongCodes = 0
    private var lockedUntil = Date.distantPast
    private let store: PairStore
    private var saved: [SavedPC]
    private var inFlight = 0
    private let outbox: Outbox

    // プレビューの送信状態 (queue でだけ触る)
    private var previewSent: [(pts: Int64, at: CFTimeInterval)] = []
    private var previewNeedsKey = true
    private var rttMs: Double = 0
    private var statFrames = 0
    private var statBytes = 0
    private var statDropped = 0
    private var statAt = CACurrentMediaTime()
    private var stats = PreviewStats()

    struct PreviewStats {
        var fps = 0.0
        var kbps = 0.0
        var dropped = 0
        var rttMs = 0.0
        var width = 0
        var height = 0
    }

    /// 接続状態が変わった (メインスレッドで呼ぶ)
    var onConnectedChange: ((Bool) -> Void)?
    /// プレビューの接続が変わった (メインスレッドで呼ぶ)
    var onPreviewChannel: ((Bool) -> Void)?
    /// ack 以外の JSON を受け取った (メインスレッドで呼ぶ)
    var onMessage: (([String: Any]) -> Void)?
    /// プレビューを捨てたのでキーフレームが要る (任意のスレッド)
    var onNeedKeyframe: (() -> Void)?
    /// main に接続してきた PC のアドレス (IPv4 だけ。共有する URL に使う。メインスレッドで呼ぶ)
    var onPeer: ((String) -> Void)?
    /// 接続の種類 (true = USB)。PC が usbmuxd 経由でつなぐと、こちらから見た接続元は自分自身 (127.0.0.1 / ::1) になる (メインスレッドで呼ぶ)
    var onTransport: ((Bool) -> Void)?
    /// ペアリングの数字を出す・消す (nil。メインスレッドで呼ぶ)
    var onPairing: ((PairPrompt?) -> Void)?
    /// 保存した PC が変わった・つながった (メインスレッドで呼ぶ)。connected は今つながっている PC の pcId
    var onSaved: ((_ list: [SavedPC], _ connected: String?) -> Void)?
    /// 有線で新しい PC を保存した (名前。メインスレッドで呼ぶ)
    var onNewPC: ((String) -> Void)?
    /// Wi-Fi で前の版の PC が来た (メインスレッドで呼ぶ)
    var onOldPC: (() -> Void)?
    /// 接続したときに送る hello (setHello で更新)
    private var hello: [String: Any] = [:]
    /// 待ち受けのエラー (メインスレッドで呼ぶ)
    var onListenerError: ((String?) -> Void)?

    init(outbox: Outbox, store: PairStore, port: NWEndpoint.Port = CameraServer.port) {
        self.outbox = outbox
        self.store = store
        self.port = port
        saved = store.load()
        outbox.onChange = { [weak self] in self?.queue.async { self?.pump() } }
    }

    func setHello(_ h: [String: Any]) {
        queue.async { self.hello = h }
    }

    /// Bonjour の TXT レコード (id = インストールごとの ID、name = 表示名、sim = シミュレーターのときだけ 1)。PC が mDNS で見つけるときに読む (SPEC 5)
    private var txt: [String: String] = [:]
    func setServiceInfo(id: String, name: String) {
        queue.async {
            var t = ["id": id, "name": String(name.prefix(60))]
            #if targetEnvironment(simulator)
            // シミュレーターの印。PC の「見つかった iPhone」には出さない (MADO_SHOW_SIMULATOR=1 のときだけ出す。SPEC 5)
            t["sim"] = "1"
            #endif
            guard t != self.txt else { return }
            self.txt = t
            self.listener?.service = self.makeService()
        }
    }
    #if !os(iOS)
    /// Mac で動かすテスト用: Bonjour に出さずに id と名前だけ持つ
    private var advertises = true
    func setIdentityForTest(id: String, name: String) { queue.async { self.advertises = false; self.txt = ["id": id, "name": name] } }
    #else
    private let advertises = true
    #endif
    private func makeService() -> NWListener.Service? {
        !advertises ? nil : NWListener.Service(name: nil, type: "_mado._tcp", domain: nil, txtRecord: NWTXTRecord(txt))
    }

    func start() {
        queue.async { self.startListener() }
    }

    /// プレビューの送信状況 (status 用)
    var previewStats: PreviewStats {
        queue.sync {
            var s = stats
            if previewConn == nil || CACurrentMediaTime() - statAt > 2.5 { s.fps = 0; s.kbps = 0 }
            return s
        }
    }

    var hasPreviewChannel: Bool { queue.sync { previewConn != nil } }

    private func startListener() {
        guard listener == nil else { return }
        let tcp = NWProtocolTCP.Options()
        // Wi-Fi が黙って切れたときに早く気づくため (約 9 秒)
        tcp.enableKeepalive = true
        tcp.keepaliveIdle = 3
        tcp.keepaliveInterval = 2
        tcp.keepaliveCount = 3
        tcp.noDelay = true
        let params = NWParameters(tls: nil, tcp: tcp)
        let ws = NWProtocolWebSocket.Options()
        ws.autoReplyPing = true
        ws.maximumMessageSize = 64 * 1024 * 1024
        params.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
        params.allowLocalEndpointReuse = true
        do {
            let l = try NWListener(using: params, on: port)
            l.service = makeService()
            l.stateUpdateHandler = { [weak self] state in
                guard let self else { return }
                switch state {
                case .ready:
                    DispatchQueue.main.async { self.onListenerError?(nil) }
                case .failed(let e):
                    DispatchQueue.main.async { self.onListenerError?(String(localized: "待ち受けに失敗: \(e.localizedDescription)")) }
                    self.listener?.cancel()
                    self.listener = nil
                    self.queue.asyncAfter(deadline: .now() + 2) { self.startListener() }
                default: break
                }
            }
            l.newConnectionHandler = { [weak self] c in self?.accept(c) }
            l.start(queue: queue)
            listener = l
        } catch {
            DispatchQueue.main.async { self.onListenerError?(String(localized: "待ち受けに失敗: \(error.localizedDescription)")) }
            queue.asyncAfter(deadline: .now() + 2) { self.startListener() }
        }
    }

    /// 新しい接続。最初のメッセージで有線 (channel)・Wi-Fi (secure) を見分ける
    private func accept(_ c: NWConnection) {
        let p = Peer(c)
        // Wi-Fi の、まだ確かめていない接続は 4 本まで・5 秒まで
        if !p.loopback, pending.values.filter({ !$0.loopback }).count >= Self.maxHandshakes { c.cancel(); return }
        let key = ObjectIdentifier(p)
        pending[key] = p
        c.stateUpdateHandler = { [weak self, weak p] state in
            guard let self, let p else { return }
            switch state {
            case .ready:
                if self.pending[key] != nil { self.receive(on: p) }
            case .failed, .cancelled:
                self.dropConnection(p)
            default: break
            }
        }
        c.start(queue: queue)
        if !p.loopback { limitHandshake(p) }
    }

    private func limitHandshake(_ p: Peer) {
        queue.asyncAfter(deadline: .now() + Self.handshakeTimeout) { [weak self, weak p] in
            guard let self, let p, self.pending[ObjectIdentifier(p)] != nil else { return }
            self.dropConnection(p)
        }
    }

    private func becomeMain(_ p: Peer) {
        endPairing()
        if let old = conn, old !== p { old.c.stateUpdateHandler = nil; old.c.cancel() }
        // 前の PC のライブ映像も閉じる (新しい main のあとに、同じ PC からつなぎ直してくる)
        if let pv = previewConn { dropConnection(pv) }
        conn = p
        inFlight = 0
        outbox.resetSendState()
        if case .hostPort(let host, _) = p.c.endpoint {
            #if DEBUG
            print("[Mado] main 接続元: \(host) → \(p.usb ? "USB" : "Wi-Fi")")
            #endif
            // "::ffff:192.168.1.5%en0" のような形から IPv4 だけを取り出す
            var h = "\(host)"
            if let i = h.firstIndex(of: "%") { h = String(h[..<i]) }
            if h.hasPrefix("::ffff:") { h = String(h.dropFirst(7)) }
            let parts = h.split(separator: ".")
            if parts.count == 4, parts.allSatisfy({ Int($0) != nil }), !h.hasPrefix("127.") {
                DispatchQueue.main.async { self.onPeer?(h) }
            }
        }
        let usb = p.usb
        DispatchQueue.main.async { self.onTransport?(usb); self.onConnectedChange?(true) }
        if !hello.isEmpty { sendJSON(hello, to: p) }
        pump()
    }

    private func becomePreview(_ p: Peer) {
        if let old = previewConn, old !== p { old.c.stateUpdateHandler = nil; old.c.cancel() }
        previewConn = p
        previewSent.removeAll()
        previewNeedsKey = true
        onNeedKeyframe?()
        DispatchQueue.main.async { self.onPreviewChannel?(true) }
    }

    private func dropConnection(_ p: Peer) {
        pending[ObjectIdentifier(p)] = nil
        p.c.stateUpdateHandler = nil
        p.c.cancel()
        if p === pairingPeer { failPairing(); return }
        if p === previewConn {
            previewConn = nil
            previewSent.removeAll()
            stats = PreviewStats()
            DispatchQueue.main.async { self.onPreviewChannel?(false) }
            return
        }
        guard p === conn else { return }
        conn = nil
        inFlight = 0
        outbox.spillAll()
        DispatchQueue.main.async { self.onConnectedChange?(false) }
        notifySaved()
        // main が切れたら preview も閉じる (サーバーが両方つなぎ直す)
        if let pv = previewConn { dropConnection(pv) }
    }

    private func isLive(_ p: Peer) -> Bool { p === conn || p === previewConn || p === pairingPeer || pending[ObjectIdentifier(p)] != nil }

    private func receive(on p: Peer) {
        p.c.receiveMessage { [weak self] data, context, _, error in
            guard let self, self.isLive(p) else { return }
            if error != nil { self.dropConnection(p); return }
            if let meta = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata {
                switch meta.opcode {
                case .close: self.dropConnection(p); return
                case .text, .binary:
                    if let m = self.decode(data ?? Data(), text: meta.opcode == .text, from: p) { self.handle(m, from: p) }
                default: break
                }
            }
            if self.isLive(p) { self.receive(on: p) }
        }
    }

    /// 受け取ったものを JSON に。暗号化した接続では、復号できない・平文が来たら閉じる
    private func decode(_ data: Data, text: Bool, from p: Peer) -> [String: Any]? {
        guard p.cipher != nil else {
            if text, let m = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { return m }
            if !p.loopback { dropConnection(p) }
            return nil
        }
        guard !text, let d = try? p.cipher?.rx.decrypt(data), let kind = d.first, kind <= 1 else { dropConnection(p); return nil }
        guard kind == 0 else { return nil }
        return try? JSONSerialization.jsonObject(with: d.dropFirst()) as? [String: Any]
    }

    private func handle(_ m: [String: Any], from p: Peer) {
        let type = m["type"] as? String
        if pending[ObjectIdentifier(p)] != nil { first(m, type, from: p); return }
        if p === pairingPeer { pairMessage(m, type, from: p); return }
        switch type {
        case "ack":
            outbox.handleAck(m)
            pump()
        case "preview-ack":
            if let pts = (m["pts"] as? NSNumber)?.int64Value, let i = previewSent.firstIndex(where: { $0.pts == pts }) {
                let rtt = (CACurrentMediaTime() - previewSent[i].at) * 1000
                rttMs = rttMs == 0 ? rtt : rttMs * 0.8 + rtt * 0.2
                previewSent.removeFirst(i + 1)   // それより前のものも届いている
            }
        case "pair-ok":
            // 有線で渡した鍵を PC が保存した
            guard let o = p.offered, m["pair"] as? String == o.pair else { return }
            p.offered = nil
            if keep(o) { DispatchQueue.main.async { self.onNewPC?(o.name) } }
        default:
            DispatchQueue.main.async { self.onMessage?(m) }
        }
    }

    // MARK: 相手を確かめる (SPEC 4.1)

    /// main / preview として扱う前のメッセージ
    private func first(_ m: [String: Any], _ type: String?, from p: Peer) {
        let channel = type == "channel" ? m["name"] as? String : nil
        if p.cipher != nil {
            if p.saved != nil {
                // 暗号化された最初の channel を復号できた = 本物の PC (1 通目の使い回しではここに来られない)
                guard let channel, channel == p.channel else { dropConnection(p); return }
                adopt(p, m, preview: channel == "preview")
            } else {
                beginPairing(m, type, from: p)
            }
            return
        }
        if type == "secure" { handshake(m, from: p); return }
        guard p.loopback else {
            if type == "channel" { DispatchQueue.main.async { self.onOldPC?() } }
            dropConnection(p)
            return
        }
        p.usb = true
        adopt(p, m, preview: channel == "preview")
        // 古い PC は channel を送らずに始めることがある
        if type != "channel", p === conn { handle(m, from: p) }
    }

    /// main / preview にする。ほかの PC が使っていれば断る
    private func adopt(_ p: Peer, _ m: [String: Any], preview: Bool) {
        let pc = readPC(m)
        p.pcId = p.saved?.pcId ?? pc?.id
        if preview {
            guard let main = conn, main.usb == p.usb, main.saved?.pair == p.saved?.pair else { dropConnection(p); return }
            pending[ObjectIdentifier(p)] = nil
            becomePreview(p)
            return
        }
        guard !busy(for: p.pcId, usb: p.usb) else { refuse(p, "busy"); return }
        pending[ObjectIdentifier(p)] = nil
        becomeMain(p)
        // main の channel には Mado サーバーのバージョンが付く (設定の足元に出す)
        if m["type"] as? String == "channel" { DispatchQueue.main.async { self.onMessage?(m) } }
        if let i = saved.firstIndex(where: { $0.pcId == p.pcId }) {
            saved[i].lastUsed = Date()
            if let n = pc?.name, !n.isEmpty { saved[i].name = n }
            store.save(saved)
        }
        notifySaved()
        // 有線: PC がこちらの知っている鍵を持っていなければ、新しい鍵を渡す (次から Wi-Fi でも自動でつながる)
        if p.usb, let pc, !saved.contains(where: { $0.pair == m["pair"] as? String && $0.pcId == pc.id }) {
            let o = SavedPC.new(pcId: pc.id, name: pc.name)
            p.offered = o
            sendJSON(o.message(iphone: identity), to: p)
        }
    }

    /// 今つながっている PC とは別の PC を断るか。録画中・未送信ありなら有線も、待機中なら Wi-Fi だけ
    private func busy(for pcId: String?, usb: Bool) -> Bool {
        guard let c = conn, c.pcId != pcId else { return false }
        return !usb || recording || !outbox.isEmpty
    }

    private func readPC(_ m: [String: Any]) -> (id: String, name: String)? {
        guard let pc = m["pc"] as? [String: Any], let id = pc["id"] as? String, !id.isEmpty, id.count <= 80 else { return nil }
        return (id, String((pc["name"] as? String ?? "").prefix(60)))
    }

    private var identity: [String: String] { ["id": txt["id"] ?? "", "name": txt["name"] ?? ""] }

    /// Wi-Fi の 1 通目 (secure)。鍵が無い・合わない相手には理由だけを返す
    private func handshake(_ m: [String: Any], from p: Peer) {
        guard (m["v"] as? NSNumber)?.intValue == Pairing.version else { refuse(p, "version"); return }
        guard let msg = Data(base64Encoded: m["m"] as? String ?? "") else { dropConnection(p); return }
        do {
            switch m["mode"] as? String {
            case "session":
                guard let channel = m["channel"] as? String, ["main", "preview"].contains(channel) else { dropConnection(p); return }
                guard let pc = saved.first(where: { $0.pair == m["pair"] as? String }),
                      var hs = try? Noise.Handshake(initiator: false, prologue: Pairing.sessionPrologue(pair: pc.pair, channel: channel), psk: pc.key),
                      (try? hs.read(msg)) != nil else { refuse(p, "pair-required"); return }
                if channel == "main", busy(for: pc.pcId, usb: false) { refuse(p, "busy"); return }
                try reply(&hs, to: p)
                p.saved = pc
                p.channel = channel
            case "pair":
                guard pairingAllowed, pairingPeer == nil, conn == nil else { refuse(p, "busy"); return }
                guard lockedUntil < Date() else { refuse(p, "wait"); return }
                var hs = try Noise.Handshake(initiator: false, prologue: Pairing.pairPrologue)
                _ = try hs.read(msg)
                try reply(&hs, to: p)
            default: refuse(p, "version")
            }
        } catch { dropConnection(p) }
    }

    private func reply(_ hs: inout Noise.Handshake, to p: Peer) throws {
        let m = try hs.write()
        sendJSON(["type": "secure", "v": Pairing.version, "m": m.base64EncodedString()], to: p)
        p.cipher = try hs.split()   // ここからは暗号化
        if p.loopback { limitHandshake(p) }
    }

    /// 理由を返して閉じる
    private func refuse(_ p: Peer, _ error: String) {
        pending[ObjectIdentifier(p)] = nil
        p.c.stateUpdateHandler = nil
        guard let d = try? JSONSerialization.data(withJSONObject: ["type": "secure", "v": Pairing.version, "error": error]) else { p.c.cancel(); return }
        let ctx = NWConnection.ContentContext(identifier: "mado", metadata: [NWProtocolWebSocket.Metadata(opcode: .text)])
        p.c.send(content: d, contentContext: ctx, isComplete: true, completion: .contentProcessed { _ in p.c.cancel() })
    }

    // MARK: ペアリング

    private func beginPairing(_ m: [String: Any], _ type: String?, from p: Peer) {
        guard type == "pair-start", let pc = readPC(m), pairingAllowed, pairingPeer == nil, conn == nil, let hash = p.cipher?.hash else { dropConnection(p); return }
        pending[ObjectIdentifier(p)] = nil
        var rng = SystemRandomNumberGenerator()
        let n = UInt32.random(in: 0...999_999, using: &rng)
        p.pc = pc
        p.check = Pairing.Check(code: n, hash: hash)
        pairingPeer = p
        let prompt = PairPrompt(pcName: pc.name, code: String(format: "%06d", n))
        DispatchQueue.main.async { self.onPairing?(prompt) }
        sendJSON(["type": "pair-code-shown", "iphone": identity], to: p)
        queue.asyncAfter(deadline: .now() + Self.codeLifetime) { [weak self, weak p] in
            guard let self, let p, p === self.pairingPeer else { return }
            self.dropConnection(p)
        }
    }

    private func pairMessage(_ m: [String: Any], _ type: String?, from p: Peer) {
        var out: [String: Any]?
        switch type {
        case "pair-c": out = p.check?.commit(m)
        case "pair-n": out = p.check?.reveal(m)
        case "pair-ok":
            guard let o = p.offered, m["pair"] as? String == o.pair else { break }
            wrongCodes = 0
            keep(o)
            pairingPeer = nil
            DispatchQueue.main.async { self.onPairing?(nil) }
            p.c.stateUpdateHandler = nil
            p.c.cancel()
            return
        default: break
        }
        guard let out else { dropConnection(p); return }
        sendJSON(out, to: p)
        if p.check?.done == true, let pc = p.pc {
            let o = SavedPC.new(pcId: pc.id, name: pc.name)
            p.offered = o
            sendJSON(o.message(iphone: identity), to: p)
        }
    }

    /// ペアリングが途中で終わった。数字は捨てる。確かめ始めていたら 1 回の間違いに数える
    private func failPairing() {
        let began = pairingPeer?.check?.began == true
        pairingPeer = nil
        DispatchQueue.main.async { self.onPairing?(nil) }
        guard began else { return }
        wrongCodes += 1
        if wrongCodes >= Self.maxWrongCodes { wrongCodes = 0; lockedUntil = Date().addingTimeInterval(Self.lockTime) }
    }
    private func endPairing() { if let p = pairingPeer { dropConnection(p) } }

    /// iPhone の「キャンセル」
    func cancelPairing() { queue.async { self.endPairing() } }
    /// 接続待ちの画面を出しているあいだだけペアリングを受ける
    func setPairingAllowed(_ on: Bool) {
        queue.async {
            guard on != self.pairingAllowed else { return }
            self.pairingAllowed = on
            if !on { self.endPairing() }
        }
    }
    func setRecording(_ on: Bool) { queue.async { self.recording = on } }

    // MARK: 保存した PC

    /// 保存する。同じ PC の古い鍵は消す。初めての PC なら true
    @discardableResult private func keep(_ pc: SavedPC) -> Bool {
        let isNew = !saved.contains { $0.pcId == pc.pcId }
        saved.removeAll { $0.pcId == pc.pcId }
        saved.append(pc)
        store.save(saved)
        notifySaved()
        return isNew
    }
    private func notifySaved() {
        let list = saved, id = conn?.pcId
        DispatchQueue.main.async { self.onSaved?(list, id) }
    }
    func loadSaved() { queue.async { self.notifySaved() } }
    /// 設定の「削除」。Wi-Fi でつながっていれば切る。録画中は消さない (録画の送り先がなくなるため)
    func forget(pcId: String) {
        queue.async {
            if self.recording { return }
            self.saved.removeAll { $0.pcId == pcId }
            self.store.save(self.saved)
            if let c = self.conn, !c.usb, c.pcId == pcId { self.dropConnection(c) } else { self.notifySaved() }
        }
    }

    /// 送信待ちを順に送る (in-flight は最大 4 個)
    private func pump() {
        guard let p = conn, p.c.state == .ready else { return }
        while inFlight < Self.maxInFlight, let item = outbox.nextItem() {
            inFlight += 1
            switch item {
            case .binary(let d): send(d, opcode: .binary, on: p)
            case .text(let s): send(Data(s.utf8), opcode: .text, on: p)
            }
        }
    }

    /// 送る。Wi-Fi なら [0=JSON, 1=バイナリ][本文] を暗号化して、いつもバイナリで送る
    private func send(_ data: Data, opcode: NWProtocolWebSocket.Opcode, on p: Peer, counted: Bool = true) {
        var body = data, op = opcode
        if p.cipher != nil {
            var plain = Data(capacity: data.count + 1)
            plain.append(opcode == .text ? 0 : 1)
            plain.append(data)
            guard let c = try? p.cipher?.tx.encrypt(plain) else { dropConnection(p); return }
            body = c; op = .binary
        }
        let ctx = NWConnection.ContentContext(identifier: "mado", metadata: [NWProtocolWebSocket.Metadata(opcode: op)])
        p.c.send(content: body, contentContext: ctx, isComplete: true, completion: .contentProcessed { [weak self] error in
            guard let self, p === self.conn || p === self.previewConn else { return }
            if error != nil { self.dropConnection(p); return }
            if counted && p === self.conn { self.inFlight = max(0, self.inFlight - 1); self.pump() }
        })
    }

    private func sendJSON(_ obj: [String: Any], to p: Peer) {
        guard let d = try? JSONSerialization.data(withJSONObject: obj) else { return }
        send(d, opcode: .text, on: p, counted: false)
    }

    /// JSON を送る (status / hello / config)。録画データの順番待ちとは別に送る
    func sendJSON(_ obj: [String: Any]) {
        queue.async {
            guard let p = self.conn, p.c.state == .ready else { return }
            self.sendJSON(obj, to: p)
        }
    }

    // MARK: プレビュー (SPEC 3.4: 詰まったら古いフレームを捨てる)

    /// エンコード済みのフレームを送る。ack 待ちが previewWindow を超えていたら捨て、次のキーフレームまで送らない
    func sendPreview(_ f: PreviewEncoder.Frame) {
        queue.async {
            guard let p = self.previewConn, p.c.state == .ready else { return }
            let now = CACurrentMediaTime()
            self.previewSent.removeAll { now - $0.at > 1.0 }   // 1 秒返事が無いものは失われたとみなす
            if self.previewNeedsKey && !f.key { self.countDrop(); return }
            if self.previewSent.count >= Self.previewWindow {
                self.countDrop()
                self.previewNeedsKey = true
                self.onNeedKeyframe?()
                return
            }
            self.previewNeedsKey = false
            let h: [String: Any] = ["pts": f.ptsMicros, "key": f.key, "codec": f.codec, "width": f.width, "height": f.height,
                                    "lat": f.latencyMs, "net": Int((self.rttMs / 2).rounded())]
            let frame = Outbox.frame(kind: 0x03, header: h, payload: f.data)
            self.previewSent.append((f.ptsMicros, now))
            self.send(frame, opcode: .binary, on: p, counted: false)
            self.statFrames += 1
            self.statBytes += frame.count
            self.stats.width = f.width
            self.stats.height = f.height
            self.updateStats(now)
        }
    }

    private func countDrop() {
        statDropped += 1
        updateStats(CACurrentMediaTime())
    }

    private func updateStats(_ now: CFTimeInterval) {
        let dt = now - statAt
        guard dt >= 1 else { return }
        stats.fps = Double(statFrames) / dt
        stats.kbps = Double(statBytes) * 8 / dt / 1000
        stats.dropped += statDropped
        stats.rttMs = rttMs
        statFrames = 0
        statBytes = 0
        statDropped = 0
        statAt = now
    }
}
