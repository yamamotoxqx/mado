import SwiftUI

/// 撮影画面 (MadoCameraIdle / MadoCamera / MadoCameraLost)
struct CameraView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage(GuideLines.key) private var guide = GuideLines.off
    @AppStorage(GuideLines.levelKey) private var showLevel = false
    /// 水平のセンサーを動かすのは、撮影画面が見えているあいだだけ
    private var visible: Bool { scenePhase == .active && !model.dimmed && !model.showSettings && !model.showGuide }
    /// 画質のパネルを開いているか
    @State private var qualityOpen = Self.debugQuality
    #if DEBUG
    static let debugQuality = ProcessInfo.processInfo.arguments.contains("quality")
    #else
    static let debugQuality = false
    #endif

    private func setQuality(open: Bool) {
        guard qualityOpen != open else { return }
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) { qualityOpen = open }
    }
    /// パネルの外を触ったら閉じる。触った部品もそのまま動く (透明なボタンを敷かない)
    private var closeOnTap: some Gesture { TapGesture().onEnded { setQuality(open: false) } }
    private var closeMask: GestureMask { qualityOpen ? .all : .subviews }

    var body: some View {
        ZStack {
            CameraPreview(session: model.camera.session).ignoresSafeArea()
                .contentShape(Rectangle())
                .simultaneousGesture(closeOnTap)
                .gesture(MagnifyGesture(minimumScaleDelta: 0.01)
                    .onChanged { setQuality(open: false); model.pinch($0.magnification) }
                    .onEnded { _ in model.pinchEnded() })

            if guide != .off { GuideLinesView(lines: guide) }
            if showLevel { LevelView(active: visible) }

            VStack(spacing: 12) {
                // パネルはカードの上に重ねる
                Group { if model.isRecording { badges } else { idleBadges } }.zIndex(1)
                if model.group.count > 1 { groupBadges.simultaneousGesture(closeOnTap, including: closeMask) }
                VStack(spacing: 12) { cards }.simultaneousGesture(closeOnTap, including: closeMask)
                Spacer()
                controls.simultaneousGesture(closeOnTap, including: closeMask)
            }
            .padding(.horizontal, 12)
            .padding(.top, 8)
            .padding(.bottom, 8)
            // ガラスの部分は、映像の上で読めるようにいつも暗い色と白い文字
            .environment(\.colorScheme, .dark)
            .foregroundStyle(.white)
        }
        .onChange(of: model.isRecording) { _, _ in setQuality(open: false) }
        .onChange(of: model.showSettings) { _, _ in setQuality(open: false) }
        .onChange(of: model.dimmed) { _, _ in setQuality(open: false) }
    }

    @ViewBuilder private var cards: some View {
        if !model.connected {
            noticeCard(title: String(localized: "接続が切れました"),
                       body: model.isRecording ? String(localized: "録画は続行中。つながったら残りを送ります。") : String(localized: "つながったら残りを送ります。"))
        }
        if model.showsThermalCard { thermalCard }
        if let n = model.notice {
            noticeCard(title: n, body: nil, onClose: { model.notice = nil })
                .transition(.opacity)
        }
        if let e = model.lastError {
            noticeCard(title: e, body: nil, onClose: { model.lastError = nil })
        }
    }

    // 上 (録画していないとき): 左につなぎ方、右端に画質のボタン。押すと、すぐ下にパネル
    private var idleBadges: some View {
        HStack(spacing: 8) {
            connection
                .padding(.horizontal, 13).frame(height: 34)
                .madoGlass(in: Capsule())
                .simultaneousGesture(closeOnTap, including: closeMask)
            Spacer(minLength: 0)
            Button { setQuality(open: !qualityOpen) } label: {
                HStack(spacing: 7) {
                    Text(verbatim: model.formatBadge)
                    Image(systemName: qualityOpen ? "chevron.up" : "chevron.down").font(.system(size: 11, weight: .bold))
                }
                .padding(.horizontal, 13).frame(height: 34)
                .foregroundStyle(qualityOpen ? .black : .white)
                .background { if qualityOpen { Capsule().fill(.white) } else { Color.clear.madoGlass(in: Capsule()) } }
                .padding(.vertical, 5).contentShape(Rectangle())   // 押せる範囲は 44pt
            }
            .buttonStyle(.plain).padding(.vertical, -5)
            .accessibilityLabel("録画の画質")
            .accessibilityValue(Text("\(model.settings.resolution.label)、\(model.settings.fps)fps"))
        }
        .font(.system(size: 14, weight: .bold)).monospacedDigit()
        .lineLimit(1).minimumScaleFactor(0.7)
        .overlay(alignment: .topTrailing) {
            if qualityOpen { qualityPanel.offset(y: 44).transition(.opacity) }
        }
        .accessibilityElement(children: .contain)
    }

    private var qualityPanel: some View {
        VStack(spacing: 8) {
            track(Resolution.allCases.firstIndex(of: model.settings.resolution), of: Resolution.allCases.count) {
                ForEach(Resolution.allCases, id: \.self) { r in
                    quality(r.label, on: model.settings.resolution == r, can: model.canUse(r), hot: model.isCritical && r == .k4) { model.selectResolution(r) }
                }
            }
            .accessibilityElement(children: .contain).accessibilityLabel("解像度")
            track(RecSettings.fpsChoices.firstIndex(of: model.settings.fps), of: RecSettings.fpsChoices.count) {
                ForEach(RecSettings.fpsChoices, id: \.self) { f in
                    quality("\(f)fps", on: model.settings.fps == f, can: model.canUse(fps: f), hot: model.isCritical && f == 60) { model.update { $0.fps = f } }
                }
            }
            .accessibilityElement(children: .contain).accessibilityLabel("フレームレート")
        }
        .padding(8).frame(width: 280)
        .contentShape(Rectangle())
        .madoGlass(in: RoundedRectangle(cornerRadius: 34, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityAction(.escape) { setQuality(open: false) }
    }

    /// 1 段: 丸い溝の中を、白い丸が選んだところへ横にすべる (PC の .seg と同じ)。PC や設定から変わったときも同じ
    private func track(_ index: Int?, of count: Int, @ViewBuilder items: () -> some View) -> some View {
        HStack(spacing: 0, content: items)
            .background {
                GeometryReader { g in
                    let w = g.size.width / CGFloat(count)
                    if let index { Capsule().fill(.white).frame(width: w).offset(x: w * CGFloat(index)) }
                }
            }
            .animation(reduceMotion ? nil : .spring(duration: 0.3, bounce: 0.15), value: index)
            .padding(4)
            .background(.white.opacity(0.16), in: Capsule())
    }

    /// `can`: このカメラで使えるか。`hot`: 高温で今は選べない (薄くするが、押すと理由を出す。出した文が隠れないように閉じる)
    private func quality(_ label: String, on: Bool, can: Bool, hot: Bool, action: @escaping () -> Void) -> some View {
        Button {
            action()
            if hot && !on { setQuality(open: false) }
        } label: {
            Text(verbatim: label).font(.system(size: 15, weight: .bold)).monospacedDigit()
                .foregroundStyle(on ? .black : .white.opacity(can && !hot ? 1 : 0.4))
                .frame(maxWidth: .infinity, minHeight: 44)
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(!can && !on)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private var connection: some View {
        HStack(spacing: 7) {
            Image(systemName: model.connected ? "checkmark" : "arrow.triangle.2.circlepath").font(.system(size: 12, weight: .bold))
            Text(model.connected ? (model.viaUSB ? "USB" : "Wi-Fi") : String(localized: "再接続中"))
        }
    }

    // 上 (録画中): 録画中 (透けない赤) と、つなぎ方・画質。表示だけ
    private var badges: some View {
        HStack(spacing: 8) {
            HStack(spacing: 7) {
                Circle().fill(.white).frame(width: 9, height: 9)
                Text("録画中 \(model.recElapsed)")
            }
            .padding(.horizontal, 13).frame(height: 34)
            .background(Theme.recSolid, in: Capsule())
            HStack(spacing: 7) {
                connection
                Rectangle().fill(.white.opacity(0.4)).frame(width: 1, height: 14)
                Text(model.formatBadge)
            }
            .padding(.horizontal, 13).frame(height: 34)
            .madoGlass(in: Capsule())
        }
        .font(.system(size: 14, weight: .bold)).monospacedDigit()
        .lineLimit(1).minimumScaleFactor(0.7)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // 複数の iPhone (SPEC 14.8): 「正面 · ほかに2台」と「通話・配信に表示中」
    private var groupBadges: some View {
        HStack(spacing: 8) {
            Text(verbatim: "\(model.shownName) · " + (model.isRecording && model.group.recording > 1
                ? String(localized: "\(model.group.recording)台で撮影中") : String(localized: "ほかに\(model.group.count - 1)台")))
                .truncationMode(.middle)
                .padding(.horizontal, 13).frame(height: 34)
                .madoGlass(in: Capsule())
            if model.group.webcam {
                HStack(spacing: 7) {
                    Image(systemName: "web.camera").font(.system(size: 13, weight: .bold))
                    Text("通話・配信に表示中")
                }
                .padding(.horizontal, 13).frame(height: 34)
                .madoGlass(in: Capsule())
                .layoutPriority(1)
            }
        }
        .font(.system(size: 14, weight: .bold)).monospacedDigit()
        .lineLimit(1).minimumScaleFactor(0.7)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // 発熱 (MadoCameraHot): 「高温です」+「1080p・30fpsに下げる」「続ける」
    private var thermalCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Image(systemName: "thermometer.medium").font(.system(size: 20, weight: .semibold))
                Text("高温です").font(.system(size: 19, weight: .bold))
            }
            Text("画質を下げると止まりにくくなります。").font(.system(size: 15)).foregroundStyle(.white.opacity(0.85))
            HStack(spacing: 8) {
                if model.canLowerQuality {
                    Button { model.lowerQuality() } label: {
                        Text("1080p・30fpsに下げる").font(.system(size: 16, weight: .bold))
                            .lineLimit(1).minimumScaleFactor(0.7)
                            .foregroundStyle(.black)
                            .padding(.horizontal, 20).frame(height: 44)
                            .background(.white, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
                Button { model.thermalCardDismissed = true } label: {
                    Text("続ける").font(.system(size: 16, weight: .bold))
                        .padding(.horizontal, 16).frame(height: 44)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 20).padding(.vertical, 18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .madoGlass(in: RoundedRectangle(cornerRadius: Theme.r28, style: .continuous))
    }

    private func noticeCard(title: String, body: String?, onClose: (() -> Void)? = nil) -> some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 8) {
                Text(title).font(.system(size: 17, weight: .bold))
                if let body { Text(body).font(.system(size: 14)).foregroundStyle(.white.opacity(0.85)) }
            }
            Spacer()
            if let onClose {
                Button(action: onClose) { Image(systemName: "xmark").frame(width: 44, height: 44).contentShape(Rectangle()) }.buttonStyle(.plain)
                    .accessibilityLabel("閉じる")
                    .padding(.vertical, -12).padding(.trailing, -12)
            }
        }
        .padding(.horizontal, 20).padding(.vertical, 18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .madoGlass(in: RoundedRectangle(cornerRadius: Theme.r28, style: .continuous))
    }

    // 下: 状態の行、ズームと前面⇄背面、ライト・黒画面・録画・設定
    private var controls: some View {
        GlassGroup {
            VStack(spacing: 14) {
                Text(verbatim: footer)
                    .font(.system(size: 13, weight: .semibold)).monospacedDigit()
                    .lineLimit(1).minimumScaleFactor(0.7)
                    .padding(.horizontal, 14).frame(height: 28)
                    .madoGlass(in: Capsule())
                if model.zoomRuler { ZoomRuler(zoom: model.zoom) }
                else {
                    ZStack(alignment: .trailing) {
                        ZoomButtons(zoom: model.zoom).frame(maxWidth: .infinity)
                        if model.hasBothSides {
                            RoundIconButton(icon: "arrow.triangle.2.circlepath.camera", label: String(localized: "前面と背面を切り替え")) { model.flipCamera() }
                        }
                    }
                }
                HStack(spacing: 12) {
                    RoundIconButton(icon: model.settings.torch ? "bolt.fill" : "bolt", label: String(localized: "ライト"),
                                    enabled: model.currentCameraHasTorch, on: model.settings.torch) { model.toggleTorch() }
                    RoundIconButton(icon: "moon", label: String(localized: "黒画面")) { model.dim() }
                    recordButton
                    RoundIconButton(icon: "gearshape", label: String(localized: "設定")) { model.showSettings = true }
                }
            }
        }
    }

    // 押し間違えないように、ここはガラスにしない
    private var recordButton: some View {
        Button { model.toggleRecording() } label: {
            HStack(spacing: 11) {
                if model.isRecording { RoundedRectangle(cornerRadius: 3).fill(.white).frame(width: 14, height: 14) }
                else { Circle().fill(Theme.recSolid).frame(width: 15, height: 15) }
                // 台数まで入らなければ、台数を外す
                ViewThatFits(in: .horizontal) {
                    if let t = groupRecordLabel { Text(t).fixedSize() }
                    Text(model.isRecording ? String(localized: "録画停止") : String(localized: "録画開始")).minimumScaleFactor(0.7)
                }
                .font(.system(size: 18, weight: .bold)).lineLimit(1)
            }
            .foregroundStyle(model.isRecording ? .white : .black)
            .frame(maxWidth: .infinity, minHeight: 58)
            .background(model.isRecording ? Theme.recSolid : .white, in: Capsule())
        }
        .buttonStyle(.plain)
    }

    private var groupRecordLabel: String? {
        if model.isRecording { return model.group.recording > 1 ? String(localized: "\(model.group.recording)台の録画停止") : nil }
        return model.group.count > 1 && model.group.recording == 0 ? String(localized: "\(model.group.count)台で録画") : nil
    }

    /// 「未送信 12 MB · ライブ映像 1080p60」
    private var footer: String {
        let live = !model.previewActive ? String(localized: "ライブ映像なし") : model.liveNote ?? String(localized: "ライブ映像 \(model.sentQuality.label)")
        guard model.isRecording || model.pendingBytes > 0 else { return live }
        return String(localized: "未送信 \(Fmt.megabytes(model.pendingBytes))") + "  ·  " + live
    }
}

/// 機種にあるレンズの倍率のボタン。今の範囲のボタンだけ、今の倍率に変わる (SPEC 8.1)
struct ZoomButtons: View {
    @EnvironmentObject var model: AppModel
    let zoom: ZoomState

    var body: some View {
        let current = zoom.stops.last { $0 <= zoom.factor + 0.04 } ?? zoom.stops.first ?? 1
        HStack(spacing: 0) {
            ForEach(zoom.stops, id: \.self) { s in
                let on = s == current
                Button { model.zoomButton(s) } label: {
                    Text(verbatim: "\(ZoomMath.label(on ? zoom.factor : s))×")
                        .font(.system(size: 15, weight: .bold)).monospacedDigit()
                        .foregroundStyle(on ? .black : .white)
                        .frame(width: 60, height: 42)
                        .background { if on { Capsule().fill(.white) } }
                        .frame(height: 50)
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 4)
        .madoGlass(in: Capsule())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("ズーム"))
        .accessibilityValue(Text("\(ZoomMath.label(zoom.factor))倍"))
        .accessibilityAdjustableAction { d in
            switch d { case .increment: model.zoomStep(up: true); case .decrement: model.zoomStep(up: false); @unknown default: break }
        }
    }
}

/// 2 本指でズームしているあいだの倍率と目盛り (目盛りは対数)
struct ZoomRuler: View {
    let zoom: ZoomState

    private func x(_ f: Double, _ w: CGFloat) -> CGFloat {
        guard zoom.max > zoom.min else { return 0 }
        return w * CGFloat(log(f / zoom.min) / log(zoom.max / zoom.min))
    }
    private var marks: [Double] { ([zoom.min] + [1, 2, 3, 5].filter { $0 > zoom.min && $0 < zoom.max } + [zoom.max]) }

    var body: some View {
        VStack(spacing: 10) {
            Text(verbatim: "\(ZoomMath.label(zoom.factor))×").font(.system(size: 20, weight: .bold)).monospacedDigit().foregroundStyle(.black)
                .padding(.horizontal, 18).frame(height: 38).background(.white, in: Capsule())
            GeometryReader { g in
                let w = g.size.width
                ForEach(0..<33, id: \.self) { i in
                    Rectangle().fill(.white.opacity(0.5)).frame(width: 1, height: 8).position(x: w * CGFloat(i) / 32, y: 12)
                }
                ForEach(marks, id: \.self) { m in
                    Rectangle().fill(.white).frame(width: 2, height: 18).position(x: x(m, w), y: 12)
                    Text(verbatim: ZoomMath.label(m)).font(.system(size: 12, weight: .semibold)).monospacedDigit().position(x: x(m, w), y: 34)
                }
                Capsule().fill(.white).frame(width: 5, height: 26).position(x: x(ZoomMath.clamp(zoom.factor, zoom.min, zoom.max), w), y: 12)
            }
            .frame(height: 44)
            .padding(.horizontal, 28).padding(.vertical, 8)
            .madoGlass(in: Capsule())
        }
        .accessibilityHidden(true)
    }
}
