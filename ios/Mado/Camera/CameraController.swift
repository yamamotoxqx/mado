import AVFoundation
import UIKit

/// 選べるカメラ (SPEC 3.1: 機種で見つかったものだけ)
struct CameraOption: Identifiable, Equatable {
    let id: String          // back-ultrawide / back-wide / back-tele / back-auto / front
    let label: String       // 超広角 など
    let detail: String      // 0.5× など
    let position: AVCaptureDevice.Position
    let hasTorch: Bool
    let uniqueID: String    // 使う AVCaptureDevice (背面レンズは自動切替カメラ 1 台を共有)
    let zoom: CGFloat       // そのレンズにする videoZoomFactor (単体カメラは 1)
    /// 録画・プレビューで使える 解像度×fps (例 "4k60")
    let modes: [String]
    /// 撮影画面の切替に出すか (単体レンズと前面だけ。自動切替は設定で選ぶ。SPEC 8.1)
    var isSingleLens: Bool { id != "back-auto" }
}

/// レンズ切り替えのズームの動き (SPEC 3.1)。見た目はここを調整する
enum LensZoom {
    /// 0.5×⇄1× (1 段) にかける時間 (秒)。0.3〜0.4 くらい
    static let duration = 0.35
    /// 短い距離 (途中の折り返しなど) の下限・長い距離 (超広角⇄望遠など) の上限
    static let minDuration = 0.15
    static let maxDuration = 0.6
    /// 0 → 1 の進み具合のカーブ (easeInOutCubic: 最初ゆっくり、途中で加速、最後はすっと止まる)
    static func curve(_ t: Double) -> Double {
        t < 0.5 ? 4 * t * t * t : 1 - pow(-2 * t + 2, 3) / 2
    }
}

private struct ZoomAnim {
    let device: AVCaptureDevice
    let from: CGFloat
    let to: CGFloat
    let start: CFTimeInterval
    let duration: Double
    var current: CGFloat
}

/// 実際に効いている値 (status で PC に返す)
struct CameraActual: Equatable {
    var width = 0
    var height = 0
    var fps: Double = 0
    var stabilization = "off"
    var cameraId = ""
    var lens = ""
    var zoom: CGFloat = 1
    var focal35 = 0
    var torch = false
    var rotation = 0
    /// 背面レンズの切り替えがズームだけで済むか (自動切替カメラを使っているか)
    var seamless = false
    var maxWidth = 0
    var maxFps: Double = 0
}

/// AVCaptureSession と録画・プレビュー (SPEC 3.1・3.2・3.4)。
/// 設定の変更は sessionQueue、フレームの処理は outputQueue で行う。
///
/// レンズの切り替え (SPEC 3.1):
/// - 背面のレンズ同士は、自動切替カメラ (builtInTripleCamera / builtInDualWideCamera / builtInDualCamera) を 1 台として使い、
///   videoZoomFactor だけを変える。入力もフォーマットも変わらないので、録画は同じファイルで続く。
/// - 前面⇄背面は入力を差し替える。解像度・fps が同じなら同じファイルで続ける (切り替え中は映像が少し止まる)。
/// - part を分けるのは、届いたフレームの寸法か fps が今のファイルと違うとき (= 解像度・fps・形式の変更、または切り替え先で同じ形式が使えないとき)。
final class CameraController: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate, AVCaptureAudioDataOutputSampleBufferDelegate {
    let session = AVCaptureSession()
    let preview = PreviewEncoder()
    private let sessionQueue = DispatchQueue(label: "mado.session")
    private let outputQueue = DispatchQueue(label: "mado.output", qos: .userInitiated)
    private let videoOutput = AVCaptureVideoDataOutput()
    private let audioOutput = AVCaptureAudioDataOutput()
    private var videoInput: AVCaptureDeviceInput?
    private var audioInput: AVCaptureDeviceInput?
    private var devices: [String: AVCaptureDevice] = [:]   // option id → device
    /// 背面レンズの単体カメラ。自動切替カメラで要求した形式が使えないとき (iPhone 11 の 4K60 など) だけ使う
    private var physical: [String: AVCaptureDevice] = [:]
    private var modeCache: [String: [String]] = [:]       // uniqueID → modes
    private let outbox: Outbox

    private(set) var options: [CameraOption] = []

    /// 実際の値が変わった (メインスレッド)
    var onActual: ((CameraActual) -> Void)?
    /// 中断の開始/終了 (メインスレッド)
    var onInterrupted: ((Bool) -> Void)?
    /// 録画系のエラー (メインスレッド)
    var onError: ((String) -> Void)?
    /// 録画の最初のフレームが入った時刻 (メインスレッド。録画の開始時刻をこれに合わせる)
    var onRecordingStarted: ((Date) -> Void)?

    // 設定の状態 (sessionQueue でだけ触る)
    private var applied: RecSettings?
    private var rotationCoordinator: AVCaptureDevice.RotationCoordinator?
    private var rotationObservation: NSKeyValueObservation?
    private var lastLandscapeAngle: CGFloat = 0
    private var lastPortraitAngle: CGFloat = 90
    private var rotationAngle: CGFloat = 0
    private var actual = CameraActual()
    /// レンズ切り替えのズームの動きの状態 (LensZoom)
    private var zoomAnim: ZoomAnim?          // sessionQueue でだけ触る
    private lazy var zoomLink: CADisplayLink = {
        let l = CADisplayLink(target: self, selector: #selector(zoomTick))
        l.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        l.isPaused = true
        l.add(to: .main, forMode: .common)
        return l
    }()

    // 録画の状態 (outputQueue でだけ触る)
    private var recId: String?
    private var part = 0
    private var writer: SegmentWriter?
    private var recSettings = RecSettings()
    private var currentFps = 30
    private var audioAvailable = false
    private var snapshot = CameraActual()          // 今の撮影情報 (記録用)
    private var samplingDevice: AVCaptureDevice?
    private var sampler: DispatchSourceTimer?
    private var lastSample: [String: Double] = [:]
    private var lastSampleAt: CFTimeInterval = 0
    private var lastActiveLens = ""
    /// 録画の開始直後、この寸法・fps のフレームが来るまで最初の part を作らない (startRecording)
    private var waitDims: (w: Int, h: Int)?
    private var waitFps = 0
    private var waitUntil: CFTimeInterval = 0
    /// 直前の映像フレームの時刻 (フレームの間隔から実際の fps を見る)
    private var lastVideoPTS: CMTime = .invalid

    init(outbox: Outbox) {
        self.outbox = outbox
        super.init()
        discover()
        let nc = NotificationCenter.default
        nc.addObserver(self, selector: #selector(interrupted(_:)), name: AVCaptureSession.wasInterruptedNotification, object: session)
        nc.addObserver(self, selector: #selector(interruptionEnded(_:)), name: AVCaptureSession.interruptionEndedNotification, object: session)
        nc.addObserver(self, selector: #selector(runtimeError(_:)), name: AVCaptureSession.runtimeErrorNotification, object: session)
    }

    // MARK: カメラの列挙

    private func discover() {
        let types: [AVCaptureDevice.DeviceType] = [
            .builtInUltraWideCamera, .builtInWideAngleCamera, .builtInTelephotoCamera,
            .builtInTripleCamera, .builtInDualWideCamera, .builtInDualCamera,
        ]
        let found = AVCaptureDevice.DiscoverySession(deviceTypes: types, mediaType: .video, position: .unspecified).devices
        func first(_ t: AVCaptureDevice.DeviceType, _ p: AVCaptureDevice.Position) -> AVCaptureDevice? {
            found.first { $0.deviceType == t && $0.position == p }
        }
        var list: [(CameraOption, AVCaptureDevice)] = []
        func add(_ id: String, _ label: String, _ detail: String, _ d: AVCaptureDevice?, zoom: CGFloat = 1, phys: AVCaptureDevice? = nil) {
            guard let d else { return }
            var modes = Self.modes(of: d)
            modeCache[d.uniqueID] = modes
            if let p = phys {
                physical[id] = p
                let pm = Self.modes(of: p)
                modeCache[p.uniqueID] = pm
                for m in pm where !modes.contains(m) { modes.append(m) }
            }
            list.append((CameraOption(id: id, label: label, detail: detail, position: d.position, hasTorch: d.hasTorch,
                                      uniqueID: d.uniqueID, zoom: zoom, modes: modes), d))
        }
        func times(_ z: CGFloat) -> String {
            let s = z == z.rounded() ? String(Int(z)) : String(format: "%.1f", z)
            return "\(s)×"
        }

        let virtual = first(.builtInTripleCamera, .back) ?? first(.builtInDualWideCamera, .back) ?? first(.builtInDualCamera, .back)
        if let v = virtual {
            let f = v.virtualDeviceSwitchOverVideoZoomFactors.map { CGFloat(truncating: $0) }
            var ultra: CGFloat?, wide: CGFloat = 1, tele: CGFloat?
            switch v.deviceType {
            case .builtInTripleCamera: ultra = 1; wide = f.first ?? 2; tele = f.count > 1 ? f[1] : nil
            case .builtInDualWideCamera: ultra = 1; wide = f.first ?? 2
            default: wide = 1; tele = f.first ?? 2   // builtInDualCamera (広角 + 望遠)
            }
            let pu = first(.builtInUltraWideCamera, .back), pw = first(.builtInWideAngleCamera, .back), pt = first(.builtInTelephotoCamera, .back)
            if let u = ultra { add("back-ultrawide", String(localized: "超広角"), times(u / wide), v, zoom: u, phys: pu) }
            add("back-wide", String(localized: "広角"), "1×", v, zoom: wide, phys: pw)
            if let t = tele { add("back-tele", String(localized: "望遠"), times(t / wide), v, zoom: t, phys: pt) }
            add("back-auto", String(localized: "自動切替"), String(localized: "ズームで自動選択"), v, zoom: wide, phys: pw)
        } else {
            // 自動切替カメラが無い機種 (背面が 1 つ) は単体カメラを使う
            add("back-ultrawide", String(localized: "超広角"), "0.5×", first(.builtInUltraWideCamera, .back))
            add("back-wide", String(localized: "広角"), "1×", first(.builtInWideAngleCamera, .back))
            add("back-tele", String(localized: "望遠"), "2×", first(.builtInTelephotoCamera, .back))
        }
        add("front", String(localized: "前面"), String(localized: "自撮り"), first(.builtInWideAngleCamera, .front))
        options = list.map { $0.0 }
        devices = Dictionary(uniqueKeysWithValues: list.map { ($0.0.id, $0.1) })
    }

    /// 使える 解像度×fps (8bit 4:2:0 のフォーマットで)
    static func modes(of d: AVCaptureDevice) -> [String] {
        var out: [String] = []
        for r in Resolution.allCases {
            for fps in RecSettings.fpsChoices {
                let ok = d.formats.contains { f in
                    let dim = CMVideoFormatDescriptionGetDimensions(f.formatDescription)
                    return Self.is8bit420(f) && Int(dim.width) == r.size.w && Int(dim.height) == r.size.h
                        && (f.videoSupportedFrameRateRanges.map(\.maxFrameRate).max() ?? 0) >= Double(fps)
                }
                if ok { out.append("\(r.rawValue)\(fps)") }
            }
        }
        return out
    }

    private static func is8bit420(_ f: AVCaptureDevice.Format) -> Bool {
        let sub = CMFormatDescriptionGetMediaSubType(f.formatDescription)
        return sub == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange || sub == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
    }

    func option(_ id: String) -> CameraOption? { options.first { $0.id == id } }

    // MARK: セッション

    /// 設定を当ててセッションを動かす (録画中のカメラ切替もここ。part を分けるかはフレームの寸法・fps で決める)
    /// `capture`: カメラを動かす形式。録画していないあいだは、ライブ映像に録画の形式が足りなければ録画の設定 `s` より上げる
    /// (例 1080p30 → 1080p60。AppModel.captureSettings。SPEC 3.4)。録画に使う値 (形式・ビットレートなど) は `s` のまま
    func apply(_ s: RecSettings, capture: RecSettings? = nil) {
        outputQueue.async { self.recSettings = s }
        // ライブ映像の画質は AppModel.updatePreview が経路 (Wi-Fi なら 1080p30 まで) を見て決める
        sessionQueue.async { self.configure(capture ?? s) }
    }

    /// プレビュー (ライブ映像) の有効/無効と画質・ビットレート (bps)
    func setPreview(enabled: Bool, quality: PreviewQuality, bitrate: Int) {
        preview.configure(enabled: enabled, quality: quality, bitrate: bitrate)
    }

    func stop() {
        sessionQueue.async { if self.session.isRunning { self.session.stopRunning() } }
    }

    func startIfNeeded() {
        sessionQueue.async { if !self.session.isRunning && self.videoInput != nil { self.session.startRunning() } }
    }

    private func configure(_ s: RecSettings) {
        let id = devices[s.deviceId] != nil ? s.deviceId : (devices["back-wide"] != nil ? "back-wide" : options.first?.id ?? "")
        guard var device = devices[id], let opt = option(id) else { report(String(localized: "カメラが見つかりません")); return }
        // 自動切替カメラで要求した形式が使えず、単体レンズなら使える → 単体レンズ (レンズ切替は入力の差し替えになる)
        var zoom = opt.zoom
        let mode = "\(s.resolution.rawValue)\(s.fps)"
        if device.isVirtualDevice, modeCache[device.uniqueID]?.contains(mode) != true,
           let p = physical[id], modeCache[p.uniqueID]?.contains(mode) == true {
            device = p
            zoom = 1
        }
        let prev = applied
        let prevId = actual.cameraId

        session.beginConfiguration()
        if session.sessionPreset != .inputPriority { session.sessionPreset = .inputPriority }

        var deviceChanged = false
        if videoInput?.device != device {
            if let old = videoInput { session.removeInput(old) }
            do {
                let input = try AVCaptureDeviceInput(device: device)
                if session.canAddInput(input) { session.addInput(input); videoInput = input; deviceChanged = true }
            } catch { report(String(localized: "カメラを開けません: \(error.localizedDescription)")) }
        }
        if s.audio, audioInput == nil, let mic = AVCaptureDevice.default(for: .audio), let input = try? AVCaptureDeviceInput(device: mic), session.canAddInput(input) {
            session.addInput(input)
            audioInput = input
        } else if !s.audio, let a = audioInput {
            session.removeInput(a)
            audioInput = nil
        }
        if !session.outputs.contains(videoOutput), session.canAddOutput(videoOutput) {
            videoOutput.alwaysDiscardsLateVideoFrames = false
            videoOutput.setSampleBufferDelegate(self, queue: outputQueue)
            session.addOutput(videoOutput)
        }
        if !session.outputs.contains(audioOutput), session.canAddOutput(audioOutput) {
            audioOutput.setSampleBufferDelegate(self, queue: outputQueue)
            session.addOutput(audioOutput)
        }

        // フォーマットと fps (同じなら触らない。触ると映像が一瞬止まる)
        let want = s.resolution.size
        let (format, fps) = Self.pickFormat(device: device, width: want.w, height: want.h, fps: s.fps)
        let dur = CMTime(value: 1, timescale: CMTimeScale(max(1, Int(fps.rounded()))))
        // 形式を変えると videoZoomFactor が 1 (自動切替カメラでは超広角) に戻る。そのあと なめらかなズームで戻すと、
        // 一瞬超広角に切り替わって (カチッという音・露出の合わせ直しで暗くなる) ズームして見える。録画の開始で形式を戻すときは
        // 最初の part にも入る。形式を変えたときは、ズームは動かさずにすぐ合わせる
        var formatChanged = false
        do {
            try device.lockForConfiguration()
            if let format, device.activeFormat != format { device.activeFormat = format; formatChanged = true }
            if device.activeVideoMinFrameDuration != dur || device.activeVideoMaxFrameDuration != dur {
                device.activeVideoMinFrameDuration = dur
                device.activeVideoMaxFrameDuration = dur
                formatChanged = true
            }
            if formatChanged { zoomAnim = nil }
            // レンズ = ズーム倍率 (自動切替カメラ)。レンズを選んだときは明るさ・距離での勝手な切り替えをしない
            if device.isVirtualDevice && device.primaryConstituentDeviceSwitchingBehavior != .unsupported {
                if id == "back-auto" {
                    if device.primaryConstituentDeviceSwitchingBehavior != .auto {
                        device.setPrimaryConstituentDeviceSwitchingBehavior(.auto, restrictedSwitchingBehaviorConditions: [])
                    }
                } else if device.primaryConstituentDeviceSwitchingBehavior != .restricted
                            || device.primaryConstituentDeviceRestrictedSwitchingBehaviorConditions != [] {
                    device.setPrimaryConstituentDeviceSwitchingBehavior(.restricted, restrictedSwitchingBehaviorConditions: [])
                }
            }
            let z = min(max(zoom, device.minAvailableVideoZoomFactor), device.maxAvailableVideoZoomFactor)
            applyZoom(z, to: device, smooth: s.smoothLens && !deviceChanged && !formatChanged)
            // ライト (前面・ライトの無いカメラでは消える)
            if device.hasTorch {
                let mode: AVCaptureDevice.TorchMode = s.torch ? .on : .off
                if device.torchMode != mode, device.isTorchModeSupported(mode), device.isTorchAvailable || mode == .off {
                    device.torchMode = mode
                }
            }
            device.unlockForConfiguration()
        } catch { report(String(localized: "カメラの設定に失敗: \(error.localizedDescription)")) }

        if deviceChanged || rotationCoordinator?.device != device { watchRotation(device) }
        configureConnection(s)
        session.commitConfiguration()

        // 実際の値
        let hasAudio = audioInput != nil
        let actualFps = Int((device.activeVideoMinFrameDuration.seconds > 0 ? 1 / device.activeVideoMinFrameDuration.seconds : 0).rounded())
        // フレームより先に fps を伝える (outputQueue は順番どおりに処理する)
        outputQueue.async { self.currentFps = actualFps; self.audioAvailable = hasAudio; self.samplingDevice = device }
        if !session.isRunning { session.startRunning() }
        applied = s
        updateActual(device: device, opt: opt, s: s)

        // 記録 (SPEC 3.2)
        if prevId != id {
            logEvent(["type": "lens", "camera": id, "label": opt.label, "zoom": opt.detail, "zoomFactor": Double(opt.zoom), "focal35": actual.focal35])
        }
        if let p = prev, p.torch != s.torch { logEvent(["type": "torch", "on": actual.torch]) }

        #if DEBUG
        let d = CMVideoFormatDescriptionGetDimensions(device.activeFormat.formatDescription)
        print("[Mado] camera=\(id) format=\(d.width)x\(d.height)@\(actualFps) zoom=\(device.videoZoomFactor) active=\(device.activePrimaryConstituent?.localizedName ?? "-")")
        #endif
    }

    /// レンズ切り替えのズーム (SPEC 3.1)。背面の自動切替カメラでは CADisplayLink で毎フレーム videoZoomFactor を更新し、
    /// イージング (LensZoom.curve) で倍率を補間する (ゆっくり動き出し、途中で加速し、すっと止まる)。
    /// フレームは途切れず、録画も同じファイルで続く。動いている途中で別のレンズが選ばれたら、今の倍率から新しい目標へ折り返す。
    /// lockForConfiguration 中 (sessionQueue) に呼ぶ。
    private func applyZoom(_ z: CGFloat, to device: AVCaptureDevice, smooth: Bool) {
        if let a = zoomAnim, a.device !== device { zoomAnim = nil }   // 別のカメラに替わった
        let current = device.videoZoomFactor
        let target = zoomAnim?.to ?? current
        guard abs(target - z) > 0.001 else { return }   // すでにその倍率 (へ向かっている)
        if smooth, device.isVirtualDevice, abs(current - z) > 0.05 {
            let octaves = abs(log2(Double(z / current)))
            // 0.5×⇄1× (1 段) で LensZoom.duration。途中からの折り返しなど短い距離は短くする
            let duration = min(max(LensZoom.duration * octaves, LensZoom.minDuration), LensZoom.maxDuration)
            zoomAnim = ZoomAnim(device: device, from: current, to: z, start: CACurrentMediaTime(), duration: duration, current: current)
            DispatchQueue.main.async { self.zoomLink.isPaused = false }
        } else {
            zoomAnim = nil
            device.videoZoomFactor = z
        }
    }

    /// 1 フレームぶん進める (ディスプレイリンクから sessionQueue で呼ぶ)
    private func stepZoom() {
        guard var a = zoomAnim else { DispatchQueue.main.async { self.zoomLink.isPaused = true }; return }
        let t = min(max((CACurrentMediaTime() - a.start) / a.duration, 0), 1)
        // 倍率は対数で補間する (段数が一定の速さで動いて見えるため)
        let z = t >= 1 ? a.to : a.from * CGFloat(pow(Double(a.to / a.from), LensZoom.curve(t)))
        do {
            try a.device.lockForConfiguration()
            a.device.videoZoomFactor = min(max(z, a.device.minAvailableVideoZoomFactor), a.device.maxAvailableVideoZoomFactor)
            a.device.unlockForConfiguration()
        } catch { zoomAnim = nil; return }
        a.current = z
        if t >= 1 {
            zoomAnim = nil
            DispatchQueue.main.async { self.zoomLink.isPaused = true }
            refreshActualAfterZoom()
        } else { zoomAnim = a }
    }

    @objc private func zoomTick() { sessionQueue.async { self.stepZoom() } }

    /// ズームが着いたあと、35mm 換算の焦点距離など actual を更新して PC に知らせる
    private func refreshActualAfterZoom() {
        guard let device = videoInput?.device, zoomAnim == nil, let opt = option(actual.cameraId), let s = applied else { return }
        updateActual(device: device, opt: opt, s: s)
    }

    /// 向き・手ぶれ補正・反転 (入力を差し替えるとつなぎ直されるので毎回当てる)
    private func configureConnection(_ s: RecSettings) {
        guard let c = videoOutput.connection(with: .video) else { return }
        let angle = targetAngle(s)
        if c.isVideoRotationAngleSupported(angle), c.videoRotationAngle != angle { c.videoRotationAngle = angle }
        rotationAngle = c.videoRotationAngle
        if c.isVideoMirroringSupported {
            c.automaticallyAdjustsVideoMirroring = false
            c.isVideoMirrored = false
        }
        if c.isVideoStabilizationSupported {
            let mode: AVCaptureVideoStabilizationMode = ["standard": .standard, "cinematic": .cinematic][s.stabilization] ?? .off
            if c.preferredVideoStabilizationMode != mode { c.preferredVideoStabilizationMode = mode }
        }
    }

    // MARK: 向き (横向きはどちらに持っても正立。SPEC 3.1)

    /// RotationCoordinator は端末の傾き (重力) から、水平に撮るための回転角を出す。画面が縦固定でも動く。
    private func watchRotation(_ device: AVCaptureDevice) {
        rotationObservation = nil
        let rc = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: nil)
        rotationCoordinator = rc
        rotationObservation = rc.observe(\.videoRotationAngleForHorizonLevelCapture, options: [.initial, .new]) { [weak self] _, _ in
            self?.sessionQueue.async { self?.rotationChanged() }
        }
    }

    /// 横向き設定なら 0/180 のどちらか、縦向き設定なら 90/270 のどちらか。端末を平らに置いた・縦にしたときは直前の向きを保つ
    private func targetAngle(_ s: RecSettings) -> CGFloat {
        if let a = rotationCoordinator?.videoRotationAngleForHorizonLevelCapture {
            let n = Int(a.rounded()) % 360
            if n == 0 || n == 180 { lastLandscapeAngle = CGFloat(n) }
            if n == 90 || n == 270 { lastPortraitAngle = CGFloat(n) }
        }
        return s.orientation == "portrait" ? lastPortraitAngle : lastLandscapeAngle
    }

    private func rotationChanged() {
        guard let s = applied, let c = videoOutput.connection(with: .video) else { return }
        let angle = targetAngle(s)
        guard c.videoRotationAngle != angle, c.isVideoRotationAngleSupported(angle) else { return }
        c.videoRotationAngle = angle
        rotationAngle = angle
        if let d = videoInput?.device, let o = option(actual.cameraId) { updateActual(device: d, opt: o, s: s) }
        logEvent(["type": "orientation", "angle": Int(angle)])
    }

    private func updateActual(device: AVCaptureDevice, opt: CameraOption, s: RecSettings) {
        let dims = CMVideoFormatDescriptionGetDimensions(device.activeFormat.formatDescription)
        var a = CameraActual()
        let swap = Int(rotationAngle) % 180 != 0
        a.width = Int(swap ? dims.height : dims.width)
        a.height = Int(swap ? dims.width : dims.height)
        a.fps = device.activeVideoMinFrameDuration.seconds > 0 ? (1 / device.activeVideoMinFrameDuration.seconds) : 0
        a.cameraId = opt.id
        a.lens = opt.label
        a.zoom = opt.zoom
        a.seamless = device.isVirtualDevice
        a.focal35 = Self.focal35(device: device, zoom: device.videoZoomFactor)
        a.torch = device.hasTorch && device.torchMode == .on
        a.rotation = Int(rotationAngle)
        if let c = videoOutput.connection(with: .video) {
            switch c.activeVideoStabilizationMode {
            case .off: a.stabilization = "off"
            case .standard: a.stabilization = "standard"
            case .cinematic, .cinematicExtended, .cinematicExtendedEnhanced: a.stabilization = "cinematic"
            default: a.stabilization = "auto"
            }
        }
        let maxDims = device.formats.map { CMVideoFormatDescriptionGetDimensions($0.formatDescription) }.max { $0.width < $1.width }
        a.maxWidth = Int(maxDims?.width ?? 0)
        a.maxFps = device.formats.flatMap { $0.videoSupportedFrameRateRanges.map(\.maxFrameRate) }.max() ?? 0
        if actual.stabilization != a.stabilization && !actual.cameraId.isEmpty { logEvent(["type": "stabilization", "mode": a.stabilization]) }
        actual = a
        outputQueue.async { self.snapshot = a }
        DispatchQueue.main.async { self.onActual?(a) }
    }

    /// 35mm 換算の焦点距離 (横の画角から。動画の横幅を 36mm とみなす)
    static func focal35(device: AVCaptureDevice, zoom: CGFloat) -> Int {
        let fov = Double(device.activeFormat.videoFieldOfView)
        guard fov > 0 && fov < 180 else { return 0 }
        return Int((18 * Double(zoom) / tan(fov / 2 * .pi / 180)).rounded())
    }

    /// 要求した解像度と fps を満たすフォーマット。無ければ一番近いもの (SPEC 3.1)
    static func pickFormat(device: AVCaptureDevice, width: Int, height: Int, fps: Int) -> (AVCaptureDevice.Format?, Double) {
        let wantArea = Double(width * height)
        var best: (AVCaptureDevice.Format, Double, Double)?   // format, score, fps
        for f in device.formats {
            let d = CMVideoFormatDescriptionGetDimensions(f.formatDescription)
            let sub = CMFormatDescriptionGetMediaSubType(f.formatDescription)
            // 8bit 4:2:0 のみ (10bit HDR などは避ける)
            guard is8bit420(f) else { continue }
            let maxRate = f.videoSupportedFrameRateRanges.map(\.maxFrameRate).max() ?? 0
            let rate = min(Double(fps), maxRate)
            // 縦横比が違う (4:3 など) ものは最後の手段。解像度を fps より優先する (4K60 が無ければ 4K30)
            let aspectPenalty = abs(Double(d.width) / Double(d.height) - Double(width) / Double(height)) > 0.01 ? 100.0 : 0
            let areaPenalty = abs(log(Double(Int(d.width) * Int(d.height)) / wantArea)) * 10
            let fpsPenalty = max(0, Double(fps) - maxRate) / Double(fps) * 5
            var score = aspectPenalty + areaPenalty + fpsPenalty
            if sub == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange { score += 0.01 } // 同じなら full range を優先
            if f.isVideoBinned { score += 0.02 }
            if best == nil || score < best!.1 { best = (f, score, rate) }
        }
        guard let b = best else { return (nil, Double(fps)) }
        return (b.0, b.2)
    }

    // MARK: 録画 (SPEC 3.2)

    /// 録画を始める。`s` は録画の設定 (カメラも録画の形式で動かす)。
    /// 録画していないあいだはライブ映像のためにカメラを上げていることがある (4K30・1080p60 など。SPEC 3.4) ので、先にカメラを録画の形式に戻し、
    /// その形式 (寸法と fps) のフレームが届いてから最初の part を作る (前の形式のフレームが最初の part に入ったり、開始直後に part が分かれたりしないように)。
    /// 1080p60 → 1080p30 のように寸法が同じで fps だけ戻ることもあるので、fps はフレームの間隔で確かめる
    /// (currentFps は configure が先に書き換えるので、古い形式のフレームが残っていても新しい値になっている)。
    /// 最初のフレームが入った時刻を onRecordingStarted で返す
    func startRecording(recId: String, settings s: RecSettings) {
        sessionQueue.async {
            self.configure(s)
            // configure のあとの実際の寸法 (向きを反映済み)。fps は configure が outputQueue に先に送っている
            let want = (w: self.actual.width, h: self.actual.height)
            let wantFps = Int(self.actual.fps.rounded())
            self.outputQueue.async {
                self.recSettings = s
                self.recId = recId
                self.part = 0
                self.writer = nil
                self.waitDims = want
                self.waitFps = wantFps
                self.waitUntil = CACurrentMediaTime() + 2   // 届かなくても 2 秒で始める (念のため)
                self.startSampler()
            }
        }
    }

    func stopRecording() {
        outputQueue.async {
            self.writer?.finish()
            self.writer = nil
            self.recId = nil
            self.stopSampler()
        }
    }

    /// 撮影の記録に 1 件足す (録画中だけ。どのスレッドからでも)
    func logEvent(_ e: [String: Any]) {
        let now = CMClockGetTime(CMClockGetHostTimeClock())
        outputQueue.async { self.writer?.log(e, hostTime: now) }
    }

    /// 今の part を閉じる。次のフレームから新しい part になる
    private func splitPartLocked() {
        writer?.finish()
        writer = nil
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sb: CMSampleBuffer, from connection: AVCaptureConnection) {
        if output === videoOutput {
            preview.encode(sb)
            let pts = CMSampleBufferGetPresentationTimeStamp(sb)
            let prevPTS = lastVideoPTS
            lastVideoPTS = pts
            guard let recId, let pb = CMSampleBufferGetImageBuffer(sb) else { return }
            let w = CVPixelBufferGetWidth(pb), h = CVPixelBufferGetHeight(pb)
            // 録画の開始直後: 録画の形式 (寸法と fps) に戻したフレームが来るまで待つ (向きの違いは問わない)
            if let want = waitDims {
                let dimsOK = want.w == 0 || (min(w, h) == min(want.w, want.h) && max(w, h) == max(want.w, want.h))
                let dt = prevPTS.isValid ? (pts - prevPTS).seconds : 0
                let fpsOK = waitFps <= 0 || (dt > 0 && abs(1 / dt - Double(waitFps)) < Double(waitFps) * 0.15)
                if !(dimsOK && fpsOK) && CACurrentMediaTime() < waitUntil { return }
                waitDims = nil
            }
            // 寸法か fps が変わった (切り替え先で同じ形式が使えない など) → 新しい part
            if let cur = writer, cur.width != w || cur.height != h || cur.fps != currentFps { splitPartLocked() }
            if writer == nil {
                part += 1
                writer = SegmentWriter(recId: recId, part: part, width: w, height: h, fps: currentFps, settings: recSettings,
                                       audio: audioAvailable, info: fileInfo(width: w, height: h), outbox: outbox)
                if writer == nil { report(String(localized: "録画を始められません")) }
                if part == 1, writer != nil {
                    let at = Date()
                    DispatchQueue.main.async { self.onRecordingStarted?(at) }
                }
                writer?.appendVideo(sb)
                logSnapshot()
            } else {
                writer?.appendVideo(sb)
            }
            if let e = writer?.error { report(String(localized: "録画エラー: \(e.localizedDescription)")); writer?.finish(); writer = nil }
        } else if output === audioOutput {
            writer?.appendAudio(sb)
        }
    }

    /// mp4 に入れるファイル単位の情報 (SPEC 3.2)。位置情報は入れない
    private func fileInfo(width: Int, height: Int) -> [String: Any] {
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime]
        iso.timeZone = .current
        return [
            "make": "Apple", "model": DeviceInfo.modelName, "machine": DeviceInfo.machine,
            "app": "Mado", "version": DeviceInfo.appVersion, "os": "iOS \(UIDevice.current.systemVersion)",
            "createdAt": iso.string(from: Date()),
            // この part の撮り始め (ミリ秒)。前の part とのあいだの撮れていない時間をサーバーが出すのに使う (SPEC 4・5)
            "startedAt": Int64(Date().timeIntervalSince1970 * 1000),
            "camera": snapshot.cameraId, "lens": snapshot.lens, "zoom": Double(snapshot.zoom), "focal35": snapshot.focal35,
            "width": width, "height": height, "fps": currentFps, "codec": recSettings.codec.rawValue,
            "bitrate": recSettings.bitrate, "stabilization": snapshot.stabilization, "rotation": snapshot.rotation,
        ]
    }

    /// part の最初に今の状態をまとめて記録する
    private func logSnapshot() {
        guard let w = writer else { return }
        let a = snapshot
        w.log(["type": "lens", "camera": a.cameraId, "label": a.lens, "zoomFactor": Double(a.zoom), "focal35": a.focal35])
        w.log(["type": "stabilization", "mode": a.stabilization])
        w.log(["type": "orientation", "angle": a.rotation])
        w.log(["type": "torch", "on": a.torch])
        w.log(["type": "thermal", "state": DeviceInfo.thermal])
        lastSample = [:]
        lastActiveLens = ""
        sample()
    }

    // MARK: 露出などの記録 (変化したとき、または 1 秒ごと)

    private func startSampler() {
        stopSampler()
        let t = DispatchSource.makeTimerSource(queue: outputQueue)
        t.schedule(deadline: .now() + 0.25, repeating: 0.25)
        t.setEventHandler { [weak self] in self?.sample() }
        t.resume()
        sampler = t
    }

    private func stopSampler() {
        sampler?.cancel()
        sampler = nil
    }

    private func sample() {
        guard let w = writer, let d = samplingDevice else { return }
        let iso = Double(d.iso)
        let exp = d.exposureDuration.seconds
        let gains = d.deviceWhiteBalanceGains
        let maxG = d.maxWhiteBalanceGain
        let safe = AVCaptureDevice.WhiteBalanceGains(redGain: min(max(gains.redGain, 1), maxG), greenGain: min(max(gains.greenGain, 1), maxG),
                                                     blueGain: min(max(gains.blueGain, 1), maxG))
        let tt = d.temperatureAndTintValues(for: safe)
        let focus = Double(d.lensPosition)
        let cur: [String: Double] = ["iso": iso, "exp": exp, "wb": Double(tt.temperature), "tint": Double(tt.tint), "focus": focus]
        let now = CACurrentMediaTime()
        func rel(_ k: String) -> Double { guard let p = lastSample[k], p != 0 else { return 1 }; return abs((cur[k] ?? 0) - p) / abs(p) }
        func abs_(_ k: String) -> Double { guard let p = lastSample[k] else { return .infinity }; return abs((cur[k] ?? 0) - p) }
        let changed = lastSample.isEmpty || rel("iso") > 0.03 || rel("exp") > 0.03 || abs_("wb") > 50 || abs_("tint") > 2 || abs_("focus") > 0.01
        if changed || now - lastSampleAt >= 1 {
            lastSample = cur
            lastSampleAt = now
            w.log([
                "type": "exposure", "iso": Int(iso.rounded()), "shutter": Self.shutterLabel(exp), "exposureSec": (exp * 1e6).rounded() / 1e6,
                "wbKelvin": Int(tt.temperature.rounded()), "wbTint": Int(tt.tint.rounded()), "focus": (focus * 1000).rounded() / 1000,
            ])
        }
        // 実際に映しているレンズ (自動切替のときに変わる)
        let active = d.isVirtualDevice ? (d.activePrimaryConstituent.map(Self.lensName) ?? "") : Self.lensName(d)
        if active != lastActiveLens {
            lastActiveLens = active
            w.log(["type": "lens-active", "lens": active])
        }
    }

    static func shutterLabel(_ s: Double) -> String {
        guard s > 0 else { return "-" }
        if s >= 0.5 { return String(format: "%.1fs", s) }
        return "1/\(Int((1 / s).rounded()))"
    }

    static func lensName(_ d: AVCaptureDevice) -> String {
        switch d.deviceType {
        case .builtInUltraWideCamera: return String(localized: "超広角")
        case .builtInTelephotoCamera: return String(localized: "望遠")
        case .builtInWideAngleCamera: return d.position == .front ? String(localized: "前面") : String(localized: "広角")
        default: return d.localizedName
        }
    }

    // MARK: 中断 (SPEC 3.1)

    @objc private func interrupted(_ n: Notification) {
        outputQueue.async {
            self.writer?.log(["type": "interrupted"])
            self.splitPartLocked()  // 復帰後は新しい part として続ける
        }
        DispatchQueue.main.async { self.onInterrupted?(true) }
    }

    @objc private func interruptionEnded(_ n: Notification) {
        // 中断 (ホーム以外: Siri・電話・コントロールセンターなど) のあいだにエンコーダーが無効になっていることがある。作り直してキーフレームから (SPEC 3.4)
        preview.reset()
        DispatchQueue.main.async { self.onInterrupted?(false) }
    }

    @objc private func runtimeError(_ n: Notification) {
        let e = n.userInfo?[AVCaptureSessionErrorKey] as? AVError
        report(String(localized: "カメラのエラー: \(e?.localizedDescription ?? String(localized: "不明"))"))
        outputQueue.async { self.splitPartLocked() }
        sessionQueue.asyncAfter(deadline: .now() + 1) {
            if !self.session.isRunning { self.session.startRunning() }
            self.preview.reset()   // 再開したらライブ映像もキーフレームから
        }
    }

    private func report(_ msg: String) {
        DispatchQueue.main.async { self.onError?(msg) }
    }

    // MARK: 調査用 (起動引数 -madoDumpFormats。DEBUG ビルドのみ)

    #if DEBUG
    /// 各カメラのフォーマット一覧と、自動切替カメラで 4K60 のままレンズが切り替わるかを標準出力に出す
    func dumpFormats() {
        sessionQueue.async {
            for o in self.options {
                guard let d = self.devices[o.id] else { continue }
                print("[Mado] \(o.id) \(d.deviceType.rawValue) virtual=\(d.isVirtualDevice) switchOver=\(d.virtualDeviceSwitchOverVideoZoomFactors) zoom=\(o.zoom) modes=\(self.modeCache[d.uniqueID] ?? [])")
                if let p = self.physical[o.id] { print("[Mado]   単体 \(p.deviceType.rawValue) modes=\(self.modeCache[p.uniqueID] ?? [])") }
            }
            guard let v = self.devices["back-wide"], v.isVirtualDevice else { print("[Mado] 自動切替カメラなし"); return }
            for f in v.formats where Self.is8bit420(f) {
                let dim = CMVideoFormatDescriptionGetDimensions(f.formatDescription)
                let maxFps = f.videoSupportedFrameRateRanges.map(\.maxFrameRate).max() ?? 0
                if dim.width >= 3840 {
                    print("[Mado]   format \(dim.width)x\(dim.height) max\(maxFps)fps binned=\(f.isVideoBinned) fov=\(f.videoFieldOfView) maxZoom=\(f.videoMaxZoomFactor)")
                }
            }
        }
        let steps: [(Int, String)] = [(60, "back-ultrawide"), (60, "back-wide"), (60, "front"), (30, "back-ultrawide"), (30, "back-wide"), (30, "front")]
        for (i, (fps, id)) in steps.enumerated() {
            var s = RecSettings()
            s.resolution = .k4
            s.fps = fps
            s.deviceId = id
            sessionQueue.asyncAfter(deadline: .now() + 1 + Double(i) * 3) {
                self.configure(s)
            }
            sessionQueue.asyncAfter(deadline: .now() + 3 + Double(i) * 3) {
                guard let d = self.videoInput?.device else { return }
                let dim = CMVideoFormatDescriptionGetDimensions(d.activeFormat.formatDescription)
                print("[Mado] 確認 4K\(fps) \(id): \(dim.width)x\(dim.height) \(Int(1 / d.activeVideoMinFrameDuration.seconds))fps zoom=\(d.videoZoomFactor) 実際のレンズ=\(d.activePrimaryConstituent.map(Self.lensName) ?? "-") 切替=\(d.activePrimaryConstituentDeviceSwitchingBehavior.rawValue)")
            }
        }
    }
    #endif
}
