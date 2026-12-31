import CryptoKit
import Foundation

/// Noise Protocol Framework (noiseprotocol.org) のうち、Mado で使う 2 つの型だけ (SPEC 4.1)。
///   Noise_NN_25519_AESGCM_SHA256       ペアリング (初回)
///   Noise_NNpsk0_25519_AESGCM_SHA256   通常の接続 (psk = 保存した 32 バイトの鍵)
/// PC 側は noise.js。UI に依存させない (test/noise.js が swiftc で単体でコンパイルして、公開の試験データと PC との通信を確かめる)
enum Noise {
    enum Failure: Error { case badMessage, badOrder, exhausted }

    private static func hmac(_ key: Data, _ d: Data) -> Data { Data(HMAC<SHA256>.authenticationCode(for: d, using: SymmetricKey(data: key))) }
    /// Noise の定義の HKDF
    fileprivate static func hkdf(_ ck: Data, _ ikm: Data, _ n: Int) -> [Data] {
        let temp = hmac(ck, ikm)
        var out = [hmac(temp, Data([1]))]
        for i in 1..<n { out.append(hmac(temp, out[i - 1] + Data([UInt8(i + 1)]))) }
        return out
    }

    /// 向きごとの暗号。番号は 0 から 1 ずつ (nonce は 4 バイトの 0 + 8 バイトの大きい桁から)
    struct Cipher {
        private let key: SymmetricKey
        private var n: UInt64 = 0
        init(_ k: Data) { key = SymmetricKey(data: k) }

        private mutating func nonce() throws -> AES.GCM.Nonce {
            guard n < UInt64.max else { throw Failure.exhausted }
            var d = Data(count: 4)
            withUnsafeBytes(of: n.bigEndian) { d.append(contentsOf: $0) }
            n += 1
            return try AES.GCM.Nonce(data: d)
        }
        mutating func encrypt(_ plain: Data, ad: Data = Data()) throws -> Data {
            let box = try AES.GCM.seal(plain, using: key, nonce: nonce(), authenticating: ad)
            guard let c = box.combined else { throw Failure.badMessage }
            return c.dropFirst(12)   // 先頭の nonce は送らない (番号は両方で数える)
        }
        mutating func decrypt(_ data: Data, ad: Data = Data()) throws -> Data {
            guard data.count >= 16 else { throw Failure.badMessage }
            let box = try AES.GCM.SealedBox(nonce: nonce(), ciphertext: data.dropLast(16), tag: data.suffix(16))
            return try AES.GCM.open(box, using: key, authenticating: ad)
        }
    }

    /// 終わったあとの通信路
    struct Transport {
        var tx: Cipher
        var rx: Cipher
        /// handshake hash (間に別の相手が入ると、両端で違う値になる)
        let hash: Data
    }

    /// ハンドシェイク (2 通)。initiator: write → read、responder: read → write。終わったら split()
    struct Handshake {
        private let initiator: Bool
        private let psk: Data?
        private let e: Curve25519.KeyAgreement.PrivateKey
        private var re: Curve25519.KeyAgreement.PublicKey?
        private var h: Data
        private var ck: Data
        private var cipher: Cipher?
        private var step = 0

        init(initiator: Bool, prologue: Data, psk: Data? = nil, ephemeral: Data? = nil) throws {
            if let psk, psk.count != 32 { throw Failure.badMessage }
            self.initiator = initiator
            self.psk = psk
            e = try ephemeral.map { try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: $0) } ?? Curve25519.KeyAgreement.PrivateKey()
            var name = Data((psk == nil ? "Noise_NN_25519_AESGCM_SHA256" : "Noise_NNpsk0_25519_AESGCM_SHA256").utf8)
            name.append(Data(count: 32 - name.count))   // 32 バイト以下なので 0 で埋める
            h = name
            ck = name
            mixHash(prologue)
        }

        private mutating func mixHash(_ d: Data) {
            var s = SHA256()
            s.update(data: h); s.update(data: d)
            h = Data(s.finalize())
        }
        private mutating func mixKey(_ ikm: Data) {
            let o = Noise.hkdf(ck, ikm, 2)
            ck = o[0]; cipher = Cipher(o[1])
        }
        private mutating func mixPsk(_ psk: Data) {
            let o = Noise.hkdf(ck, psk, 3)
            ck = o[0]; mixHash(o[1]); cipher = Cipher(o[2])
        }
        /// psk のある型では公開鍵も鍵に混ぜる
        private mutating func mixPublic(_ pub: Data) {
            mixHash(pub)
            if psk != nil { mixKey(pub) }
        }
        private mutating func begin(writing: Bool) throws {
            guard step < 2, writing == (initiator == (step == 0)) else { throw Failure.badOrder }
            if step == 0, let psk { mixPsk(psk) }
        }
        private mutating func mixDH() throws {
            guard let re else { throw Failure.badOrder }
            let s = try e.sharedSecretFromKeyAgreement(with: re).withUnsafeBytes { Data($0) }
            guard s.contains(where: { $0 != 0 }) else { throw Failure.badMessage }
            mixKey(s)
        }

        mutating func write(_ payload: Data = Data()) throws -> Data {
            try begin(writing: true)
            let pub = e.publicKey.rawRepresentation
            mixPublic(pub)
            if step == 1 { try mixDH() }
            let c = try cipher?.encrypt(payload, ad: h) ?? payload
            mixHash(c)
            step += 1
            return pub + c
        }
        mutating func read(_ msg: Data) throws -> Data {
            try begin(writing: false)
            guard msg.count >= 32, msg.count <= 65535 else { throw Failure.badMessage }
            let pub = Data(msg.prefix(32)), c = Data(msg.dropFirst(32))
            re = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: pub)
            mixPublic(pub)
            if step == 1 { try mixDH() }
            let p = try cipher?.decrypt(c, ad: h) ?? c
            mixHash(c)
            step += 1
            return p
        }
        func split() throws -> Transport {
            guard step == 2 else { throw Failure.badOrder }
            let k = Noise.hkdf(ck, Data(), 2)
            return Transport(tx: Cipher(k[initiator ? 0 : 1]), rx: Cipher(k[initiator ? 1 : 0]), hash: h)
        }
    }
}
