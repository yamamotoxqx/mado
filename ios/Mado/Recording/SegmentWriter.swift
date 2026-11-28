import AVFoundation
import UniformTypeIdentifiers

/// 1 つの part を fMP4 断片にする (SPEC 3.2)。ファイルは書かず、デリゲートで受け取った断片を Outbox に渡す。
/// 状態はキャプチャのキューと AVAssetWriter のコールバックからだけ触る (seq は lock で守る)
final class SegmentWriter: NSObject, AVAssetWriterDelegate, @unchecked Sendable {
    let recId: String
    let part: Int
    private let outbox: Outbox
    private let writer: AVAssetWriter
    private let videoInput: AVAssetWriterInput
    private let audioInput: AVAssetWriterInput?
    private let lock = NSLock()
    private var nextSeq = 0
    private var started = false
    private var finishing = false
    private let meta: Outbox.Meta
    private(set) var error: Error?

    /// 最初の映像フレームの寸法で作る
    init?(recId: String, part: Int, width: Int, height: Int, fps: Int, settings: RecSettings, audio: Bool, outbox: Outbox) {
        self.recId = recId
        self.part = part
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
        meta = Outbox.Meta(recId: recId, part: part, mime: "video/mp4; codecs=\"\(codecTag),mp4a.40.2\"",
                           width: width, height: height, fps: fps, createdAt: Date().timeIntervalSince1970)
        super.init()
        w.delegate = self
    }

    /// キャプチャのキューから呼ぶ
    func appendVideo(_ sb: CMSampleBuffer) {
        if finishing { return }
        if !started {
            let t = CMSampleBufferGetPresentationTimeStamp(sb)
            writer.initialSegmentStartTime = t
            guard writer.startWriting() else { error = writer.error; finishing = true; return }
            writer.startSession(atSourceTime: t)
            started = true
        }
        if writer.status == .failed { error = writer.error; return }
        if videoInput.isReadyForMoreMediaData { videoInput.append(sb) }
    }

    func appendAudio(_ sb: CMSampleBuffer) {
        guard started, !finishing, let a = audioInput, writer.status == .writing, a.isReadyForMoreMediaData else { return }
        a.append(sb)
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

    private func endPart() {
        lock.lock(); let last = nextSeq - 1; lock.unlock()
        outbox.endPart(recId: recId, part: part, lastSeq: last)
    }

    // MARK: AVAssetWriterDelegate

    func assetWriter(_ writer: AVAssetWriter, didOutputSegmentData segmentData: Data, segmentType: AVAssetSegmentType, segmentReport: AVAssetSegmentReport?) {
        switch segmentType {
        case .initialization:
            outbox.beginPart(meta: meta, initData: segmentData)
        case .separable:
            lock.lock(); let seq = nextSeq; nextSeq += 1; lock.unlock()
            outbox.addSegment(recId: recId, part: part, seq: seq, data: segmentData)
        @unknown default:
            break
        }
    }
}
