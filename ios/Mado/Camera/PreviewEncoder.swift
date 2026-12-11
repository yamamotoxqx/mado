import AVFoundation
import VideoToolbox

/// ライブ映像用の低遅延 H.264 (SPEC 3.4)。
/// - 録画と同じカメラのフレームを VTPixelTransferSession で縮小し、VTCompressionSession でリアルタイムにエンコードする。
/// - 1 フレーム = 1 アクセスユニット (Annex B)。キーフレームには SPS/PPS を前に付ける。
/// - エンコーダーが詰まっている (2 フレーム以上処理中) ときは、そのフレームを捨てる (遅延を貯めない)。
/// - セッションが壊れたら作り直す。ホームに戻るなどでバックグラウンドに入ると、iOS がハードウェアエンコーダーのセッションを無効にする
///   (戻っても VTCompressionSessionGetPixelBufferPool が nil を返し続け、1 枚も出なくなる)。失敗を見たら・バックグラウンドに入ったら
///   (reset) 次のフレームで捨てて作り直し、キーフレームから始める (SPEC 3.4)。
/// encode はキャプチャのキューから呼ぶ。出力は VideoToolbox のスレッドから onFrame で返す。
final class PreviewEncoder: @unchecked Sendable {
    struct Frame {
        let data: Data          // Annex B
        let key: Bool
        let ptsMicros: Int64
        let codec: String       // "avc1.4D401F" など (WebCodecs 用)
        let width: Int
        let height: Int
        let latencyMs: Int      // 撮影 (pts) からエンコード完了まで
    }

    var onFrame: ((Frame) -> Void)?

    private let lock = NSLock()
    private var quality: PreviewQuality = .p1080x60
    private var session: VTCompressionSession?
    private var transfer: VTPixelTransferSession?
    private var size = (w: 0, h: 0)
    private var sessionQuality: PreviewQuality?
    private var bitrate = PreviewQuality.p1080x60.bitrate
    private var sessionBitrate = 0
    private var lastPTS: CMTime = .invalid
    private var inEncoder = 0
    private var forceKey = true
    private var enabled = false
    /// 次のフレームでセッションを作り直す (lock で守る。どのスレッドからでも立てる)
    private var needsReset = false
    /// セッションの世代 (作り直す前に投げたフレームのコールバックが、新しいセッションの数を狂わせないように)
    private var generation = 0
    /// 2 フレーム処理中のままになった時刻 (1 秒続いたら壊れたとみなす)
    private var stuckSince: CFTimeInterval?
    /// 最後に作り直した時刻 (失敗が続くときに毎フレーム作り直さない)
    private var lastReset: CFTimeInterval = 0
    static let stuckLimit = 1.0
    static let minResetInterval = 0.5

    /// 有効/無効と画質 (どのスレッドからでも)
    func configure(enabled: Bool, quality: PreviewQuality, bitrate: Int) {
        lock.lock()
        if enabled && !self.enabled { forceKey = true }
        self.enabled = enabled
        self.quality = quality
        self.bitrate = bitrate
        lock.unlock()
    }

    /// 次のフレームをキーフレームにする (ビューアーが途中から来たとき・取りこぼしたとき)
    func requestKeyframe() {
        lock.lock(); forceKey = true; lock.unlock()
    }

    /// 次のフレームでセッションを捨てて作り直す (どのスレッドからでも。バックグラウンドに入るとき・カメラの中断が終わったとき)
    func reset() {
        lock.lock(); needsReset = true; forceKey = true; lock.unlock()
    }

    var isEnabled: Bool { lock.lock(); defer { lock.unlock() }; return enabled }

    /// 失敗を見た: 次のフレームで作り直す。`gen`: 失敗したフレームの世代 (作り直す前のセッションのものなら何もしない)
    private func markBroken(_ why: String, gen: Int) {
        lock.lock()
        guard gen == generation else { lock.unlock(); return }
        let first = !needsReset
        needsReset = true
        forceKey = true
        lock.unlock()
        #if DEBUG
        if first { print("[Mado] ライブ映像のエンコーダーを作り直す: \(why)") }
        #endif
    }

    /// キャプチャのキューから呼ぶ
    func encode(_ sb: CMSampleBuffer) {
        lock.lock()
        let on = enabled, q = quality, rate = bitrate
        lock.unlock()
        guard on else {
            if session != nil { invalidate() }
            return
        }
        // 壊れた (失敗した・コールバックが返らない・バックグラウンドに入った) → 捨てて作り直す。続けて失敗するときは 0.5 秒あける
        let now = CACurrentMediaTime()
        lock.lock()
        if let t = stuckSince, now - t >= Self.stuckLimit { needsReset = true }
        let reset = needsReset
        lock.unlock()
        if reset {
            guard now - lastReset >= Self.minResetInterval else { return }
            lastReset = now
            invalidate(complete: false)
            lock.lock(); needsReset = false; lock.unlock()
        }
        guard let src = CMSampleBufferGetImageBuffer(sb) else { return }
        let pts = CMSampleBufferGetPresentationTimeStamp(sb)

        // fps を間引く (60fps のカメラから 30fps など)
        if lastPTS.isValid {
            let dt = (pts - lastPTS).seconds
            if dt >= 0 && dt < 1 / Double(q.fps) - 0.004 { return }
        }

        // 縮小後の寸法 (短い辺を画質に合わせ、縦横比はカメラのまま。偶数に丸める)
        let sw = CVPixelBufferGetWidth(src), sh = CVPixelBufferGetHeight(src)
        let short = min(q.shortSide, min(sw, sh))
        let scale = Double(short) / Double(min(sw, sh))
        let w = Int((Double(sw) * scale / 2).rounded()) * 2
        let h = Int((Double(sh) * scale / 2).rounded()) * 2
        if session == nil || size.w != w || size.h != h || sessionQuality != q || sessionBitrate != rate {
            invalidate()
            guard makeSession(width: w, height: h, quality: q, bitrate: rate) else { return }
        }
        guard let session, let transfer else { return }

        lock.lock()
        if inEncoder >= 2 {   // 詰まっている: このフレームは捨てる
            if stuckSince == nil { stuckSince = now }
            lock.unlock()
            return
        }
        stuckSince = nil
        inEncoder += 1
        let key = forceKey
        forceKey = false
        let gen = generation
        lock.unlock()
        lastPTS = pts

        // バックグラウンドで無効にされたセッションはプールが nil になる
        guard let pool = VTCompressionSessionGetPixelBufferPool(session) else { done(gen); markBroken("pool nil", gen: gen); return }
        var dst: CVPixelBuffer?
        let pst = CVPixelBufferPoolCreatePixelBuffer(nil, pool, &dst)
        guard let dst else { done(gen); markBroken("pixel buffer \(pst)", gen: gen); return }
        let tst = VTPixelTransferSessionTransferImage(transfer, from: src, to: dst)
        guard tst == noErr else { done(gen); markBroken("transfer \(tst)", gen: gen); return }

        let props: CFDictionary? = key ? [kVTEncodeFrameOptionKey_ForceKeyFrame: kCFBooleanTrue] as CFDictionary : nil
        let st = VTCompressionSessionEncodeFrame(session, imageBuffer: dst, presentationTimeStamp: pts, duration: .invalid,
                                                 frameProperties: props, infoFlagsOut: nil) { [weak self] status, _, out in
            guard let self else { return }
            self.done(gen)
            // VideoToolbox のスレッド: ここでは作り直さず、印だけ付けて次のフレーム (キャプチャのキュー) で作り直す
            guard status == noErr else { self.markBroken("callback \(status)", gen: gen); return }
            guard let out else { return }   // エンコーダーが捨てたフレーム
            self.emit(out, width: w, height: h)
        }
        if st != noErr { done(gen); markBroken("encode \(st)", gen: gen) }
    }

    /// セッションを捨てる (キャプチャのキューから)。`complete`: 投げたフレームを出し切ってから捨てる (壊れたセッションでは待たない)
    func invalidate(complete: Bool = true) {
        if let s = session {
            if complete { VTCompressionSessionCompleteFrames(s, untilPresentationTimeStamp: .invalid) }
            VTCompressionSessionInvalidate(s)
        }
        if let t = transfer { VTPixelTransferSessionInvalidate(t) }
        session = nil
        transfer = nil
        sessionQuality = nil
        sessionBitrate = 0
        lastPTS = .invalid
        lock.lock(); inEncoder = 0; generation += 1; stuckSince = nil; forceKey = true; lock.unlock()
    }

    /// 1 フレームの処理が終わった (作り直す前のセッションのものは数えない)
    private func done(_ gen: Int) {
        lock.lock()
        if gen == generation { inEncoder = max(0, inEncoder - 1) }
        lock.unlock()
    }

    private func makeSession(width: Int, height: Int, quality q: PreviewQuality, bitrate: Int) -> Bool {
        var s: VTCompressionSession?
        let attrs: [CFString: Any] = [
            kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
            kCVPixelBufferWidthKey: width, kCVPixelBufferHeightKey: height,
            kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
        ]
        guard VTCompressionSessionCreate(allocator: nil, width: Int32(width), height: Int32(height), codecType: kCMVideoCodecType_H264,
                                         encoderSpecification: nil, imageBufferAttributes: attrs as CFDictionary,
                                         compressedDataAllocator: nil, outputCallback: nil, refcon: nil, compressionSessionOut: &s) == noErr,
              let s else { return false }
        func set(_ k: CFString, _ v: Any) { VTSessionSetProperty(s, key: k, value: v as CFTypeRef) }
        set(kVTCompressionPropertyKey_RealTime, kCFBooleanTrue!)
        set(kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse!)
        set(kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_Main_AutoLevel)
        set(kVTCompressionPropertyKey_AverageBitRate, bitrate)
        set(kVTCompressionPropertyKey_DataRateLimits, [bitrate * 3 / 2 / 8, 1] as CFArray)
        set(kVTCompressionPropertyKey_ExpectedFrameRate, q.fps)
        set(kVTCompressionPropertyKey_MaxKeyFrameInterval, q.fps * 2)
        set(kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, 2)
        set(kVTCompressionPropertyKey_MaxFrameDelayCount, 0)
        VTCompressionSessionPrepareToEncodeFrames(s)

        var t: VTPixelTransferSession?
        guard VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &t) == noErr, let t else {
            VTCompressionSessionInvalidate(s)
            return false
        }
        VTSessionSetProperty(t, key: kVTPixelTransferPropertyKey_ScalingMode, value: kVTScalingMode_Normal)
        session = s
        transfer = t
        size = (width, height)
        sessionQuality = q
        sessionBitrate = bitrate
        lock.lock(); forceKey = true; lock.unlock()
        return true
    }

    /// AVCC (長さ付き) → Annex B (スタートコード付き)。キーフレームには SPS/PPS を前に付ける
    private func emit(_ sb: CMSampleBuffer, width: Int, height: Int) {
        guard let block = CMSampleBufferGetDataBuffer(sb), let fmt = CMSampleBufferGetFormatDescription(sb) else { return }
        var key = true
        if let atts = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[CFString: Any]],
           let a = atts.first, (a[kCMSampleAttachmentKey_NotSync] as? Bool) == true {
            key = false
        }
        let startCode: [UInt8] = [0, 0, 0, 1]
        var out = Data()
        var codec = "avc1.4D401F"

        // パラメーターセット (SPS, PPS) と NAL の長さのバイト数
        var count = 0
        var nalLen: Int32 = 4
        CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fmt, parameterSetIndex: 0, parameterSetPointerOut: nil, parameterSetSizeOut: nil,
                                                           parameterSetCountOut: &count, nalUnitHeaderLengthOut: &nalLen)
        for i in 0..<count {
            var p: UnsafePointer<UInt8>?
            var n = 0
            guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fmt, parameterSetIndex: i, parameterSetPointerOut: &p, parameterSetSizeOut: &n,
                                                                     parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil) == noErr, let p else { continue }
            if i == 0 && n >= 4 { codec = String(format: "avc1.%02X%02X%02X", p[1], p[2], p[3]) }
            if key { out.append(contentsOf: startCode); out.append(p, count: n) }
        }

        let total = CMBlockBufferGetDataLength(block)
        var bytes = [UInt8](repeating: 0, count: total)
        guard CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: total, destination: &bytes) == noErr else { return }
        let L = Int(nalLen)
        var i = 0
        while i + L <= total {
            var n = 0
            for k in 0..<L { n = (n << 8) | Int(bytes[i + k]) }
            i += L
            guard n > 0, i + n <= total else { break }
            out.append(contentsOf: startCode)
            out.append(contentsOf: bytes[i..<(i + n)])
            i += n
        }

        let pts = CMSampleBufferGetPresentationTimeStamp(sb)
        let now = CMClockGetTime(CMClockGetHostTimeClock())
        let lat = Int(max(0, (now - pts).seconds * 1000).rounded())
        onFrame?(Frame(data: out, key: key, ptsMicros: Int64(pts.seconds * 1_000_000), codec: codec, width: width, height: height, latencyMs: lat))
    }
}
