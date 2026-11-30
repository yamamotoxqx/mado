// PC アプリのアイコンを描く (SPEC 7.2 の寸法)。一度だけ手で実行し、出来た PNG をコミットする。
//   swift desktop/scripts/make-icons.swift desktop/src-tauri/icons
//   → app-icon.png (1024。macOS 流の角丸タイル。これを `tauri icon` に渡す) と tray*.png (メニューバー用。下の説明)
import AppKit

let out = URL(fileURLWithPath: CommandLine.arguments.dropFirst().first ?? ".")

func rgb(_ hex: UInt32) -> CGColor {
    CGColor(srgbRed: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255, alpha: 1)
}

func render(size: Int, _ draw: (CGContext) -> Void) -> Data {
    let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    // SVG と同じく左上原点・y 下向きにする
    ctx.translateBy(x: 0, y: CGFloat(size)); ctx.scaleBy(x: 1, y: -1)
    draw(ctx)
    let rep = NSBitmapImageRep(cgImage: ctx.makeImage()!)
    return rep.representation(using: .png, properties: [:])!
}

/// viewBox 100 の窓のマーク。origin/scale で配置。lens は真ん中の円の中の色 (nil なら透明に抜く)
func mark(_ c: CGContext, origin: CGPoint, scale s: CGFloat, line: CGColor, lens: CGColor?, stroke: CGFloat, dot: CGFloat) {
    func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: origin.x + x * s, y: origin.y + y * s) }
    c.setStrokeColor(line); c.setFillColor(line); c.setLineWidth(stroke * s)
    c.addPath(CGPath(roundedRect: CGRect(origin: p(18.5, 18.5), size: CGSize(width: 63 * s, height: 63 * s)), cornerWidth: 10 * s, cornerHeight: 10 * s, transform: nil))
    c.strokePath()
    c.move(to: p(50, 18.5)); c.addLine(to: p(50, 81.5)); c.move(to: p(18.5, 50)); c.addLine(to: p(81.5, 50)); c.strokePath()
    let lensRect = CGRect(x: origin.x + 39 * s, y: origin.y + 39 * s, width: 22 * s, height: 22 * s)
    if let lens { c.setFillColor(lens); c.fillEllipse(in: lensRect) } else {
        c.setBlendMode(.clear); c.fillEllipse(in: lensRect); c.setBlendMode(.normal)
    }
    c.setStrokeColor(line); c.setFillColor(line); c.strokeEllipse(in: lensRect)
    for (x, y) in [(50.0, 50.0), (71.5, 28.5)] {
        c.fillEllipse(in: CGRect(x: origin.x + (x - dot) * s, y: origin.y + (y - dot) * s, width: 2 * dot * s, height: 2 * dot * s))
    }
}

// アプリのアイコン: 1024 の中に 824 の角丸タイル (macOS のアイコンの決まった大きさ)。色はすみのライト
let app = render(size: 1024) { c in
    let tile = CGRect(x: 100, y: 100, width: 824, height: 824)
    c.addPath(CGPath(roundedRect: tile, cornerWidth: 185, cornerHeight: 185, transform: nil))
    c.setFillColor(rgb(0xeeecea)); c.fillPath()
    // タイルの中にマーク (わくがタイルの約 6 割になる大きさ)
    mark(c, origin: CGPoint(x: 100, y: 100), scale: 8.24, line: rgb(0x201f1e), lens: rgb(0xeeecea), stroke: 5, dot: 3.2)
}
try! app.write(to: out.appendingPathComponent("app-icon.png"))

// メニューバー (SPEC 6、MadoRecIndicator.png): 18pt の @1x (18px) と @2x (36px)。小さいので線は太め
//   tray      いつものマーク。黒 + 透明のテンプレート画像 (macOS が明暗に合わせて色を付ける) … 接続中
//   tray-dim  同じマークを不透明度 45% で (テンプレート) … 未接続
//   tray-rec  マーク全体を赤 #E5484D で (テンプレートにしない) … 録画中。メニューバーが明るくても暗くても見える
func trayIcon(size: Int, color: CGColor, alpha: CGFloat) -> Data {
    let s = CGFloat(size)
    return render(size: size) { c in
        c.setAlpha(alpha)
        c.beginTransparencyLayer(auxiliaryInfo: nil)   // 線の重なりで濃くならないよう、まとめて薄くする
        mark(c, origin: CGPoint(x: -s * 0.068, y: -s * 0.068), scale: s / 88, line: color, lens: nil, stroke: 8, dot: 4.2)
        c.endTransparencyLayer()
    }
}
for (name, color, alpha) in [("tray", CGColor(gray: 0, alpha: 1), 1.0), ("tray-dim", CGColor(gray: 0, alpha: 1), 0.45), ("tray-rec", rgb(0xE5484D), 1.0)] {
    try! trayIcon(size: 18, color: color, alpha: alpha).write(to: out.appendingPathComponent("\(name).png"))
    try! trayIcon(size: 36, color: color, alpha: alpha).write(to: out.appendingPathComponent("\(name)@2x.png"))
}
print("ok")
