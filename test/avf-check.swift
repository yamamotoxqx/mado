// テスト用: AVFoundation (QuickTime Player と同じ部品) で mp4 を開いて、長さ・トラックごとの最初の表示時刻とサンプル数・
// 最初と最後のフレームが読めるかを JSON で出す。
// 使い方: swift test/avf-check.swift <file.mp4>
import AVFoundation
import Foundation

let url = URL(fileURLWithPath: CommandLine.arguments[1])
let asset = AVURLAsset(url: url)
let sem = DispatchSemaphore(value: 0)
var out: [String: Any] = [:]

Task {
    do {
        let duration = try await asset.load(.duration)
        out["duration"] = duration.seconds
        var tracks: [[String: Any]] = []
        for track in try await asset.load(.tracks) {
            let range = try await track.load(.timeRange)
            var t: [String: Any] = ["type": track.mediaType.rawValue, "start": range.start.seconds, "duration": range.duration.seconds]
            // サンプルを全部読んで数と最初の表示時刻 (編集リストを通した時刻) を出す
            let reader = try AVAssetReader(asset: asset)
            let output = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
            output.alwaysCopiesSampleData = false
            reader.add(output)
            reader.startReading()
            var count = 0
            var first = Double.infinity
            while let sb = output.copyNextSampleBuffer() {
                let n = CMSampleBufferGetNumSamples(sb)
                if n == 0 { continue }
                count += n
                let p = CMSampleBufferGetPresentationTimeStamp(sb).seconds
                if p < first { first = p }
            }
            t["samples"] = count
            t["firstPTS"] = first.isFinite ? first : -1
            t["readerOK"] = reader.status == .completed
            tracks.append(t)
        }
        out["tracks"] = tracks
        // 映像が始まる時刻 (編集リストの空の編集のあと)
        var videoStart = CMTime.zero
        if let v = try await asset.loadTracks(withMediaType: .video).first,
           let seg = try await v.load(.segments).first(where: { !$0.isEmpty }) {
            videoStart = seg.timeMapping.target.start
        }
        out["videoStart"] = videoStart.seconds
        // 最初と最後のフレームを画像にできるか
        let gen = AVAssetImageGenerator(asset: asset)
        gen.requestedTimeToleranceBefore = .zero
        gen.requestedTimeToleranceAfter = .zero
        func frame(_ at: CMTime) async -> Bool { (try? await gen.image(at: at)) != nil }
        out["firstFrame"] = await frame(videoStart)
        out["lastFrame"] = await frame(CMTimeSubtract(duration, CMTime(value: 1, timescale: 30)))
    } catch {
        out["error"] = "\(error)"
    }
    sem.signal()
}
sem.wait()
let data = try JSONSerialization.data(withJSONObject: out, options: [.sortedKeys])
print(String(decoding: data, as: UTF8.self))
