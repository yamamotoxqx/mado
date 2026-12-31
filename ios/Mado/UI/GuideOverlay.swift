import CoreMotion
import SwiftUI

extension GuideLines {
    /// 保存先 (UserDefaults) のキー。PC とは共有しない
    static let key = "guideLines"
    static let levelKey = "showLevel"

    var label: String {
        switch self {
        case .off: return String(localized: "オフ")
        case .center: return String(localized: "中央")
        case .thirds: return String(localized: "3分割")
        case .golden: return String(localized: "黄金比")
        }
    }
}

/// ガイド線。映像の上、ボタンの下。触っても下に届く
struct GuideLinesView: View {
    let lines: GuideLines

    var body: some View {
        Canvas { ctx, size in
            let p = lines.positions(width: size.width, height: size.height)
            var path = Path()
            for x in p.x { path.move(to: CGPoint(x: x, y: 0)); path.addLine(to: CGPoint(x: x, y: size.height)) }
            for y in p.y { path.move(to: CGPoint(x: 0, y: y)); path.addLine(to: CGPoint(x: size.width, y: y)) }
            // 明るい映像でも見えるように、外側に薄い黒
            ctx.stroke(path, with: .color(.black.opacity(0.28)), lineWidth: 2)
            ctx.stroke(path, with: .color(.white.opacity(0.8)), lineWidth: 1)
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// 傾きのセンサー。端末の外に送らず、記録もしない
final class LevelMonitor: ObservableObject {
    @Published private(set) var state: LevelState?
    private let motion = CMMotionManager()
    private var g: (x: Double, y: Double, z: Double)?

    func start() {
        #if DEBUG
        if let g = Self.debugGravity { state = LevelState().next(x: g.x, y: g.y, z: g.z); return }
        #endif
        guard motion.isDeviceMotionAvailable, !motion.isDeviceMotionActive else { return }
        motion.deviceMotionUpdateInterval = 1.0 / 15
        motion.startDeviceMotionUpdates(to: .main) { [weak self] m, _ in
            guard let self, let n = m?.gravity else { return }
            // 軽くならす
            let o = self.g ?? (n.x, n.y, n.z), k = 0.35
            let v = (x: o.x + (n.x - o.x) * k, y: o.y + (n.y - o.y) * k, z: o.z + (n.z - o.z) * k)
            self.g = v
            let s = (self.state ?? LevelState()).next(x: v.x, y: v.y, z: v.z)
            if s != self.state { self.state = s }
        }
    }

    func stop() {
        motion.stopDeviceMotionUpdates()
        g = nil
        state = nil
    }

    #if DEBUG
    /// 起動引数 -madoTilt 4 (線が時計回りに 4°)・94 (横に置いて 4°)・flat4 (真下に向けて右へ 4°)。シミュレーターで見た目を確かめる用
    static let debugGravity: (x: Double, y: Double, z: Double)? = {
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: "-madoTilt"), i + 1 < args.count else { return nil }
        let v = args[i + 1]
        if v.hasPrefix("flat"), let d = Double(v.dropFirst(4)) { return (sin(d * .pi / 180), 0, cos(d * .pi / 180)) }
        guard let d = Double(v) else { return nil }
        return (-sin(d * .pi / 180), -cos(d * .pi / 180), 0)
    }()
    #endif
}

/// 水平。値が変わってもここだけを描き直す。`active` のあいだだけセンサーを動かす
struct LevelView: View {
    let active: Bool
    @StateObject private var monitor = LevelMonitor()
    private static let yellow = Color(red: 1, green: 0xD6 / 255, blue: 0x0A / 255)

    var body: some View {
        ZStack {
            Color.clear
            if let s = monitor.state {
                ZStack {
                    if s.flat {
                        // 十字の動く向きは画面の座標なので、文字だけ置いた向きに合わせる
                        cross(.white.opacity(s.level ? 0 : 0.8))
                        cross(s.level ? Self.yellow : .white).offset(x: s.dx, y: s.dy)
                        if !s.level { label(s).offset(y: -84).rotationEffect(.degrees(s.base)) }
                    } else {
                        Group {
                            Capsule().fill(s.level ? Self.yellow : .white).frame(width: 150, height: 3)
                                .shadow(color: .black.opacity(0.4), radius: 1)
                                .rotationEffect(.degrees(s.level ? 0 : s.tilt))
                            if !s.level { label(s).offset(x: 106, y: -14) }
                        }
                        .rotationEffect(.degrees(s.base))
                    }
                }
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onChange(of: active, initial: true) { _, on in if on { monitor.start() } else { monitor.stop() } }
        .onDisappear { monitor.stop() }
    }

    private func label(_ s: LevelState) -> some View {
        Text(verbatim: "\(s.degrees)°").font(.system(size: 15, weight: .bold)).monospacedDigit().foregroundStyle(.white)
            .padding(.horizontal, 14).frame(height: 28)
            .background(.black.opacity(0.7), in: Capsule())
    }

    private func cross(_ color: Color) -> some View {
        ZStack {
            Capsule().frame(width: 28, height: 3)
            Capsule().frame(width: 3, height: 28)
        }
        .foregroundStyle(color)
        .shadow(color: .black.opacity(0.4), radius: 1)
    }
}
