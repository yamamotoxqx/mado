import SwiftUI

/// 設定 (MadoSettings)。撮影画面の歯車から開くシート (SPEC 8.3)
/// 使うカメラ・録画 (解像度・fps・形式・手ぶれ補正)・レンズ切り替え・向き・ライブ映像の画質・この iPhone の名前・使い方
struct SettingsSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var showGuide = false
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
                heading("使うカメラ")
                ForEach(model.cameras) { c in cameraRow(c) }
                Text("この機種で使えるものだけ表示").font(.system(size: 14)).foregroundStyle(Theme.muted)

                // 録画 (PC と共有。録画中は変更不可)
                heading("録画").padding(.top, 12)
                if model.isRecording {
                    Text("録画中は変更できません").font(.system(size: 13)).foregroundStyle(Theme.muted)
                }
                label("解像度")
                Segmented(items: Resolution.allCases.map { ($0, $0.label) },
                          selection: Binding(get: { model.settings.resolution }, set: { v in model.update { $0.resolution = v } }),
                          disabled: model.isRecording,
                          disabledItems: model.isCritical ? [.k4] : [])
                label("フレームレート")
                Segmented(items: RecSettings.fpsChoices.map { ($0, "\($0)fps") },
                          selection: Binding(get: { model.settings.fps }, set: { v in model.update { $0.fps = v } }),
                          disabled: model.isRecording,
                          disabledItems: model.isCritical ? [60] : [])
                if model.isCritical {
                    Text("高温のため、4K・60fpsは使えません").font(.system(size: 13)).foregroundStyle(Theme.danger)
                }
                label("形式")
                menu(model.settings.codec.label, disabled: model.isRecording) {
                    ForEach(VideoCodec.allCases, id: \.self) { c in Button(c.label) { model.update { $0.codec = c } } }
                }
                label("手ぶれ補正")
                Segmented(items: [("off", "オフ"), ("standard", "標準"), ("cinematic", "シネマ")],
                          selection: Binding(get: { model.settings.stabilization }, set: { v in model.update { $0.stabilization = v } }),
                          disabled: model.isRecording)
                Text("オフにすると画角が広くなります").font(.system(size: 13)).foregroundStyle(Theme.muted)
                if model.actual.width > 0 {
                    Text("実際: \(model.actual.width)×\(model.actual.height) · \(Int(model.actual.fps.rounded()))fps")
                        .font(.system(size: 13)).foregroundStyle(Theme.muted)
                }
                Text("録画の設定はPCと共有します").font(.system(size: 13)).foregroundStyle(Theme.muted)

                // レンズ切り替え (録画中も変えられる)
                heading("レンズ切り替え").padding(.top, 12)
                Segmented(items: [("smooth", "なめらか"), ("instant", "すぐ")],
                          selection: Binding(get: { model.settings.lensSwitch }, set: { v in model.update { $0.lensSwitch = v } }))
                Text("背面のレンズ同士を、ズームでなめらかに切り替えます").font(.system(size: 13)).foregroundStyle(Theme.muted)

                // 向き
                heading("向き").padding(.top, 12)
                Segmented(items: [("landscape", "横向き"), ("portrait", "縦向き")],
                          selection: Binding(get: { model.settings.orientation }, set: { v in model.update { $0.orientation = v } }),
                          disabled: model.isRecording)
                Text("録画の向き。持ち方に合わせて上下は自動で直ります").font(.system(size: 13)).foregroundStyle(Theme.muted)

                // ライブ映像の画質 (録画中も変えられる)
                heading("ライブ映像の画質").padding(.top, 12)
                Segmented(items: PreviewQuality.iPhoneChoices.map { ($0, $0.label) },
                          selection: Binding(get: { model.settings.webcam }, set: { v in model.update { $0.webcam = v } }),
                          disabledItems: model.isRecording ? [.k4x30] : [])
                // PC の設定で 720p にしているときは、3 つとも選ばれていない表示にして今の画質を出す
                if model.connected && model.liveCappedByWifi {
                    Text("Wi-Fi のため \(model.liveQuality.label)").font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.ink)
                } else if !PreviewQuality.iPhoneChoices.contains(model.settings.webcam) {
                    Text("いまは \(model.settings.webcam.label)").font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.ink)
                }
                Text("PCの画面とOBSに出す映像の画質。USBなら1080p60が標準です。録画には影響せず、カメラの映像より大きくはなりません。録画中は4K30にできません")
                    .font(.system(size: 13)).foregroundStyle(Theme.muted)

                // この iPhone の名前
                heading("この iPhoneの名前").padding(.top, 12)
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
                Button { showGuide = true } label: {
                    HStack(spacing: 14) {
                        Image(systemName: "questionmark.circle").font(.system(size: 18, weight: .medium))
                        Text("使い方").font(.system(size: 16, weight: .bold))
                        Spacer()
                        Image(systemName: "chevron.right").font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.muted)
                    }
                    .foregroundStyle(Theme.ink)
                    .padding(.horizontal, 20).frame(height: 56)
                    .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.r18, style: .continuous))
                }
                .buttonStyle(.plain)
                .padding(.top, 12)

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

