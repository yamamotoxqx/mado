// Mado のサーバー (同じ PC) の /ws につなぐ。role: 'vcam' でビューアーと同じライブ映像 (0x03) と状態 (server) を受け取る
import Foundation
import Network

final class Receiver {
    enum Event {
        case open
        case closed
        /// サーバーの状態。iPhone がつながっているか (cameraConnected)
        case server(cameraConnected: Bool)
        /// ライブ映像の 1 フレーム。recvAt は受け取った時刻 (ms)
        case frame(header: [String: Any], payload: Data, recvAt: Double)
    }

    private let url: URL
    private let queue: DispatchQueue
    private let onEvent: (Event) -> Void
    private var conn: NWConnection?
    private var closed = false

    init(port: Int, queue: DispatchQueue, onEvent: @escaping (Event) -> Void) {
        url = URL(string: "ws://127.0.0.1:\(port)/ws")!
        self.queue = queue
        self.onEvent = onEvent
    }

    func connect() {
        guard !closed else { return }
        let ws = NWProtocolWebSocket.Options()
        ws.autoReplyPing = true
        ws.maximumMessageSize = 16 << 20
        let params = NWParameters.tcp
        params.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
        let c = NWConnection(to: .url(url), using: params)
        conn = c
        c.stateUpdateHandler = { [weak self, weak c] state in
            guard let self, let c, c === self.conn else { return }
            switch state {
            case .ready:
                self.sendJSON(["type": "hello", "role": "vcam"])
                self.onEvent(.open)
                self.receive(on: c)
            case .waiting, .failed:
                // サーバーが動いていない (Mado が起動していない) など。少し待ってつなぎ直す
                self.drop(c)
            case .cancelled:
                break
            default:
                break
            }
        }
        c.start(queue: queue)
    }

    func close() {
        closed = true
        conn?.cancel()
        conn = nil
    }

    func sendJSON(_ obj: [String: Any]) {
        guard let conn, let data = try? JSONSerialization.data(withJSONObject: obj) else { return }
        let meta = NWProtocolWebSocket.Metadata(opcode: .text)
        let ctx = NWConnection.ContentContext(identifier: "text", metadata: [meta])
        conn.send(content: data, contentContext: ctx, isComplete: true, completion: .idempotent)
    }

    private func drop(_ c: NWConnection) {
        c.cancel()
        guard conn === c else { return }
        conn = nil
        onEvent(.closed)
        queue.asyncAfter(deadline: .now() + 1) { [weak self] in
            guard let self, !self.closed, self.conn == nil else { return }
            self.connect()
        }
    }

    private func receive(on c: NWConnection) {
        c.receiveMessage { [weak self, weak c] data, context, _, error in
            guard let self, let c, c === self.conn else { return }
            if error != nil { return self.drop(c) }
            let meta = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata
            if let data, let meta {
                switch meta.opcode {
                case .binary: self.onBinary(data)
                case .text: self.onText(data)
                case .close: return self.drop(c)
                default: break
                }
            }
            self.receive(on: c)
        }
    }

    private func onText(_ data: Data) {
        guard let m = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let type = m["type"] as? String else { return }
        if type == "server" {
            onEvent(.server(cameraConnected: (m["cameraConnected"] as? Bool) ?? false))
        }
    }

    // [1 byte: kind][4 bytes: ヘッダー長 N (BE)][N bytes: ヘッダー JSON][残り: H.264 Annex B] (SPEC 4)
    private func onBinary(_ data: Data) {
        let recvAt = Date().timeIntervalSince1970 * 1000
        guard data.count > 5, data[data.startIndex] == 0x03 else { return }
        let s = data.startIndex
        let n = Int(data[s + 1]) << 24 | Int(data[s + 2]) << 16 | Int(data[s + 3]) << 8 | Int(data[s + 4])
        guard data.count >= 5 + n,
              let header = (try? JSONSerialization.jsonObject(with: data.subdata(in: (s + 5)..<(s + 5 + n)))) as? [String: Any]
        else { return }
        onEvent(.frame(header: header, payload: data.subdata(in: (s + 5 + n)..<data.endIndex), recvAt: recvAt))
    }
}
