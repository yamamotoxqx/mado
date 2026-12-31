import AVFoundation
import SwiftUI
import UIKit

/// 画面の状態と各部品の結線
@MainActor
final class AppModel: ObservableObject {
    enum Phase { case launch, welcome, permission, denied, main }

    @Published var phase: Phase = .launch
    @Published var connected = false
    /// 今の接続が USB か (false = Wi-Fi)
    @Published var viaUSB = false
    @Published var settings = RecSettings.load()
    @Published var actual = CameraActual()
    /// ズーム (今の倍率・範囲・ボタン。SPEC 3.1)
    @Published var zoom = ZoomState()
    /// 2 本指でズームしているあいだ (離して 1 秒まで) 目盛りを出す
    @Published var zoomRuler = false
    private var pinchBase: Double?
    private var rulerTask: Task<Void, Never>?
    /// PC と最後にやりとりした倍率。PC から違う値が来たときだけ動かす (動いている途中に、ほかの設定と一緒に古い倍率が届いても戻さない)
    private var sharedZoom: Double?
    @Published var recStartedAt: Date? {
        didSet { server.setRecording(recStartedAt != nil); updatePairingAllowed() }
    }
    @Published var pendingBytes: Int64 = 0
    /// 撮影画面のカード (空き容量など)。出すときは showNotice を通す (知らせるだけのものは数秒で消す)
    @Published var notice: String? {
        didSet { if notice == nil { noticeHideTask?.cancel(); noticeHideTask = nil } }
    }
    private var noticeHideTask: Task<Void, Never>?
    private var noticeSerial = 0
    @Published var lastError: String?
    @Published var dimmed = false
    @Published var wifiAddress: String?
    @Published var listenerError: String?
    @Published var showSettings = false
    /// 接続待ちの「共有」のシート
    @Published var showShare = false
    private var pairingTask: Task<Void, Never>?
    /// ペアリング中に出す 6 桁 (SPEC 4.1)。接続待ちの画面だけ
    @Published var pairing: PairPrompt?
    /// 保存した PC (設定の一覧) と、今つながっている PC の ID
    @Published var savedPCs: [SavedPC] = []
    @Published var connectedPC: String?
    /// 前の版の PC が Wi-Fi でつなごうとしている (接続待ちの画面に出す)
    @Published var oldPC = false
    private var oldPCTask: Task<Void, Never>?
    @Published var now = Date()
    /// PC にプレビューを送っているか (撮影画面の「PC表示 720p」)
    @Published var previewActive = false
    /// 使い方 (接続待ち・設定・ようこそから開くシート)
    @Published var showGuide = false
    /// 発熱 (SPEC 3.1)。.serious 以上でカードを出す
    @Published var thermal = ProcessInfo.processInfo.thermalState
    @Published var thermalCardDismissed = false
    /// この iPhone の名前 (任意)。hello.device で PC に送る (SPEC 3.5)
    @Published var deviceName: String = UserDefaults.standard.string(forKey: "deviceName") ?? "" {
        didSet {
            UserDefaults.standard.set(deviceName, forKey: "deviceName")
            updateHello()
            updateService()
            if connected { server.sendJSON(helloJSON()) }
        }
    }
    /// 使い方で選んでいる PC の種類 (前回選んだものを覚える)
    @Published var guideOS: GuideOS = GuideOS(rawValue: UserDefaults.standard.string(forKey: "guideOS") ?? "") ?? .mac {
        didSet { UserDefaults.standard.set(guideOS.rawValue, forKey: "guideOS") }
    }
    /// 最後につながった PC のアドレス (共有する URL に使う)
    private var pcHost: String? = UserDefaults.standard.string(forKey: "pcHost")

    let outbox: Outbox
    let camera: CameraController
    let server: CameraServer

    /// つながっていないあいだに iPhone で変えた共有設定の項目。次につないだときは iPhone の値を優先する (SPEC 4)
    private var offlineKeys = Set(UserDefaults.standard.stringArray(forKey: "offlineKeys") ?? []) {
        didSet { if offlineKeys != oldValue { UserDefaults.standard.set(offlineKeys.sorted(), forKey: "offlineKeys") } }
    }
    /// 今の接続で PC の設定を受け取ったか (受け取るまでに変えた分も offlineKeys に入れる)
    private var configSynced = false

    private var recId: String?
    private var timer: Timer?
    private var previewChannel = false
    private var transportKnown = false
    private var previewWanted = true   // サーバーの {type:"preview", enabled}。ビューアーが 1 つも無ければ false
    @Published private var previewSmall = false   // {type:"preview", size:"small"}
    private var started = false
    private var savedBrightness: CGFloat = 0.5

    static let minFreeBytes: Int64 = 2 * 1024 * 1024 * 1024

    var isRecording: Bool { recStartedAt != nil }
    var cameras: [CameraOption] { camera.options }
    /// 撮影画面を出すか (つながっている / 録画中 / 未送信が残っている)
    var showsCamera: Bool { connected || isRecording || pendingBytes > 0 || debugCamera }
    /// DEBUG ビルドの -madoScreen camera / settings: つながっていなくても撮影画面を出す (スクリーンショット用)
    @Published var debugCamera = false
    /// つながっている Mado サーバーのバージョン「1.0.0 (12)」(channel で届く。設定の足元に出す)
    @Published var serverVersion: String?

    init() {
        // Keychain はアプリを消しても残る。installId が無い = 入れてから初めての起動なら、鍵を消してから始める (SPEC 4.1)
        let store = KeychainPairs(freshInstall: UserDefaults.standard.string(forKey: "installId") == nil)
        outbox = Outbox()
        camera = CameraController(outbox: outbox)
        server = CameraServer(outbox: outbox, store: store)
        pendingBytes = outbox.pendingBytes
        // 前の版の設定には倍率が無い: 選んでいたレンズの倍率にする
        if settings.zoom <= 0 { settings.zoom = camera.option(settings.deviceId)?.factor ?? 1 }
        if !settings.isFront { settings.backZoom = settings.zoom }
        camera.place(settings.deviceId, zoom: settings.zoom)
        camera.onZoom = { [weak self] z in self?.zoomChanged(z) }
        camera.onZoomSettled = { [weak self] id, f in self?.zoomSettled(id, f) }

        camera.onActual = { [weak self] a in self?.actualChanged(a) }
        camera.onError = { [weak self] e in self?.lastError = e }
        // 録画の開始時刻は、録画の形式に戻したあと最初のフレームが入った時刻にする (SPEC 3.4)
        camera.onRecordingStarted = { [weak self] at in
            guard let self, self.recStartedAt != nil else { return }
            self.recStartedAt = at
            if self.connected { self.server.sendJSON(self.statusJSON()) }
        }
        server.onConnectedChange = { [weak self] c in
            guard let self else { return }
            self.connected = c
            self.configSynced = false
            if !c { self.group = Group(); self.previewSmall = false; self.serverVersion = nil; self.camera.zoomDrive(0) }
            if c { self.lastError = nil; self.previewWanted = true; self.oldPC = false }
            self.updatePairingAllowed()
            self.camera.logEvent(["type": "connection", "state": c ? "connected" : "lost", "by": "iphone"])
            self.undimIfWaiting()
        }
        server.onTransport = { [weak self] usb in
            guard let self, self.viaUSB != usb || !self.transportKnown else { return }
            self.viaUSB = usb; self.transportKnown = true
            self.updatePreview()   // 経路が変わったら使える画質を決め直す (SPEC 3.4)
        }
        server.onPeer = { [weak self] host in
            self?.pcHost = host
            UserDefaults.standard.set(host, forKey: "pcHost")
        }
        server.onPreviewChannel = { [weak self] on in self?.previewChannel = on; self?.updatePreview() }
        server.onMessage = { [weak self] m in self?.handle(m) }
        server.onPairing = { [weak self] p in
            guard let self else { return }
            self.pairingTask?.cancel()
            // 設定や使い方を開いていても数字が見えるように閉じる (閉じ終わる前に次のシートは出せないので、少し待つ)
            guard p != nil, self.showSettings || self.showGuide || self.showShare else { self.pairing = p; return }
            self.showSettings = false; self.showGuide = false; self.showShare = false
            self.pairingTask = Task { [weak self] in
                try? await Task.sleep(for: .seconds(0.7))
                if !Task.isCancelled { self?.pairing = p }
            }
        }
        server.onSaved = { [weak self] list, connected in
            self?.savedPCs = list.sorted { $0.lastUsed > $1.lastUsed }
            self?.connectedPC = connected
        }
        server.onNewPC = { [weak self] name in self?.showNotice(String(localized: "「\(name)」を保存しました"), autoHide: true) }
        server.onOldPC = { [weak self] in self?.showOldPC() }
        server.loadSaved()
        server.onListenerError = { [weak self] e in self?.listenerError = e }
        // プレビュー: エンコード → 送信。送信側で捨てたら次はキーフレーム
        let encoder = camera.preview
        camera.preview.onFrame = { [weak server] f in server?.sendPreview(f) }
        server.onNeedKeyframe = { [weak encoder] in encoder?.requestKeyframe() }
        NotificationCenter.default.addObserver(forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.thermalChanged() }
        }
        updateHello()
        updateService()
    }

    /// Bonjour の TXT に載せる表示名 (PC の「見つかった iPhone」に出る)。名前を付けていなければ機種名
    private func updateService() {
        let name = deviceName.trimmingCharacters(in: .whitespacesAndNewlines)
        server.setServiceInfo(id: DeviceInfo.installId, name: name.isEmpty ? DeviceInfo.modelName : name)
    }

    // MARK: 起動と許可 (SPEC 8)

    /// 起動画面のあと。初回だけようこそを挟む (SPEC 8: 起動画面 → ようこそ → 許可 → 接続待ち)
    func finishLaunch() {
        #if DEBUG
        if debugScreen() { return }
        #endif
        if UserDefaults.standard.bool(forKey: "seenWelcome") { routeByPermission() } else { phase = .welcome }
    }

    #if DEBUG
    /// スクリーンショット用 (DEBUG ビルドのみ): 起動引数 -madoScreen welcome|permission|denied|connect|connect-settings|pairing|guide|camera|quality|recording|settings|group|group-rec|group-settings|identify で、その画面を直接出す。
    /// 言語は -AppleLanguages "(en)" で変えられる
    private func debugScreen() -> Bool {
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: "-madoScreen"), i + 1 < args.count else { return false }
        switch args[i + 1] {
        case "welcome": phase = .welcome
        case "permission": phase = .permission
        case "denied": phase = .denied
        case "connect": enterMain()
        case "connect-settings": enterMain(); showSettings = true
        case "pairing": enterMain(); pairing = PairPrompt(pcName: "MacBook Pro", code: "482913")
        case "guide": enterMain(); showGuide = true
        case "camera", "quality": debugCamera = true; enterMain()
        case "recording": debugCamera = true; enterMain(); recStartedAt = Date(timeIntervalSinceNow: -754)
        case "settings": debugCamera = true; enterMain(); showSettings = true
        case "group": debugCamera = true; enterMain(); group = Group(count: 3, recording: 0, webcam: true)
        case "group-rec": debugCamera = true; enterMain(); group = Group(count: 3, recording: 3, webcam: true); recStartedAt = Date(timeIntervalSinceNow: -754)
        case "group-settings": debugCamera = true; enterMain(); group = Group(count: 3); showSettings = true
        case "identify": debugCamera = true; enterMain(); identify()
        default: return false
        }
        return true
    }
    #endif

    /// ようこその「はじめる」
    func finishWelcome() {
        UserDefaults.standard.set(true, forKey: "seenWelcome")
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

    /// フィードバックのフォーム (事前入力つき)。フォームが未設定なら nil (行を出さない。SPEC 9.3)
    var feedbackURL: URL? {
        Links.feedbackURL(app: "iPhone \(DeviceInfo.versionLabel)", device: DeviceInfo.feedbackDevice,
                          connection: connected ? (viaUSB ? "USB" : "Wi-Fi") : String(localized: "未接続"))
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
        applyCamera()
        updatePairingAllowed()
        server.start()
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-madoDumpFormats") { camera.dumpFormats() }
        #endif
        startFakeThermalIfNeeded()
        wifiAddress = DeviceInfo.wifiAddress
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.tick() }
        }
    }

    // MARK: ペアリング (SPEC 4.1)

    /// 数字を出してよいのは、接続待ちの画面を見ているあいだだけ
    private func updatePairingAllowed() {
        server.setPairingAllowed(phase == .main && started && !showsCamera && !inBackground)
    }
    private var inBackground = false

    func cancelPairing() { server.cancelPairing() }
    func forgetPC(_ pcId: String) { server.forget(pcId: pcId) }

    /// 前の版の PC は 2 秒ごとに試してくるので、来なくなって 10 秒で消す
    private func showOldPC() {
        oldPC = true
        oldPCTask?.cancel()
        oldPCTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(10))
            if !Task.isCancelled { self?.oldPC = false }
        }
    }

    // MARK: お知らせ

    /// 撮影画面のお知らせカードを出す。autoHide のものは 4 秒で消す (出すたびにそこから 4 秒)。
    /// 録画が止まった・始められなかったなど大事なものは autoHide: false (× を押すまで残す)
    func showNotice(_ text: String, autoHide: Bool) {
        noticeHideTask?.cancel()
        noticeHideTask = nil
        noticeSerial += 1
        notice = text
        guard autoHide else { return }
        let serial = noticeSerial
        noticeHideTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled, let self, self.noticeSerial == serial else { return }
            withAnimation(.easeOut(duration: 0.25)) { self.notice = nil }
        }
    }

    // MARK: 毎秒

    private func tick() {
        now = Date()
        pendingBytes = outbox.pendingBytes
        undimIfWaiting()
        updatePairingAllowed()
        previewActive = server.previewStats.fps > 0
        if !connected { wifiAddress = DeviceInfo.wifiAddress }
        if isRecording, DeviceInfo.freeBytes < Self.minFreeBytes {
            stopRecording()
            showNotice(String(localized: "空き容量が2GBを切ったため録画を止めました"), autoHide: false)
        }
        if connected { server.sendJSON(statusJSON()) }
    }

    // MARK: 録画

    func toggleRecording() {
        // 2 台以上: PC に頼んで全台を一緒に動かす。1 秒返事がなければ、この iPhone だけ (SPEC 14.2)
        guard connected, group.count > 1 else { isRecording ? stopRecording() : startRecording(); return }
        guard recRequest == nil else { return }
        let start = !isRecording
        server.sendJSON(["type": "record-request", "action": start ? "start" : "stop", "by": "user"])
        recRequest = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled, let self else { return }
            self.recRequest = nil
            if start { self.startRecording() } else { self.stopRecording() }
        }
    }
    private var recRequest: Task<Void, Never>?

    /// `take`: PC から届いた、この 1 回の録画の ID と台数。撮影情報に入れて返す
    func startRecording(take: [String: Any]? = nil) {
        guard !isRecording else { return }
        if DeviceInfo.freeBytes < Self.minFreeBytes {
            showNotice(String(localized: "空き容量が2GB未満のため録画できません"), autoHide: false)
            if connected { server.sendJSON(["type": "record-failed", "reason": "storage"]) }
            return
        }
        notice = nil
        let f = DateFormatter()
        f.dateFormat = "yyyyMMdd-HHmmss"
        f.locale = Locale(identifier: "en_US_POSIX")
        let id = "\(f.string(from: Date()))-\(UUID().uuidString.prefix(6))"
        recId = id
        recStartedAt = Date()   // 最初のフレームが入ったら onRecordingStarted で合わせ直す
        // 先にカメラを録画の形式に戻してから録画する (ライブ映像のために上げていることがある。SPEC 3.4)
        appliedCapture = settings
        camera.startRecording(recId: id, settings: settings, take: take)
        updatePreview()   // Wi-Fi で 1080p60 なら録画の開始と同時に 1080p30 に (録画の送信を優先)
        if connected { server.sendJSON(statusJSON()) }
    }

    func stopRecording() {
        guard isRecording else { return }
        camera.stopRecording()
        recStartedAt = nil
        recId = nil
        updatePreview()   // 録画を止めたら選んでいた画質に戻す (録画の形式で足りなければカメラもライブ映像に合わせて上げる)
        if connected { server.sendJSON(statusJSON()) }
    }

    // MARK: 設定

    /// iPhone で設定を変えた (録画中はカメラ切替・ライト・ライブ映像の画質だけ)
    /// `force`: 発熱で画質を下げるときだけ、録画中でも録画の項目を変える (part が分かれる。SPEC 3.1)
    /// `auto`: 人ではなく iPhone が変えた (発熱)。この iPhone だけのことで、共通の設定には書き戻さない (SPEC 14.5)
    func update(force: Bool = false, auto: Bool = false, _ change: (inout RecSettings) -> Void) {
        var s = settings
        change(&s)
        fixTorch(&s)
        if !force { limitForThermal(&s) }
        guard s != settings else { return }
        if isRecording, !force, s.recordingKeysDiffer(from: settings) { return }
        // ライブ映像: 録画中・Wi-Fi は 4K30 を選べない。Wi-Fi で録画中は 1080p60 も (SPEC 3.4)
        if !force, s.webcam != settings.webcam, liveDisabled.contains(s.webcam) { return }
        let keys = s.changedKeys(from: settings)
        if !configSynced, !auto { offlineKeys.formUnion(keys.subtracting(["torch"])) }
        if keys.contains("resolution") || keys.contains("fps") { heatLimited = auto }
        setSettings(s)
        if auto { sendConfig() } else { sendConfig(changed: keys) }
    }

    /// 設定を当てる。カメラか倍率が変わったら、そこへ動かす
    private func setSettings(_ s: RecSettings) {
        let moves = s.deviceId != settings.deviceId || s.zoom != settings.zoom
        settings = s
        s.save()
        if moves { camera.place(s.deviceId, zoom: s.zoom) }
        applyCamera(force: true)
        updatePreview()
    }

    /// 今の設定を PC に送る。`changed`: 人が変えた項目 (PC はこれだけを共通の設定に入れる)。無ければ PC の設定を当てた結果・自動で変えた値。
    /// `offline`: つながっていないあいだに変えた分
    private func sendConfig(changed: Set<String>? = nil, offline: Bool = false) {
        sharedZoom = settings.zoom
        var m: [String: Any] = ["type": "config", "config": settings.asConfig, "by": changed == nil ? "device" : "user"]
        if let changed { m["changed"] = changed.sorted() }
        if offline { m["offline"] = true }
        server.sendJSON(m)
    }

    /// 発熱で画質を下げたまま。人が画質を変えるまで、PC から届くほかの変更では戻さない
    private var heatLimited = false
    /// 複数の iPhone がつながっているときの様子 (SPEC 14.8)。PC から届く
    struct Group: Equatable { var count = 1, recording = 0, webcam = false }
    @Published var group = Group()
    /// 画面に出す名前。付けていなければ機種名
    var shownName: String {
        let n = deviceName.trimmingCharacters(in: .whitespacesAndNewlines)
        return n.isEmpty ? DeviceInfo.modelName : n
    }
    /// PC の「iPhone に名前を表示」: 名前を大きく 3 秒出す。黒画面なら、そのあいだだけ明るくする
    @Published var identifying = false
    private var identifyTask: Task<Void, Never>?
    func identify() {
        identifyTask?.cancel()
        identifying = true
        if dimmed { UIScreen.main.brightness = savedBrightness }
        identifyTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled, let self else { return }
            self.identifying = false
            if self.dimmed, !self.inBackground { UIScreen.main.brightness = 0 }
        }
    }

    // MARK: カメラとズーム (SPEC 3.1)

    var hasBothSides: Bool { cameras.contains { $0.position == .front } && cameras.contains { $0.position == .back } }

    /// 前面⇄背面。背面は前の倍率に戻り、前面は 1× から
    func selectSide(front: Bool) {
        guard front != settings.isFront else { return }
        update { s in
            if front { s.backZoom = self.zoom.factor; s.deviceId = "front"; s.zoom = 1 }
            else { s.zoom = s.backZoom; s.deviceId = ZoomMath.lens(for: s.zoom, in: self.camera.lenses) }
        }
    }
    func flipCamera() { selectSide(front: !settings.isFront) }

    /// ズームのボタン。今の範囲のボタンを押すと、そのレンズの倍率に戻る
    func zoomButton(_ stop: Double) { camera.zoom(to: stop, live: false) }
    /// VoiceOver の上下のスワイプ
    func zoomStep(up: Bool) { camera.zoom(to: ZoomMath.next(zoom.factor, up: up, min: zoom.min, max: zoom.max), live: false) }

    /// 2 本指。始めたときの倍率 × 指の広がり
    func pinch(_ scale: Double) {
        if pinchBase == nil { pinchBase = zoom.factor }
        rulerTask?.cancel()
        if !zoomRuler { withAnimation(.easeOut(duration: 0.15)) { zoomRuler = true } }
        camera.zoom(to: (pinchBase ?? 1) * scale, live: true)
    }
    func pinchEnded() {
        pinchBase = nil
        rulerTask?.cancel()
        rulerTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1))
            if !Task.isCancelled { withAnimation(.easeOut(duration: 0.25)) { self?.zoomRuler = false } }
        }
    }

    private func zoomChanged(_ z: ZoomState) {
        zoom = z
        guard connected else { return }
        server.sendJSON(z.moving ? ["type": "zoom-state", "factor": ZoomMath.round2(z.factor)] : statusJSON())
    }

    /// 止まって 0.5 秒たった倍率を保存して、PC にも送る
    private func zoomSettled(_ id: String, _ f: Double) {
        var s = settings
        s.deviceId = id
        s.zoom = f
        if !s.isFront { s.backZoom = f }
        guard s != settings else { return }
        if !configSynced { offlineKeys.formUnion(["deviceId", "zoom"]) }
        settings = s
        s.save()
        appliedCapture = captureSettings   // カメラはもうこの倍率なので、当て直さない
        sendConfig(changed: ["deviceId", "zoom"])
    }

    func toggleTorch() { update { $0.torch.toggle() } }

    /// 今のカメラにライトが無ければ消す (前面など)
    private func fixTorch(_ s: inout RecSettings) {
        if s.torch, camera.option(s.deviceId)?.hasTorch != true { s.torch = false }
        // 高温のあいだはライトをつけない (つけている状態は thermalChanged で消す)
        if s.torch, !settings.torch, isHot { s.torch = false; showNotice(String(localized: "高温のためライトは使えません"), autoHide: true) }
    }

    var isCritical: Bool { thermal == .critical }
    /// critical のあいだは 4K・60fps に上げられない (自動で下げた直後に戻すとすぐ止まるため。serious は制限しない。SPEC 3.1)
    func limitForThermal(_ s: inout RecSettings) {
        guard isCritical else { return }
        var refused = false
        if s.resolution == .k4, settings.resolution != .k4 { s.resolution = settings.resolution; refused = true }
        if s.fps > 30, s.fps > settings.fps { s.fps = settings.fps; refused = true }
        if refused { lastError = String(localized: "高温のため4K・60fpsは使えません") }
    }

    /// 撮影画面の画質ボタン (SPEC 8.1)。使えない組み合わせは今のカメラの modes で決める
    private var cameraModes: [String] { camera.option(settings.deviceId)?.modes ?? [] }
    func canUse(_ r: Resolution) -> Bool { RecSettings.fps(for: r, keeping: settings.fps, modes: cameraModes) != nil }
    func canUse(fps: Int) -> Bool { cameraModes.isEmpty || cameraModes.contains("\(settings.resolution.rawValue)\(fps)") }
    /// 解像度を変える。今の fps がその解像度に無ければ、fps も一緒に変える
    func selectResolution(_ r: Resolution) {
        guard let f = RecSettings.fps(for: r, keeping: settings.fps, modes: cameraModes) else { return }
        // 高温で 4K を断るときは、fps も変えない (断るのは update の limitForThermal)
        let refused = isCritical && r == .k4 && settings.resolution != .k4
        update { $0.resolution = r; if !refused { $0.fps = f } }
    }

    var isHot: Bool { thermal == .serious || thermal == .critical }
    var showsThermalCard: Bool { isHot && !thermalCardDismissed }
    /// 1080p・30fps より重い設定か (下げるボタンを出すか)
    var canLowerQuality: Bool { settings.resolution == .k4 || settings.fps > 30 }

    /// 「1080p・30fpsに下げる」。録画中でも下げる (録画は同じ録画のまま新しい part で続く)
    func lowerQuality(auto: Bool = false) {
        // 2 台以上のときは、押しても熱いこの iPhone だけ下げる
        update(force: true, auto: auto || group.count > 1) { s in
            if s.resolution == .k4 { s.resolution = .p1080 }
            if s.fps > 30 { s.fps = 30 }
        }
        thermalCardDismissed = true
    }

    var currentCameraHasTorch: Bool { camera.option(settings.deviceId)?.hasTorch == true }

    /// PC からの設定。録画中は録画の項目を変えない。最後に iPhone の実際の設定を送り返す (設定を 1 つに保つ。SPEC 4)
    /// `changed`: 変わった項目 (つながった直後は無い = 全部)
    private func applyRemoteConfig(_ c: [String: Any], changed: [String]?) {
        var s = settings.merged(with: c, cameraIds: Set(cameras.map(\.id)))
        // つながっていないあいだに変えた項目は iPhone の値にして送り返す
        if !offlineKeys.isEmpty { s = s.overlaying(offlineKeys, from: settings) }
        let z = (c["zoom"] as? NSNumber)?.doubleValue
        s = s.placingCamera(from: settings, hasZoom: z != nil || offlineKeys.contains("zoom"),
                            takeZoom: !configSynced || z != sharedZoom, lenses: camera.lenses)
        if isRecording {
            s.resolution = settings.resolution; s.fps = settings.fps; s.codec = settings.codec
            s.stabilization = settings.stabilization; s.orientation = settings.orientation; s.audio = settings.audio
            s.bitrateMbps = settings.bitrateMbps
        }
        if heatLimited {
            if let changed, changed.contains("resolution") || changed.contains("fps") { heatLimited = false }
            else { s.resolution = settings.resolution; s.fps = settings.fps }
        }
        let want = (s.resolution, s.fps)
        fixTorch(&s)
        limitForThermal(&s)
        if want != (s.resolution, s.fps) { heatLimited = true }
        if s != settings { setSettings(s) }
        if offlineKeys.isEmpty { sendConfig() } else { sendConfig(changed: offlineKeys, offline: true) }
        configSynced = true
        offlineKeys = []
    }

    // MARK: プレビュー (SPEC 3.4)

    /// ライブ映像の画質を決め直す。カメラの形式 (captureSettings) も合わせて決め直す
    /// 実際に送るライブ映像の画質。PC で小さく出しているときは 720p30
    var sentQuality: PreviewQuality { previewSmall ? .p720x30 : liveQuality }
    private func updatePreview() {
        let q = liveQuality
        let on = previewChannel && previewWanted
        let sent = sentQuality   // 小さくするのは送る映像だけ。カメラの形式は選んだ画質のまま (SPEC 14.7)
        camera.setPreview(enabled: on, quality: sent, bitrate: previewSmall ? sent.bitrate : settings.liveBitrate(for: q))
        holdLiveCamera(on)
        applyCamera()
    }

    /// ライブ映像のためにカメラを上げてよいか。PC に映像を送り始めたらすぐ true、送らなくなったら liveCameraHold 秒たってから false。
    /// ビューアーを開き直す・Mac のカメラがつなぎ直す・preview の接続がつながり直すなどの短い途切れのたびに
    /// カメラの形式を変える (映像が止まる・レンズが切り替わる音がする・露出が合わせ直しになる) のを避ける (SPEC 3.4)
    private var liveCameraWanted = false
    private var liveCameraOff: DispatchWorkItem?
    static let liveCameraHold: TimeInterval = 10
    private func holdLiveCamera(_ on: Bool) {
        if on {
            liveCameraOff?.cancel(); liveCameraOff = nil
            liveCameraWanted = true
        } else if liveCameraWanted, liveCameraOff == nil {
            let w = DispatchWorkItem { [weak self] in
                guard let self else { return }
                self.liveCameraOff = nil
                self.liveCameraWanted = false
                self.applyCamera()
            }
            liveCameraOff = w
            DispatchQueue.main.asyncAfter(deadline: .now() + Self.liveCameraHold, execute: w)
        }
    }

    /// カメラを動かす形式 (SPEC 3.4)。録画していないあいだは、実際に流すライブ映像 (liveQuality) に録画の形式が足りなければ、
    /// カメラをライブ映像に合わせて上げる (PreviewQuality.captureMode。例: 録画 1080p30 + ライブ映像 1080p60 → 1080p60、4K30 → 4K30)。
    /// liveQuality は Wi-Fi で録画中・高温では下がるので、下がればカメラも規則どおり戻る。録画中は上げない (録画の形式のまま)。
    /// PC に映像を送っていないあいだも上げない (電池・発熱。送らなくなってから 10 秒待って戻す。holdLiveCamera)。レンズ・手ぶれ補正などほかの値は録画の設定のまま。
    /// settings (保存する値・PC に送る config) は変えない
    var captureSettings: RecSettings {
        var c = settings
        if let m = liveCaptureMode { c.resolution = m.resolution; c.fps = m.fps }
        return c
    }
    /// ライブ映像のためにカメラを上げている形式 (上げていなければ nil)
    private var liveCaptureMode: (resolution: Resolution, fps: Int)? {
        guard !isRecording && liveCameraWanted else { return nil }
        return liveQuality.captureMode(resolution: settings.resolution, fps: settings.fps)
    }
    /// ライブ映像のためにカメラの形式を録画の設定から変えているか (撮影画面のバッジは録画の設定を出し、設定の「実際: …」は出さない)
    var liveDrivesCamera: Bool { liveCaptureMode != nil }

    /// 最後にカメラに当てた形式 (同じなら当て直さない)
    private var appliedCapture: RecSettings?
    /// カメラに今の形式を当てる。`force`: 設定を変えたとき (レンズ・ライトなど形式以外も当てる)
    private func applyCamera(force: Bool = false) {
        guard started else { return }   // 起動前 (enterMain より前) は当てない
        let c = captureSettings
        guard force || c != appliedCapture else { return }
        appliedCapture = c
        camera.apply(settings, capture: c)
    }

    /// Wi-Fi でつながっているか (つながっていないときは制限しない)
    var onWifi: Bool { connected && !viaUSB }
    private var liveState: (quality: PreviewQuality, note: LiveNote?) {
        settings.webcam.live(wifi: onWifi, recording: isRecording, hot: isHot)
    }
    /// 実際に流すライブ映像の画質 (選んだ画質 settings.webcam は変えない。SPEC 3.4)
    var liveQuality: PreviewQuality { liveState.quality }
    /// 自動で下げているときの注意書き (いつ元に戻るか)。下げていなければ nil
    var liveNote: String? { liveState.note.map { Str.liveBack($0, settings.webcam.label) } }
    /// 今は選べないライブ映像の画質 (iPhone の設定のセグメント)
    var liveDisabled: Set<PreviewQuality> {
        var s: Set<PreviewQuality> = []
        if isRecording || onWifi { s.insert(.k4x30) }
        if isRecording && onWifi { s.insert(.p1080x60) }
        return s
    }

    // MARK: 発熱 (SPEC 3.1)

    /// 今の発熱状態。DEBUG ビルドでは `-madoFakeThermal serious` のように起動引数で強制できる
    /// (`serious>critical` なら serious にして 15 秒後に critical。カードと自動ダウンの確認用)
    private var fakeThermal: ProcessInfo.ThermalState?
    private var currentThermal: ProcessInfo.ThermalState { fakeThermal ?? ProcessInfo.processInfo.thermalState }

    static func thermalName(_ t: ProcessInfo.ThermalState) -> String {
        switch t { case .nominal: return "nominal"; case .fair: return "fair"; case .serious: return "serious"; case .critical: return "critical"; @unknown default: return "unknown" }
    }

    private func startFakeThermalIfNeeded() {
        #if DEBUG
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: "-madoFakeThermal"), i + 1 < args.count else { return }
        func state(_ n: Substring) -> ProcessInfo.ThermalState? {
            switch n { case "fair": return .fair; case "serious": return .serious; case "critical": return .critical; case "nominal": return .nominal; default: return nil }
        }
        let steps = args[i + 1].split(separator: ">").compactMap(state)
        print("[Mado] fakeThermal 引数=\(args[i + 1]) 段=\(steps.map { Self.thermalName($0) })")
        for (k, st) in steps.enumerated() {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1 + Double(k) * 15) { [weak self] in
                self?.fakeThermal = st
                self?.thermalChanged()
            }
        }
        #endif
    }

    private func thermalChanged() {
        let t = currentThermal
        #if DEBUG
        print("[Mado] thermalChanged → \(Self.thermalName(t)) 設定=\(settings.resolution.rawValue)\(settings.fps) 下げられる=\(canLowerQuality)")
        #endif
        camera.logEvent(["type": "thermal", "state": Self.thermalName(t)])
        let was = thermal
        thermal = t
        updatePreview()   // 高温 (serious 以上) のあいだライブ映像は 1080p30 まで
        if t == .nominal || t == .fair { thermalCardDismissed = false }
        if t == .serious || t == .critical {
            if was != .serious && was != .critical { thermalCardDismissed = false }
            if settings.torch {
                update { $0.torch = false }
                showNotice(String(localized: "高温のためライトを消しました"), autoHide: true)
            }
        }
        // .critical は自動で 1080p・30fps に下げて知らせる (SPEC 3.1)
        if t == .critical, was != .critical, canLowerQuality {
            lowerQuality(auto: true)
            thermalCardDismissed = false
            showNotice(String(localized: "高温のため1080p・30fpsに下げました"), autoHide: true)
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

    /// 接続待ちの画面に戻るとき (切断・録画も未送信も無い) は黒画面を解く。
    /// 録画中か未送信が残っているあいだは、撮影画面のままなので黒画面も続ける
    private func undimIfWaiting() {
        if dimmed && !showsCamera { undim() }
    }

    // MARK: バックグラウンド

    func scenePhaseChanged(_ p: ScenePhase) {
        switch p {
        case .background:
            inBackground = true
            updatePairingAllowed()
            outbox.spillAll()   // 落とされても tmp から続きを送れるように
            if dimmed { UIScreen.main.brightness = savedBrightness }
            // バックグラウンドでは iOS がハードウェアエンコーダーを無効にする。ライブ映像のエンコーダーは戻ったら作り直す (SPEC 3.4)
            camera.preview.reset()
        case .active:
            inBackground = false
            updatePairingAllowed()
            if phase == .denied || phase == .permission { routeByPermission() }
            camera.preview.requestKeyframe()
            if dimmed { UIScreen.main.brightness = 0 }
        default: break
        }
    }

    // MARK: 通信

    private func handle(_ m: [String: Any]) {
        if m["type"] as? String == "channel" {
            // Mado サーバーのバージョン (設定の足元。SPEC 4・9.2)
            if let v = m["version"] as? String, !v.isEmpty {
                let b = m["build"] as? String ?? ""
                serverVersion = b.isEmpty ? v : "\(v) (\(b))"
            }
            return
        }
        switch m["type"] as? String {
        case "config":
            if let c = m["config"] as? [String: Any] { applyRemoteConfig(c, changed: m["changed"] as? [String]) }
        case "group":
            let g = Group(count: max(1, (m["count"] as? NSNumber)?.intValue ?? 1), recording: (m["recording"] as? NSNumber)?.intValue ?? 0, webcam: m["webcam"] as? Bool ?? false)
            if g != group { group = g }
        case "record":
            recRequest?.cancel(); recRequest = nil
            switch m["action"] as? String {
            case "stop": stopRecording()
            case "start": startRecording(take: m["take"] as? [String: Any])
            default: break
            }
        case "clock":
            if let t = m["t"] { server.sendJSON(["type": "clock", "t": t, "at": Date().timeIntervalSince1970 * 1000]) }
        case "zoom":
            if let d = (m["dir"] as? NSNumber)?.intValue { camera.zoomDrive(d) }
            else if let to = (m["to"] as? NSNumber)?.doubleValue, to >= 0.1, to <= 20 { camera.zoom(to: to, live: m["live"] as? Bool ?? false) }
        case "keyframe":
            camera.preview.requestKeyframe()
        case "preview":
            previewWanted = (m["enabled"] as? Bool) ?? true
            previewSmall = m["size"] as? String == "small"
            updatePreview()
        case "set-name":
            if let n = m["name"] as? String { deviceName = String(n.prefix(40)) }
        case "identify":
            identify()
        case "dim":
            if (m["on"] as? Bool) ?? true { if !dimmed { dim() } } else if dimmed { undim() }
        default: break
        }
    }

    private func updateHello() {
        server.setHello(helloJSON())
    }

    private func helloJSON() -> [String: Any] {
        let cams: [[String: Any]] = cameras.map {
            ["id": $0.id, "label": $0.label, "detail": $0.detail, "position": $0.position == .front ? "front" : "back",
             "hasTorch": $0.hasTorch, "modes": $0.modes]
        }
        let name = deviceName.trimmingCharacters(in: .whitespacesAndNewlines)
        var hello: [String: Any] = ["type": "hello", "app": "mado-ios", "version": DeviceInfo.appVersion, "build": DeviceInfo.appBuild, "model": DeviceInfo.machine, "cameras": cams,
                                    "id": DeviceInfo.installId, "features": ["zoom", "multi"], "caps": ["codecs": VideoCodec.allCases.map(\.rawValue)]]
        if !name.isEmpty { hello["device"] = name }   // 未設定なら送らない (PC 側が USB は lockdown の名前、Wi-Fi は「iPhone」を出す)
        return hello
    }

    // MARK: 共有 (SPEC 8.2)

    /// 接続待ちの「共有」で送る文。PC のアドレスが分かっていれば、PC のビューアーをそのまま開ける URL。分からなければ iPhone の IP だけ
    var shareText: String? {
        guard let ip = wifiAddress else { return nil }
        if let pc = pcHost { return "http://\(pc):8080/viewer?iphone=\(ip)" }
        return ip
    }

    private func statusJSON() -> [String: Any] {
        var recording: Any = NSNull()
        if let id = recId, let t = recStartedAt { recording = ["recId": id, "startedAt": Int(t.timeIntervalSince1970 * 1000)] }
        let p = server.previewStats
        var status: [String: Any] = [
            "type": "status",
            "actual": ["width": actual.width, "height": actual.height, "frameRate": actual.fps, "stabilization": actual.stabilization,
                       "lens": actual.lens, "zoom": Double(actual.zoom), "focal35": actual.focal35, "rotation": actual.rotation, "seamless": actual.seamless],
            "caps": ["width": actual.maxWidth, "frameRate": actual.maxFps],
            "camera": actual.cameraId,
            "zoom": zoom.json,
            "codec": settings.codec.rawValue,
            "recording": recording,
            "pendingBytes": outbox.pendingBytes,
            "transport": viaUSB ? "usb" : "wifi",
            "thermal": Self.thermalName(thermal),
            "torch": actual.torch,
            "dimmed": dimmed,
            "preview": ["width": p.width, "height": p.height, "fps": (p.fps * 10).rounded() / 10, "kbps": Int(p.kbps),
                        "dropped": p.dropped, "rttMs": Int(p.rttMs.rounded()), "quality": liveQuality.rawValue],
            "freeBytes": DeviceInfo.freeBytes,
            "error": lastError ?? NSNull(),
        ]
        if heatLimited {
            status["limitedBy"] = "thermal"
            status["limited"] = ["resolution": settings.resolution.rawValue, "fps": settings.fps] as [String: Any]
        }
        return status
    }

    // MARK: 表示用

    var recElapsed: String { Fmt.duration(recStartedAt.map { now.timeIntervalSince($0) } ?? 0) }

    /// 撮影画面のバッジ = 録画される画質。録画していないあいだライブ映像のためにカメラを上げているときは録画の設定を出す
    var formatBadge: String {
        if liveDrivesCamera { return "\(settings.resolution.label) · \(settings.fps)fps" }
        let h = min(actual.width, actual.height)
        let res = h >= 2160 ? "4K" : h > 0 ? "\(h)p" : settings.resolution.label
        let fps = actual.fps > 0 ? Int(actual.fps.rounded()) : settings.fps
        return "\(res) · \(fps)fps"
    }
}
