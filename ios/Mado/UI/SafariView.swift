import SafariServices
import SwiftUI

/// アプリの中で Web ページを開く (フィードバックのフォーム・サイトなど。SPEC 9.3)
struct SafariView: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController { SFSafariViewController(url: url) }
    func updateUIViewController(_ vc: SFSafariViewController, context: Context) {}
}

/// .sheet(item:) で URL を渡すための入れ物
struct IdentifiedURL: Identifiable {
    let url: URL
    var id: String { url.absoluteString }
}
