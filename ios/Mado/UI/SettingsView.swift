import SwiftUI

/// 設定 (MadoSettings)。撮影画面と接続待ちの歯車から開くシート。PC とつながっていなくても変えられる (SPEC 8.3)
/// 使うカメラ・録画 (解像度・fps・形式・手ぶれ補正)・レンズ切り替え・向き・ライブ映像の画質・この iPhone の名前・使い方
struct SettingsSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var showGuide = false
    @State private var safariURL: IdentifiedURL?
    @FocusState private var nameFocused: Bool
    @State private var deleting: SavedPC?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    Text("設定").font(.system(size: 20, weight: .bold))
                    Spacer()
                    Button { dismiss() } label: {
                        Image(systemName: "xmark").font(.system(size: 18, weight: .medium)).foregroundStyle(Theme.muted)
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("閉じる")
                }

                // 使うカメラ (録画中も切り替えられる)
                heading(String(localized: "使うカメラ"))
                cameraRow(String(localized: "背面"), nil, front: false)
                if model.hasBothSides { cameraRow(String(localized: "前面"), String(localized: "自撮り"), front: true) }

                // 録画 (PC と共有。録画中は変更不可)
                heading(String(localized: "録画")).padding(.top, 12)
                if model.isRecording {
                    Text("録画中は変更できません").font(.system(size: 13)).foregroundStyle(Theme.muted)
                }
                label(String(localized: "解像度"))
                Segmented(items: Resolution.allCases.map { ($0, $0.label) },
                          selection: Binding(get: { model.settings.resolution }, set: { v in model.update { $0.resolution = v } }),
                          disabled: model.isRecording,
                          disabledItems: model.isCritical ? [.k4] : [])
                label(String(localized: "フレームレート"))
                Segmented(items: RecSettings.fpsChoices.map { ($0, "\($0)fps") },
                          selection: Binding(get: { model.settings.fps }, set: { v in model.update { $0.fps = v } }),
                          disabled: model.isRecording,
                          disabledItems: model.isCritical ? [60] : [])
                if model.isCritical {
                    Text("高温のため、4K・60fpsは使えません").font(.system(size: 13)).foregroundStyle(Theme.danger)
                }
                label(String(localized: "形式"))
                menu(model.settings.codec.label, disabled: model.isRecording) {
                    ForEach(VideoCodec.allCases, id: \.self) { c in Button(c.label) { model.update { $0.codec = c } } }
                }
                label(String(localized: "手ぶれ補正"))
                Segmented(items: [("off", String(localized: "オフ")), ("standard", String(localized: "標準")), ("cinematic", String(localized: "シネマ"))],
                          selection: Binding(get: { model.settings.stabilization }, set: { v in model.update { $0.stabilization = v } }),
                          disabled: model.isRecording)
                Text("オフにすると画角が広くなります").font(.system(size: 13)).foregroundStyle(Theme.muted)
                // 録画していないあいだライブ映像のためにカメラを上げている (4K30・1080p60 など) ときは出さない (録画は設定どおりの画質になるため。SPEC 3.4)
                if model.actual.width > 0, !model.liveDrivesCamera {
                    Text("実際: \(model.actual.width)×\(model.actual.height) · \(Int(model.actual.fps.rounded()))fps")
                        .font(.system(size: 13)).foregroundStyle(Theme.muted)
                }

                // レンズ切り替え (録画中も変えられる)
                heading(String(localized: "レンズ切り替え")).padding(.top, 12)
                Segmented(items: [("smooth", String(localized: "なめらか")), ("instant", String(localized: "すぐ"))],
                          selection: Binding(get: { model.settings.lensSwitch }, set: { v in model.update { $0.lensSwitch = v } }))
                Text("背面のレンズ同士を、ズームでなめらかに切り替えます").font(.system(size: 13)).foregroundStyle(Theme.muted)

                // 向き
                heading(String(localized: "向き")).padding(.top, 12)
                Segmented(items: [("landscape", String(localized: "横向き")), ("portrait", String(localized: "縦向き"))],
                          selection: Binding(get: { model.settings.orientation }, set: { v in model.update { $0.orientation = v } }),
                          disabled: model.isRecording)
                Text("録画の向き。持ち方に合わせて上下は自動で直ります").font(.system(size: 13)).foregroundStyle(Theme.muted)

                // ライブ映像の画質 (録画中も変えられる)
                heading(String(localized: "ライブ映像の画質")).padding(.top, 12)
                Segmented(items: PreviewQuality.iPhoneChoices.map { ($0, $0.label) },
                          selection: Binding(get: { model.settings.webcam }, set: { v in model.update { $0.webcam = v } }),
                          disabledItems: model.liveDisabled)
                // PC の設定で 720p にしているときは、3 つとも選ばれていない表示にして今の画質を出す
                // 自動で下げているときは、いつ元に戻るかだけを出す (選択は選んでいた画質のまま)
                if let note = model.liveNote {
                    Text(note).font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.ink)
                } else if !PreviewQuality.iPhoneChoices.contains(model.settings.webcam) {
                    Text("いまは \(model.settings.webcam.label)").font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.ink)
                }
                Text("PCの画面とOBSに出す映像の画質。USBなら1080p60が標準です。録画には影響しません。録画中は4K30にできません")
                    .font(.system(size: 13)).foregroundStyle(Theme.muted)

                // 保存した PC (SPEC 4.1)。録画中は消せない (録画の送り先がなくなるため)
                heading(String(localized: "保存したPC")).padding(.top, 12)
                if model.savedPCs.isEmpty {
                    Text("まだありません").font(.system(size: 14)).foregroundStyle(Theme.muted)
                }
                ForEach(model.savedPCs, id: \.pcId) { pc in pcRow(pc) }

                // この iPhone の名前
                heading(String(localized: "この iPhoneの名前")).padding(.top, 12)
                TextField("例：書斎のiPhone", text: $model.deviceName)
                    .focused($nameFocused)
                    .submitLabel(.done)
                    .onSubmit { nameFocused = false }
                    .font(.system(size: 16))
                    .padding(.horizontal, 20).frame(height: 52)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.r18, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Theme.r18, style: .continuous).strokeBorder(Theme.surface3, lineWidth: 2))
                Text("PCの画面に出る名前。空なら機種名（\(DeviceInfo.modelName)）").font(.system(size: 13)).foregroundStyle(Theme.muted)

                // 使い方
                linkRow(icon: "questionmark.circle", title: String(localized: "使い方")) { showGuide = true }
                    .padding(.top, 12)
                // フィードバック (フォームが未設定のあいだは出さない。アプリの中の Safari で開く。SPEC 9.3)
                if let url = model.feedbackURL {
                    linkRow(icon: "bubble.left", title: String(localized: "フィードバックを送る")) { safariURL = IdentifiedURL(url: url) }
                }

                aboutFooter.padding(.top, 20)
            }
            .foregroundStyle(Theme.ink)
            .padding(24)
        }
        .scrollDismissesKeyboard(.interactively)
        .defaultScrollAnchor(Self.debugBottom ? .bottom : .top)
        .background(Theme.surface)
        .presentationDetents(Self.debugBottom ? [.large] : [.medium, .large])
        .presentationCornerRadius(Theme.r28)
        .sheet(isPresented: $showGuide) { GuideView().environmentObject(model) }
        .sheet(item: $safariURL) { SafariView(url: $0.url).ignoresSafeArea() }
    }

    /// DEBUG の起動引数 -madoScrollBottom: 設定を大きく開いて一番下を出す (スクリーンショット用)
    #if DEBUG
    static let debugBottom = ProcessInfo.processInfo.arguments.contains("-madoScrollBottom")
    #else
    static let debugBottom = false
    #endif

    /// Mado について (設定の一番下。小さめ・薄い色、区切りの線のあと。SPEC 9.2)
    private var aboutFooter: some View {
        VStack(alignment: .leading, spacing: 4) {
            Rectangle().fill(Theme.surface3).frame(height: 1).padding(.bottom, 12)
            Text(verbatim: "Mado").font(.system(size: 15, weight: .bold)).foregroundStyle(Theme.ink)
            Text("iPhone を PC の録画機と Web カメラに")
            Text(versionLine).monospacedDigit()
            HStack(spacing: 6) {
                ForEach(Array(aboutLinks.enumerated()), id: \.offset) { i, l in
                    if i > 0 { Text(verbatim: "·") }
                    Button { safariURL = IdentifiedURL(url: l.url) } label: { Text(l.title).underline() }
                        .buttonStyle(.plain)
                }
            }
            .padding(.top, 4)
            if Links.repoPublic, let lic = URL(string: Links.license) {
                Button { safariURL = IdentifiedURL(url: lic) } label: { Text(verbatim: "MIT License").underline() }.buttonStyle(.plain)
            } else {
                Text(verbatim: "MIT License")
            }
            Text(verbatim: "Built with care by yamamotoxqx, assisted by Claude").font(.system(size: 11)).padding(.top, 4)
        }
        .font(.system(size: 12))
        .foregroundStyle(Theme.muted)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// 「Mado クライアント 1.0.0 (12)」と、つながっていれば「 · Mado サーバー 1.0.0 (12)」
    private var versionLine: String {
        var s = String(localized: "Mado クライアント \(DeviceInfo.versionLabel)")
        if model.connected, let v = model.serverVersion { s += " · " + String(localized: "Mado サーバー \(v)") }
        return s
    }

    /// サイト · GitHub (公開してから) · プライバシー · フィードバック (フォームを作ってから)
    private var aboutLinks: [(title: String, url: URL)] {
        var l: [(String, URL)] = []
        if let u = URL(string: Links.site) { l.append((String(localized: "サイト"), u)) }
        if Links.repoPublic, let u = URL(string: Links.github) { l.append(("GitHub", u)) }
        if let u = URL(string: Links.privacy) { l.append((String(localized: "プライバシー"), u)) }
        if let u = model.feedbackURL { l.append((String(localized: "フィードバック"), u)) }
        return l
    }

    /// 押すと画面を開く 1 行 (使い方・フィードバック)
    private func linkRow(icon: String, title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 14) {
                Image(systemName: icon).font(.system(size: 18, weight: .medium))
                Text(title).font(.system(size: 16, weight: .bold))
                Spacer()
                Image(systemName: "chevron.right").font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.muted)
            }
            .foregroundStyle(Theme.ink)
            .padding(.horizontal, 20).frame(height: 56)
            .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.r18, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    private func pcRow(_ pc: SavedPC) -> some View {
        InfoRow(icon: "laptopcomputer", title: pc.name.isEmpty ? "PC" : pc.name, detail: pcDetail(pc)) {
            Button { deleting = pc } label: {
                Text("削除").font(.system(size: 15, weight: .bold)).foregroundStyle(Theme.ink)
                    .padding(.horizontal, 18).padding(.vertical, 10)
                    .background(Theme.surface, in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(model.isRecording)
            .opacity(model.isRecording ? 0.35 : 1)
            .accessibilityHint(model.isRecording ? Text("録画中は変更できません") : Text(verbatim: ""))
        }
        .confirmationDialog("「\(pc.name)」を削除しますか？", isPresented: Binding(get: { deleting?.pcId == pc.pcId }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible) {
            Button(role: .destructive) { model.forgetPC(pc.pcId) } label: { Text("削除") }
        }
    }
    private func pcDetail(_ pc: SavedPC) -> String {
        if model.connected, model.connectedPC == pc.pcId { return String(localized: "接続中 · \(model.viaUSB ? "USB" : "Wi-Fi")") }
        return String(localized: "\(pc.lastUsed.formatted(.dateTime.month(.defaultDigits).day())) に接続")
    }

    private func heading(_ t: String) -> some View { Text(t).font(.system(size: 20, weight: .bold)) }
    private func label(_ t: String) -> some View { Text(t).font(.system(size: 15, weight: .bold)).padding(.top, 6) }

    /// 使うカメラの 1 行 (ラジオ)
    private func cameraRow(_ title: String, _ detail: String?, front: Bool) -> some View {
        let on = model.settings.isFront == front
        return Button { model.selectSide(front: front) } label: {
            HStack(spacing: 16) {
                ZStack {
                    Circle().strokeBorder(on ? Theme.accent : Theme.muted.opacity(0.7), lineWidth: 2).frame(width: 26, height: 26)
                    if on { Circle().fill(Theme.accent).frame(width: 12, height: 12) }
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(.system(size: 17, weight: .bold)).foregroundStyle(Theme.ink)
                    if let detail { Text(detail).font(.system(size: 14)).foregroundStyle(Theme.muted) }
                }
                Spacer()
            }
            .padding(.horizontal, 20).padding(.vertical, 14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.r18, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    /// プルダウン (形式)
    private func menu<M: View>(_ current: String, disabled: Bool = false, @ViewBuilder items: () -> M) -> some View {
        Menu { items() } label: {
            HStack {
                Text(current).font(.system(size: 16)).foregroundStyle(Theme.ink)
                Spacer()
                Image(systemName: "chevron.down").foregroundStyle(Theme.ink)
            }
            .padding(.horizontal, 20).frame(height: 52)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.r18, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Theme.r18, style: .continuous).strokeBorder(Theme.surface3, lineWidth: 2))
        }
        .disabled(disabled)
        .opacity(disabled ? 0.5 : 1)
    }
}

