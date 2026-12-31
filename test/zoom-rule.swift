// ズームの計算 (ios/Mado/Camera/ZoomMath.swift。SPEC 3.1) の確認。test/native-sim.js が RecSettings.swift と一緒にコンパイルして動かす。
// 最後の行は ＋− の次の値の表 (JSON)。ビューアー側 (public/common.js の zoomNext・zoomLabel) と比べる
import Foundation

@main
struct Main {
    static func main() {
        func ok(_ c: Bool, _ m: String) { print("\(c ? "ok" : "NG") \(m)") }
        let u = ZoomLens(id: "back-ultrawide", factor: 0.5), w = ZoomLens(id: "back-wide", factor: 1), t = ZoomLens(id: "back-tele", factor: 2), t3 = ZoomLens(id: "back-tele", factor: 3)
        func near(_ a: Double, _ b: Double) -> Bool { abs(a - b) < 0.0001 }

        // 超広角 + 広角 (iPhone 11): 自動切替カメラは広角が videoZoomFactor 2
        let v = ZoomMath.scale(virtualWide: 2, lens: nil)
        ok(near(0.5 * v, 1) && near(1 * v, 2) && near(2.4 * v, 4.8), "超広角+広角: 0.5×→1、1×→2、2.4×→4.8")
        var s = ZoomMath.state(factor: 1, lenses: [u, w], current: w, single: false, scale: v, deviceMax: 16, moving: false)
        ok(s.min == 0.5 && s.max == 5 && s.stops == [0.5, 1] && s.pinchMin == 0.5 && s.pinchMax == 5, "超広角+広角: 0.5〜5×、2 本指もまたげる")
        ok(ZoomMath.lens(for: 0.7, in: [u, w]) == u.id && ZoomMath.lens(for: 1, in: [u, w]) == w.id, "0.7× は超広角、1× は広角")
        // 広角 + 望遠
        let d = ZoomMath.scale(virtualWide: 1, lens: nil)
        s = ZoomMath.state(factor: 1, lenses: [w, t], current: w, single: false, scale: d, deviceMax: 4, moving: false)
        ok(s.min == 1 && s.max == 4 && s.stops == [1, 2], "広角+望遠: 端末の上限が低ければそこまで")
        ok(ZoomMath.lens(for: 2, in: [w, t]) == t.id && ZoomMath.lens(for: 1.9, in: [w, t]) == w.id, "2× で望遠")
        // 3 レンズ
        s = ZoomMath.state(factor: 1, lenses: [u, w, t3], current: w, single: false, scale: 2, deviceMax: 100, moving: false)
        ok(s.stops == [0.5, 1, 3] && ZoomMath.lens(for: 5, in: [t3, u, w]) == t3.id, "3 レンズ: ボタンは 0.5・1・3×")
        // 1 レンズ
        s = ZoomMath.state(factor: 1, lenses: [w], current: w, single: false, scale: 1, deviceMax: 16, moving: false)
        ok(s.min == 1 && s.stops == [1] && s.pinchMin == 1, "1 レンズ: 1× から")
        // 単体レンズ (iPhone 11 の 4K60)
        let us = ZoomMath.scale(virtualWide: nil, lens: u)
        ok(near(0.5 * us, 1) && near(0.8 * us, 1.6) && near(2 * ZoomMath.scale(virtualWide: nil, lens: w), 2), "単体レンズ: 超広角の 0.5×→1、広角の 2×→2")
        s = ZoomMath.state(factor: 1, lenses: [u, w], current: w, single: true, scale: 1, deviceMax: 16, moving: false)
        ok(s.min == 0.5 && s.pinchMin == 1 && s.pinchMax == 5, "単体の広角: 2 本指は 1× で止まり、ボタンは 0.5× へ行ける")
        s = ZoomMath.state(factor: 0.5, lenses: [u, w], current: u, single: true, scale: 2, deviceMax: 16, moving: false)
        ok(s.pinchMin == 0.5 && s.pinchMax < 1 && s.max == 5, "単体の超広角: 2 本指は 1× の手前まで、ボタンは広角へ行ける")
        ok(ZoomMath.singleLens(for: 0.5, current: w.id, in: [u, w]) == u.id && ZoomMath.singleLens(for: 1, current: u.id, in: [u, w]) == w.id
            && ZoomMath.singleLens(for: 0.8, current: u.id, in: [u, w]) == u.id && ZoomMath.singleLens(for: 3, current: w.id, in: [u, w]) == w.id, "単体レンズの選び方")
        ok(ZoomMath.singleLens(for: 2.4, current: w.id, in: [u, w, t]) == w.id && ZoomMath.singleLens(for: 2, current: w.id, in: [u, w, t]) == t.id, "今のレンズで足りれば替えない。ボタンの 2× は望遠")
        // 前面
        s = ZoomMath.state(factor: 1, lenses: [u, w], current: nil, single: false, scale: 1, deviceMax: 16, moving: false)
        ok(s.min == 1 && s.max == 5 && s.stops == [1], "前面: 1〜5×、0.5× のボタンは無い")

        // PC の設定が届いたとき
        let lenses = [u, w]
        var phone = RecSettings(); phone.zoom = 2.4; phone.backZoom = 2.4
        func got(_ c: [String: Any], _ old: RecSettings, take: Bool) -> RecSettings {
            old.merged(with: c, cameraIds: ["back-ultrawide", "back-wide", "front"]).placingCamera(from: old, hasZoom: c["zoom"] != nil, takeZoom: take, lenses: lenses)
        }
        ok(got(["deviceId": "back-wide", "zoom": 1.5], phone, take: true).zoom == 1.5, "つないで最初の config: PC の倍率にする")
        ok(got(["deviceId": "back-wide", "zoom": 1.0, "fps": 60], phone, take: false).zoom == 2.4, "ほかの設定と一緒に届いた古い倍率には戻さない")
        let front = got(["deviceId": "front", "zoom": 2.4], phone, take: false)
        ok(front.isFront && front.zoom == 1 && front.backZoom == 2.4, "前面は 1× から")
        let back = got(["deviceId": "back-wide", "zoom": 1.0], front, take: false)
        ok(back.zoom == 2.4 && back.deviceId == "back-wide", "背面に戻ると前の倍率")
        let old = got(["deviceId": "back-ultrawide"], phone, take: true)
        ok(old.zoom == 0.5 && old.deviceId == "back-ultrawide", "前の版の PC がレンズだけ送ってきたら、そのレンズの倍率")
        ok(got(["deviceId": "back-wide", "fps": 60], phone, take: true).zoom == 2.4, "前の版の PC でも、レンズが同じなら倍率はそのまま")
        ok(got(["deviceId": "back-auto", "zoom": 1.0], phone, take: true).deviceId == "back-wide", "back-auto は back-wide に読み替える")
        let saved = try! JSONDecoder().decode(RecSettings.self, from: Data(#"{"deviceId":"back-auto","fps":60}"#.utf8))
        ok(saved.deviceId == "back-wide" && saved.zoom == 0 && saved.fps == 60, "前の版の保存データ: back-auto は back-wide、倍率はまだ無い")

        var rows: [[String: Any]] = []
        for f in stride(from: 0.5, through: 5.001, by: 0.1) {
            for up in [true, false] {
                for lo in [0.5, 1.0] { rows.append(["f": ZoomMath.round2(f), "up": up, "min": lo, "next": ZoomMath.next(ZoomMath.round2(f), up: up, min: lo, max: 5), "label": ZoomMath.label(ZoomMath.round2(f)) + "×"]) }
            }
        }
        print(String(data: try! JSONSerialization.data(withJSONObject: rows), encoding: .utf8)!)
    }
}
