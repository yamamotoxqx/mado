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
                Badge(text: String(localized: "録画中 \(model.recElapsed)"), icon: "record.circle", fg: Theme.danger, bg: Theme.dangerSoft)
            } else {
                Badge(text: String(localized: "待機中"))
            }
            if model.connected {
                Badge(text: model.viaUSB ? "USB" : "Wi-Fi", icon: "checkmark", fg: Theme.ok, bg: Theme.okSoft)
            } else {
                Badge(text: String(localized: "再接続中"), icon: "arrow.triangle.2.circlepath", fg: Theme.info, bg: Theme.infoSoft)
            }
            Badge(text: model.formatBadge)
        }
        .padding(5)
        .background(Theme.surface, in: Capsule())
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // 発熱 (MadoCameraHot): 「高温です」+「1080p・30fpsに下げる」「続ける」
    private var thermalCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Image(systemName: "thermometer.medium").font(.system(size: 20, weight: .semibold))
                Text("高温です").font(.system(size: 19, weight: .bold))
            }
            .foregroundStyle(Theme.ink)
            Text("画質を下げると止まりにくくなります。").font(.system(size: 15)).foregroundStyle(Theme.muted)
            HStack(spacing: 8) {
                if model.canLowerQuality {
                    Button { model.lowerQuality() } label: {
                        Text("1080p・30fpsに下げる").font(.system(size: 16, weight: .bold))
                            .foregroundStyle(Theme.onAccent)
                            .padding(.horizontal, 20).frame(height: 44)
                            .background(Theme.accent, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
                Button { model.thermalCardDismissed = true } label: {
                    Text("続ける").font(.system(size: 16, weight: .bold)).foregroundStyle(Theme.muted)
                        .padding(.horizontal, 16).frame(height: 44)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 20).padding(.vertical, 18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.r28, style: .continuous))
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
                RoundIconButton(icon: model.settings.torch ? "bolt.fill" : "bolt", label: String(localized: "ライト"),
                                enabled: model.currentCameraHasTorch, on: model.settings.torch) { model.toggleTorch() }
                RoundIconButton(icon: "moon", label: String(localized: "黒画面")) { model.dim() }
                recordButton
                RoundIconButton(icon: "gearshape", label: String(localized: "設定")) { model.showSettings = true }
            }
            HStack {
                Text(footerLeft).monospacedDigit()
                Spacer()
                Text(!model.previewActive ? String(localized: "ライブ映像なし") : model.liveNote ?? String(localized: "ライブ映像 \(model.liveQuality.label)"))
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
                Text(model.isRecording ? String(localized: "録画停止") : String(localized: "録画開始")).font(.system(size: 17, weight: .bold))
            }
            .foregroundStyle(model.isRecording ? Theme.danger : Theme.onAccent)
            .frame(maxWidth: .infinity, minHeight: 52)
            .background(model.isRecording ? Theme.dangerSoft : Theme.accent, in: Capsule())
        }
        .buttonStyle(.plain)
    }

    private var footerLeft: String {
        if model.isRecording || model.pendingBytes > 0 { return String(localized: "未送信 \(Fmt.megabytes(model.pendingBytes))") }
        return String(localized: "PCに保存します")
    }
}
