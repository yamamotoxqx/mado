import AVFoundation
import SwiftUI
import UIKit

/// 画面の状態と各部品の結線
@MainActor
final class AppModel: ObservableObject {
    enum Phase { case launch, permission, denied, main }

    @Published var phase: Phase = .launch
    @Published var connected = false
    @Published var settings = RecSettings.load()
    @Published var actual = CameraActual()
    @Published var recStartedAt: Date?
    @Published var pendingBytes: Int64 = 0
    @Published var notice: String?          // 撮影画面のカード (空き容量など)
    @Published var lastError: String?
    @Published var dimmed = false
    @Published var wifiAddress: String?
    @Published var listenerError: String?
    @Published var showSettings = false
    @Published var now = Date()
    /// PC にプレビューを送っているか (撮影画面の「PC表示 720p」)
    @Published var previewActive = false

    let outbox: Outbox
    let camera: CameraController
    let server: CameraServer

    private var recId: String?
    private var timer: Timer?
    private var previewChannel = false
    private var previewWanted = true   // サーバーの {type:"preview", enabled}。ビューアーが 1 つも無ければ false
    private var started = false
    private var savedBrightness: CGFloat = 0.5

    static let minFreeBytes: Int64 = 2 * 1024 * 1024 * 1024

    var isRecording: Bool { recStartedAt != nil }
    var cameras: [CameraOption] { camera.options }
    /// 撮影画面を出すか (つながっている / 録画中 / 未送信が残っている)
    var showsCamera: Bool { connected || isRecording || pendingBytes > 0 }

    init() {
        outbox = Outbox()
        camera = CameraController(outbox: outbox)
        server = CameraServer(outbox: outbox)
        pendingBytes = outbox.pendingBytes

        camera.onActual = { [weak self] a in self?.actualChanged(a) }
        camera.onError = { [weak self] e in self?.lastError = e }
        server.onConnectedChange = { [weak self] c in
            guard let self else { return }
            self.connected = c
            if c { self.lastError = nil; self.previewWanted = true }
            self.camera.logEvent(["type": "connection", "state": c ? "connected" : "lost", "by": "iphone"])
        }
        server.onPreviewChannel = { [weak self] on in self?.previewChannel = on; self?.updatePreview() }
        server.onMessage = { [weak self] m in self?.handle(m) }
        server.onListenerError = { [weak self] e in self?.listenerError = e }
        // プレビュー: エンコード → 送信。送信側で捨てたら次はキーフレーム
        let encoder = camera.preview
        camera.preview.onFrame = { [weak server] f in server?.sendPreview(f) }
        server.onNeedKeyframe = { [weak encoder] in encoder?.requestKeyframe() }
        NotificationCenter.default.addObserver(forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.thermalChanged() }
        }
        updateHello()
    }

    // MARK: 起動と許可 (SPEC 8)

    func finishLaunch() {
        routeByPermission()
    }

    func routeByPermission() {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: enterMain()
        case .notDetermined: phase = .permission
        default: phase = .denied
        }
    }

    /// 「許可する」: カメラ → マイク → ローカルネットワーク (待ち受けを始めると iOS が聞く) の順に確認を出す
    func requestPermissions() {
        Task {
            _ = await AVCaptureDevice.requestAccess(for: .video)
            if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
                _ = await AVCaptureDevice.requestAccess(for: .audio)
            }
            routeByPermission()
        }
    }

    func openSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
    }

    private func enterMain() {
        phase = .main
        guard !started else { camera.startIfNeeded(); return }
        started = true
        if AVCaptureDevice.authorizationStatus(for: .audio) != .authorized { settings.audio = false }
        UIApplication.shared.isIdleTimerDisabled = true
        camera.apply(settings)
        server.start()
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-madoDumpFormats") { camera.dumpFormats() }
        #endif
        wifiAddress = DeviceInfo.wifiAddress
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.tick() }
        }
    }

    // MARK: 毎秒

    private func tick() {
        now = Date()
        pendingBytes = outbox.pendingBytes
        previewActive = server.previewStats.fps > 0
        if !connected { wifiAddress = DeviceInfo.wifiAddress }
        if isRecording, DeviceInfo.freeBytes < Self.minFreeBytes {
            stopRecording()
            notice = "空き容量が2GBを切ったため録画を止めました"
        }
        if connected { server.sendJSON(statusJSON()) }
    }

    // MARK: 録画

    func toggleRecording() {
        isRecording ? stopRecording() : startRecording()
    }

    func startRecording() {
        guard !isRecording else { return }
        if DeviceInfo.freeBytes < Self.minFreeBytes {
            notice = "空き容量が2GB未満のため録画できません"
            return
        }
        notice = nil
        let f = DateFormatter()
        f.dateFormat = "yyyyMMdd-HHmmss"
        f.locale = Locale(identifier: "en_US_POSIX")
        let id = "\(f.string(from: Date()))-\(UUID().uuidString.prefix(6))"
        recId = id
        recStartedAt = Date()
        camera.startRecording(recId: id)
        if connected { server.sendJSON(statusJSON()) }
    }

    func stopRecording() {
        guard isRecording else { return }
        camera.stopRecording()
        recStartedAt = nil
        recId = nil
        if connected { server.sendJSON(statusJSON()) }
    }

    // MARK: 設定

    /// iPhone で設定を変えた (録画中はカメラ切替・ライト・Webカメラの画質だけ)
    func update(_ change: (inout RecSettings) -> Void) {
        var s = settings
        change(&s)
        fixTorch(&s)
        guard s != settings else { return }
        if isRecording, s.recordingKeysDiffer(from: settings) { return }
        settings = s
        s.save()
        camera.apply(s)
        updatePreview()
        server.sendJSON(["type": "config", "config": s.asConfig])
    }

    func selectCamera(_ id: String) { update { $0.deviceId = id } }

    func toggleTorch() { update { $0.torch.toggle() } }

    /// 今のカメラにライトが無ければ消す (前面など)
    private func fixTorch(_ s: inout RecSettings) {
        if s.torch, camera.option(s.deviceId)?.hasTorch != true { s.torch = false }
    }

    var currentCameraHasTorch: Bool { camera.option(settings.deviceId)?.hasTorch == true }

    /// 接続待ちの「切り替え」: 単体レンズと前面を順に
    func cycleCamera() {
        let list = cameras.filter(\.isSingleLens)
        guard !list.isEmpty else { return }
        let i = list.firstIndex { $0.id == settings.deviceId } ?? -1
        selectCamera(list[(i + 1) % list.count].id)
    }

    /// PC からの設定。録画中は録画の項目を変えない。最後に iPhone の実際の設定を送り返す (設定を 1 つに保つ。SPEC 4)
    private func applyRemoteConfig(_ c: [String: Any]) {
        var s = settings.merged(with: c, cameraIds: Set(cameras.map(\.id)))
        if isRecording {
            s.resolution = settings.resolution; s.fps = settings.fps; s.codec = settings.codec
            s.stabilization = settings.stabilization; s.orientation = settings.orientation; s.audio = settings.audio
        }
        fixTorch(&s)
        if s != settings {
            settings = s
            s.save()
            camera.apply(s)
            updatePreview()
        }
        server.sendJSON(["type": "config", "config": s.asConfig])
    }

    // MARK: プレビュー (SPEC 3.4)

    private func updatePreview() {
        camera.setPreview(enabled: previewChannel && previewWanted, quality: settings.webcam)
    }

    // MARK: 発熱 (SPEC 3.1)

    private func thermalChanged() {
        camera.logEvent(["type": "thermal", "state": DeviceInfo.thermal])
        let t = ProcessInfo.processInfo.thermalState
        if (t == .serious || t == .critical) && settings.torch {
            update { $0.torch = false }
            notice = "高温のためライトを消しました"
        }
        if connected { server.sendJSON(statusJSON()) }
    }

    private func actualChanged(_ a: CameraActual) {
        actual = a
        if connected { server.sendJSON(statusJSON()) }
    }

    // MARK: 黒画面 (SPEC 8)

    func dim() {
        savedBrightness = UIScreen.main.brightness
        UIScreen.main.brightness = 0
        dimmed = true
    }

    func undim() {
        UIScreen.main.brightness = savedBrightness
        dimmed = false
    }

    // MARK: バックグラウンド

    func scenePhaseChanged(_ p: ScenePhase) {
        switch p {
        case .background:
            outbox.spillAll()   // 落とされても tmp から続きを送れるように
            if dimmed { UIScreen.main.brightness = savedBrightness }
        case .active:
            if phase == .denied || phase == .permission { routeByPermission() }
            if dimmed { UIScreen.main.brightness = 0 }
        default: break
        }
    }

    // MARK: 通信

    private func handle(_ m: [String: Any]) {
        switch m["type"] as? String {
        case "config":
            if let c = m["config"] as? [String: Any] { applyRemoteConfig(c) }
        case "record":
            (m["action"] as? String) == "stop" ? stopRecording() : startRecording()
        case "keyframe":
            camera.preview.requestKeyframe()
        case "preview":
            previewWanted = (m["enabled"] as? Bool) ?? true
            updatePreview()
        case "dim":
            if (m["on"] as? Bool) ?? true { if !dimmed { dim() } } else if dimmed { undim() }
        default: break
        }
    }

    private func updateHello() {
        let cams: [[String: Any]] = cameras.map {
            ["id": $0.id, "label": $0.label, "detail": $0.detail, "position": $0.position == .front ? "front" : "back",
             "hasTorch": $0.hasTorch, "modes": $0.modes]
        }
        server.setHello(["type": "hello", "app": "mado-ios", "version": DeviceInfo.appVersion, "device": DeviceInfo.modelName,
                         "model": DeviceInfo.machine, "cameras": cams])
    }

    private func statusJSON() -> [String: Any] {
        var recording: Any = NSNull()
        if let id = recId, let t = recStartedAt { recording = ["recId": id, "startedAt": Int(t.timeIntervalSince1970 * 1000)] }
        let p = server.previewStats
        return [
            "type": "status",
            "actual": ["width": actual.width, "height": actual.height, "frameRate": actual.fps, "stabilization": actual.stabilization,
                       "lens": actual.lens, "zoom": Double(actual.zoom), "focal35": actual.focal35, "rotation": actual.rotation, "seamless": actual.seamless],
            "caps": ["width": actual.maxWidth, "frameRate": actual.maxFps],
            "camera": actual.cameraId,
            "codec": settings.codec.rawValue,
            "recording": recording,
            "pendingBytes": outbox.pendingBytes,
            "transport": "wifi",
            "thermal": DeviceInfo.thermal,
            "torch": actual.torch,
            "dimmed": dimmed,
            "preview": ["width": p.width, "height": p.height, "fps": (p.fps * 10).rounded() / 10, "kbps": Int(p.kbps),
                        "dropped": p.dropped, "rttMs": Int(p.rttMs.rounded()), "quality": settings.webcam.rawValue],
            "freeBytes": DeviceInfo.freeBytes,
            "error": lastError ?? NSNull(),
        ]
    }

    // MARK: 表示用

    var recElapsed: String { Fmt.duration(recStartedAt.map { now.timeIntervalSince($0) } ?? 0) }

    var formatBadge: String {
        let h = min(actual.width, actual.height)
        let res = h >= 2160 ? "4K" : h > 0 ? "\(h)p" : settings.resolution.label
        let fps = actual.fps > 0 ? Int(actual.fps.rounded()) : settings.fps
        return "\(res) · \(fps)fps"
    }
}
