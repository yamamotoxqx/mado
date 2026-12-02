// プロバイダー・デバイス・ストリーム (CMIOExtension の 3 段)。映像を作るのは Engine
import CoreMediaIO
import Foundation

/// 出す形式 (大きさと fps)。16:9 の 1920×1080 30fps が既定
struct OutputMode: Equatable {
    let width: Int32
    let height: Int32
    let fps: Int32

    /// アプリに見せる形式は大きさごとに 1 つ (1920×1080 が先頭で既定、1280×720)。どちらも 30〜60fps を選べる。
    /// 同じ大きさで fps だけ違う形式を並べると、AVFoundation からは両方 30fps に見えて 60 を選べなかった
    static let sizes: [(width: Int32, height: Int32)] = [(1920, 1080), (1280, 720)]
    static let rates: [Int32] = [60, 30]   // validFrameDurations の順 (短い間隔から)
    static let defaultFps: Int32 = 30      // ビデオ通話のアプリは 30 で受けるため

    static let initial = OutputMode(width: 1920, height: 1080, fps: defaultFps)

    /// アプリが指定した間隔に近い fps (30 か 60)
    static func fps(for d: CMTime) -> Int32 {
        guard d.value > 0, d.timescale > 0 else { return defaultFps }
        let f = Double(d.timescale) / Double(d.value)
        return f > 45 ? 60 : 30
    }
}

/// トランスポートの種類「仮想」('virt' = kIOAudioDeviceTransportTypeVirtual。IOKit を読み込まないよう値で書く)
private let transportTypeVirtual = 0x7669_7274

// 一度決めたら変えない (ほかのアプリが選んだカメラを覚えておくのに使う)
private let deviceID = UUID(uuidString: "6D61646F-0001-4000-8000-4D61634D6164")!
private let streamID = UUID(uuidString: "6D61646F-0002-4000-8000-4D61634D6164")!

final class MadoProviderSource: NSObject, CMIOExtensionProviderSource {
    private(set) var provider: CMIOExtensionProvider!
    private var deviceSource: MadoDeviceSource!

    init(clientQueue: DispatchQueue?) {
        super.init()
        provider = CMIOExtensionProvider(source: self, clientQueue: clientQueue)
        deviceSource = MadoDeviceSource()
        do {
            try provider.addDevice(deviceSource.device)
        } catch {
            log.error("カメラを登録できません: \(error.localizedDescription, privacy: .public)")
        }
    }

    func connect(to client: CMIOExtensionClient) throws {}
    func disconnect(from client: CMIOExtensionClient) {}

    var availableProperties: Set<CMIOExtensionProperty> { [.providerManufacturer] }

    func providerProperties(forProperties properties: Set<CMIOExtensionProperty>) throws -> CMIOExtensionProviderProperties {
        let p = CMIOExtensionProviderProperties(dictionary: [:])
        if properties.contains(.providerManufacturer) { p.manufacturer = "Mado" }
        return p
    }

    func setProviderProperties(_ providerProperties: CMIOExtensionProviderProperties) throws {}
}

final class MadoDeviceSource: NSObject, CMIOExtensionDeviceSource {
    private(set) var device: CMIOExtensionDevice!
    private var streamSource: MadoStreamSource!

    override init() {
        super.init()
        device = CMIOExtensionDevice(localizedName: "Mado", deviceID: deviceID, legacyDeviceID: nil, source: self)
        streamSource = MadoStreamSource(device: device)
        do {
            try device.addStream(streamSource.stream)
        } catch {
            log.error("ストリームを登録できません: \(error.localizedDescription, privacy: .public)")
        }
    }

    var availableProperties: Set<CMIOExtensionProperty> { [.deviceTransportType, .deviceModel] }

    func deviceProperties(forProperties properties: Set<CMIOExtensionProperty>) throws -> CMIOExtensionDeviceProperties {
        let p = CMIOExtensionDeviceProperties(dictionary: [:])
        if properties.contains(.deviceTransportType) { p.transportType = transportTypeVirtual }
        if properties.contains(.deviceModel) { p.model = "Mado" }
        return p
    }

    func setDeviceProperties(_ deviceProperties: CMIOExtensionDeviceProperties) throws {}
}

final class MadoStreamSource: NSObject, CMIOExtensionStreamSource {
    private(set) var stream: CMIOExtensionStream!
    private let engine = Engine()
    private let streamFormats: [CMIOExtensionStreamFormat]
    private var activeIndex = 0
    private var fps = OutputMode.defaultFps

    init(device: CMIOExtensionDevice) {
        streamFormats = OutputMode.sizes.map { size in
            var fd: CMFormatDescription?
            CMVideoFormatDescriptionCreate(allocator: kCFAllocatorDefault, codecType: kCVPixelFormatType_32BGRA,
                                           width: size.width, height: size.height, extensions: nil, formatDescriptionOut: &fd)
            // 1 つの形式で 30 と 60 の両方: max = 1/30 (いちばん遅い)、min = 1/60 (いちばん速い)
            return CMIOExtensionStreamFormat(formatDescription: fd!,
                                             maxFrameDuration: CMTime(value: 1, timescale: 30),
                                             minFrameDuration: CMTime(value: 1, timescale: 60),
                                             validFrameDurations: OutputMode.rates.map { CMTime(value: 1, timescale: $0) })
        }
        super.init()
        stream = CMIOExtensionStream(localizedName: "Mado", streamID: streamID, direction: .source, clockType: .hostTime, source: self)
        engine.stream = stream
        engine.setMode(currentMode)
    }

    private var currentMode: OutputMode {
        let size = OutputMode.sizes[activeIndex]
        return OutputMode(width: size.width, height: size.height, fps: fps)
    }

    var formats: [CMIOExtensionStreamFormat] { streamFormats }

    var availableProperties: Set<CMIOExtensionProperty> { [.streamActiveFormatIndex, .streamFrameDuration, .streamMaxFrameDuration] }

    func streamProperties(forProperties properties: Set<CMIOExtensionProperty>) throws -> CMIOExtensionStreamProperties {
        let p = CMIOExtensionStreamProperties(dictionary: [:])
        if properties.contains(.streamActiveFormatIndex) { p.activeFormatIndex = activeIndex }
        if properties.contains(.streamFrameDuration) { p.frameDuration = CMTime(value: 1, timescale: fps) }
        if properties.contains(.streamMaxFrameDuration) { p.maxFrameDuration = CMTime(value: 1, timescale: fps) }
        return p
    }

    func setStreamProperties(_ streamProperties: CMIOExtensionStreamProperties) throws {
        // 形式 (大きさ) を選び直したとき。fps はそのまま (アプリはこのあと frameDuration を送ってくることが多い)
        if let i = streamProperties.activeFormatIndex, OutputMode.sizes.indices.contains(i) {
            activeIndex = i
        }
        // fps: frameDuration (= activeVideoMinFrameDuration) を優先。maxFrameDuration だけ来たらそれに合わせる
        if let d = streamProperties.frameDuration {
            fps = OutputMode.fps(for: d)
        } else if let d = streamProperties.maxFrameDuration {
            fps = OutputMode.fps(for: d)
        }
        engine.setMode(currentMode)
    }

    func authorizedToStartStream(for client: CMIOExtensionClient) -> Bool { true }

    func startStream() throws { engine.start() }
    func stopStream() throws { engine.stop() }
}
