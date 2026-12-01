import SwiftUI
import UIKit

/// リンク (SPEC 8.4)
enum Links {
    // TODO: 配布ページ (GitHub Releases) がまだ無いので仮の URL。ページができたら本物に差し替える。
    static let download = URL(string: "https://github.com/OWNER/mado/releases")!
}

/// 使い方で選ぶ PC の種類 (SPEC 8.4)
enum GuideOS: String, CaseIterable {
    case mac, windows, linux
    var label: String { switch self { case .mac: return "Mac"; case .windows: return "Windows"; case .linux: return "Linux" } }
    /// ② 開く (初回の警告の越え方。SPEC 6.2)
    var openHint: String {
        switch self {
        case .mac: return String(localized: "初回は右クリック →「開く」")
        case .windows: return String(localized: "初回は「詳細情報」→「実行」")
        case .linux: return String(localized: "AppImageは実行権限をつけて開く")
        }
    }
    /// ③ iPhoneとつなぐ
    var connectHint: String {
        switch self {
        case .mac: return String(localized: "USBは挿すだけ。Wi-Fiは同じネットワークに")
        case .windows: return String(localized: "USBは Apple Devices アプリが必要。Wi-Fiは同じネットワークに")
        case .linux: return String(localized: "USBは usbmuxd が必要。Wi-Fiは同じネットワークに")
        }
    }
}

/// UIActivityViewController (共有シート)
struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: items, applicationActivities: nil) }
    func updateUIViewController(_ vc: UIActivityViewController, context: Context) {}
}

/// ようこそ (MadoWelcome)。初回のみ
struct WelcomeView: View {
    @EnvironmentObject var model: AppModel
    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            VStack(spacing: 0) {
                ScrollView {
                    VStack(spacing: 16) {
                        Header(subtitle: String(localized: "iPhoneを、PCの高画質カメラに"))
                            .padding(.top, 40)
                            .padding(.bottom, 8)
                        Card {
                            Text("しくみ").font(.system(size: 19, weight: .bold)).foregroundStyle(Theme.ink).padding(.bottom, 2)
                            step(icon: "iphone", title: String(localized: "iPhoneで撮る"), detail: String(localized: "このアプリ"))
                            arrow
                            step(icon: "desktopcomputer", title: String(localized: "Mado サーバーが受け取る"), detail: String(localized: "USBかWi-Fi。PCに Mado サーバーを入れて使います"))
                            arrow
                            HStack(alignment: .top, spacing: 10) {
                                tile(icon: "play.rectangle", title: String(localized: "録画"), detail: String(localized: "最大4K・60fpsでPCに保存"))
                                tile(icon: "video", title: String(localized: "Webカメラ"), detail: String(localized: "OBS経由でZoomなどに"))
                            }
                        }
                        Text("録画はiPhoneに残りません。ネットにも送りません")
                            .font(.system(size: 13)).foregroundStyle(Theme.muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 8)
                    }
                    .padding(.horizontal, 16)
                }
                VStack(spacing: 18) {
                    PrimaryButton(title: String(localized: "はじめる")) { model.finishWelcome() }
                    Button { model.showGuide = true } label: {
                        Text("PCの準備を見る").font(.system(size: 15, weight: .bold)).underline().foregroundStyle(Theme.muted)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .padding(.bottom, 16)
            }
        }
    }

    private var arrow: some View {
        Image(systemName: "arrow.down").font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.muted)
            .frame(maxWidth: .infinity).accessibilityHidden(true)
    }

    private func step(icon: String, title: String, detail: String) -> some View {
        HStack(spacing: 16) {
            Image(systemName: icon).font(.system(size: 18, weight: .medium)).foregroundStyle(Theme.ink)
                .frame(width: 44, height: 44).background(Theme.surface, in: Circle())
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.system(size: 17, weight: .bold)).foregroundStyle(Theme.ink)
                Text(detail).font(.system(size: 14)).foregroundStyle(Theme.muted)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16).padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.r18, style: .continuous))
    }

    private func tile(icon: String, title: String, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Image(systemName: icon).font(.system(size: 18, weight: .medium)).foregroundStyle(Theme.ink)
            Text(title).font(.system(size: 17, weight: .bold)).foregroundStyle(Theme.ink)
            Text(detail).font(.system(size: 14)).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.r18, style: .continuous))
    }
}

/// 使い方 (MadoGuide / MadoGuideWindows)。Mac / Windows / Linux で手順の文言が変わる
struct GuideView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var sharing = false

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            ScrollView {
                VStack(spacing: 16) {
                    HStack {
                        Text("使い方").font(.system(size: 26, weight: .heavy, design: .rounded)).foregroundStyle(Theme.ink)
                        Spacer()
                        Button { dismiss() } label: {
                            Image(systemName: "xmark").font(.system(size: 18, weight: .medium)).foregroundStyle(Theme.muted)
                                .frame(width: 44, height: 44)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("閉じる")
                    }
                    .padding(.top, 12)

                    Segmented(items: GuideOS.allCases.map { ($0, $0.label) }, selection: $model.guideOS)

                    Card {
                        Text("PCの準備").font(.system(size: 19, weight: .bold)).foregroundStyle(Theme.ink).padding(.bottom, 2)
                        row(1, String(localized: "PCに Mado サーバーを入れる"), String(localized: "下のボタンでリンクをPCに送る"))
                        row(2, String(localized: "Mado サーバーを開く"), model.guideOS.openHint)
                        row(3, String(localized: "iPhoneとつなぐ"), model.guideOS.connectHint)
                        Button { sharing = true } label: {
                            HStack(spacing: 10) {
                                Image(systemName: "square.and.arrow.up").font(.system(size: 17, weight: .semibold))
                                Text("ダウンロードリンクを送る").font(.system(size: 17, weight: .bold))
                            }
                            .foregroundStyle(Theme.onAccent)
                            .frame(maxWidth: .infinity, minHeight: 54)
                            .background(Theme.accent, in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .padding(.top, 4)
                    }

                    Card {
                        Text("Webカメラにする").font(.system(size: 19, weight: .bold)).foregroundStyle(Theme.ink)
                        // Mac は Mado のカメラ (PC の Mado の設定 → この PC → Mac のカメラ)。Windows・Linux は OBS (SPEC 8.4)
                        Text(model.guideOS == .mac
                             ? String(localized: "Macなら、ZoomなどのカメラでMadoを選ぶだけ（Mado サーバーの設定 →「この PC」で入れる）。Windows・LinuxはOBS")
                             : String(localized: "OBSのブラウザソースに Mado サーバーの URL を入れて、仮想カメラを開始。MacならZoomなどのカメラでMadoを選ぶだけ"))
                            .font(.system(size: 16)).foregroundStyle(Theme.muted)
                    }

                    Text("Mado サーバーは無料。ネットには送りません")
                        .font(.system(size: 13)).foregroundStyle(Theme.muted)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 8)
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 24)
            }
        }
        .sheet(isPresented: $sharing) { ShareSheet(items: [Links.download]).presentationDetents([.medium, .large]) }
    }

    private func row(_ n: Int, _ title: String, _ detail: String) -> some View {
        HStack(spacing: 16) {
            Text("\(n)").font(.system(size: 15, weight: .bold)).foregroundStyle(Theme.ink)
                .frame(width: 32, height: 32).background(Theme.surface, in: Circle())
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.system(size: 17, weight: .bold)).foregroundStyle(Theme.ink)
                Text(detail).font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.muted)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16).padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.r18, style: .continuous))
    }
}
