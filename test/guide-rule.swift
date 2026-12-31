// ガイド線の位置と水平の傾きの計算 (ios/Mado/Camera/GuideMath.swift。SPEC 8.1) の確認。test/native-sim.js がコンパイルして動かす
import Foundation

@main
struct Main {
    static func main() {
        func ok(_ c: Bool, _ m: String) { print("\(c ? "ok" : "NG") \(m)") }
        func near(_ a: [Double], _ b: [Double], _ d: Double = 0.06) -> Bool { a.count == b.count && zip(a, b).allSatisfy { abs($0 - $1) < d } }

        // 390×844: 映像の左右が画面の外に切れている
        var p = GuideLines.thirds.positions(width: 390, height: 844)
        ok(near(p.x, [115.875, 274.125]) && near(p.y, [281.33, 562.67]), "3分割は切れる前の映像の 1/3 (\(p.x) \(p.y))")
        p = GuideLines.golden.positions(width: 390, height: 844)
        ok(near(p.x, [138.98, 251.02]), "黄金比 (\(p.x))")
        p = GuideLines.center.positions(width: 390, height: 844)
        ok(near(p.x, [195]) && near(p.y, [422]), "中央")
        p = GuideLines.thirds.positions(width: 375, height: 667)
        ok(near(p.x, [125, 250], 0.2) && near(p.y, [222.3, 444.7], 0.2), "16:9 の画面はほぼ画面の 1/3")
        p = GuideLines.thirds.positions(width: 500, height: 800)
        ok(near(p.x, [500.0 / 3, 1000.0 / 3]) && near(p.y, [400 - 8000.0 / 54, 400 + 8000.0 / 54]), "幅の広い画面では上下が切れる")
        ok(GuideLines.off.positions(width: 390, height: 844).x.isEmpty, "オフは線なし")

        // 線が画面で時計回りに d 度 (置いた向き + 傾き) になる重力
        func up(_ d: Double, _ from: LevelState = LevelState()) -> LevelState {
            from.next(x: -sin(d * .pi / 180), y: -cos(d * .pi / 180), z: 0)
        }
        for (name, base) in [("縦", 0.0), ("左横", 90.0), ("右横", -90.0), ("逆さ", 180.0)] {
            let a = up(base), b = up(base + 4), c = up(base - 4)
            ok(a.base == base && a.level && b.base == base && b.tilt == 4 && !b.level && c.base == base && c.tilt == -4, "\(name): 0°・4°・-4°")
        }
        // 端末を時計回りに傾けると右の端が下がり、重力の x が正になる。本当の水平は画面では反時計回り
        ok(LevelState().next(x: 0.07, y: -0.998, z: 0).tilt == -4, "端末を時計回りに 4° 傾けると、線は反時計回りに 4°")
        ok(LevelState().next(x: 0, y: -0.7, z: 0.71).level, "前後に傾けても、左右がまっすぐなら水平")

        ok(!up(1.2).level && up(1.2, up(0)).level && up(1.5, up(0)).level && !up(1.6, up(0)).level, "黄色は 1° 未満で付き、1.5° を超えるまで消えない")

        func flat(_ d: Double, _ z: Double, _ from: LevelState = LevelState()) -> LevelState {
            from.next(x: sin(d * .pi / 180), y: 0, z: z * cos(d * .pi / 180))
        }
        ok(flat(0, 1).flat && flat(0, 1).level && flat(0, -1).flat, "真下・真上は十字が重なる")
        let f = flat(5, 1)
        ok(f.flat && !f.level && f.tilt == 5 && f.dx == 30 && f.dy == 0, "右が下がって 5°: 十字は右へ 30pt")
        ok(flat(20, 1).dx == 60, "10° で止まる")
        let d = LevelState().next(x: 0, y: -sin(5 * .pi / 180), z: -cos(5 * .pi / 180))
        ok(d.dx == 0 && d.dy == 30, "下の端が下がると下へ")
        func z(_ v: Double, _ from: LevelState) -> LevelState { from.next(x: 0, y: -(1 - v * v).squareRoot(), z: v) }
        ok(!z(0.88, LevelState()).flat && z(0.88, flat(0, 1)).flat && !z(0.86, flat(0, 1)).flat && z(0.9, LevelState()).flat, "線と十字の切り替えは 0.9 と 0.87")
        ok(!LevelState().shown, "はじめは出さない")
        for (name, base) in [("縦", 0.0), ("左横", 90.0), ("右横", -90.0), ("逆さ", 180.0)] {
            let on = up(base + 7.9), edge = up(base + 9.9, on)
            ok(up(base).shown && on.shown && up(base - 7.9).shown && !up(base + 8.2).shown && !up(base - 8.2).shown, "\(name): 8° 以内で出る")
            ok(edge.shown && up(base - 9.9, on).shown && !up(base + 10.2, on).shown && !up(base + 9.9, up(base + 10.2, on)).shown, "\(name): 10° を超えると消え、8° まで戻るまで出ない")
        }
        for s in [1.0, -1.0] {
            let on = flat(7.9, s)
            ok(flat(0, s).shown && on.shown && !flat(8.2, s).shown && flat(9.9, s, on).shown && !flat(10.2, s, on).shown, "\(s > 0 ? "真上" : "真下"): 十字も 8° で出て 10° で消える")
        }
        ok(!up(30).shown && !up(45).shown && !z(0.9, up(0)).shown, "大きく傾いているとき・線と十字の切り替わりでは出ていない")
        ok(z(0.95, up(90)).base == 90, "寝かせても、置いた向きは覚えたまま")
    }
}
