// 映すものを決めて、決まった間隔でほかのアプリへ送る。
//   つながっている → ライブ映像 / 切断中 → 最後のフレームをぼかして暗く / iPhone を待っている・サーバーにつながらない → Mado のマーク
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

    private var lastLive: CVPixelBuffer?   // 出力の大きさにした最後のライブ映像
    private var blurredFrame: CVPixelBuffer?
    private var markFrame: CVPixelBuffer?
    private var lastSendNs: UInt64 = 0
    private var stats = Stats()

    private static let serverPort = 8080

    func setMode(_ m: OutputMode) {
        queue.async {
            guard m != self.renderer.mode || self.markFrame == nil else { return }
            self.renderer.setMode(m)
            // 大きさが変わったら作り直す (ライブ映像は次のフレームで)
            self.lastLive = nil
            self.blurredFrame = nil
            self.markFrame = nil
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
            let r = Receiver(port: Self.serverPort, queue: self.queue) { [weak engine = self] ev in engine?.on(ev) }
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
            log.info("サーバーにつながりました")
        case .closed:
            if serverOpen { log.info("サーバーと切れました") }
            serverOpen = false
            cameraConnected = false
            decoder.reset()
            // サーバーにつながらないときはマーク
            setPhase(.waiting)
        case .server(let connected):
            if connected == cameraConnected { return }
            cameraConnected = connected
            if !connected {
                decoder.reset()
                needKey = true
                setPhase(lastLive != nil ? .lost : .waiting)
            }
            // つながり直したときは、最初の映像が届くまでぼかしたまま (ビューアーと同じ)
        case .frame(let header, let payload, let recvAt):
            onFrame(header, payload, recvAt)
        }
    }

    private func onFrame(_ h: [String: Any], _ payload: Data, _ recvAt: Double) {
        let key = (h["key"] as? Bool) ?? false
        if needKey && !key { return }
        let t0 = DispatchTime.now().uptimeNanoseconds
        guard let image = decoder.decode(payload), let out = renderer.live(image) else {
            needKey = true
            receiver?.sendJSON(["type": "keyframe"])
            return
        }
        needKey = false
        let decodeMs = Double(DispatchTime.now().uptimeNanoseconds - t0) / 1e6
        lastLive = out
        blurredFrame = nil
        setPhase(.live, send: false)

        // 新しいフレームはすぐ送る (前に送ってから半フレーム以上たっていれば)。それ以外はタイマーで
        let interval = UInt64(1_000_000_000 / Int(renderer.mode.fps))
        let now = DispatchTime.now().uptimeNanoseconds
        if now - lastSendNs >= interval / 2 { sendNow() }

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

    private func setPhase(_ p: Phase, send: Bool = true) {
        guard p != phase else { return }
        phase = p
        log.info("映すもの: \(p == .live ? "ライブ映像" : p == .lost ? "ぼかした最後のフレーム" : "Mado のマーク", privacy: .public)")
        if send { sendNow() }
    }

    // MARK: - ほかのアプリへ

    private func startTimer() {
        timer?.cancel()
        let interval = DispatchTimeInterval.nanoseconds(1_000_000_000 / Int(renderer.mode.fps))
        let t = DispatchSource.makeTimerSource(flags: .strict, queue: queue)
        t.schedule(deadline: .now() + interval, repeating: interval, leeway: .milliseconds(1))
        t.setEventHandler { [weak self] in
            guard let self else { return }
            let interval = UInt64(1_000_000_000 / Int(self.renderer.mode.fps))
            // ライブ映像を送ったばかりなら、このタイマーは見送る (二重に送らない)
            if DispatchTime.now().uptimeNanoseconds - self.lastSendNs >= interval * 3 / 4 { self.sendNow() }
        }
        t.resume()
        timer = t
    }

    private func currentFrame() -> CVPixelBuffer? {
        switch phase {
        case .live:
            if let lastLive { return lastLive }
        case .lost:
            if blurredFrame == nil, let lastLive { blurredFrame = renderer.blurred(lastLive) }
            if let blurredFrame { return blurredFrame }
        case .waiting:
            break
        }
        if markFrame == nil { markFrame = renderer.mark() }
        return markFrame
    }

    private func sendNow() {
        guard running, let stream, let pb = currentFrame() else { return }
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
        lastSendNs = DispatchTime.now().uptimeNanoseconds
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
