import SwiftUI

/// 設定 (MadoSettings)。撮影画面と接続待ちの歯車から開くシート。PC とつながっていなくても変えられる (SPEC 8.3)
/// 標準の Form と Picker。行にはガラスを付けない (SPEC 7.1)
struct SettingsSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @AppStorage(GuideLines.key) private var guide = GuideLines.off
    @AppStorage(GuideLines.levelKey) private var showLevel = false
    @State private var showGuide = false
    @State private var safariURL: IdentifiedURL?
    @FocusState private var nameFocused: Bool
    @State private var deleting: SavedPC?

    var body: some View {
        NavigationStack {
            Form {
                // 録画中も切り替えられる
                Section("使うカメラ") {
                    cameraRow(String(localized: "背面"), nil, front: false)
                    if model.hasBothSides { cameraRow(String(localized: "前面"), String(localized: "自撮り"), front: true) }
                }
                recording
                live
                display

                // 保存した PC (SPEC 4.1)。録画中は消せない (録画の送り先がなくなるため)
                Section("保存したPC") {
                    if model.savedPCs.isEmpty { Text("まだありません").foregroundStyle(.secondary) }
                    ForEach(model.savedPCs, id: \.pcId) { pc in pcRow(pc) }
                }
                Section("この iPhone") {
                    // 向きは iPhone ごと (SPEC 14.5)
                    if model.group.count > 1 { orientation.pickerStyle(.menu).disabled(model.isRecording) }
                    LabeledContent("名前") {
                        TextField(text: $model.deviceName, prompt: Text(verbatim: DeviceInfo.modelName)) { Text("名前") }
                            .multilineTextAlignment(.trailing)
                            .focused($nameFocused)
                            .submitLabel(.done)
                            .onSubmit { nameFocused = false }
                    }
                }
                Section {
                    linkRow(icon: "questionmark.circle", title: String(localized: "使い方")) { showGuide = true }
                    // フィードバック (フォームが未設定のあいだは出さない。アプリの中の Safari で開く。SPEC 9.3)
                    if let url = model.feedbackURL {
                        linkRow(icon: "bubble.left", title: String(localized: "フィードバックを送る")) { safariURL = IdentifiedURL(url: url) }
                    }
                } footer: {
                    aboutFooter.padding(.top, 24)
                }
            }
            .formStyle(.grouped)
            .tint(.primary)
            .scrollDismissesKeyboard(.interactively)
            .defaultScrollAnchor(Self.debugBottom ? .bottom : .top)
            .navigationTitle("設定")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    if #available(iOS 26, *) { Button(role: .close) { dismiss() } }
                    else { Button { dismiss() } label: { Image(systemName: "xmark") }.accessibilityLabel("閉じる") }
                }
            }
        }
        .presentationDetents(Self.debugBottom ? [.large] : [.medium, .large])
        .sheet(isPresented: $showGuide) { GuideView().environmentObject(model) }
        .sheet(item: $safariURL) { SafariView(url: $0.url).ignoresSafeArea() }
    }

    private var orientation: some View {
        Picker("向き", selection: Binding(get: { model.settings.orientation }, set: { v in model.update { $0.orientation = v } })) {
            Text("横向き").tag("landscape"); Text("縦向き").tag("portrait")
        }
    }
    /// 全台共通の項目の見出し。2 台以上なら右に「3台共通」
    private func sharedHeader(_ title: Text) -> some View {
        HStack {
            title
            Spacer()
            if model.group.count > 1 { Text("\(model.group.count)台共通") }
        }
    }

    /// 録画 (PC と共有。録画中は変更不可)
    private var recording: some View {
        Section {
            Group {
                Picker("解像度", selection: Binding(get: { model.settings.resolution }, set: { v in model.update { $0.resolution = v } })) {
                    ForEach(Resolution.allCases, id: \.self) { r in
                        choice(r.label, off: model.isCritical && r == .k4 && model.settings.resolution != .k4).tag(r)
                    }
                }
                Picker("フレームレート", selection: Binding(get: { model.settings.fps }, set: { v in model.update { $0.fps = v } })) {
                    ForEach(RecSettings.fpsChoices, id: \.self) { f in
                        choice("\(f)fps", off: model.isCritical && f == 60 && model.settings.fps != 60).tag(f)
                    }
                }
                Picker("形式", selection: Binding(get: { model.settings.codec }, set: { v in model.update { $0.codec = v } })) {
                    ForEach(VideoCodec.allCases, id: \.self) { Text($0.label).tag($0) }
                }
                Picker(selection: Binding(get: { model.settings.stabilization }, set: { v in model.update { $0.stabilization = v } })) {
                    Text("オフ").tag("off"); Text("標準").tag("standard"); Text("シネマ").tag("cinematic")
                } label: {
                    Text("手ぶれ補正")
                    Text("オフで画角が広く")
                }
                if model.group.count < 2 { orientation }
            }
            .pickerStyle(.menu)
            .disabled(model.isRecording)
        } header: {
            sharedHeader(Text("録画"))
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                if model.isRecording { Text("録画中は変更できません") }
                if model.isCritical { Text("高温のため、4K・60fpsは使えません").foregroundStyle(Theme.danger) }
                // 録画していないあいだライブ映像のためにカメラを上げている (4K30・1080p60 など) ときは出さない (録画は設定どおりの画質になるため。SPEC 3.4)
                if model.actual.width > 0, !model.liveDrivesCamera {
                    Text("実際: \(model.actual.width)×\(model.actual.height) · \(Int(model.actual.fps.rounded()))fps")
                }
            }
        }
    }

    /// ライブ映像 (録画中も変えられる)
    private var live: some View {
        Section {
            Picker(selection: Binding(get: { model.settings.webcam }, set: { v in model.update { $0.webcam = v } })) {
                ForEach(PreviewQuality.iPhoneChoices, id: \.self) { q in choice(q.label, off: model.liveDisabled.contains(q)).tag(q) }
                // PC の設定で 720p にしているとき
                if !PreviewQuality.iPhoneChoices.contains(model.settings.webcam) { Text(model.settings.webcam.label).tag(model.settings.webcam) }
            } label: {
                Text("画質")
                Text("PCの画面とOBSの映像。録画には影響しません")
            }
            Picker("レンズ切り替え", selection: Binding(get: { model.settings.lensSwitch }, set: { v in model.update { $0.lensSwitch = v } })) {
                Text("なめらか").tag("smooth"); Text("すぐ").tag("instant")
            }
        } header: {
            sharedHeader(Text("ライブ映像"))
        } footer: {
            // 自動で下げているときは、いつ元に戻るか (選択は選んでいた画質のまま)
            if let note = model.liveNote { Text(note).foregroundStyle(.primary) }
            else if !PreviewQuality.iPhoneChoices.contains(model.settings.webcam) { Text("いまは \(model.settings.webcam.label)") }
        }
        .pickerStyle(.menu)
    }

    /// 画面 (この iPhone の撮影画面だけ。録画とライブ映像には入らない。録画中も変えられる)
    private var display: some View {
        Section("画面") {
            Picker("ガイド線", selection: $guide) {
                ForEach(GuideLines.allCases, id: \.self) { Text(verbatim: $0.label).tag($0) }
            }
            .pickerStyle(.menu)
            // ダークの .primary は白で、つまみと見分けが付かない
            Toggle(isOn: $showLevel) { Text("水平") }.tint(colorScheme == .dark ? Color(.systemGray) : Theme.ink)
        }
    }

    /// 今は選べない項目は、薄くして押せなくする (押せても AppModel.update が断る)
    private func choice(_ label: String, off: Bool) -> some View {
        Text(verbatim: label).disabled(off).selectionDisabled(off)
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
            HStack {
                Label(title, systemImage: icon)
                Spacer()
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .contentShape(Rectangle())
        }
        .foregroundStyle(.primary)
    }

    private func pcRow(_ pc: SavedPC) -> some View {
        LabeledContent {
            Button { deleting = pc } label: { Text("削除") }
                .buttonStyle(.bordered)
                .disabled(model.isRecording)
                .accessibilityHint(model.isRecording ? Text("録画中は変更できません") : Text(verbatim: ""))
        } label: {
            Text(verbatim: pc.name.isEmpty ? "PC" : pc.name)
            Text(pcDetail(pc))
        }
        .confirmationDialog("「\(pc.name)」を削除しますか？", isPresented: Binding(get: { deleting?.pcId == pc.pcId }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible) {
            Button(role: .destructive) { model.forgetPC(pc.pcId) } label: { Text("削除") }
        }
    }
    private func pcDetail(_ pc: SavedPC) -> String {
        if model.connected, model.connectedPC == pc.pcId { return String(localized: "接続中 · \(model.viaUSB ? "USB" : "Wi-Fi")") }
        return String(localized: "\(pc.lastUsed.formatted(.dateTime.month(.defaultDigits).day())) に接続")
    }

    /// 使うカメラの 1 行 (選んでいる方にチェック)
    private func cameraRow(_ title: String, _ detail: String?, front: Bool) -> some View {
        let on = model.settings.isFront == front
        return Button { model.selectSide(front: front) } label: {
            HStack {
                Text(title)
                Spacer()
                if let detail { Text(detail).foregroundStyle(.secondary) }
                Image(systemName: "checkmark").fontWeight(.semibold).opacity(on ? 1 : 0)
            }
            .contentShape(Rectangle())
        }
        .foregroundStyle(.primary)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}
