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
                Header(subtitle: String(localized: "iPhoneをPCのカメラに"))
                    .padding(.top, 40)
                    .padding(.bottom, 32)
                Card {
                    Text("アクセスの許可").font(.system(size: 19, weight: .bold)).foregroundStyle(Theme.ink).padding(.bottom, 2)
                    InfoRow(icon: "camera", title: String(localized: "カメラ"), detail: String(localized: "映像を送る"))
                    InfoRow(icon: "mic", title: String(localized: "マイク"), detail: String(localized: "音声を録る（あとでオフ可）"))
                    InfoRow(icon: "wifi", title: String(localized: "ローカルネットワーク"), detail: String(localized: "Wi-Fi接続用。USBのみなら不要"))
                    Text("iOSの確認が順に出ます").font(.system(size: 13)).foregroundStyle(Theme.muted).padding(.top, 4)
                }
                Spacer()
                PrimaryButton(title: String(localized: "許可する")) { model.requestPermissions() }
                    .padding(.bottom, 20)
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
                    step(1, String(localized: "設定を開く"))
                    step(2, String(localized: "カメラをオン"))
                    step(3, String(localized: "Madoに戻る"))
                }
                Spacer()
                PrimaryButton(title: String(localized: "設定を開く"), icon: "arrow.up.forward.square") { model.openSettings() }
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
                HStack(spacing: 8) {
                    // 録画中だけ、暗い赤の点を前に付ける (黒画面ではフチを出さないので、その代わり)
                    if model.isRecording { Circle().fill(Theme.recDim).frame(width: 7, height: 7) }
                    Text(model.isRecording ? String(localized: "録画中 \(model.recElapsed)") : String(localized: "待機中"))
                        .font(.system(size: 17, weight: .bold)).monospacedDigit()
                }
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

/// どの iPhone か見分けるための、大きな名前 (SPEC 14.6)。触れても下に届く
struct NameView: View {
    let name: String
    var body: some View {
        ZStack {
            Color.black.opacity(0.7).ignoresSafeArea()
            Text(verbatim: name).font(.system(size: 72, weight: .bold)).foregroundStyle(.white)
                .multilineTextAlignment(.center).lineLimit(3).minimumScaleFactor(0.3).padding(24)
        }
        .allowsHitTesting(false)
    }
}

/// 録画中の画面のフチ: 外周に 3pt の赤い線だけ (にじみ・点滅なし)。触れても下に届く
struct RecBorder: View {
    var body: some View {
        RoundedRectangle(cornerRadius: Self.displayCornerRadius, style: .continuous)
            .strokeBorder(Theme.rec, lineWidth: 3)
            .ignoresSafeArea()
            .allowsHitTesting(false)
    }

    /// 画面の角の半径 (pt)。非公開 API (_displayCornerRadius) は使わず、画面の縦のピクセル数で決める。
    /// ホームボタンのある機種 (下の safe area が 0) は角が四角なので 0
    static let displayCornerRadius: CGFloat = {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        let bottom = scene?.windows.first?.safeAreaInsets.bottom ?? 0
        if bottom == 0 { return 0 }
        switch Int(max(UIScreen.main.nativeBounds.width, UIScreen.main.nativeBounds.height)) {
        case 1792: return 41.5          // iPhone XR / 11
        case 2436, 2688: return 39      // X / XS / XS Max / 11 Pro / 11 Pro Max
        case 2340: return 44            // 12 mini / 13 mini
        case 2532: return 47.33         // 12 / 12 Pro / 13 / 13 Pro / 14
        case 2778: return 53.33         // 12 Pro Max / 13 Pro Max / 14 Plus
        case 2622, 2868: return 62      // 16 Pro / 16 Pro Max
        default: return 55              // 14 Pro 以降のほとんど
        }
    }()
}
