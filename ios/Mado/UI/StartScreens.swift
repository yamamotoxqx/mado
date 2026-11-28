import SwiftUI

/// 起動画面 (MadoLaunch)。Info.plist の UILaunchScreen と同じ見た目で、すぐ次へ進む
struct LaunchView: View {
    @EnvironmentObject var model: AppModel
    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            VStack(spacing: 18) {
                LogoMark(size: 96)
                Text("Mado").font(.system(size: 30, weight: .bold, design: .rounded)).foregroundStyle(Theme.ink)
            }
        }
        .task {
            try? await Task.sleep(nanoseconds: 400_000_000)
            model.finishLaunch()
        }
    }
}

/// はじめての許可 (MadoPermission)
struct PermissionView: View {
    @EnvironmentObject var model: AppModel
    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            VStack(spacing: 0) {
                Header(subtitle: "iPhoneをPCのカメラに")
                    .padding(.top, 40)
                    .padding(.bottom, 32)
                Card {
                    Text("アクセスの許可").font(.system(size: 19, weight: .bold)).foregroundStyle(Theme.ink).padding(.bottom, 2)
                    InfoRow(icon: "camera", title: "カメラ", detail: "映像を送る")
                    InfoRow(icon: "mic", title: "マイク", detail: "音声を録る（あとでオフ可）")
                    InfoRow(icon: "wifi", title: "ローカルネットワーク", detail: "Wi-Fi接続用。USBのみなら不要")
                    Text("iOSの確認が順に出ます").font(.system(size: 13)).foregroundStyle(Theme.muted).padding(.top, 4)
                }
                Spacer()
                PrimaryButton(title: "許可する") { model.requestPermissions() }
                Text("録画はPCに保存。iPhoneには残りません")
                    .font(.system(size: 12)).foregroundStyle(Theme.muted)
                    .padding(.top, 16).padding(.bottom, 12)
            }
            .padding(.horizontal, 16)
        }
    }
}

/// カメラが使えない (MadoDenied)
struct DeniedView: View {
    @EnvironmentObject var model: AppModel
    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            VStack(spacing: 0) {
                Header().padding(.top, 40).padding(.bottom, 24)
                Card {
                    Image(systemName: "video.slash")
                        .font(.system(size: 22, weight: .semibold))
                        .foregroundStyle(Theme.danger)
                        .frame(width: 56, height: 56)
                        .background(Theme.dangerSoft, in: Circle())
                        .padding(.bottom, 6)
                    Text("カメラが使えません").font(.system(size: 19, weight: .bold)).foregroundStyle(Theme.ink)
                    Text("設定でカメラをオンにしてください。").font(.system(size: 15)).foregroundStyle(Theme.muted).padding(.bottom, 4)
                    step(1, "設定を開く")
                    step(2, "カメラをオン")
                    step(3, "Madoに戻る")
                }
                Spacer()
                PrimaryButton(title: "設定を開く", icon: "arrow.up.forward.square") { model.openSettings() }
                    .padding(.bottom, 20)
            }
            .padding(.horizontal, 16)
        }
    }

    private func step(_ n: Int, _ text: String) -> some View {
        HStack(spacing: 14) {
            Text("\(n)").font(.system(size: 14, weight: .bold)).foregroundStyle(Theme.ink)
                .frame(width: 28, height: 28).background(Theme.surface, in: Circle())
            Text(text).font(.system(size: 16, weight: .bold)).foregroundStyle(Theme.ink)
            Spacer()
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.r18, style: .continuous))
    }
}

/// 黒画面 (MadoDim)。録画・送信は続ける。タップで戻る
struct DimView: View {
    @EnvironmentObject var model: AppModel
    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            VStack(spacing: 14) {
                Text(model.isRecording ? "録画中 \(model.recElapsed)" : "待機中")
                    .font(.system(size: 17, weight: .bold)).monospacedDigit()
                if model.isRecording || model.pendingBytes > 0 {
                    Text("未送信 \(Fmt.megabytes(model.pendingBytes))").font(.system(size: 14)).monospacedDigit()
                }
            }
            .foregroundStyle(Color(white: 0.5))
            VStack {
                Spacer()
                Text("タップで戻る").font(.system(size: 14)).foregroundStyle(Color(white: 0.45)).padding(.bottom, 40)
            }
        }
        .contentShape(Rectangle())
        .onTapGesture { model.undim() }
    }
}
