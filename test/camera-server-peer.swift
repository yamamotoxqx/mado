// 本物の CameraServer.swift (iPhone 側) を Mac で動かすための入り口 (test/pairing-sim.js)。
// 標準入力に 1 行 1 つの JSON で指示し、起きたことを標準出力に 1 行ずつ出す
import Foundation
import Network

final class MemoryPairs: PairStore {
    func load() -> [SavedPC] { [] }
    func save(_ list: [SavedPC]) { emit(["ev": "stored", "count": list.count]) }
}
func emit(_ o: [String: Any]) {
    print(String(decoding: try! JSONSerialization.data(withJSONObject: o), as: UTF8.self))
    fflush(stdout)
}

@main
struct Main {
    static func main() {
        let outbox = Outbox(dir: CommandLine.arguments[2])
        let port = NWEndpoint.Port(CommandLine.arguments[1])!
        let server = CameraServer(outbox: outbox, store: MemoryPairs(), port: port)
        server.onPairing = { emit(["ev": "pairing", "code": $0?.code ?? NSNull(), "pc": $0?.pcName ?? NSNull()]) }
        server.onSaved = { l, c in emit(["ev": "saved", "list": l.map { ["pcId": $0.pcId, "name": $0.name] }, "connected": c ?? NSNull()]) }
        server.onNewPC = { emit(["ev": "newPC", "name": $0]) }
        server.onOldPC = { emit(["ev": "oldPC"]) }
        server.onTransport = { emit(["ev": "transport", "usb": $0]) }
        server.onConnectedChange = { emit(["ev": "connected", "on": $0]) }
        server.onPreviewChannel = { emit(["ev": "preview", "on": $0]) }
        // PC の設定を当てて送り返すところは、AppModel.applyRemoteConfig と同じ順 (本物の RecSettings を使う)
        var settings = RecSettings(), offline: Set<String> = []
        server.onMessage = { m in
            let type = m["type"] as? String ?? ""
            emit(["ev": "message", "type": type, "m": type == "zoom" ? m : [:]])
            guard type == "config", let c = m["config"] as? [String: Any] else { return }
            settings = settings.merged(with: c, cameraIds: ["back-wide", "front"]).overlaying(offline, from: settings)
            offline = []
            server.sendJSON(["type": "config", "config": settings.asConfig])
        }
        server.setHello(["type": "hello", "app": "mado-ios", "version": "test", "model": "iPhone12,1", "id": "swift-iphone", "device": "Swift iPhone", "cameras": [], "features": ["zoom"]])
        server.setIdentityForTest(id: "swift-iphone", name: "Swift iPhone")
        server.start()
        Thread.detachNewThread {
            while let line = readLine() {
                let m = try! JSONSerialization.jsonObject(with: Data(line.utf8)) as! [String: Any]
                DispatchQueue.main.async {
                    let rec = m["recId"] as? String ?? "", seq = m["seq"] as? Int ?? 0
                    switch m["op"] as! String {
                    case "allow": server.setPairingAllowed(m["on"] as! Bool)
                    case "cancel": server.cancelPairing()
                    case "recording": server.setRecording(m["on"] as! Bool)
                    case "forget": server.forget(pcId: m["pcId"] as! String)
                    case "edit":   // つながっていないあいだに iPhone で設定を変えた
                        let next = settings.merged(with: m["m"] as! [String: Any], cameraIds: ["back-wide", "front"])
                        offline.formUnion(next.changedKeys(from: settings)); settings = next
                    case "json": server.sendJSON(m["m"] as! [String: Any])
                    case "begin":
                        outbox.beginPart(meta: .init(recId: rec, part: 1, mime: "video/mp4", width: 1280, height: 720, fps: 30, createdAt: Date().timeIntervalSince1970, info: nil),
                                         initData: try! Data(contentsOf: URL(fileURLWithPath: m["file"] as! String)))
                    case "seg": outbox.addSegment(recId: rec, part: 1, seq: seq, data: try! Data(contentsOf: URL(fileURLWithPath: m["file"] as! String)))
                    case "end": outbox.endPart(recId: rec, part: 1, lastSeq: seq)
                    case "frame":
                        server.sendPreview(.init(data: Data([0, 0, 0, 1, 0x65, 0x88]), key: true, ptsMicros: Int64(m["pts"] as! Int), codec: "avc1.4D401F", width: 1280, height: 720, latencyMs: 1))
                    case "pending": emit(["ev": "pending", "bytes": outbox.pendingBytes])
                    default: break
                    }
                }
            }
            exit(0)
        }
        dispatchMain()
    }
}
