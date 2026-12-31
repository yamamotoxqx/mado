import Foundation
import Security

/// 保存した PC の鍵を Keychain に置く (SPEC 4.1)。この iPhone の外 (バックアップ・iCloud) には出さない
final class KeychainPairs: PairStore {
    private let base: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "mado.saved-pcs",
        kSecAttrAccount as String: "list",
    ]

    /// Keychain はアプリを消しても残るので、入れ直したあとの初回起動 (freshInstall) では消してから始める
    init(freshInstall: Bool) {
        if freshInstall { SecItemDelete(base as CFDictionary) }
    }

    func load() -> [SavedPC] {
        var q = base
        q[kSecReturnData as String] = true
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return [] }
        return (try? JSONDecoder().decode([SavedPC].self, from: d)) ?? []
    }

    func save(_ list: [SavedPC]) {
        guard let d = try? JSONEncoder().encode(list) else { return }
        let attrs: [String: Any] = [kSecValueData as String: d, kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var st = SecItemUpdate(base as CFDictionary, attrs as CFDictionary)
        if st == errSecItemNotFound { st = SecItemAdd(base.merging(attrs) { $1 } as CFDictionary, nil) }
        if st != errSecSuccess { print("[Mado] 保存した PC を Keychain に書けません (\(st))") }
    }
}
