// Noise.swift を test/noise.js から動かすための入り口。1 行に 1 つの JSON を受けて返す
import Foundation

func hex(_ s: String) -> Data { var d = Data(); var i = s.startIndex; while i < s.endIndex { let j = s.index(i, offsetBy: 2); d.append(UInt8(s[i..<j], radix: 16)!); i = j }; return d }
func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined() }

@main
struct Main {
    static func main() {
        var hs: Noise.Handshake?
        var t: Noise.Transport?
        while let line = readLine() {
            let m = try! JSONSerialization.jsonObject(with: Data(line.utf8)) as! [String: Any]
            let d = hex(m["d"] as? String ?? "")
            var out: [String: Any] = [:]
            do {
                switch m["op"] as! String {
                case "init":
                    hs = try Noise.Handshake(initiator: m["initiator"] as! Bool, prologue: hex(m["prologue"] as! String),
                                             psk: (m["psk"] as? String).map { hex($0) }, ephemeral: (m["e"] as? String).map { hex($0) })
                case "write": out["d"] = hex(try hs!.write(d))
                case "read": out["d"] = hex(try hs!.read(d))
                case "split": t = try hs!.split(); out["d"] = hex(t!.hash)
                case "enc": out["d"] = hex(try t!.tx.encrypt(d))
                case "dec": out["d"] = hex(try t!.rx.decrypt(d))
                default: break
                }
            } catch { out = ["error": "\(error)"] }
            print(String(decoding: try! JSONSerialization.data(withJSONObject: out), as: UTF8.self))
            fflush(stdout)
        }
    }
}
