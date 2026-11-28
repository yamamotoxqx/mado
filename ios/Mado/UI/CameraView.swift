import SwiftUI

/// 撮影画面 (MadoCameraIdle / MadoCamera / MadoCameraLost)
struct CameraView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        ZStack {
            CameraPreview(session: model.camera.session).ignoresSafeArea()

            VStack(spacing: 12) {
                badges
                if !model.connected {
                    noticeCard(title: "接続が切れました",
                               body: model.isRecording ? "録画は続行中。つながったら残りを送ります。" : "つながったら残りを送ります。")
                }
                if let n = model.notice {
                    noticeCard(title: n, body: nil, onClose: { model.notice = nil })
                }
                if let e = model.lastError {
                    noticeCard(title: e, body: nil, onClose: { model.lastError = nil })
                }
                Spacer()
                controls
            }
            .padding(.horizontal, 12)
            .padding(.top, 8)
            .padding(.bottom, 8)
        }
        .sheet(isPresented: $model.showSettings) { SettingsSheet().environmentObject(model) }
    }

    // 上のバッジ: 録画状態・接続方法・解像度 fps
    private var badges: some View {
        HStack(spacing: 6) {
            if model.isRecording {
                Badge(text: "録画中 \(model.recElapsed)", icon: "record.circle", fg: Theme.danger, bg: Theme.dangerSoft)
            } else {
                Badge(text: "待機中")
            }
            if model.connected {
                Badge(text: "Wi-Fi", icon: "checkmark", fg: Theme.ok, bg: Theme.okSoft)
            } else {
                Badge(text: "再接続中", icon: "arrow.triangle.2.circlepath", fg: Theme.info, bg: Theme.infoSoft)
            }
            Badge(text: model.formatBadge)
        }
        .padding(5)
        .background(Theme.surface, in: Capsule())
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func noticeCard(title: String, body: String?, onClose: (() -> Void)? = nil) -> some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 8) {
                Text(title).font(.system(size: 17, weight: .bold)).foregroundStyle(Theme.ink)
                if let body { Text(body).font(.system(size: 14)).foregroundStyle(Theme.muted) }
            }
            Spacer()
            if let onClose {
                Button(action: onClose) { Image(systemName: "xmark").foregroundStyle(Theme.muted) }.buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 20).padding(.vertical, 18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.r28, style: .continuous))
    }

    // 下のカード: カメラ切替・ライト・黒画面・録画・設定
    private var controls: some View {
        VStack(spacing: 14) {
            let lenses = model.cameras.filter(\.isSingleLens)
            if lenses.count > 1 {
                Segmented(items: lenses.map { ($0.id, $0.label) },
                          selection: Binding(get: { model.settings.deviceId }, set: { model.selectCamera($0) }))
            }
            HStack(spacing: 10) {
                RoundIconButton(icon: model.settings.torch ? "bolt.fill" : "bolt", label: "ライト",
                                enabled: model.currentCameraHasTorch, on: model.settings.torch) { model.toggleTorch() }
                RoundIconButton(icon: "moon", label: "黒画面") { model.dim() }
                recordButton
                RoundIconButton(icon: "gearshape", label: "設定") { model.showSettings = true }
            }
            HStack {
                Text(footerLeft).monospacedDigit()
                Spacer()
                Text(model.previewActive ? "PC表示 \(model.settings.webcam.label)" : "PC表示なし")
            }
            .font(.system(size: 13))
            .foregroundStyle(Theme.muted)
            .padding(.horizontal, 4)
        }
        .padding(16)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.r28, style: .continuous))
    }

    private var recordButton: some View {
        Button { model.toggleRecording() } label: {
            HStack(spacing: 10) {
                Image(systemName: model.isRecording ? "square" : "circle").font(.system(size: 16, weight: .bold))
                Text(model.isRecording ? "録画停止" : "録画開始").font(.system(size: 17, weight: .bold))
            }
            .foregroundStyle(model.isRecording ? Theme.danger : Theme.onAccent)
            .frame(maxWidth: .infinity, minHeight: 52)
            .background(model.isRecording ? Theme.dangerSoft : Theme.accent, in: Capsule())
        }
        .buttonStyle(.plain)
    }

    private var footerLeft: String {
        if model.isRecording || model.pendingBytes > 0 { return "未送信 \(Fmt.megabytes(model.pendingBytes))" }
        return "PCに保存します"
    }
}

/// 設定 (フェーズ 1 は解像度・fps・形式だけ)
struct SettingsSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    Text("設定").font(.system(size: 20, weight: .bold))
                    Spacer()
                    Button { dismiss() } label: {
                        Image(systemName: "xmark").font(.system(size: 18, weight: .medium)).foregroundStyle(Theme.muted)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("閉じる")
                }
                .padding(.bottom, 10)

                Text("録画").font(.system(size: 20, weight: .bold))
                if model.isRecording {
                    Text("録画中は変更できません").font(.system(size: 13)).foregroundStyle(Theme.muted)
                }
                label("解像度")
                Segmented(items: Resolution.allCases.map { ($0, $0.label) },
                          selection: Binding(get: { model.settings.resolution }, set: { v in model.update { $0.resolution = v } }),
                          disabled: model.isRecording)
                label("フレームレート")
                Segmented(items: RecSettings.fpsChoices.map { ($0, "\($0)fps") },
                          selection: Binding(get: { model.settings.fps }, set: { v in model.update { $0.fps = v } }),
                          disabled: model.isRecording)
                label("形式")
                Menu {
                    ForEach(VideoCodec.allCases, id: \.self) { c in
                        Button(c.label) { model.update { $0.codec = c } }
                    }
                } label: {
                    HStack {
                        Text(model.settings.codec.label).font(.system(size: 16)).foregroundStyle(Theme.ink)
                        Spacer()
                        Image(systemName: "chevron.down").foregroundStyle(Theme.ink)
                    }
                    .padding(.horizontal, 20).frame(height: 52)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.r18, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Theme.r18, style: .continuous).strokeBorder(Theme.surface3, lineWidth: 2))
                }
                .disabled(model.isRecording)
                .opacity(model.isRecording ? 0.5 : 1)

                if model.actual.width > 0 {
                    Text("実際: \(model.actual.width)×\(model.actual.height) · \(Int(model.actual.fps.rounded()))fps")
                        .font(.system(size: 13)).foregroundStyle(Theme.muted).padding(.top, 6)
                }
                Text("録画の設定はPCと共有します").font(.system(size: 13)).foregroundStyle(Theme.muted)
            }
            .foregroundStyle(Theme.ink)
            .padding(24)
        }
        .background(Theme.surface)
        .presentationDetents([.medium, .large])
        .presentationCornerRadius(Theme.r28)
    }

    private func label(_ t: String) -> some View {
        Text(t).font(.system(size: 15, weight: .bold)).padding(.top, 6)
    }
}
