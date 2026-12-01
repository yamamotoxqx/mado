import Foundation
import UIKit

/// 端末の情報 (SPEC 3.5: アプリで付けた名前だけを device として送る。機種名は model 側)
enum DeviceInfo {
    /// インストールごとの ID (初回に UUID を作って UserDefaults に保存)。Bonjour の TXT の id と hello.id で PC に送り、
    /// PC は一度つないだ iPhone を覚えて、次から同じネットワークで見つけたら自動でつなぐ (SPEC 5)
    static let installId: String = {
        let key = "installId"
        if let s = UserDefaults.standard.string(forKey: key), !s.isEmpty { return s }
        let s = UUID().uuidString
        UserDefaults.standard.set(s, forKey: key)
        return s
    }()

    /// utsname.machine (例 "iPhone12,1")
    static var machine: String {
        var u = utsname()
        uname(&u)
        return withUnsafeBytes(of: &u.machine) { raw in
            String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self)
        }
    }

    /// 機種名 (例 "iPhone 11")。表に無ければ machine をそのまま返す
    static var modelName: String {
        let table: [String: String] = [
            "iPhone12,1": "iPhone 11", "iPhone12,3": "iPhone 11 Pro", "iPhone12,5": "iPhone 11 Pro Max", "iPhone12,8": String(localized: "iPhone SE (第2世代)"),
            "iPhone13,1": "iPhone 12 mini", "iPhone13,2": "iPhone 12", "iPhone13,3": "iPhone 12 Pro", "iPhone13,4": "iPhone 12 Pro Max",
            "iPhone14,4": "iPhone 13 mini", "iPhone14,5": "iPhone 13", "iPhone14,2": "iPhone 13 Pro", "iPhone14,3": "iPhone 13 Pro Max",
            "iPhone14,6": String(localized: "iPhone SE (第3世代)"), "iPhone14,7": "iPhone 14", "iPhone14,8": "iPhone 14 Plus",
            "iPhone15,2": "iPhone 14 Pro", "iPhone15,3": "iPhone 14 Pro Max", "iPhone15,4": "iPhone 15", "iPhone15,5": "iPhone 15 Plus",
            "iPhone16,1": "iPhone 15 Pro", "iPhone16,2": "iPhone 15 Pro Max", "iPhone17,3": "iPhone 16", "iPhone17,4": "iPhone 16 Plus",
            "iPhone17,1": "iPhone 16 Pro", "iPhone17,2": "iPhone 16 Pro Max", "iPhone17,5": "iPhone 16e",
        ]
        let m = machine
        if let name = table[m] { return name }
        if m == "x86_64" || m == "arm64" { return String(localized: "iPhone (シミュレーター)") }
        return m
    }

    /// Wi-Fi (en0) の IPv4 アドレス
    static var wifiAddress: String? {
        var result: String?
        var ifaddr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return nil }
        defer { freeifaddrs(ifaddr) }
        for ptr in sequence(first: first, next: { $0.pointee.ifa_next }) {
            let ifa = ptr.pointee
            guard let addr = ifa.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET) else { continue }
            let name = String(cString: ifa.ifa_name)
            guard name == "en0" else { continue }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            if getnameinfo(addr, socklen_t(addr.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 {
                result = String(cString: host)
            }
        }
        return result
    }

    /// 使える空き容量 (byte)
    static var freeBytes: Int64 {
        let url = URL(fileURLWithPath: NSTemporaryDirectory())
        let v = try? url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
        return v?.volumeAvailableCapacityForImportantUsage ?? Int64.max
    }

    static var appVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    }

    /// CFBundleVersion (ビルド番号)
    static var appBuild: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0"
    }

    /// 「1.0.0 (12)」(設定の足元・フィードバック。SPEC 9.2)
    static var versionLabel: String { "\(appVersion) (\(appBuild))" }

    /// フィードバックのフォームに入れる端末: 「iPhone12,1 · iOS 18.1 · ja」(名前・IP アドレスは入れない)
    static var feedbackDevice: String {
        let lang = Bundle.main.preferredLocalizations.first ?? "ja"
        return "\(machine) · iOS \(UIDevice.current.systemVersion) · \(lang)"
    }

    static var thermal: String {
        switch ProcessInfo.processInfo.thermalState {
        case .nominal: return "nominal"
        case .fair: return "fair"
        case .serious: return "serious"
        case .critical: return "critical"
        @unknown default: return "unknown"
        }
    }
}

/// 表示用の書式
enum Fmt {
    static func duration(_ seconds: TimeInterval) -> String {
        let s = max(0, Int(seconds))
        return String(format: "%02d:%02d:%02d", s / 3600, (s / 60) % 60, s % 60)
    }
    static func megabytes(_ bytes: Int64) -> String {
        let mb = Double(bytes) / 1_048_576
        if mb >= 1024 { return String(format: "%.1f GB", mb / 1024) }
        return "\(Int(mb.rounded())) MB"
    }
}
