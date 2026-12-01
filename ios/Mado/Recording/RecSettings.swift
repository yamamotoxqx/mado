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

/// ライブ映像 (プレビュー) の画質 (SPEC 3.4。既定 1080p60)。カメラの映像より大きくはしない (拡大しない)。
/// 720p30 / 720p60 は PC の設定の窓からだけ選ぶ (iPhone の設定は 1080p30 / 1080p60 / 4K30 の 3 つ。`iPhoneChoices`)
enum PreviewQuality: String, CaseIterable, Codable {
    case p720x30 = "720p30", p720x60 = "720p60", p1080x30 = "1080p30", p1080x60 = "1080p60", k4x30 = "4k30"
    static let iPhoneChoices: [PreviewQuality] = [.p1080x30, .p1080x60, .k4x30]
    /// Wi-Fi で使える画質。ほかを選んでいても Wi-Fi のあいだは 1080p30 に下げる (USB に戻れば選んだ画質に戻る。SPEC 3.4)
    static let wifiChoices: Set<PreviewQuality> = [.p720x30, .p720x60, .p1080x30]
    func capped(wifi: Bool) -> PreviewQuality { wifi && !Self.wifiChoices.contains(self) ? .p1080x30 : self }
    /// 短い辺
    var shortSide: Int { switch self { case .p720x30, .p720x60: return 720; case .k4x30: return 2160; default: return 1080 } }
    var fps: Int { self == .p1080x60 || self == .p720x60 ? 60 : 30 }
    /// 自動のビットレート (bps)。PC のビューアーの目安 (common.js の LIVE_AUTO) と同じ
    var bitrate: Int {
        switch self {
        case .p720x30: return 3_000_000; case .p720x60: return 4_000_000
        case .p1080x30: return 6_000_000; case .p1080x60: return 10_000_000; case .k4x30: return 20_000_000
        }
    }
    var label: String { self == .k4x30 ? "4K30" : rawValue }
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
    var webcam: PreviewQuality = .p1080x60
    /// 背面レンズの切り替え: smooth = ズームをなめらかに動かす / instant = すぐ (SPEC 3.1。既定 smooth。録画中も変えられる)
    var lensSwitch: String = "smooth"
    /// 録画のビットレート (Mbps)。0 は自動 (SPEC 3.2。PC の設定の窓で選ぶ。録画中は変えない)
    var bitrateMbps: Int = 0
    /// ライブ映像のビットレート (Mbps)。0 は自動 (SPEC 3.4。PC の設定の窓で選ぶ)
    var liveBitrateMbps: Int = 0

    var smoothLens: Bool { lensSwitch != "instant" }

    static let fpsChoices = [24, 30, 60]
    static let bitrateChoices = [0, 20, 35, 50, 70, 100]
    static let liveBitrateChoices = [0, 2, 4, 6, 10, 20]

    /// 自動ビットレート (bps)。4K30 ≒ 45Mbps, 4K60 ≒ 70Mbps (SPEC 3.2)。PC の common.js の autoRecMbps と同じ式
    var autoBitrate: Int {
        let base: Double = [.p720: 10, .p1080: 20, .k4: 45][resolution] ?? 20
        let f = fps > 30 ? 1.55 : 1.0
        let c = codec == .h264 ? 1.4 : 1.0
        return Int(base * f * c * 1_000_000)
    }
    /// 録画に使うビットレート (bps)
    var bitrate: Int { bitrateMbps > 0 ? bitrateMbps * 1_000_000 : autoBitrate }
    /// ライブ映像に使うビットレート (bps)。自動は実際の画質 (Wi-Fi で下げたあと) から
    func liveBitrate(wifi: Bool) -> Int { liveBitrateMbps > 0 ? liveBitrateMbps * 1_000_000 : webcam.capped(wifi: wifi).bitrate }

    /// 録画中に変えられない項目が違うか
    func recordingKeysDiffer(from o: RecSettings) -> Bool {
        resolution != o.resolution || fps != o.fps || codec != o.codec || stabilization != o.stabilization
            || orientation != o.orientation || audio != o.audio || bitrateMbps != o.bitrateMbps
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
        bitrateMbps = (try? c.decode(Int.self, forKey: .bitrateMbps)) ?? d.bitrateMbps
        liveBitrateMbps = (try? c.decode(Int.self, forKey: .liveBitrateMbps)) ?? d.liveBitrateMbps
    }

    // MARK: PC との受け渡し
    var asConfig: [String: Any] {
        ["resolution": resolution.rawValue, "fps": fps, "codec": codec.rawValue, "deviceId": deviceId,
         "stabilization": stabilization, "orientation": orientation, "audio": audio, "torch": torch, "webcam": webcam.rawValue,
         "lensSwitch": lensSwitch, "bitrate": bitrateMbps, "liveBitrate": liveBitrateMbps]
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
        if let v = (c["bitrate"] as? NSNumber)?.intValue, Self.bitrateChoices.contains(v) { s.bitrateMbps = v }
        if let v = (c["liveBitrate"] as? NSNumber)?.intValue, Self.liveBitrateChoices.contains(v) { s.liveBitrateMbps = v }
        return s
    }
}
