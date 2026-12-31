import SwiftUI

/// Kasane「すみ」(SPEC 7.1)。色は Asset Catalog の Color Set (ライト/ダーク)
enum Theme {
    static let bg = Color("bg")
    static let surface = Color("surface")
    static let surface2 = Color("surface2")
    static let surface3 = Color("surface3")
    static let ink = Color("ink")
    static let muted = Color("muted")
    static let accent = Color("accent")
    static let onAccent = Color("onAccent")
    static let ok = Color("ok")
    static let okSoft = Color("okSoft")
    static let danger = Color("danger")
    static let dangerSoft = Color("dangerSoft")
    static let info = Color("info")
    static let infoSoft = Color("infoSoft")
    /// 録画中のフチ (ライト/ダーク共通 #E5484D。SPEC 8.1)
    static let rec = Color("rec")
    /// 黒画面の「録画中」の前の点。暗い赤で、文字 (白 50%) と同じくらいの明るさ
    static let recDim = Color(red: 0x73 / 255, green: 0x29 / 255, blue: 0x2B / 255)

    /// 映像の上の「録画中」「録画停止」(透けない赤) と、iOS 17・18 でガラスの代わりにする塗り
    static let recSolid = Color(red: 0xC4 / 255, green: 0x26 / 255, blue: 0x2B / 255)
    static let glassFill = Color(red: 0x2B / 255, green: 0x2A / 255, blue: 0x28 / 255)

    // 角丸 14 / 18 / 28 / 999
    static let r14: CGFloat = 14
    static let r18: CGFloat = 18
    static let r28: CGFloat = 28
}

/// アプリ内ロゴ (SPEC 7.3: 線 7、点は半径 3.6、レンズの中は背景色)
struct LogoMark: View {
    var size: CGFloat = 40
    var lineColor: Color = Theme.ink
    var holeColor: Color = Theme.bg

    var body: some View {
        Canvas { ctx, sz in
            let s = sz.width / 100
            func r(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat) -> CGRect { CGRect(x: x * s, y: y * s, width: w * s, height: h * s) }
            let stroke = StrokeStyle(lineWidth: 7 * s)
            ctx.stroke(Path(roundedRect: r(18.5, 18.5, 63, 63), cornerRadius: 10 * s), with: .color(lineColor), style: stroke)
            var cross = Path()
            cross.move(to: CGPoint(x: 50 * s, y: 18.5 * s)); cross.addLine(to: CGPoint(x: 50 * s, y: 81.5 * s))
            cross.move(to: CGPoint(x: 18.5 * s, y: 50 * s)); cross.addLine(to: CGPoint(x: 81.5 * s, y: 50 * s))
            ctx.stroke(cross, with: .color(lineColor), style: stroke)
            let lens = Path(ellipseIn: r(39, 39, 22, 22))
            ctx.fill(lens, with: .color(holeColor))
            ctx.stroke(lens, with: .color(lineColor), style: stroke)
            ctx.fill(Path(ellipseIn: r(50 - 3.6, 50 - 3.6, 7.2, 7.2)), with: .color(lineColor))
            ctx.fill(Path(ellipseIn: r(71.5 - 3.6, 28.5 - 3.6, 7.2, 7.2)), with: .color(lineColor))
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// 接続待ち・許可・拒否の画面上部 (ロゴ +「Mado」+ 説明)
struct Header: View {
    var subtitle: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                LogoMark(size: 46)
                    .padding(.leading, -8)
                Text("Mado").font(.system(size: 30, weight: .bold, design: .rounded)).foregroundStyle(Theme.ink)
            }
            if let subtitle {
                Text(subtitle).font(.system(size: 15)).foregroundStyle(Theme.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// 白いカード (角丸 28)
struct Card<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 12) { content }
            .padding(24)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.r28, style: .continuous))
    }
}

/// カードの中の行 (アイコン + 見出し + 説明)
struct InfoRow<Trailing: View>: View {
    let icon: String
    let title: String
    let detail: String?
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack(spacing: 16) {
            Image(systemName: icon).font(.system(size: 18, weight: .medium)).frame(width: 24).foregroundStyle(Theme.ink)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.system(size: 16, weight: .bold)).foregroundStyle(Theme.ink)
                if let detail { Text(detail).font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.muted) }
            }
            Spacer(minLength: 8)
            trailing
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.r18, style: .continuous))
    }
}

extension InfoRow where Trailing == EmptyView {
    init(icon: String, title: String, detail: String? = nil) {
        self.init(icon: icon, title: title, detail: detail) { EmptyView() }
    }
}

/// 主ボタン (accent・角丸 999)
struct PrimaryButton: View {
    let title: String
    var icon: String?
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if let icon { Image(systemName: icon).font(.system(size: 16, weight: .semibold)) }
                Text(title).font(.system(size: 17, weight: .bold))
            }
            .frame(maxWidth: .infinity, minHeight: 54)
            .foregroundStyle(Theme.onAccent)
            .background(Theme.accent, in: Capsule())
        }
        .buttonStyle(.plain)
    }
}

/// 小さなバッジ (角丸 999)
struct Badge: View {
    let text: String
    var icon: String?
    var fg: Color = Theme.ink
    var bg: Color = Theme.surface3
    var monospaced = false
    var body: some View {
        HStack(spacing: 5) {
            if let icon { Image(systemName: icon).font(.system(size: 12, weight: .bold)) }
            Text(text).font(.system(size: 13, weight: .bold)).monospacedDigit()
        }
        .foregroundStyle(fg)
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(bg, in: Capsule())
    }
}

/// カプセル型のセグメント (選択中は surface。選択が変わると白い丸が横にすべる)
struct Segmented<T: Hashable>: View {
    let items: [(T, String)]
    @Binding var selection: T
    var disabled = false
    /// 選べない項目 (その項目だけ薄くして押せなくする)
    var disabledItems: Set<T> = []
    @Namespace private var slide

    var body: some View {
        HStack(spacing: 0) {
            ForEach(items, id: \.0) { item in
                let on = item.0 == selection
                let off = disabledItems.contains(item.0)
                Button { selection = item.0 } label: {
                    Text(item.1)
                        .font(.system(size: 15, weight: .bold))
                        .foregroundStyle(on ? Theme.ink : Theme.muted)
                        .opacity(off ? 0.35 : 1)
                        .frame(maxWidth: .infinity, minHeight: 38)
                        .background {
                            if on { Capsule().fill(Theme.surface).matchedGeometryEffect(id: "on", in: slide) }
                        }
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .disabled(off)
            }
        }
        .padding(4)
        .background(Theme.surface2, in: Capsule())
        .animation(.spring(response: 0.3, dampingFraction: 0.85), value: selection)
        .opacity(disabled ? 0.5 : 1)
        .disabled(disabled)
    }
}

/// 映像の上の部品の見た目 (SPEC 7.1)。iOS 26 からは標準の Liquid Glass、17・18 は透けない暗い塗り
extension View {
    @ViewBuilder func madoGlass<S: Shape>(in shape: S, interactive: Bool = false) -> some View {
        if #available(iOS 26, *) {
            // 明るい映像の上でも白い文字が読めるように、少し暗くする
            glassEffect(interactive ? .regular.tint(.black.opacity(0.35)).interactive() : .regular.tint(.black.opacity(0.35)), in: shape)
        } else {
            background(Theme.glassFill, in: shape)
        }
    }
}

/// 近くに並ぶガラスをまとめる
struct GlassGroup<Content: View>: View {
    var spacing: CGFloat = 10
    @ViewBuilder var content: Content
    var body: some View {
        if #available(iOS 26, *) { GlassEffectContainer(spacing: spacing) { content } } else { content }
    }
}

/// 丸いアイコンボタン (撮影画面の下)
struct RoundIconButton: View {
    let icon: String
    var label: String
    var enabled = true
    var on = false
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            let image = Image(systemName: icon)
                .font(.system(size: 19, weight: .semibold))
                .frame(width: 50, height: 50)
                .contentShape(Circle())
            if on { image.foregroundStyle(.black).background(.white, in: Circle()) }
            else { image.foregroundStyle(.white.opacity(enabled ? 1 : 0.4)).madoGlass(in: Circle(), interactive: enabled) }
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .accessibilityLabel(label)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}
