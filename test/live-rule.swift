// ライブ映像の画質の規則 (iPhone 側の PreviewQuality.live と Str.liveBack) を全部の組み合わせで JSON にする。
// test/native-sim.js が ios/Mado/Recording/RecSettings.swift・ios/Mado/UI/Strings.swift と一緒にコンパイルし、
// ビューアー側 (public/common.js の liveState / liveNote) と同じ答えになるかを比べる (SPEC 3.4)
import Foundation

var out: [[String: Any]] = []
for q in PreviewQuality.allCases {
    for wifi in [false, true] {
        for rec in [false, true] {
            for hot in [false, true] {
                let s = q.live(wifi: wifi, recording: rec, hot: hot)
                out.append(["q": q.rawValue, "wifi": wifi, "rec": rec, "hot": hot, "live": s.quality.rawValue,
                            "note": s.note.map { Str.liveBack($0, q.label) } ?? ""])
            }
        }
    }
}
let data = try! JSONSerialization.data(withJSONObject: out, options: [.sortedKeys])
print(String(data: data, encoding: .utf8)!)
