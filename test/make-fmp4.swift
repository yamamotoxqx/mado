// テスト用: iPhone アプリと同じ設定の AVAssetWriter (mpeg4AppleHLS, 1 秒ごと) で
// 合成映像 + 無音の fMP4 断片を作り、指定フォルダに init.mp4 / seg-0000.m4s ... を書き出す。
// 使い方: swift test/make-fmp4.swift <出力フォルダ> [秒数=6] [幅=1280] [高さ=720] [fps=30] [hevc|h264] [開始秒=0]
// 開始秒を 0 より大きくすると、iPhone と同じく映像の時刻がその秒数から始まり、音声はその 0.125 秒前から始まる
// (iPhone はキャプチャの時計のまま startSession するので、断片の tfdt は 0 起点にならない。issue #19)
import AVFoundation
import CoreVideo
import Foundation
import UniformTypeIdentifiers

let args = CommandLine.arguments
guard args.count >= 2 else { print("usage: make-fmp4.swift <outdir> [sec] [w] [h] [fps] [codec]"); exit(2) }
let outDir = URL(fileURLWithPath: args[1])
let seconds = args.count > 2 ? Int(args[2])! : 6
let width = args.count > 3 ? Int(args[3])! : 1280
let height = args.count > 4 ? Int(args[4])! : 720
let fps = args.count > 5 ? Int(args[5])! : 30
let codec: AVVideoCodecType = (args.count > 6 && args[6] == "h264") ? .h264 : .hevc
let startSec = args.count > 7 ? Double(args[7])! : 0
// 音声の始まり (サンプル数) と映像の始まり。開始秒が 0 なら両方 0
let audioStart = startSec > 0 ? Int((startSec - 0.125) * 48000) : 0
let videoStart = CMTime(seconds: startSec, preferredTimescale: 600)
let sessionStart = startSec > 0 ? CMTime(value: CMTimeValue(audioStart), timescale: 48000) : .zero
try? FileManager.default.removeItem(at: outDir)
try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

final class Delegate: NSObject, AVAssetWriterDelegate {
    var seq = 0
    func assetWriter(_ writer: AVAssetWriter, didOutputSegmentData data: Data, segmentType: AVAssetSegmentType, segmentReport: AVAssetSegmentReport?) {
        let name: String
        if segmentType == .initialization { name = "init.mp4" } else { name = String(format: "seg-%04d.m4s", seq); seq += 1 }
        try! data.write(to: outDir.appendingPathComponent(name))
    }
}

let writer = AVAssetWriter(contentType: UTType(AVFileType.mp4.rawValue)!)
writer.outputFileTypeProfile = .mpeg4AppleHLS
writer.preferredOutputSegmentInterval = CMTime(seconds: 1, preferredTimescale: 1)
writer.initialSegmentStartTime = sessionStart
let delegate = Delegate()
writer.delegate = delegate

let video = AVAssetWriterInput(mediaType: .video, outputSettings: [
    AVVideoCodecKey: codec, AVVideoWidthKey: width, AVVideoHeightKey: height,
    AVVideoCompressionPropertiesKey: [
        AVVideoAverageBitRateKey: 4_000_000,
        AVVideoMaxKeyFrameIntervalDurationKey: 1.0,
        AVVideoExpectedSourceFrameRateKey: fps,
    ],
])
video.expectsMediaDataInRealTime = true
let audio = AVAssetWriterInput(mediaType: .audio, outputSettings: [
    AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 128_000,
])
audio.expectsMediaDataInRealTime = true
writer.add(video); writer.add(audio)
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: video, sourcePixelBufferAttributes: [
    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height,
])
guard writer.startWriting() else { print("startWriting failed:", writer.error!); exit(1) }
writer.startSession(atSourceTime: sessionStart)

// 無音 AAC 用の PCM サンプル (1024 サンプル単位)
var asbd = AudioStreamBasicDescription(mSampleRate: 48000, mFormatID: kAudioFormatLinearPCM, mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
                                       mBytesPerPacket: 2, mFramesPerPacket: 1, mBytesPerFrame: 2, mChannelsPerFrame: 1, mBitsPerChannel: 16, mReserved: 0)
var afmt: CMAudioFormatDescription?
CMAudioFormatDescriptionCreate(allocator: nil, asbd: &asbd, layoutSize: 0, layout: nil, magicCookieSize: 0, magicCookie: nil, extensions: nil, formatDescriptionOut: &afmt)
func silence(at sampleIndex: Int, count: Int) -> CMSampleBuffer {
    var block: CMBlockBuffer?
    CMBlockBufferCreateWithMemoryBlock(allocator: nil, memoryBlock: nil, blockLength: count * 2, blockAllocator: nil, customBlockSource: nil, offsetToData: 0, dataLength: count * 2, flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block)
    CMBlockBufferFillDataBytes(with: 0, blockBuffer: block!, offsetIntoDestination: 0, dataLength: count * 2)
    var sb: CMSampleBuffer?
    CMAudioSampleBufferCreateReadyWithPacketDescriptions(allocator: nil, dataBuffer: block!, formatDescription: afmt!, sampleCount: count,
                                                         presentationTimeStamp: CMTime(value: CMTimeValue(sampleIndex), timescale: 48000), packetDescriptions: nil, sampleBufferOut: &sb)
    return sb!
}

let total = seconds * fps
var audioSamples = 0   // audioStart からのサンプル数
for i in 0..<total {
    let t = CMTimeAdd(videoStart, CMTime(value: CMTimeValue(i), timescale: CMTimeScale(fps)))
    while !video.isReadyForMoreMediaData { usleep(1000) }
    var pb: CVPixelBuffer?
    CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &pb)
    CVPixelBufferLockBaseAddress(pb!, [])
    let base = CVPixelBufferGetBaseAddress(pb!)!.assumingMemoryBound(to: UInt8.self)
    let bpr = CVPixelBufferGetBytesPerRow(pb!)
    let shade = UInt8((i * 4) % 256)
    for y in 0..<height { memset(base + y * bpr, Int32(shade), width * 4) }
    // 動く白い帯 (フレームごとに位置が変わる)
    let x0 = (i * 8) % max(1, width - 40)
    for y in 0..<height { memset(base + y * bpr + x0 * 4, 255, 40 * 4) }
    CVPixelBufferUnlockBaseAddress(pb!, [])
    adaptor.append(pb!, withPresentationTime: t)
    // 音声をこのフレームの終わりまで足す
    let until = (i + 1) * 48000 / fps + (startSec > 0 ? Int(0.125 * 48000) : 0)
    while audioSamples + 1024 <= until {
        while !audio.isReadyForMoreMediaData { usleep(1000) }
        audio.append(silence(at: audioStart + audioSamples, count: 1024))
        audioSamples += 1024
    }
}
video.markAsFinished(); audio.markAsFinished()
let sem = DispatchSemaphore(value: 0)
writer.finishWriting { sem.signal() }
sem.wait()
if writer.status != .completed { print("failed:", writer.error as Any); exit(1) }
print("ok segments=\(delegate.seq) dir=\(outDir.path)")
