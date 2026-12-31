import Foundation

/// 送信待ちの録画断片 (SPEC 3.2・3.3)。
/// - 断片は recId / part / seq 付きで、サーバーの ack を受けるまで保持する。ack を受けたらすぐ消す。
/// - メモリの合計が 256MB を超えた分と、切断中・バックグラウンド移行時の分は tmp/outbox/ に置く。
/// - init と meta はすぐ tmp に書く (アプリが落ちても起動時に続きを送れるように)。
/// - (再)接続のたびに init → 未 ack のセグメント (seq 順) → rec-end の順に送り直す。
/// - 撮影情報 (SPEC 3.2): ファイル単位の情報は init のヘッダー (info)、時系列の記録はセグメントと rec-end のヘッダー (log) に載せる。
///   断片と同じく ack まで保持し、tmp にも書くので、切断中・アプリ再起動後も失われない。
final class Outbox {
    static let memoryLimit: Int64 = 256 * 1024 * 1024

    struct Meta: Codable {
        let recId: String
        let part: Int
        let mime: String
        let width: Int
        let height: Int
        let fps: Int
        let createdAt: Double
        /// ファイル単位の撮影情報 (JSON 文字列)。フェーズ 1 の tmp には無い
        var info: String?
    }

    enum Item {
        case binary(Data)
        case text(String)
    }

    private final class Seg {
        let seq: Int
        var data: Data?
        var file: URL?
        let size: Int
        let log: Data?   // このセグメントの間の撮影記録 (JSON 配列)
        var sent = false
        init(seq: Int, data: Data?, file: URL?, size: Int, log: Data?) {
            self.seq = seq; self.data = data; self.file = file; self.size = size; self.log = log
        }
    }

    private final class Part {
        let meta: Meta
        let dir: URL
        let initData: Data
        var initSent = false
        var initAcked = false
        var segs: [Seg] = []
        var ended = false
        var lastSeq = -1
        var endLog: Data?
        var duration: Double?
        var endSent = false
        var recovered = false   // 起動時に tmp から戻した (メモリにあった分が欠けている可能性)
        init(meta: Meta, dir: URL, initData: Data) { self.meta = meta; self.dir = dir; self.initData = initData }
        var key: String { "\(meta.recId):\(meta.part)" }
    }

    private let lock = NSLock()
    private var parts: [Part] = []
    private var memBytes: Int64 = 0
    private let fm = FileManager.default
    let root: URL

    /// 送るものが増えたとき (どのスレッドからでも呼ばれる)
    var onChange: (() -> Void)?

    /// dir は outbox を置くフォルダ (アプリでは tmp)
    init(dir: String = NSTemporaryDirectory()) {
        root = URL(fileURLWithPath: dir, isDirectory: true).appendingPathComponent("outbox", isDirectory: true)
        try? fm.createDirectory(at: root, withIntermediateDirectories: true)
        restore()
    }

    // MARK: 録画側から

    func beginPart(meta: Meta, initData: Data) {
        let dir = root.appendingPathComponent("\(meta.recId)_\(meta.part)", isDirectory: true)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        try? JSONEncoder().encode(meta).write(to: dir.appendingPathComponent("meta.json"))
        try? initData.write(to: dir.appendingPathComponent("init.mp4"))
        lock.lock()
        parts.append(Part(meta: meta, dir: dir, initData: initData))
        lock.unlock()
        onChange?()
    }

    func addSegment(recId: String, part: Int, seq: Int, data: Data, log: Data? = nil) {
        lock.lock()
        guard let p = find(recId, part) else { lock.unlock(); return }
        if memBytes + Int64(data.count) > Self.memoryLimit {
            let url = segURL(p, seq)
            lock.unlock()
            let ok = (try? data.write(to: url)) != nil
            if ok, let log { try? log.write(to: logURL(url)) }
            lock.lock()
            p.segs.append(Seg(seq: seq, data: ok ? nil : data, file: ok ? url : nil, size: data.count, log: log))
            if !ok { memBytes += Int64(data.count) }
        } else {
            p.segs.append(Seg(seq: seq, data: data, file: nil, size: data.count, log: log))
            memBytes += Int64(data.count)
        }
        lock.unlock()
        onChange?()
    }

    func endPart(recId: String, part: Int, lastSeq: Int, log: Data? = nil, duration: Double? = nil) {
        lock.lock()
        guard let p = find(recId, part) else { lock.unlock(); return }
        p.ended = true
        p.lastSeq = lastSeq
        p.endLog = log
        p.duration = duration
        let dir = p.dir
        lock.unlock()
        var end: [String: Any] = ["lastSeq": lastSeq]
        if let log, let arr = try? JSONSerialization.jsonObject(with: log) { end["log"] = arr }
        if let duration { end["duration"] = duration }
        try? JSONSerialization.data(withJSONObject: end).write(to: dir.appendingPathComponent("end.json"))
        onChange?()
    }

    // MARK: サーバーの ack

    func handleAck(_ m: [String: Any]) {
        guard let recId = m["recId"] as? String, let part = (m["part"] as? NSNumber)?.intValue else { return }
        lock.lock()
        defer { lock.unlock() }
        guard let p = find(recId, part) else { return }
        if (m["init"] as? Bool) == true {
            p.initAcked = true
        } else if (m["end"] as? Bool) == true {
            // サーバーが確定した = 全部届いた。part ごと消す
            for s in p.segs where s.data != nil { memBytes -= Int64(s.size) }
            p.segs.removeAll()
            try? fm.removeItem(at: p.dir)
            parts.removeAll { $0 === p }
        } else if let seq = (m["seq"] as? NSNumber)?.intValue, let i = p.segs.firstIndex(where: { $0.seq == seq }) {
            let s = p.segs.remove(at: i)
            if s.data != nil { memBytes -= Int64(s.size) }
            if let f = s.file { try? fm.removeItem(at: f); try? fm.removeItem(at: logURL(f)) }
        }
    }

    // MARK: 送信側から

    /// 接続し直したとき。全部を「未送信」に戻す
    func resetSendState() {
        lock.lock()
        for p in parts {
            p.initSent = false
            p.endSent = false
            for s in p.segs { s.sent = false }
        }
        lock.unlock()
    }

    /// 次に送るもの (送ったことにする)
    func nextItem() -> Item? {
        lock.lock()
        defer { lock.unlock() }
        for p in parts {
            if !p.initSent {
                p.initSent = true
                var h: [String: Any] = ["recId": p.meta.recId, "part": p.meta.part, "mime": p.meta.mime,
                                        "width": p.meta.width, "height": p.meta.height, "fps": p.meta.fps, "recovered": p.recovered]
                if let info = p.meta.info, let obj = try? JSONSerialization.jsonObject(with: Data(info.utf8)) { h["info"] = obj }
                return .binary(Self.frame(kind: 0x01, header: h, payload: p.initData))
            }
            if let s = p.segs.first(where: { !$0.sent }) {
                let payload: Data
                if let d = s.data {
                    payload = d
                } else if let f = s.file, let d = try? Data(contentsOf: f) {
                    payload = d
                } else {
                    // 読めない断片は諦める (欠けになるがサーバー側は止まらないよう rec-end で確定できる)
                    p.segs.removeAll { $0 === s }
                    continue
                }
                s.sent = true
                var h: [String: Any] = ["recId": p.meta.recId, "part": p.meta.part, "seq": s.seq]
                if let log = s.log, let arr = try? JSONSerialization.jsonObject(with: log) { h["log"] = arr }
                return .binary(Self.frame(kind: 0x02, header: h, payload: payload))
            }
            if p.ended && !p.endSent {
                p.endSent = true
                var obj: [String: Any] = ["type": "rec-end", "recId": p.meta.recId, "part": p.meta.part, "lastSeq": p.lastSeq]
                if let log = p.endLog, let arr = try? JSONSerialization.jsonObject(with: log) { obj["log"] = arr }
                if let d = p.duration { obj["duration"] = d }
                if let d = try? JSONSerialization.data(withJSONObject: obj) { return .text(String(decoding: d, as: UTF8.self)) }
            }
        }
        return nil
    }

    /// メモリの分を tmp に書き出す (切断時・バックグラウンド移行時)
    func spillAll() {
        lock.lock()
        let targets = parts.flatMap { p in p.segs.filter { $0.data != nil }.map { (p, $0) } }
        lock.unlock()
        for (p, s) in targets {
            guard let d = s.data else { continue }
            let url = segURL(p, s.seq)
            guard (try? d.write(to: url)) != nil else { continue }
            if let log = s.log { try? log.write(to: logURL(url)) }
            lock.lock()
            if s.data != nil, p.segs.contains(where: { $0 === s }) {
                s.file = url
                s.data = nil
                memBytes -= Int64(s.size)
            } else {
                try? fm.removeItem(at: url) // 書いている間に ack された
                try? fm.removeItem(at: logURL(url))
            }
            lock.unlock()
        }
    }

    /// 未送信量 (まだ ack されていない量)
    var pendingBytes: Int64 {
        lock.lock()
        defer { lock.unlock() }
        return parts.reduce(Int64(0)) { n, p in
            n + (p.initAcked ? 0 : Int64(p.initData.count)) + p.segs.reduce(Int64(0)) { $0 + Int64($1.size) }
        }
    }

    var isEmpty: Bool { lock.lock(); defer { lock.unlock() }; return parts.isEmpty }

    // MARK: 内部

    static func frame(kind: UInt8, header: [String: Any], payload: Data) -> Data {
        let h = (try? JSONSerialization.data(withJSONObject: header)) ?? Data("{}".utf8)
        var out = Data(capacity: 5 + h.count + payload.count)
        out.append(kind)
        var n = UInt32(h.count).bigEndian
        withUnsafeBytes(of: &n) { out.append(contentsOf: $0) }
        out.append(h)
        out.append(payload)
        return out
    }

    private func find(_ recId: String, _ part: Int) -> Part? {
        parts.first { $0.meta.recId == recId && $0.meta.part == part }
    }

    private func segURL(_ p: Part, _ seq: Int) -> URL {
        p.dir.appendingPathComponent(String(format: "seg-%08d.m4s", seq))
    }

    /// セグメントの撮影記録 (seg-N.m4s → seg-N.log.json)
    private func logURL(_ seg: URL) -> URL {
        seg.deletingPathExtension().appendingPathExtension("log.json")
    }

    /// 起動時: tmp に残った分を読み込む (SPEC 3.3)。init / meta が無い壊れたものは消す
    private func restore() {
        guard let dirs = try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) else { return }
        var restored: [Part] = []
        for dir in dirs {
            guard let md = try? Data(contentsOf: dir.appendingPathComponent("meta.json")),
                  let meta = try? JSONDecoder().decode(Meta.self, from: md),
                  let initData = try? Data(contentsOf: dir.appendingPathComponent("init.mp4")) else {
                try? fm.removeItem(at: dir)
                continue
            }
            let p = Part(meta: meta, dir: dir, initData: initData)
            let files = (try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.fileSizeKey])) ?? []
            for f in files where f.lastPathComponent.hasPrefix("seg-") && f.pathExtension == "m4s" {
                let num = f.deletingPathExtension().lastPathComponent.dropFirst(4)
                guard let seq = Int(num) else { continue }
                let size = (try? f.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                p.segs.append(Seg(seq: seq, data: nil, file: f, size: size, log: try? Data(contentsOf: logURL(f))))
            }
            p.segs.sort { $0.seq < $1.seq }
            p.recovered = true
            if let ed = try? Data(contentsOf: dir.appendingPathComponent("end.json")),
               let obj = try? JSONSerialization.jsonObject(with: ed) as? [String: Any] {
                p.ended = true
                p.lastSeq = (obj["lastSeq"] as? NSNumber)?.intValue ?? -1
                if let log = obj["log"] { p.endLog = try? JSONSerialization.data(withJSONObject: log) }
                p.duration = (obj["duration"] as? NSNumber)?.doubleValue
            } else {
                // 録画中に落ちた: 残っている最後の seq までで終わりにする
                p.ended = true
                p.lastSeq = p.segs.last?.seq ?? -1
            }
            restored.append(p)
        }
        parts = restored.sorted { $0.meta.createdAt < $1.meta.createdAt }
    }
}
