// Mado のサーバー (同じ PC) の /ws につなぐ。role: 'vcam' でビューアーと同じライブ映像 (0x03) と状態 (server) を受け取る
import Foundation
import Network

final class Receiver {
    enum Event {
        case open
        case closed
        /// サーバーの状態。iPhone がつながっているか (cameraConnected)
        case server(cameraConnected: Bool)
        /// iPhone がつながっていないときに映すもの (SPEC 6.5)。画像の中身は standbyImage で届く
        case standby(mode: String, rev: Int)
        case standbyImage(rev: Int, jpeg: Data)
        /// ライブ映像の 1 フレーム。recvAt は受け取った時刻 (ms)
        case frame(header: [String: Any], payload: Data, recvAt: Double)
    }

    private let url: URL
    private let queue: DispatchQueue
    private let onEvent: (Event) -> Void
    private var conn: NWConnection?
    private var closed = false
    /// 最後にサーバーから何か届いた時刻 (uptime ns)。黙って切れた接続を見つける
    private var lastRecvNs: UInt64 = 0
    private var watchdog: DispatchSourceTimer?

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
                self.lastRecvNs = DispatchTime.now().uptimeNanoseconds
                self.sendJSON(["type": "hello", "role": "vcam"])
                self.onEvent(.open)
                self.receive(on: c)
                self.startWatchdog(c)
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
        watchdog?.cancel()
        watchdog = nil
        conn?.cancel()
        conn = nil
    }

    /// 2 秒ごとに ping (サーバーは pong を返す。古い版のサーバーにもある) を送り、6 秒なにも届かなければ切ってつなぎ直す。
    /// サーバーが落ちた・入れ替わったのに close が届かず、マークのまま止まるのを防ぐ
    private func startWatchdog(_ c: NWConnection) {
        watchdog?.cancel()
        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now() + 2, repeating: 2)
        t.setEventHandler { [weak self, weak c] in
            guard let self, let c, c === self.conn else { return }
            if DispatchTime.now().uptimeNanoseconds - self.lastRecvNs > 6_000_000_000 {
                log.info("サーバーから 6 秒なにも届きません。つなぎ直します")
                return self.drop(c)
            }
            self.sendJSON(["type": "ping", "t": Date().timeIntervalSince1970 * 1000])
        }
        t.resume()
        watchdog = t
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
        watchdog?.cancel()
        watchdog = nil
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
            // 中身もエラーも無く終わった (相手が TCP を閉じた) ときも切れたとみなす。続けて receive すると空回りする
            if data == nil, context?.isFinal ?? true { return self.drop(c) }
            self.lastRecvNs = DispatchTime.now().uptimeNanoseconds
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
        } else if type == "standby", let mode = m["mode"] as? String {
            onEvent(.standby(mode: mode, rev: (m["rev"] as? Int) ?? 0))
        }
    }

    // [1 byte: kind][4 bytes: ヘッダー長 N (BE)][N bytes: ヘッダー JSON][残り: H.264 Annex B (0x03) / JPEG (0x05)] (SPEC 4)
    private func onBinary(_ data: Data) {
        let recvAt = Date().timeIntervalSince1970 * 1000
        guard data.count > 5, let kind = data.first, kind == 0x03 || kind == 0x05 else { return }
        let s = data.startIndex
        let n = Int(data[s + 1]) << 24 | Int(data[s + 2]) << 16 | Int(data[s + 3]) << 8 | Int(data[s + 4])
        guard data.count >= 5 + n,
              let header = (try? JSONSerialization.jsonObject(with: data.subdata(in: (s + 5)..<(s + 5 + n)))) as? [String: Any]
        else { return }
        let payload = data.subdata(in: (s + 5 + n)..<data.endIndex)
        if kind == 0x05 { return onEvent(.standbyImage(rev: (header["rev"] as? Int) ?? 0, jpeg: payload)) }
        onEvent(.frame(header: header, payload: payload, recvAt: recvAt))
    }
}
