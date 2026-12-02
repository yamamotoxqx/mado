import Foundation

/// 外へのリンクとフィードバックのフォーム (SPEC 9.3)。public/links.js・desktop/src-tauri/src/main.rs の mod links と同じ値にする
/// (npm run test:strings が確かめる)。feedbackForm が空のあいだは「フィードバックを送る」を出さない
enum Links {
    /// 使い方の「ダウンロードリンクを送る」(SPEC 8.4)
    // TODO: 配布ページ (GitHub Releases) がまだ無いので仮の URL。ページができたら本物に差し替える。
    static let download = URL(string: "https://github.com/OWNER/mado/releases")!
    static let site = "https://mado.yam.im/"
    static let privacy = "https://mado.yam.im/#privacy"
    static let github = "https://github.com/yamamotoxqx/mado"
    static let license = "https://github.com/yamamotoxqx/mado/blob/main/LICENSE"
    /// リポジトリを公開するまでは false (GitHub のリンクを出さない)
    static let repoPublic = false
    /// Google フォームの「事前入力した URL」の ID (https://docs.google.com/forms/d/e/<ID>/viewform)
    static let feedbackForm = "1FAIpQLSfacJphLK4AvlMcn-CHcWUp3RldJkp-HowlFsqtGDKk9zsMWA"
    /// 事前入力の項目の番号 (entry.<番号>)
    static let feedbackEntryApp = "1235439822"
    static let feedbackEntryDevice = "578293657"
    static let feedbackEntryConnection = "912961709"

    /// 事前入力したフォームの URL。未設定なら nil
    static func feedbackURL(app: String, device: String, connection: String) -> URL? {
        guard !feedbackForm.isEmpty, !feedbackEntryApp.isEmpty, !feedbackEntryDevice.isEmpty, !feedbackEntryConnection.isEmpty,
              var c = URLComponents(string: "https://docs.google.com/forms/d/e/\(feedbackForm)/viewform") else { return nil }
        c.queryItems = [
            URLQueryItem(name: "usp", value: "pp_url"),
            URLQueryItem(name: "entry.\(feedbackEntryApp)", value: app),
            URLQueryItem(name: "entry.\(feedbackEntryDevice)", value: device),
            URLQueryItem(name: "entry.\(feedbackEntryConnection)", value: connection),
        ]
        return c.url
    }
}
