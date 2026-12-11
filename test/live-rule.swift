// ライブ映像の画質の規則 (iPhone 側の PreviewQuality.live と Str.liveBack) と、録画していないあいだにカメラを動かす形式の規則
// (PreviewQuality.captureMode) を全部の組み合わせで JSON にする。
// test/native-sim.js が ios/Mado/Recording/RecSettings.swift・ios/Mado/UI/Strings.swift と一緒にコンパイルし、
// ビューアー側 (public/common.js の liveState / liveNote / captureMode) と同じ答えになるかを比べる (SPEC 3.4)
import Foundation

var live: [[String: Any]] = []
for q in PreviewQuality.allCases {
    for wifi in [false, true] {
        for rec in [false, true] {
            for hot in [false, true] {
                let s = q.live(wifi: wifi, recording: rec, hot: hot)
                live.append(["q": q.rawValue, "wifi": wifi, "rec": rec, "hot": hot, "live": s.quality.rawValue,
                             "note": s.note.map { Str.liveBack($0, q.label) } ?? ""])
            }
        }
    }
}
var capture: [[String: Any]] = []
for q in PreviewQuality.allCases {
    for r in Resolution.allCases {
        for fps in RecSettings.fpsChoices {
            let m = q.captureMode(resolution: r, fps: fps)
            capture.append(["q": q.rawValue, "resolution": r.rawValue, "fps": fps,
                            "camera": m.map { "\($0.resolution.rawValue)\($0.fps)" } ?? ""])
        }
    }
}
let data = try! JSONSerialization.data(withJSONObject: ["live": live, "capture": capture], options: [.sortedKeys])
print(String(data: data, encoding: .utf8)!)
