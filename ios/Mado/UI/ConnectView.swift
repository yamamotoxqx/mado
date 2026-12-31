import SwiftUI

/// 接続待ち (MadoConnect)。許可済みで PC とつながっていないとき
struct ConnectView: View {
    @EnvironmentObject var model: AppModel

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
                            Button { model.showShare = true } label: {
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
        }
        .sheet(isPresented: Binding(get: { model.pairing != nil }, set: { if !$0, model.pairing != nil { model.cancelPairing() } })) {
            if let p = model.pairing { PairingSheet(prompt: p) }
        }
        .sheet(isPresented: $model.showShare) {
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

/// ペアリングの 6 桁 (SPEC 4.1)。接続待ちの画面で出す標準のシート
struct PairingSheet: View {
    @EnvironmentObject var model: AppModel
    let prompt: PairPrompt

    var body: some View {
        NavigationStack {
            VStack(spacing: 24) {
                Text(verbatim: prompt.pcName).font(.title3).foregroundStyle(.secondary).multilineTextAlignment(.center)
                Text(verbatim: "\(prompt.code.prefix(3)) \(prompt.code.suffix(3))")
                    .font(.system(size: 60, weight: .bold, design: .monospaced))
                    .lineLimit(1).minimumScaleFactor(0.5)
                    // VoiceOver では 1 桁ずつ読む
                    .accessibilityLabel(Text(verbatim: prompt.code.map { String($0) }.joined(separator: ", ")))
            }
            .padding(24)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .navigationTitle("PCに入力")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button { model.cancelPairing() } label: { Text("キャンセル") } }
            }
        }
        .presentationDetents([.height(300), .medium])
    }
}
