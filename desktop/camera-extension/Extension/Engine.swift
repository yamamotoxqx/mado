// 映すものを決めて、決まった間隔でほかのアプリへ送る。
//   つながっている → ライブ映像 / 切断中 → 最後のフレームをぼかして暗く / iPhone を待っている・サーバーにつながらない → 選んだ画面
//   選んだ画面 = Mado のマーク (はじめの設定)・画像・グリーンバック (SPEC 6.5)。画像と緑は、切断中も 5 秒ぼかしてから出す
// 新しいフレームが来なくても、fps の間隔で最後の画像を出し続ける (止まると映らなくなるアプリがあるため)。左右反転はしない
import CoreMediaIO
import Foundation
import os

let log = Logger(subsystem: "im.yam.mado.desktop.camera", category: "camera")

final class Engine {
    weak var stream: CMIOExtensionStream?

    private let queue = DispatchQueue(label: "im.yam.mado.desktop.camera.engine", qos: .userInteractive)
    private let renderer = Renderer()
    private let decoder = H264Decoder()
    private var receiver: Receiver?
    private var timer: DispatchSourceTimer?
    private var running = false

    private enum Phase { case waiting, live, lost }
    private var phase = Phase.waiting
    private var serverOpen = false
    private var cameraConnected = false
    private var needKey = true
    private var lastKeyReqNs: UInt64 = 0

    private var lastLive: CVPixelBuffer?   // 出力の大きさにした最後のライブ映像
    private var blurredFrame: CVPixelBuffer?
    private var idleFrame: CVPixelBuffer?
    private var lastSendNs: UInt64 = 0
    private var nextSlotNs: UInt64 = 0
    private var stats = Stats()

    private let serverPort: Int
    private var standby: Standby
    private let store: StandbyStore
    private var lostNs: UInt64 = 0
    private static let standbyAfterNs: UInt64 = 5_000_000_000
    /// 出したフレームを横から見る口 (test/vcam-peer.swift だけが使う)
    var tap: ((CVPixelBuffer) -> Void)?

    init(port: Int = 8080, store: StandbyStore = StandbyStore()) {
        serverPort = port
        self.store = store
        standby = store.load()   // Mado を起動していないときも、選んだ画面を出す
    }

    func setMode(_ m: OutputMode) {
        queue.async {
            guard m != self.renderer.mode || self.idleFrame == nil else { return }
            let old = self.renderer.mode
            self.renderer.setMode(m)
            // fps だけ変わったとき: 出す間隔だけ変える (いまの画像はそのまま使える)
            if old.width == m.width && old.height == m.height && self.idleFrame != nil {
                if self.running { self.startTimer() }
                log.info("形式: \(m.width)x\(m.height) \(m.fps)fps (fps だけ変更)")
                return
            }
            // 大きさが変わったら作り直す (ライブ映像は次のフレームで)
            self.lastLive = nil
            self.blurredFrame = nil
            self.idleFrame = nil
            if self.phase == .lost { self.phase = .waiting }
            self.needKey = true
            self.receiver?.sendJSON(["type": "keyframe"])
            if self.running { self.startTimer() }
            log.info("形式: \(m.width)x\(m.height) \(m.fps)fps")
        }
    }

    func start() {
        queue.async {
            guard !self.running else { return }
            self.running = true
            self.phase = .waiting
            self.needKey = true
            self.stats = Stats()
            log.info("ほかのアプリが映し始めました。サーバーにつなぎます")
            let r = Receiver(port: self.serverPort, queue: self.queue) { [weak engine = self] ev in engine?.on(ev) }
            self.receiver = r
            r.connect()
            self.startTimer()
            self.sendNow()
        }
    }

    func stop() {
        queue.async {
            guard self.running else { return }
            self.running = false
            self.timer?.cancel()
            self.timer = nil
            self.receiver?.close()
            self.receiver = nil
            self.decoder.reset()
            self.lastLive = nil
            self.blurredFrame = nil
            self.serverOpen = false
            self.cameraConnected = false
            self.phase = .waiting
            log.info("止めました")
        }
    }

    // MARK: - サーバーから

    private func on(_ ev: Receiver.Event) {
        guard running else { return }
        switch ev {
        case .open:
            serverOpen = true
            needKey = true
            lastKeyReqNs = 0
            log.info("サーバーにつながりました")
        case .closed:
            if serverOpen { log.info("サーバーと切れました") }
            serverOpen = false
            cameraConnected = false
            decoder.reset()
            // サーバーにつながらないとき: マークならすぐマーク。画像・緑なら、映っていた映像を 5 秒ぼかしてから
            setPhase(standby.mode != .mark && lastLive != nil ? .lost : .waiting)
        case .server(let connected):
            if connected == cameraConnected { return }
            cameraConnected = connected
            log.info("iPhone: \(connected ? "つながりました" : "切れました", privacy: .public)")
            if connected {
                // つながり直した iPhone の最初のキーフレームを取りこぼしても待ち続けないよう、こちらからも頼む
                needKey = true
                requestKey(force: true)
            } else {
                decoder.reset()
                needKey = true
                setPhase(lastLive != nil ? .lost : .waiting)
            }
            // つながり直したときは、最初の映像が届くまでぼかしたまま (ビューアーと同じ)
        case .standby(let mode, let rev):
            // 画像は中身 (standbyImage) が届いてから変える。知らない種類はマーク
            let m = Standby.Mode(rawValue: mode) ?? .mark
            if m == .image && (standby.jpeg == nil || standby.rev != rev) { return }
            setStandby(Standby(mode: m, rev: rev, jpeg: standby.jpeg))
        case .standbyImage(let rev, let jpeg):
            setStandby(Standby(mode: .image, rev: rev, jpeg: jpeg))
        case .frame(let header, let payload, let recvAt):
            onFrame(header, payload, recvAt)
        }
    }

    private func setStandby(_ s: Standby) {
        guard s != standby else { return }
        standby = s
        idleFrame = nil
        store.save(s)
        log.info("つながっていないとき: \(s.mode.rawValue, privacy: .public)")
        sendNow()
    }

    private func onFrame(_ h: [String: Any], _ payload: Data, _ recvAt: Double) {
        let key = (h["key"] as? Bool) ?? false
        if needKey && !key {
            // キーフレームを待っているあいだは 1 秒ごとに頼む (サーバーの要求や iPhone の定期のキーフレームだけに頼らない)
            requestKey()
            return
        }
        let t0 = DispatchTime.now().uptimeNanoseconds
        guard let image = decoder.decode(payload), let out = renderer.live(image) else {
            needKey = true
            decodeFailures += 1
            if decodeFailures == 1 || decodeFailures % 30 == 0 {
                log.error("映像を出せません (\(self.decodeFailures) 回目。key=\(key) \(payload.count) B)")
            }
            requestKey()
            return
        }
        decodeFailures = 0
        needKey = false
        let decodeMs = Double(DispatchTime.now().uptimeNanoseconds - t0) / 1e6
        lastLive = out
        blurredFrame = nil
        setPhase(.live, send: false)

        // 新しいフレームは、出す枠が空いていればすぐ送る。空いていなければタイマーが次の枠で送る (canSend)
        if canSend(DispatchTime.now().uptimeNanoseconds) { sendNow() }

        // 遅れの目安 = lat (iPhone の撮影→送信) + net (iPhone→サーバー) + サーバー→ここ (st との差) + デコードと縮小 + 送るまで
        let st = (h["st"] as? Double) ?? recvAt
        let sentAt = Date().timeIntervalSince1970 * 1000
        let total = ((h["lat"] as? Double) ?? 0) + ((h["net"] as? Double) ?? 0) + (sentAt - st)
        stats.add(total: total, lat: (h["lat"] as? Double) ?? 0, net: (h["net"] as? Double) ?? 0,
                  transit: recvAt - st, decode: decodeMs, out: sentAt - recvAt - decodeMs,
                  size: "\((h["width"] as? Int) ?? 0)x\((h["height"] as? Int) ?? 0)")
        if let r = stats.report() {
            log.info("遅れ \(r.description, privacy: .public)")
            receiver?.sendJSON(["type": "stats", "latency": r.json])
        }
    }

    private var decodeFailures = 0

    /// サーバーにキーフレームを頼む (1 秒に 1 回まで)
    private func requestKey(force: Bool = false) {
        let now = DispatchTime.now().uptimeNanoseconds
        guard force || now - lastKeyReqNs >= 1_000_000_000 else { return }
        lastKeyReqNs = now
        receiver?.sendJSON(["type": "keyframe"])
    }

    private func setPhase(_ p: Phase, send: Bool = true) {
        guard p != phase else { return }
        phase = p
        if p == .lost { lostNs = DispatchTime.now().uptimeNanoseconds }
        log.info("映すもの: \(p == .live ? "ライブ映像" : p == .lost ? "ぼかした最後のフレーム" : "待っているときの画面", privacy: .public)")
        if send { sendNow() }
    }

    // MARK: - ほかのアプリへ

    private var intervalNs: UInt64 { UInt64(1_000_000_000 / Int(renderer.mode.fps)) }

    /// 出す枠: 送るたびに次の枠を 1 フレーム先へ進める。枠の 1/3 フレーム前から送ってよい。
    /// 長い目で見て fps を超えない (ライブ映像 60fps・出力 30fps でも 30 枚) まま、届いたフレームはなるべくすぐ出す
    private func canSend(_ now: UInt64) -> Bool {
        nextSlotNs == 0 || now + intervalNs / 3 >= nextSlotNs
    }

    private func startTimer() {
        timer?.cancel()
        nextSlotNs = 0
        // 半フレームごとに見て、1 フレーム近く何も出していなければ最後の画像を出す (新しいフレームが来ないとき・出力の fps の方が高いとき)
        let tick = DispatchTimeInterval.nanoseconds(Int(intervalNs / 2))
        let t = DispatchSource.makeTimerSource(flags: .strict, queue: queue)
        t.schedule(deadline: .now() + tick, repeating: tick, leeway: .milliseconds(1))
        t.setEventHandler { [weak self] in
            guard let self else { return }
            let now = DispatchTime.now().uptimeNanoseconds
            if now - self.lastSendNs >= self.intervalNs * 9 / 10 && self.canSend(now) { self.sendNow() }
        }
        t.resume()
        timer = t
    }

    private func currentFrame() -> CVPixelBuffer? {
        switch phase {
        case .live:
            if let lastLive { return lastLive }
        case .lost:
            if standby.mode != .mark && DispatchTime.now().uptimeNanoseconds - lostNs >= Self.standbyAfterNs { break }
            if blurredFrame == nil, let lastLive { blurredFrame = renderer.blurred(lastLive) }
            if let blurredFrame { return blurredFrame }
        case .waiting:
            break
        }
        // 出力の大きさに合わせて 1 回だけ作って使い回す
        if idleFrame == nil {
            switch standby.mode {
            case .mark: break
            case .image: idleFrame = standby.jpeg.flatMap(renderer.image)   // 壊れていたらマーク
            case .green: idleFrame = renderer.green()
            }
            if idleFrame == nil { idleFrame = renderer.mark() }
        }
        return idleFrame
    }

    private func sendNow() {
        guard running, let pb = currentFrame() else { return }
        tap?(pb)
        guard let stream else { return }
        var fd: CMVideoFormatDescription?
        guard CMVideoFormatDescriptionCreateForImageBuffer(allocator: kCFAllocatorDefault, imageBuffer: pb, formatDescriptionOut: &fd) == noErr,
              let fd else { return }
        let now = CMClockGetTime(CMClockGetHostTimeClock())
        var timing = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: renderer.mode.fps), presentationTimeStamp: now, decodeTimeStamp: .invalid)
        var sb: CMSampleBuffer?
        guard CMSampleBufferCreateForImageBuffer(allocator: kCFAllocatorDefault, imageBuffer: pb, dataReady: true,
                                                 makeDataReadyCallback: nil, refcon: nil, formatDescription: fd,
                                                 sampleTiming: &timing, sampleBufferOut: &sb) == noErr,
              let sb else { return }
        stream.send(sb, discontinuity: [], hostTimeInNanoseconds: UInt64(now.seconds * 1_000_000_000))
        let sentNs = DispatchTime.now().uptimeNanoseconds
        lastSendNs = sentNs
        // 次の枠。遅れていた分は 1/3 フレームまでしか取り戻さない (まとめて出さない)
        let floor = sentNs > intervalNs / 3 ? sentNs - intervalNs / 3 : 0
        nextSlotNs = max(nextSlotNs, floor) + intervalNs
        stats.sent += 1
    }
}

/// 5 秒ごとの遅れの平均 (ログとサーバーの [遅れ] 用)
private struct Stats {
    var n = 0, sent = 0
    var total = 0.0, lat = 0.0, net = 0.0, transit = 0.0, decode = 0.0, out = 0.0
    var size = ""
    var since = Date()

    mutating func add(total t: Double, lat l: Double, net n2: Double, transit tr: Double, decode d: Double, out o: Double, size s: String) {
        n += 1; total += t; lat += l; net += n2; transit += tr; decode += d; out += o; size = s
    }

    mutating func report() -> (description: String, json: [String: Any])? {
        let secs = Date().timeIntervalSince(since)
        guard secs >= 5, n > 0 else { return nil }
        let count = Double(n)
        let a = { (v: Double) in Int((v / count).rounded()) }
        let json: [String: Any] = ["total": a(total), "lat": a(lat), "net": a(net), "transit": a(transit), "decode": a(decode), "out": a(out),
                                   "fps": Int((Double(n) / secs).rounded()), "sentFps": Int((Double(sent) / secs).rounded()),
                                   "size": size, "where": "vcam"]
        let desc = "合計 \(a(total))ms (lat \(a(lat)) net \(a(net)) サーバー→拡張 \(a(transit)) デコード \(a(decode)) 送るまで \(a(out))) 受信 \(json["fps"]!)fps 送信 \(json["sentFps"]!)fps \(size)"
        self = Stats()
        return (desc, json)
    }
}
