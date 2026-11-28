import Foundation
import Network

/// iPhone 側の WebSocket サーバー (SPEC 2・4)。ws://<iPhone>:8765/ で待ち受け、Bonjour で _mado._tcp を告知する。
/// PC のサーバーが接続してくる。接続は 1 本だけ (新しい接続が来たら古いものを閉じる)。
final class CameraServer {
    static let port: NWEndpoint.Port = 8765
    static let maxInFlight = 4

    private let queue = DispatchQueue(label: "mado.net")
    private var listener: NWListener?
    private var conn: NWConnection?
    private var inFlight = 0
    private let outbox: Outbox

    /// 接続状態が変わった (メインスレッドで呼ぶ)
    var onConnectedChange: ((Bool) -> Void)?
    /// ack 以外の JSON を受け取った (メインスレッドで呼ぶ)
    var onMessage: (([String: Any]) -> Void)?
    /// 接続したときに送る hello (setHello で更新)
    private var hello: [String: Any] = [:]
    /// 待ち受けのエラー (メインスレッドで呼ぶ)
    var onListenerError: ((String?) -> Void)?

    init(outbox: Outbox) {
        self.outbox = outbox
        outbox.onChange = { [weak self] in self?.queue.async { self?.pump() } }
    }

    func setHello(_ h: [String: Any]) {
        queue.async { self.hello = h }
    }

    func start() {
        queue.async { self.startListener() }
    }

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
            let l = try NWListener(using: params, on: Self.port)
            l.service = NWListener.Service(type: "_mado._tcp")
            l.stateUpdateHandler = { [weak self] state in
                guard let self else { return }
                switch state {
                case .ready:
                    DispatchQueue.main.async { self.onListenerError?(nil) }
                case .failed(let e):
                    DispatchQueue.main.async { self.onListenerError?("待ち受けに失敗: \(e.localizedDescription)") }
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
            DispatchQueue.main.async { self.onListenerError?("待ち受けに失敗: \(error.localizedDescription)") }
            queue.asyncAfter(deadline: .now() + 2) { self.startListener() }
        }
    }

    private func accept(_ c: NWConnection) {
        if let old = conn { old.stateUpdateHandler = nil; old.cancel() }
        conn = c
        inFlight = 0
        c.stateUpdateHandler = { [weak self, weak c] state in
            guard let self, let c, c === self.conn else { return }
            switch state {
            case .ready:
                self.outbox.resetSendState()
                DispatchQueue.main.async { self.onConnectedChange?(true) }
                if !self.hello.isEmpty { self.sendJSON(self.hello) }
                self.receive(on: c)
                self.pump()
            case .failed, .cancelled:
                self.dropConnection(c)
            default: break
            }
        }
        c.start(queue: queue)
    }

    private func dropConnection(_ c: NWConnection) {
        guard c === conn else { return }
        conn = nil
        inFlight = 0
        c.stateUpdateHandler = nil
        c.cancel()
        outbox.spillAll()
        DispatchQueue.main.async { self.onConnectedChange?(false) }
    }

    private func receive(on c: NWConnection) {
        c.receiveMessage { [weak self] data, context, _, error in
            guard let self else { return }
            if error != nil { self.dropConnection(c); return }
            if let meta = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata {
                if meta.opcode == .close { self.dropConnection(c); return }
                if meta.opcode == .text, let data,
                   let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                    self.handle(obj)
                }
            }
            if c === self.conn { self.receive(on: c) }
        }
    }

    private func handle(_ m: [String: Any]) {
        if m["type"] as? String == "ack" {
            outbox.handleAck(m)
            pump()
            return
        }
        DispatchQueue.main.async { self.onMessage?(m) }
    }

    /// 送信待ちを順に送る (in-flight は最大 4 個)
    private func pump() {
        guard let c = conn, c.state == .ready else { return }
        while inFlight < Self.maxInFlight, let item = outbox.nextItem() {
            inFlight += 1
            switch item {
            case .binary(let d): send(d, opcode: .binary, on: c)
            case .text(let s): send(Data(s.utf8), opcode: .text, on: c)
            }
        }
    }

    private func send(_ data: Data, opcode: NWProtocolWebSocket.Opcode, on c: NWConnection, counted: Bool = true) {
        let meta = NWProtocolWebSocket.Metadata(opcode: opcode)
        let ctx = NWConnection.ContentContext(identifier: "mado", metadata: [meta])
        c.send(content: data, contentContext: ctx, isComplete: true, completion: .contentProcessed { [weak self] error in
            guard let self, c === self.conn else { return }
            if error != nil { self.dropConnection(c); return }
            if counted { self.inFlight = max(0, self.inFlight - 1); self.pump() }
        })
    }

    /// JSON を送る (status / hello / config)。録画データの順番待ちとは別に送る
    func sendJSON(_ obj: [String: Any]) {
        queue.async {
            guard let c = self.conn, c.state == .ready,
                  let d = try? JSONSerialization.data(withJSONObject: obj) else { return }
            self.send(d, opcode: .text, on: c, counted: false)
        }
    }
}
