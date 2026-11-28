import Foundation

enum Resolution: String, CaseIterable, Codable {
    case p720 = "720p", p1080 = "1080p", k4 = "4k"
    /// 横向きの寸法
    var size: (w: Int, h: Int) {
        switch self { case .p720: return (1280, 720); case .p1080: return (1920, 1080); case .k4: return (3840, 2160) }
    }
    var label: String { self == .k4 ? "4K" : rawValue }
}

enum VideoCodec: String, CaseIterable, Codable {
    case hevc, h264
    var label: String { self == .hevc ? "HEVC（小さい）" : "H.264（互換性）" }
}

/// 録画の設定。PC と共有する (SPEC 4 config)。録画中は変更しない。
struct RecSettings: Codable, Equatable {
    var resolution: Resolution = .p1080
    var fps: Int = 30
    var codec: VideoCodec = .hevc
    var deviceId: String = "back-wide"
    var stabilization: String = "off"   // off / standard / cinematic (既定オフ。SPEC 3.1)
    var orientation: String = "landscape"
    var audio: Bool = true

    static let fpsChoices = [24, 30, 60]

    /// 自動ビットレート (bps)。4K30 ≒ 45Mbps, 4K60 ≒ 70Mbps (SPEC 3.2)
    var bitrate: Int {
        let base: Double = [.p720: 10, .p1080: 20, .k4: 45][resolution] ?? 20
        let f = fps > 30 ? 1.55 : 1.0
        let c = codec == .h264 ? 1.4 : 1.0
        return Int(base * f * c * 1_000_000)
    }

    // MARK: 保存
    private static let key = "recSettings"
    static func load() -> RecSettings {
        guard let d = UserDefaults.standard.data(forKey: key), let s = try? JSONDecoder().decode(RecSettings.self, from: d) else { return RecSettings() }
        return s
    }
    func save() { if let d = try? JSONEncoder().encode(self) { UserDefaults.standard.set(d, forKey: Self.key) } }

    // MARK: PC との受け渡し
    var asConfig: [String: Any] {
        ["resolution": resolution.rawValue, "fps": fps, "codec": codec.rawValue, "deviceId": deviceId,
         "stabilization": stabilization, "orientation": orientation, "audio": audio]
    }

    /// サーバーの config を取り込む。知らない値は近いものに丸めるか無視する
    func merged(with c: [String: Any], cameraIds: Set<String>) -> RecSettings {
        var s = self
        if let r = c["resolution"] as? String, let v = Resolution(rawValue: r) { s.resolution = v }
        if let f = (c["fps"] as? NSNumber)?.intValue {
            s.fps = Self.fpsChoices.min(by: { abs($0 - f) < abs($1 - f) }) ?? 30
        }
        if let k = c["codec"] as? String { s.codec = k == "h264" ? .h264 : .hevc }
        if let d = c["deviceId"] as? String, cameraIds.contains(d) { s.deviceId = d }
        if let v = c["stabilization"] as? String, ["off", "standard", "cinematic"].contains(v) { s.stabilization = v }
        if let v = c["orientation"] as? String, ["landscape", "portrait"].contains(v) { s.orientation = v }
        if let v = c["audio"] as? Bool { s.audio = v }
        return s
    }
}
