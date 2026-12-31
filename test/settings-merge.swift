// RecSettings の changedKeys / overlaying (つながっていないあいだに変えた項目を残す。SPEC 4) と画質ボタンの fps (SPEC 8.1)。test/native-sim.js が RecSettings.swift と一緒にコンパイルして動かす
import Foundation

@main
struct Main {
    static func main() {
        var failed = false
        func ok(_ c: Bool, _ m: String) { print("\(c ? "ok" : "NG") \(m)"); if !c { failed = true } }
        let before = RecSettings()
        var phone = before
        phone.resolution = .k4; phone.deviceId = "back-ultrawide"; phone.webcam = .p1080x30
        let keys = phone.changedKeys(from: before)
        ok(keys == ["resolution", "deviceId", "webcam"], "変えた項目だけが出る \(keys.sorted())")
        ok(before.changedKeys(from: before).isEmpty, "同じ設定なら空")
        // PC の設定 (fps と形式も違う) を当ててから、変えた項目だけ iPhone の値にする
        let pc = phone.merged(with: ["resolution": "720p", "fps": 60, "codec": "h264", "deviceId": "front", "webcam": "720p60"], cameraIds: ["front", "back-wide", "back-ultrawide"])
        let s = pc.overlaying(keys, from: phone)
        ok(s.resolution == .k4 && s.webcam == .p1080x30, "変えた項目は iPhone の値")
        ok(s.deviceId == "back-ultrawide", "カメラも写る")
        ok(s.fps == 60 && s.codec == .h264, "ほかの項目は PC の値")
        ok(pc.overlaying([], from: phone) == pc, "項目が無ければ PC の値のまま")
        // 撮影画面の画質ボタン: 解像度を選んだときの fps (SPEC 8.1)
        let to30 = ["1080p24", "1080p30", "1080p60", "4k24", "4k30"], to60 = to30 + ["4k60"]
        ok(RecSettings.fps(for: .k4, keeping: 60, modes: to60) == 60, "4K60 を使えるカメラなら 60fps のまま 4K")
        ok(RecSettings.fps(for: .k4, keeping: 60, modes: to30) == 30, "4K30 までのカメラなら、60fps から 4K にすると 30fps")
        ok(RecSettings.fps(for: .k4, keeping: 60, modes: []) == 60, "使える組み合わせがまだ分からなければ fps を変えない")
        ok(RecSettings.fps(for: .k4, keeping: 24, modes: to30) == 24, "24fps のまま 4K")
        ok(RecSettings.fps(for: .p720, keeping: 30, modes: to30) == nil, "解像度が 1 つも使えなければ選べない")
        exit(failed ? 1 : 0)
    }
}
