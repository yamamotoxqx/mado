import SwiftUI

/// 接続待ち (MadoConnect)。許可済みで PC とつながっていないとき
struct ConnectView: View {
    @EnvironmentObject var model: AppModel
    @State private var sharing = false

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            ScrollView {
                VStack(spacing: 20) {
                    HStack(alignment: .top) {
                        Header()
                        Button { model.showSettings = true } label: {
                            Image(systemName: "gearshape").font(.system(size: 20, weight: .medium)).foregroundStyle(Theme.ink)
                                .frame(width: 44, height: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("設定")
                    }
                        .padding(.top, 40)
                        .padding(.bottom, 4)

                    Card {
                        CameraPreview(session: model.camera.session)
                            .aspectRatio(16 / 9, contentMode: .fit)
                            .clipShape(RoundedRectangle(cornerRadius: Theme.r18, style: .continuous))
                        HStack {
                            Text(currentLabel).font(.system(size: 15)).foregroundStyle(Theme.muted)
                            Spacer()
                            Button { model.flipCamera() } label: {
                                HStack(spacing: 6) {
                                    Image(systemName: "arrow.triangle.2.circlepath.camera").font(.system(size: 15, weight: .semibold))
                                    Text("切り替え").font(.system(size: 15, weight: .bold))
                                }
                                .foregroundStyle(Theme.ink)
                                .padding(.horizontal, 16).padding(.vertical, 9)
                                .background(Theme.surface2, in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                    }

                    Card {
                        Text("つなぎ方").font(.system(size: 19, weight: .bold)).foregroundStyle(Theme.ink).padding(.bottom, 2)
                        // USB はいつでも使える (PC が usbmuxd 経由でつなぐ)。待機中も通常の濃さで出す
                        InfoRow(icon: "cable.connector", title: "USB", detail: String(localized: "挿すだけで開始"))
                        InfoRow(icon: "wifi", title: "Wi-Fi", detail: wifiDetail) {
                            Button { sharing = true } label: {
                                HStack(spacing: 6) {
                                    Image(systemName: "square.and.arrow.up").font(.system(size: 15, weight: .semibold))
                                    Text("共有").font(.system(size: 15, weight: .bold))
                                }
                                .foregroundStyle(Theme.ink)
                                .padding(.vertical, 8)
                            }
                            .buttonStyle(.plain)
                            .disabled(model.shareText == nil)
                            .opacity(model.shareText == nil ? 0.35 : 1)
                        }
                        if let e = model.listenerError {
                            Text(e).font(.system(size: 13)).foregroundStyle(Theme.danger)
                        }
                        if model.oldPC {
                            Text("PCのMadoを更新してください").font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.danger)
                        }
                        Badge(text: String(localized: "接続待ち"), icon: "info.circle", fg: Theme.info, bg: Theme.infoSoft)
                    }

                    HStack {
                        Text("録画はPCに保存。iPhoneには残りません").font(.system(size: 12)).foregroundStyle(Theme.muted)
                        Spacer()
                        Button { model.showGuide = true } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "questionmark.circle").font(.system(size: 16))
                                Text("使い方").font(.system(size: 14, weight: .bold)).underline()
                            }
                            .foregroundStyle(Theme.ink)
                            .padding(.vertical, 8)
                        }
                        .buttonStyle(.plain)
                    }
                    .padding(.horizontal, 8)
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 24)
            }
            .accessibilityHidden(model.pairing != nil)
            if let p = model.pairing { PairingPanel(prompt: p) }
        }
        .onChange(of: model.pairing) { _, p in if p != nil { sharing = false } }
        .sheet(isPresented: $sharing) {
            if let t = model.shareText { ShareSheet(items: [t]).presentationDetents([.medium, .large]) }
        }
    }

    private var currentLabel: String {
        model.settings.isFront ? String(localized: "前面") : String(localized: "背面")
    }

    private var wifiDetail: String {
        if let ip = model.wifiAddress { return String(localized: "PCで \(ip) を入力") }
        return String(localized: "Wi-Fiにつないでください")
    }
}

/// ペアリングの 6 桁 (SPEC 4.1)。接続待ちの画面の下から出す
struct PairingPanel: View {
    @EnvironmentObject var model: AppModel
    let prompt: PairPrompt

    var body: some View {
        ZStack(alignment: .bottom) {
            Color.black.opacity(0.45).ignoresSafeArea().transition(.opacity)
            VStack(alignment: .leading, spacing: 4) {
                Text("PCに入力").font(.system(size: 26, weight: .bold, design: .rounded)).foregroundStyle(Theme.ink)
                Text(verbatim: prompt.pcName).font(.system(size: 16)).foregroundStyle(Theme.muted)
                HStack(spacing: 6) {
                    ForEach(Array(prompt.code.enumerated()), id: \.offset) { i, c in
                        Text(verbatim: String(c)).font(.system(size: 34, weight: .bold)).monospacedDigit().foregroundStyle(Theme.ink)
                            .frame(maxWidth: 48).frame(height: 64)
                            .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.r14, style: .continuous))
                            .padding(.leading, i == 3 ? 12 : 0)
                    }
                }
                .minimumScaleFactor(0.6)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 18)
                // VoiceOver では 1 桁ずつ読む
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(verbatim: prompt.code.map { String($0) }.joined(separator: ", ")))
                Button { model.cancelPairing() } label: {
                    Text("キャンセル").font(.system(size: 17, weight: .bold)).foregroundStyle(Theme.ink)
                        .frame(maxWidth: .infinity, minHeight: 54)
                        .background(Theme.surface2, in: Capsule())
                }
                .buttonStyle(.plain)
            }
            .padding(24)
            .background(Theme.surface, in: UnevenRoundedRectangle(topLeadingRadius: Theme.r28, topTrailingRadius: Theme.r28, style: .continuous))
            .background(alignment: .bottom) { Theme.surface.frame(height: 60).offset(y: 60) }
            .accessibilityAddTraits(.isModal)
            .transition(.move(edge: .bottom))
        }
    }
}
