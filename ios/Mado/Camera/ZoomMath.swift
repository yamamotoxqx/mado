import Foundation

/// 背面のレンズ 1 つ。factor は広角を 1× とした倍率
struct ZoomLens: Equatable {
    let id: String
    let factor: Double
}

/// 今のズームの状態 (status.zoom で PC に返す。SPEC 4)
struct ZoomState: Equatable {
    var factor = 1.0
    var min = 1.0
    var max = 5.0
    /// ボタンに出す倍率 (機種にあるレンズだけ)
    var stops: [Double] = [1]
    /// 2 本指・ホイール・長押しで動ける範囲 (単体レンズのときはレンズをまたがない)
    var pinchMin = 1.0
    var pinchMax = 5.0
    var moving = false

    var json: [String: Any] {
        ["factor": ZoomMath.round2(factor), "min": min, "max": max, "stops": stops, "pinchMin": pinchMin, "pinchMax": pinchMax, "moving": moving]
    }
}

/// ズームの計算 (SPEC 3.1)。画面にもカメラにも依存しない。test/zoom-rule.swift が確かめる
enum ZoomMath {
    /// 上限 (端末の上限が低ければそこまで)
    static let maxFactor = 5.0
    /// 長押しで 2 倍になるまでの秒数
    static let secondsPerDouble = 3.0
    /// ＋− 1 回の幅
    static let step = 0.5

    static func round2(_ v: Double) -> Double { (v * 100).rounded() / 100 }

    /// 「2.4×」「1×」の数字の部分
    static func label(_ v: Double) -> String {
        let r = (v * 10).rounded() / 10
        return r == r.rounded() ? String(Int(r)) : String(format: "%.1f", r)
    }

    /// ＋− の次の値 (2.4 → 2.5 → 3、2.4 → 2)。PC の common.js の zoomNext と同じ規則
    static func next(_ f: Double, up: Bool, min lo: Double, max hi: Double) -> Double {
        let n = up ? ((f + 0.02) / step).rounded(.down) + 1 : ((f - 0.02) / step).rounded(.up) - 1
        return clamp(n * step, lo, hi)
    }

    static func clamp(_ v: Double, _ lo: Double, _ hi: Double) -> Double { Swift.min(Swift.max(v, lo), Swift.max(lo, hi)) }

    /// 倍率に合うレンズ (その倍率以下でいちばん望遠のもの)
    static func lens(for f: Double, in lenses: [ZoomLens]) -> String {
        let s = lenses.sorted { $0.factor < $1.factor }
        return (s.last { $0.factor <= f + 0.001 } ?? s.first)?.id ?? "back-wide"
    }

    /// 単体レンズのまま、その倍率にできるか (超広角は 1× に届く手前まで)
    static func fits(_ f: Double, lens: ZoomLens) -> Bool {
        f >= lens.factor - 0.001 && (lens.factor >= 1 || f <= pinchMax(lens: lens, max: maxFactor) + 0.001)
    }

    /// 単体レンズのときに使うレンズ。今のレンズで足りれば替えない (替えると映像が一瞬止まるため)
    static func singleLens(for f: Double, current: String, in lenses: [ZoomLens]) -> String {
        if let exact = lenses.first(where: { abs($0.factor - f) < 0.01 }) { return exact.id }
        if let c = lenses.first(where: { $0.id == current }), fits(f, lens: c) { return current }
        return lens(for: f, in: lenses)
    }

    /// 単体レンズで、2 本指などで動ける上限
    static func pinchMax(lens: ZoomLens, max hi: Double) -> Double { lens.factor < 1 ? 0.9 : hi }

    /// videoZoomFactor = 倍率 × これ。自動切替カメラは広角の videoZoomFactor、単体レンズは 1 ÷ レンズの倍率、前面は 1
    static func scale(virtualWide: Double?, lens: ZoomLens?) -> Double {
        if let w = virtualWide { return w }
        return 1 / (lens?.factor ?? 1)
    }

    /// 動ける範囲。`single` = 単体レンズ、`deviceMax` = そのカメラの videoZoomFactor の上限。`current` が nil なら前面
    static func state(factor: Double, lenses: [ZoomLens], current: ZoomLens?, single: Bool, scale: Double, deviceMax: Double, moving: Bool) -> ZoomState {
        var s = ZoomState()
        s.factor = factor
        s.moving = moving
        guard let current else {
            s.max = round2(Swift.min(maxFactor, deviceMax / scale))
            s.pinchMax = s.max
            return s
        }
        let sorted = lenses.sorted { $0.factor < $1.factor }
        s.stops = sorted.map(\.factor)
        s.min = sorted.first?.factor ?? 1
        s.max = round2(Swift.min(maxFactor, deviceMax / scale))
        s.pinchMin = single ? current.factor : s.min
        s.pinchMax = single ? Swift.min(pinchMax(lens: current, max: s.max), s.max) : s.max
        // 超広角の単体レンズでも、＋ と「1×」で広角には行ける
        if single, current.factor < 1 { s.max = maxFactor }
        return s
    }
}

extension RecSettings {
    var isFront: Bool { deviceId == "front" }

    /// PC から来た設定のカメラと倍率を決める (SPEC 4)。self = 来た値を当てたもの、old = 今の設定
    /// `hasZoom`: config に zoom があった (無いのは前の版の PC)。`takeZoom`: その倍率を使う (つないで最初の config・PC が変えたとき)
    func placingCamera(from old: RecSettings, hasZoom: Bool, takeZoom: Bool, lenses: [ZoomLens]) -> RecSettings {
        var s = self
        let lensFactor = lenses.first { $0.id == s.deviceId }?.factor ?? 1
        if !(hasZoom && takeZoom) {
            if s.deviceId == old.deviceId { s.zoom = old.zoom }
            else if !hasZoom { s.zoom = lensFactor }
            else if s.isFront { s.zoom = 1 }
            else { s.zoom = old.isFront ? old.backZoom : lensFactor }
        }
        s.zoom = ZoomMath.clamp(s.zoom, s.isFront ? 1 : lenses.map(\.factor).min() ?? 1, ZoomMath.maxFactor)
        if !s.isFront {
            s.deviceId = ZoomMath.singleLens(for: s.zoom, current: s.deviceId, in: lenses)
            s.backZoom = s.zoom
        }
        return s
    }
}
