import Foundation

/// 撮影画面のガイド線 (SPEC 8.1)。端末の中だけの設定で、録画・ライブ映像には入らない
enum GuideLines: String, CaseIterable {
    case off, center, thirds, golden

    /// 映像の幅・高さに対する位置
    var fractions: [Double] {
        switch self {
        case .off: return []
        case .center: return [0.5]
        case .thirds: return [1.0 / 3, 2.0 / 3]
        case .golden: return [0.382, 0.618]
        }
    }

    /// 画面の上の位置。プレビューは縦長 (9:16) の映像を画面いっぱいに広げていて端が切れるので、切れる前の映像の枠から決める
    func positions(width: Double, height: Double) -> (x: [Double], y: [Double]) {
        let unit = max(width / 9, height / 16)
        let w = unit * 9, h = unit * 16
        return (fractions.map { (width - w) / 2 + w * $0 }, fractions.map { (height - h) / 2 + h * $0 })
    }
}

/// 水平の表示 (SPEC 8.1)。重力から決める。画面にもセンサーにも依存しない。test/guide-rule.swift が確かめる
struct LevelState: Equatable {
    /// 真下・真上に向けている (線の代わりに十字)
    var flat = false
    /// まっすぐ (黄色)。1° 未満でなり、1.5° を超えるまで戻さない
    var level = false
    /// 出すか。8° 以内に入ったら出し、10° を超えるまで消さない
    var shown = false
    /// 置いた向き (度、時計回り。0 = 縦、90・-90 = 横、180 = 逆さ)
    var base = 0.0
    /// 立てているとき: base からの線の傾き (度、時計回り)。flat: 水平からの傾きの大きさ
    var tilt = 0.0
    /// flat: 動く十字の位置 (pt。画面の右と下が正)
    var dx = 0.0
    var dy = 0.0

    /// 重力 (端末の座標: x = 右、y = 上、z = 手前) から次の表示を決める
    func next(x: Double, y: Double, z: Double) -> LevelState {
        var s = self
        let across = (x * x + y * y).squareRoot()
        s.flat = abs(z) >= (flat ? 0.87 : 0.9)
        if s.flat {
            s.tilt = Self.round1(atan2(across, abs(z)) * 180 / .pi)
        } else {
            // 画面に投影した重力 (x, -y) に直角な線の角度
            let line = atan2(-x, -y) * 180 / .pi
            let near = (line / 90).rounded() * 90
            s.tilt = Self.round1(line - near)
            s.base = near == -180 ? 180 : near
        }
        // 線と十字が替わったときは、前の「まっすぐ」を引き継がない
        s.level = abs(s.tilt) < 1 || (level && s.flat == flat && s.base == base && abs(s.tilt) <= 1.5)
        s.shown = abs(s.tilt) <= 8 || (shown && s.flat == flat && s.base == base && abs(s.tilt) <= 10)
        s.dx = 0; s.dy = 0
        if s.flat, !s.level, across > 0 {
            let move = min(s.tilt / 10, 1) * 60
            s.dx = Self.round1(x / across * move)
            s.dy = Self.round1(-y / across * move)
        }
        return s
    }

    /// 0.1 きざみ (見えない差で描き直さない)
    private static func round1(_ v: Double) -> Double { (v * 10).rounded() / 10 }
}
