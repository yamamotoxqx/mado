import Foundation

/// 画面の文言の置き場所 (英語対応の準備。PC 側の public/strings.js と同じ文言にそろえる)
enum Str {
    /// ライブ映像を自動で下げているときの注意書き。いつ元に戻るかだけを出す。q は選んでいた画質 (SPEC 3.4)
    static func liveBack(_ note: LiveNote, _ q: String) -> String {
        switch note {
        case .wired: return "有線にすると \(q) に戻ります"
        case .recordingEnds: return "録画が終わると \(q) に戻ります"
        case .wiredIdle: return "有線で録画していないときに \(q) に戻ります"
        case .cool: return "iPhone が冷えると \(q) に戻ります"
        }
    }
}
