// プロバイダー・デバイス・ストリーム (CMIOExtension の 3 段)。映像を作るのは Engine
import CoreMediaIO
import Foundation

/// 出す形式。16:9 の 1920×1080 30fps が既定 (先頭)。1280×720 30fps と 1920×1080 60fps も選べる
struct OutputMode: Equatable {
    let width: Int32
    let height: Int32
    let fps: Int32

    static let all = [OutputMode(width: 1920, height: 1080, fps: 30),
                      OutputMode(width: 1280, height: 720, fps: 30),
                      OutputMode(width: 1920, height: 1080, fps: 60)]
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

    init(device: CMIOExtensionDevice) {
        streamFormats = OutputMode.all.map { m in
            var fd: CMFormatDescription?
            CMVideoFormatDescriptionCreate(allocator: kCFAllocatorDefault, codecType: kCVPixelFormatType_32BGRA,
                                           width: m.width, height: m.height, extensions: nil, formatDescriptionOut: &fd)
            let d = CMTime(value: 1, timescale: m.fps)
            return CMIOExtensionStreamFormat(formatDescription: fd!, maxFrameDuration: d, minFrameDuration: d, validFrameDurations: nil)
        }
        super.init()
        stream = CMIOExtensionStream(localizedName: "Mado", streamID: streamID, direction: .source, clockType: .hostTime, source: self)
        engine.stream = stream
        engine.setMode(OutputMode.all[0])
    }

    var formats: [CMIOExtensionStreamFormat] { streamFormats }

    var availableProperties: Set<CMIOExtensionProperty> { [.streamActiveFormatIndex, .streamFrameDuration] }

    func streamProperties(forProperties properties: Set<CMIOExtensionProperty>) throws -> CMIOExtensionStreamProperties {
        let p = CMIOExtensionStreamProperties(dictionary: [:])
        if properties.contains(.streamActiveFormatIndex) { p.activeFormatIndex = activeIndex }
        if properties.contains(.streamFrameDuration) { p.frameDuration = CMTime(value: 1, timescale: OutputMode.all[activeIndex].fps) }
        return p
    }

    func setStreamProperties(_ streamProperties: CMIOExtensionStreamProperties) throws {
        if let i = streamProperties.activeFormatIndex, OutputMode.all.indices.contains(i) {
            activeIndex = i
        }
        // fps だけを変えてきたとき: 同じ大きさで、その fps の形式に移る
        if let d = streamProperties.frameDuration, d.value > 0 {
            let fps = Int32((Double(d.timescale) / Double(d.value)).rounded())
            let cur = OutputMode.all[activeIndex]
            if let j = OutputMode.all.firstIndex(where: { $0.width == cur.width && $0.height == cur.height && $0.fps == fps }) {
                activeIndex = j
            }
        }
        engine.setMode(OutputMode.all[activeIndex])
    }

    func authorizedToStartStream(for client: CMIOExtensionClient) -> Bool { true }

    func startStream() throws { engine.start() }
    func stopStream() throws { engine.stop() }
}
