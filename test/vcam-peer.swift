// Mac のカメラ (desktop/camera-extension) の Engine を、ふつうのコマンドとして動かす。test/standby-sim.js が使う。
//   vcam-peer <サーバーのポート> <覚えるフォルダ>
// 映しているものが変わるたびに、真ん中と左上の色を 1 行の JSON で出す
import CoreVideo
import Foundation

@main struct Peer {
    static func main() {
        let a = CommandLine.arguments
        let engine = Engine(port: Int(a[1])!, store: StandbyStore(dir: URL(fileURLWithPath: a[2])))
        var last = ""
        engine.tap = { pb in
            CVPixelBufferLockBaseAddress(pb, .readOnly)
            defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
            let base = CVPixelBufferGetBaseAddress(pb)!.assumingMemoryBound(to: UInt8.self)
            let row = CVPixelBufferGetBytesPerRow(pb), w = CVPixelBufferGetWidth(pb), h = CVPixelBufferGetHeight(pb)
            let at = { (x: Int, y: Int) -> String in let p = base + y * row + x * 4; return "[\(p[2]),\(p[1]),\(p[0])]" }
            let line = "\"mid\":\(at(w / 2, h / 2)),\"corner\":\(at(w / 8, h / 8)),\"w\":\(w),\"h\":\(h)"
            guard line != last else { return }
            last = line
            print("{\(line)}")
            fflush(stdout)
        }
        engine.setMode(OutputMode(width: 1280, height: 720, fps: 30))
        engine.start()
        dispatchMain()
    }
}
