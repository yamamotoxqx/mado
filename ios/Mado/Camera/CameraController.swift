import AVFoundation
import UIKit

/// 選べるカメラ (SPEC 3.1: 機種で見つかったものだけ)
struct CameraOption: Identifiable, Equatable {
    let id: String          // back-ultrawide / back-wide / back-tele / back-auto / front
    let label: String       // 超広角 など
    let detail: String      // 0.5× など
    let position: AVCaptureDevice.Position
    let hasTorch: Bool
    let uniqueID: String
    /// 撮影画面の切替に出すか (単体レンズと前面だけ。自動切替は設定で選ぶ。SPEC 8.1)
    var isSingleLens: Bool { id != "back-auto" }
}

/// 実際に効いている値 (status で PC に返す)
struct CameraActual: Equatable {
    var width = 0
    var height = 0
    var fps: Double = 0
    var stabilization = "off"
    var cameraId = ""
    var maxWidth = 0
    var maxFps: Double = 0
}

/// AVCaptureSession と録画 (SPEC 3.1・3.2)。
/// 設定の変更は sessionQueue、フレームの処理は outputQueue で行う。
final class CameraController: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate, AVCaptureAudioDataOutputSampleBufferDelegate {
    let session = AVCaptureSession()
    private let sessionQueue = DispatchQueue(label: "mado.session")
    private let outputQueue = DispatchQueue(label: "mado.output", qos: .userInitiated)
    private let videoOutput = AVCaptureVideoDataOutput()
    private let audioOutput = AVCaptureAudioDataOutput()
    private var videoInput: AVCaptureDeviceInput?
    private var audioInput: AVCaptureDeviceInput?
    private var devices: [String: AVCaptureDevice] = [:]
    private let outbox: Outbox

    private(set) var options: [CameraOption] = []

    /// 実際の値が変わった (メインスレッド)
    var onActual: ((CameraActual) -> Void)?
    /// 中断の開始/終了 (メインスレッド)
    var onInterrupted: ((Bool) -> Void)?
    /// 録画系のエラー (メインスレッド)
    var onError: ((String) -> Void)?

    // 録画の状態 (outputQueue でだけ触る)
    private var recId: String?
    private var part = 0
    private var writer: SegmentWriter?
    private var recSettings = RecSettings()
    private var currentFps = 30
    private var audioAvailable = false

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
        func add(_ id: String, _ label: String, _ detail: String, _ d: AVCaptureDevice?) {
            guard let d else { return }
            list.append((CameraOption(id: id, label: label, detail: detail, position: d.position, hasTorch: d.hasTorch, uniqueID: d.uniqueID), d))
        }
        add("back-ultrawide", "超広角", "0.5×", first(.builtInUltraWideCamera, .back))
        add("back-wide", "広角", "1×", first(.builtInWideAngleCamera, .back))
        if let tele = first(.builtInTelephotoCamera, .back) {
            let z = tele.virtualDeviceSwitchOverVideoZoomFactors.first.map { "\($0)×" } ?? "望遠"
            add("back-tele", "望遠", z == "望遠" ? "2×〜" : z, tele)
        }
        add("back-auto", "自動切替", "ズームで自動選択",
            first(.builtInTripleCamera, .back) ?? first(.builtInDualWideCamera, .back) ?? first(.builtInDualCamera, .back))
        add("front", "前面", "自撮り", first(.builtInWideAngleCamera, .front))
        options = list.map { $0.0 }
        devices = Dictionary(uniqueKeysWithValues: list.map { ($0.0.id, $0.1) })
    }

    // MARK: セッション

    /// 設定を当ててセッションを動かす。録画中に呼ぶとカメラ切替として part を区切る
    func apply(_ s: RecSettings) {
        outputQueue.async {
            if self.recId != nil, self.recSettings.deviceId != s.deviceId { self.splitPartLocked() }
            self.recSettings = s
        }
        sessionQueue.async { self.configure(s) }
    }

    func stop() {
        sessionQueue.async { if self.session.isRunning { self.session.stopRunning() } }
    }

    func startIfNeeded() {
        sessionQueue.async { if !self.session.isRunning && self.videoInput != nil { self.session.startRunning() } }
    }

    private func configure(_ s: RecSettings) {
        let id = devices[s.deviceId] != nil ? s.deviceId : (devices["back-wide"] != nil ? "back-wide" : options.first?.id ?? "")
        guard let device = devices[id] else { report("カメラが見つかりません"); return }

        session.beginConfiguration()
        session.sessionPreset = .inputPriority

        if videoInput?.device != device {
            if let old = videoInput { session.removeInput(old) }
            do {
                let input = try AVCaptureDeviceInput(device: device)
                if session.canAddInput(input) { session.addInput(input); videoInput = input }
            } catch { report("カメラを開けません: \(error.localizedDescription)") }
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

        // フォーマットと fps
        let want = s.resolution.size
        let (format, fps) = Self.pickFormat(device: device, width: want.w, height: want.h, fps: s.fps)
        do {
            try device.lockForConfiguration()
            if let format { device.activeFormat = format }
            let dur = CMTime(value: 1, timescale: CMTimeScale(max(1, Int(fps.rounded()))))
            device.activeVideoMinFrameDuration = dur
            device.activeVideoMaxFrameDuration = dur
            device.unlockForConfiguration()
        } catch { report("カメラの設定に失敗: \(error.localizedDescription)") }

        // 向きと手ぶれ補正 (既定オフ)
        if let c = videoOutput.connection(with: .video) {
            let angle: CGFloat = s.orientation == "portrait" ? 90 : 0
            if c.isVideoRotationAngleSupported(angle) { c.videoRotationAngle = angle }
            if c.isVideoStabilizationSupported {
                c.preferredVideoStabilizationMode = ["standard": .standard, "cinematic": .cinematic][s.stabilization] ?? .off
            }
        }
        session.commitConfiguration()
        if !session.isRunning { session.startRunning() }

        // 実際の値
        let dims = CMVideoFormatDescriptionGetDimensions(device.activeFormat.formatDescription)
        var a = CameraActual()
        let portrait = s.orientation == "portrait"
        a.width = Int(portrait ? dims.height : dims.width)
        a.height = Int(portrait ? dims.width : dims.height)
        a.fps = device.activeVideoMinFrameDuration.seconds > 0 ? (1 / device.activeVideoMinFrameDuration.seconds) : 0
        a.cameraId = id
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
        let actualFps = Int(a.fps.rounded())
        let hasAudio = audioInput != nil
        outputQueue.async { self.currentFps = actualFps; self.audioAvailable = hasAudio }
        DispatchQueue.main.async { self.onActual?(a) }
    }

    /// 要求した解像度と fps を満たすフォーマット。無ければ一番近いもの (SPEC 3.1)
    static func pickFormat(device: AVCaptureDevice, width: Int, height: Int, fps: Int) -> (AVCaptureDevice.Format?, Double) {
        let wantArea = Double(width * height)
        var best: (AVCaptureDevice.Format, Double, Double)?   // format, score, fps
        for f in device.formats {
            let d = CMVideoFormatDescriptionGetDimensions(f.formatDescription)
            let sub = CMFormatDescriptionGetMediaSubType(f.formatDescription)
            // 8bit 4:2:0 のみ (10bit HDR などは避ける)
            guard sub == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange || sub == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange else { continue }
            let maxRate = f.videoSupportedFrameRateRanges.map(\.maxFrameRate).max() ?? 0
            let rate = min(Double(fps), maxRate)
            let areaPenalty = abs(log(Double(Int(d.width) * Int(d.height)) / wantArea)) * 10
            let fpsPenalty = max(0, Double(fps) - maxRate)
            var score = areaPenalty + fpsPenalty
            if sub == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange { score += 0.01 } // 同じなら full range を優先
            if f.isVideoBinned { score += 0.02 }
            if best == nil || score < best!.1 { best = (f, score, rate) }
        }
        guard let b = best else { return (nil, Double(fps)) }
        return (b.0, b.2)
    }

    // MARK: 録画 (SPEC 3.2)

    func startRecording(recId: String) {
        outputQueue.async {
            self.recId = recId
            self.part = 0
            self.writer = nil
        }
    }

    func stopRecording() {
        outputQueue.async {
            self.writer?.finish()
            self.writer = nil
            self.recId = nil
        }
    }

    /// 今の part を閉じる。次のフレームから新しい part になる
    private func splitPartLocked() {
        writer?.finish()
        writer = nil
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sb: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let recId else { return }
        if output === videoOutput {
            if writer == nil {
                guard let pb = CMSampleBufferGetImageBuffer(sb) else { return }
                part += 1
                writer = SegmentWriter(recId: recId, part: part, width: CVPixelBufferGetWidth(pb), height: CVPixelBufferGetHeight(pb),
                                       fps: currentFps, settings: recSettings, audio: audioAvailable, outbox: outbox)
                if writer == nil { report("録画を始められません") }
            }
            writer?.appendVideo(sb)
            if let e = writer?.error { report("録画エラー: \(e.localizedDescription)"); writer?.finish(); writer = nil }
        } else if output === audioOutput {
            writer?.appendAudio(sb)
        }
    }

    // MARK: 中断 (SPEC 3.1)

    @objc private func interrupted(_ n: Notification) {
        outputQueue.async { self.splitPartLocked() }  // 復帰後は新しい part として続ける
        DispatchQueue.main.async { self.onInterrupted?(true) }
    }

    @objc private func interruptionEnded(_ n: Notification) {
        DispatchQueue.main.async { self.onInterrupted?(false) }
    }

    @objc private func runtimeError(_ n: Notification) {
        let e = n.userInfo?[AVCaptureSessionErrorKey] as? AVError
        report("カメラのエラー: \(e?.localizedDescription ?? "不明")")
        outputQueue.async { self.splitPartLocked() }
        sessionQueue.asyncAfter(deadline: .now() + 1) { if !self.session.isRunning { self.session.startRunning() } }
    }

    private func report(_ msg: String) {
        DispatchQueue.main.async { self.onError?(msg) }
    }
}
