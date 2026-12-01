import SwiftUI

/// 設定 (MadoSettings)。撮影画面の歯車から開くシート (SPEC 8.3)
/// 使うカメラ・録画 (解像度・fps・形式・手ぶれ補正)・レンズ切り替え・向き・ライブ映像の画質・この iPhone の名前・使い方
struct SettingsSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var showGuide = false
    @State private var safariURL: IdentifiedURL?
    @FocusState private var nameFocused: Bool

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

                // 使うカメラ (自動切替も含めた全部。録画中も切り替えられる)
                heading(String(localized: "使うカメラ"))
                ForEach(model.cameras) { c in cameraRow(c) }
                Text("この機種で使えるものだけ表示").font(.system(size: 14)).foregroundStyle(Theme.muted)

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
                if model.actual.width > 0 {
                    Text("実際: \(model.actual.width)×\(model.actual.height) · \(Int(model.actual.fps.rounded()))fps")
                        .font(.system(size: 13)).foregroundStyle(Theme.muted)
                }
                Text("録画の設定はPCと共有します").font(.system(size: 13)).foregroundStyle(Theme.muted)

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
                Text("PCの画面とOBSに出す映像の画質。USBなら1080p60が標準です。録画には影響せず、カメラの映像より大きくはなりません。録画中は4K30にできません")
                    .font(.system(size: 13)).foregroundStyle(Theme.muted)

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
                // 言語 (iOS の設定の Mado のページで変える。アプリの中には選択を作らない。SPEC 9.1)
                linkRow(icon: "globe", title: String(localized: "言語"), trailing: currentLanguageName, external: true) { model.openSettings() }
                // フィードバック (フォームが未設定のあいだは出さない。アプリの中の Safari で開く。SPEC 9.3)
                if let url = model.feedbackURL {
                    linkRow(icon: "bubble.left", title: String(localized: "フィードバックを送る")) { safariURL = IdentifiedURL(url: url) }
                }

                Text("Mado \(DeviceInfo.appVersion)").font(.system(size: 12)).foregroundStyle(Theme.muted).padding(.top, 4)
            }
            .foregroundStyle(Theme.ink)
            .padding(24)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.surface)
        .presentationDetents([.medium, .large])
        .presentationCornerRadius(Theme.r28)
        .sheet(isPresented: $showGuide) { GuideView().environmentObject(model) }
        .sheet(item: $safariURL) { SafariView(url: $0.url).ignoresSafeArea() }
    }

    /// 今アプリが使っている言語の名前 (日本語 / English)
    private var currentLanguageName: String {
        let code = Bundle.main.preferredLocalizations.first ?? "ja"
        return Locale(identifier: code).localizedString(forLanguageCode: code)?.capitalized(with: Locale(identifier: code)) ?? code
    }

    /// 押すと画面を開く 1 行 (使い方・言語など)
    private func linkRow(icon: String, title: String, trailing: String? = nil, external: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 14) {
                Image(systemName: icon).font(.system(size: 18, weight: .medium))
                Text(title).font(.system(size: 16, weight: .bold))
                Spacer()
                if let trailing { Text(trailing).font(.system(size: 15)).foregroundStyle(Theme.muted) }
                Image(systemName: external ? "arrow.up.forward" : "chevron.right").font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.muted)
            }
            .foregroundStyle(Theme.ink)
            .padding(.horizontal, 20).frame(height: 56)
            .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.r18, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    private func heading(_ t: String) -> some View { Text(t).font(.system(size: 20, weight: .bold)) }
    private func label(_ t: String) -> some View { Text(t).font(.system(size: 15, weight: .bold)).padding(.top, 6) }

    /// 使うカメラの 1 行 (ラジオ)
    private func cameraRow(_ c: CameraOption) -> some View {
        let on = model.settings.deviceId == c.id
        return Button { model.selectCamera(c.id) } label: {
            HStack(spacing: 16) {
                ZStack {
                    Circle().strokeBorder(on ? Theme.accent : Theme.muted.opacity(0.7), lineWidth: 2).frame(width: 26, height: 26)
                    if on { Circle().fill(Theme.accent).frame(width: 12, height: 12) }
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(c.label).font(.system(size: 17, weight: .bold)).foregroundStyle(Theme.ink)
                    Text(c.detail).font(.system(size: 14)).foregroundStyle(Theme.muted)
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

