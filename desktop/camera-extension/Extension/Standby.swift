// iPhone がつながっていないときに映すもの (SPEC 6.5)。サーバーから届いた設定と画像を、拡張の入れ物 (コンテナ) に覚える。
// 拡張は別のユーザーで動くので、アプリの App Group のフォルダは使えない。書けない・読めない・壊れているときはマーク
import Foundation

struct Standby: Equatable {
    enum Mode: String { case mark, image, green }
    var mode = Mode.mark
    var rev = 0
    var jpeg: Data?
}

final class StandbyStore {
    private let dir: URL?

    init(dir: URL? = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?.appendingPathComponent("Mado", isDirectory: true)) {
        self.dir = dir
    }

    func load() -> Standby {
        guard let dir, let d = try? Data(contentsOf: dir.appendingPathComponent("standby.json")),
              let j = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
              let mode = (j["mode"] as? String).flatMap(Standby.Mode.init) else { return Standby() }
        let jpeg = try? Data(contentsOf: dir.appendingPathComponent("standby.jpg"))
        if mode == .image && jpeg == nil { return Standby() }
        return Standby(mode: mode, rev: (j["rev"] as? Int) ?? 0, jpeg: jpeg)
    }

    func save(_ s: Standby) {
        guard let dir else { return }
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            if let jpeg = s.jpeg { try jpeg.write(to: dir.appendingPathComponent("standby.jpg"), options: .atomic) }
            let j = try JSONSerialization.data(withJSONObject: ["mode": s.mode.rawValue, "rev": s.rev])
            try j.write(to: dir.appendingPathComponent("standby.json"), options: .atomic)
        } catch {
            log.error("つながっていないときの画面を覚えられません: \(error.localizedDescription, privacy: .public)")
        }
    }
}
