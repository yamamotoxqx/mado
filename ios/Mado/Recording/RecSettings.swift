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

/// Webカメラ用 (プレビュー) の画質 (SPEC 3.4。既定 720p・30fps・3Mbps)
enum PreviewQuality: String, CaseIterable, Codable {
    case p540 = "540p30", p720 = "720p30", p1080 = "1080p30", p720x60 = "720p60"
    /// 短い辺
    var shortSide: Int { switch self { case .p540: return 540; case .p720, .p720x60: return 720; case .p1080: return 1080 } }
    var fps: Int { self == .p720x60 ? 60 : 30 }
    var bitrate: Int { switch self { case .p540: return 2_000_000; case .p720: return 3_000_000; case .p720x60: return 5_000_000; case .p1080: return 6_000_000 } }
    var label: String { "\(shortSide)p" }
}

/// 録画の設定。PC と共有する (SPEC 4 config)。録画中は解像度・fps・形式・手ぶれ補正・向き・音声を変えない。
struct RecSettings: Codable, Equatable {
    var resolution: Resolution = .p1080
    var fps: Int = 30
    var codec: VideoCodec = .hevc
    var deviceId: String = "back-wide"
    var stabilization: String = "off"   // off / standard / cinematic (既定オフ。SPEC 3.1)
    var orientation: String = "landscape"
    var audio: Bool = true
    var torch: Bool = false
    var webcam: PreviewQuality = .p720
    /// 背面レンズの切り替え: smooth = ズームをなめらかに動かす / instant = すぐ (SPEC 3.1。既定 smooth。録画中も変えられる)
    var lensSwitch: String = "smooth"

    var smoothLens: Bool { lensSwitch != "instant" }

    static let fpsChoices = [24, 30, 60]

    /// 自動ビットレート (bps)。4K30 ≒ 45Mbps, 4K60 ≒ 70Mbps (SPEC 3.2)
    var bitrate: Int {
        let base: Double = [.p720: 10, .p1080: 20, .k4: 45][resolution] ?? 20
        let f = fps > 30 ? 1.55 : 1.0
        let c = codec == .h264 ? 1.4 : 1.0
        return Int(base * f * c * 1_000_000)
    }

    /// 録画中に変えられない項目が違うか
    func recordingKeysDiffer(from o: RecSettings) -> Bool {
        resolution != o.resolution || fps != o.fps || codec != o.codec || stabilization != o.stabilization
            || orientation != o.orientation || audio != o.audio
    }

    // MARK: 保存
    private static let key = "recSettings"
    static func load() -> RecSettings {
        guard let d = UserDefaults.standard.data(forKey: key), var s = try? JSONDecoder().decode(RecSettings.self, from: d) else { return RecSettings() }
        s.torch = false   // ライトは起動時は消しておく
        return s
    }
    func save() { if let d = try? JSONEncoder().encode(self) { UserDefaults.standard.set(d, forKey: Self.key) } }

    init() {}
    init(from decoder: Decoder) throws {
        // 項目が増えても前の保存データを読めるように (無い項目は既定値)
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let d = RecSettings()
        resolution = (try? c.decode(Resolution.self, forKey: .resolution)) ?? d.resolution
        fps = (try? c.decode(Int.self, forKey: .fps)) ?? d.fps
        codec = (try? c.decode(VideoCodec.self, forKey: .codec)) ?? d.codec
        deviceId = (try? c.decode(String.self, forKey: .deviceId)) ?? d.deviceId
        stabilization = (try? c.decode(String.self, forKey: .stabilization)) ?? d.stabilization
        orientation = (try? c.decode(String.self, forKey: .orientation)) ?? d.orientation
        audio = (try? c.decode(Bool.self, forKey: .audio)) ?? d.audio
        torch = (try? c.decode(Bool.self, forKey: .torch)) ?? d.torch
        webcam = (try? c.decode(PreviewQuality.self, forKey: .webcam)) ?? d.webcam
        lensSwitch = (try? c.decode(String.self, forKey: .lensSwitch)) ?? d.lensSwitch
    }

    // MARK: PC との受け渡し
    var asConfig: [String: Any] {
        ["resolution": resolution.rawValue, "fps": fps, "codec": codec.rawValue, "deviceId": deviceId,
         "stabilization": stabilization, "orientation": orientation, "audio": audio, "torch": torch, "webcam": webcam.rawValue,
         "lensSwitch": lensSwitch]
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
        if let v = c["torch"] as? Bool { s.torch = v }
        if let v = c["webcam"] as? String, let q = PreviewQuality(rawValue: v) { s.webcam = q }
        if let v = c["lensSwitch"] as? String, ["smooth", "instant"].contains(v) { s.lensSwitch = v }
        return s
    }
}
