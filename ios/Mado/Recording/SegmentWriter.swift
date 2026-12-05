import AVFoundation
import UniformTypeIdentifiers

/// 1 つの part を fMP4 断片にする (SPEC 3.2)。ファイルは書かず、デリゲートで受け取った断片を Outbox に渡す。
/// 状態はキャプチャのキューと AVAssetWriter のコールバックからだけ触る (seq と記録は lock で守る)
///
/// 撮影の記録 (log) は、次に出てくるセグメントのヘッダーに載せる。最後のセグメント以降の分は rec-end に載せる。
final class SegmentWriter: NSObject, AVAssetWriterDelegate, @unchecked Sendable {
    let recId: String
    let part: Int
    let width: Int
    let height: Int
    let fps: Int
    private let outbox: Outbox
    private let writer: AVAssetWriter
    private let videoInput: AVAssetWriterInput
    private let audioInput: AVAssetWriterInput?
    private let lock = NSLock()
    private var nextSeq = 0
    private var started = false
    private var finishing = false
    private var meta: Outbox.Meta
    private var events: [[String: Any]] = []
    private var startPTS: CMTime = .invalid
    private var lastPTS: CMTime = .invalid
    private(set) var error: Error?

    /// 最初の映像フレームの寸法で作る。info はファイル単位の撮影情報 (SPEC 3.2)
    init?(recId: String, part: Int, width: Int, height: Int, fps: Int, settings: RecSettings, audio: Bool, info: [String: Any], outbox: Outbox) {
        self.recId = recId
        self.part = part
        self.width = width
        self.height = height
        self.fps = fps
        self.outbox = outbox
        let w = AVAssetWriter(contentType: UTType(AVFileType.mp4.rawValue)!)
        w.outputFileTypeProfile = .mpeg4AppleHLS
        w.preferredOutputSegmentInterval = CMTime(seconds: 1, preferredTimescale: 1)
        writer = w

        let codec: AVVideoCodecType = settings.codec == .hevc ? .hevc : .h264
        var props: [String: Any] = [
            AVVideoAverageBitRateKey: settings.bitrate,
            AVVideoMaxKeyFrameIntervalDurationKey: 1.0,
            AVVideoExpectedSourceFrameRateKey: fps,
        ]
        if codec == .h264 { props[AVVideoProfileLevelKey] = AVVideoProfileLevelH264HighAutoLevel }
        let v = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: codec, AVVideoWidthKey: width, AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: props,
        ])
        v.expectsMediaDataInRealTime = true
        guard w.canAdd(v) else { return nil }
        w.add(v)
        videoInput = v

        if audio {
            let a = AVAssetWriterInput(mediaType: .audio, outputSettings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48_000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 128_000,
            ])
            a.expectsMediaDataInRealTime = true
            if w.canAdd(a) { w.add(a); audioInput = a } else { audioInput = nil }
        } else {
            audioInput = nil
        }

        let codecTag = codec == .hevc ? "hvc1" : "avc1"
        let infoJSON = (try? JSONSerialization.data(withJSONObject: info)).map { String(decoding: $0, as: UTF8.self) }
        meta = Outbox.Meta(recId: recId, part: part, mime: "video/mp4; codecs=\"\(codecTag),mp4a.40.2\"",
                           width: width, height: height, fps: fps, createdAt: Date().timeIntervalSince1970, info: infoJSON)
        super.init()
        w.delegate = self
    }

    /// キャプチャのキューから呼ぶ (映像・音声とも同じキュー)。
    /// 断片の時刻は 0 秒から始める: part の最初の映像フレームの PTS (startPTS) を映像・音声の両方から引いて書く
    /// (音ずれしないよう同じ基準。どの PC でも先頭が 0 秒のファイルになるように。issue #19)
    func appendVideo(_ sb: CMSampleBuffer) {
        if finishing { return }
        let t = CMSampleBufferGetPresentationTimeStamp(sb)
        if !started {
            writer.initialSegmentStartTime = .zero
            guard writer.startWriting() else { error = writer.error; finishing = true; return }
            writer.startSession(atSourceTime: .zero)
            lock.lock(); startPTS = t; lock.unlock()
            started = true
        }
        if writer.status == .failed { error = writer.error; return }
        if videoInput.isReadyForMoreMediaData, let s = Self.retimed(sb, minus: startPTS) {
            videoInput.append(s)
            lock.lock(); lastPTS = t; lock.unlock()
        }
    }

    func appendAudio(_ sb: CMSampleBuffer) {
        guard started, !finishing, let a = audioInput, writer.status == .writing, a.isReadyForMoreMediaData else { return }
        // 最初の映像より前の音声は入れない (全体が基準より前なら捨てる。またがる分は AVAssetWriter が 0 秒で切る。今までと同じ)
        let end = CMSampleBufferGetPresentationTimeStamp(sb) + CMSampleBufferGetDuration(sb)
        if end.isValid, end <= startPTS { return }
        if let s = Self.retimed(sb, minus: startPTS) { a.append(s) }
    }

    /// サンプルの時刻 (PTS・DTS) から base を引いたコピー
    private static func retimed(_ sb: CMSampleBuffer, minus base: CMTime) -> CMSampleBuffer? {
        var count: CMItemCount = 0
        guard CMSampleBufferGetSampleTimingInfoArray(sb, entryCount: 0, arrayToFill: nil, entriesNeededOut: &count) == noErr, count > 0 else { return nil }
        var timing = [CMSampleTimingInfo](repeating: CMSampleTimingInfo(), count: count)
        guard CMSampleBufferGetSampleTimingInfoArray(sb, entryCount: count, arrayToFill: &timing, entriesNeededOut: &count) == noErr else { return nil }
        for i in 0..<count {
            if timing[i].presentationTimeStamp.isValid { timing[i].presentationTimeStamp = timing[i].presentationTimeStamp - base }
            if timing[i].decodeTimeStamp.isValid { timing[i].decodeTimeStamp = timing[i].decodeTimeStamp - base }
        }
        var out: CMSampleBuffer?
        guard CMSampleBufferCreateCopyWithNewTiming(allocator: kCFAllocatorDefault, sampleBuffer: sb, sampleTimingEntryCount: count,
                                                    sampleTimingArray: &timing, sampleBufferOut: &out) == noErr else { return nil }
        return out
    }

    /// 撮影の記録を 1 件足す (どのスレッドからでも)。t はこのファイルの先頭からの秒数 (ホストクロック基準)
    func log(_ event: [String: Any], hostTime: CMTime = CMClockGetTime(CMClockGetHostTimeClock())) {
        var e = event
        lock.lock()
        let t = startPTS.isValid ? max(0, (hostTime - startPTS).seconds) : 0
        e["t"] = (t * 1000).rounded() / 1000
        e["at"] = Int64(Date().timeIntervalSince1970 * 1000)
        events.append(e)
        lock.unlock()
    }

    /// 終わらせる。最後の断片を出し終えたら Outbox に rec-end を積む
    func finish(_ done: @escaping () -> Void = {}) {
        guard !finishing || !started else { return }
        finishing = true
        guard started, writer.status == .writing else {
            if started { endPart() }
            done()
            return
        }
        videoInput.markAsFinished()
        audioInput?.markAsFinished()
        writer.finishWriting { [self] in
            if writer.status == .failed { error = writer.error }
            endPart()
            done()
        }
    }

    private func takeEvents() -> Data? {
        // lock 済みで呼ぶ
        guard !events.isEmpty else { return nil }
        let d = try? JSONSerialization.data(withJSONObject: events)
        events.removeAll()
        return d
    }

    private func endPart() {
        lock.lock()
        let last = nextSeq - 1
        let log = takeEvents()
        let dur = startPTS.isValid && lastPTS.isValid ? (lastPTS - startPTS).seconds + 1 / Double(max(1, fps)) : nil
        lock.unlock()
        outbox.endPart(recId: recId, part: part, lastSeq: last, log: log, duration: dur)
    }

    // MARK: AVAssetWriterDelegate

    func assetWriter(_ writer: AVAssetWriter, didOutputSegmentData segmentData: Data, segmentType: AVAssetSegmentType, segmentReport: AVAssetSegmentReport?) {
        switch segmentType {
        case .initialization:
            outbox.beginPart(meta: meta, initData: segmentData)
        case .separable:
            lock.lock(); let seq = nextSeq; nextSeq += 1; let log = takeEvents(); lock.unlock()
            outbox.addSegment(recId: recId, part: part, seq: seq, data: segmentData, log: log)
        @unknown default:
            break
        }
    }
}
