import CryptoKit
import Foundation

/// 保存した PC (SPEC 4.1)。鍵は iPhone が作り、この iPhone と PC の中だけに置く
struct SavedPC: Codable, Equatable {
    var pair: String      // 鍵の ID (UUID)
    var key: Data         // 乱数 32 バイト
    var pcId: String
    var name: String
    var lastUsed: Date

    static func new(pcId: String, name: String) -> SavedPC {
        SavedPC(pair: UUID().uuidString, key: Pairing.random32(), pcId: pcId, name: name, lastUsed: Date())
    }
    /// PC に渡す pair-key
    func message(iphone: [String: String]) -> [String: Any] {
        ["type": "pair-key", "pair": pair, "key": key.base64EncodedString(), "iphone": iphone]
    }
}

/// 鍵の置き場所 (アプリは Keychain)
protocol PairStore: AnyObject {
    func load() -> [SavedPC]
    func save(_ list: [SavedPC])
}

/// ペアリング中に接続待ちの画面へ出すもの
struct PairPrompt: Equatable {
    let pcName: String
    let code: String
}

enum Pairing {
    static let version = 1
    static func sessionPrologue(pair: String, channel: String) -> Data { Data("mado/\(version)|session|\(pair)|\(channel)".utf8) }
    static let pairPrologue = Data("mado/\(version)|pair".utf8)

    static func random32() -> Data { SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) } }

    /// 両方が同じ 6 桁を知っていることを、数字を送らずに 1 ビットずつ確かめる (iPhone 側。PC 側は secure.js の PairCheck)
    struct Check {
        static let bits = 20
        private let code: UInt32
        private let hash: Data
        private(set) var i = 0
        private var nonce = Pairing.random32()
        private var theirs: Data?

        init(code: UInt32, hash: Data) { self.code = code; self.hash = hash }

        var done: Bool { i >= Self.bits }
        /// もう確かめ始めたか (途中で切れたら 1 回間違えたとみなす)
        var began: Bool { i > 0 || theirs != nil }

        private func input(role: UInt8) -> Data {
            Data("mado-pair-v1".utf8) + Data([role, UInt8(i), UInt8((code >> UInt32(Self.bits - 1 - i)) & 1)]) + hash
        }
        /// PC の pair-c を受けて、こちらの pair-c を返す。順番が違う・二度目なら nil
        mutating func commit(_ m: [String: Any]) -> [String: Any]? {
            guard !done, theirs == nil, (m["i"] as? NSNumber)?.intValue == i,
                  let c = Data(base64Encoded: m["c"] as? String ?? ""), c.count == 32 else { return nil }
            theirs = c
            let mine = HMAC<SHA256>.authenticationCode(for: input(role: 2), using: SymmetricKey(data: nonce))
            return ["type": "pair-c", "i": i, "c": Data(mine).base64EncodedString()]
        }
        /// PC の pair-n を確かめて、こちらの pair-n を返す。合わなければ nil
        mutating func reveal(_ m: [String: Any]) -> [String: Any]? {
            guard !done, let c = theirs, (m["i"] as? NSNumber)?.intValue == i,
                  let n = Data(base64Encoded: m["n"] as? String ?? ""), n.count == 32,
                  HMAC<SHA256>.isValidAuthenticationCode(c, authenticating: input(role: 1), using: SymmetricKey(data: n)) else { return nil }
            let out: [String: Any] = ["type": "pair-n", "i": i, "n": nonce.base64EncodedString()]
            i += 1
            nonce = Pairing.random32()
            theirs = nil
            return out
        }
    }
}
