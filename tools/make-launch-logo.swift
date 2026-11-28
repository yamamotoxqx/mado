// 起動画面用の画像 (ロゴ 96pt + 「Mado」) をライト/ダークで書き出す。SPEC 7.3・8。
// 使い方: swift tools/make-launch-logo.swift ios/Mado/Assets.xcassets/LaunchLogo.imageset
import AppKit

let out = CommandLine.arguments[1]
let scale: CGFloat = 3
let W: CGFloat = 160, H: CGFloat = 170   // pt

func render(ink: NSColor, bg: NSColor, file: String) {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(W * scale), pixelsHigh: Int(H * scale), bitsPerSample: 8,
                               samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    let ctx = NSGraphicsContext(bitmapImageRep: rep)!
    NSGraphicsContext.current = ctx
    let cg = ctx.cgContext
    cg.scaleBy(x: scale, y: scale)
    // 上から描くために反転
    cg.translateBy(x: 0, y: H); cg.scaleBy(x: 1, y: -1)
    // ロゴ: viewBox 100 を 96pt に
    let s: CGFloat = 96 / 100
    cg.saveGState()
    cg.translateBy(x: (W - 96) / 2, y: 0)
    cg.scaleBy(x: s, y: s)
    cg.setStrokeColor(ink.cgColor); cg.setFillColor(ink.cgColor); cg.setLineWidth(7)
    cg.addPath(CGPath(roundedRect: CGRect(x: 18.5, y: 18.5, width: 63, height: 63), cornerWidth: 10, cornerHeight: 10, transform: nil)); cg.strokePath()
    cg.move(to: CGPoint(x: 50, y: 18.5)); cg.addLine(to: CGPoint(x: 50, y: 81.5))
    cg.move(to: CGPoint(x: 18.5, y: 50)); cg.addLine(to: CGPoint(x: 81.5, y: 50)); cg.strokePath()
    cg.setFillColor(bg.cgColor); cg.fillEllipse(in: CGRect(x: 39, y: 39, width: 22, height: 22))
    cg.strokeEllipse(in: CGRect(x: 39, y: 39, width: 22, height: 22))
    cg.setFillColor(ink.cgColor)
    cg.fillEllipse(in: CGRect(x: 50 - 3.6, y: 50 - 3.6, width: 7.2, height: 7.2))
    cg.fillEllipse(in: CGRect(x: 71.5 - 3.6, y: 28.5 - 3.6, width: 7.2, height: 7.2))
    cg.restoreGState()
    // 文字 (反転を戻して描く)
    cg.saveGState()
    cg.translateBy(x: 0, y: H); cg.scaleBy(x: 1, y: -1)
    var font = NSFont.systemFont(ofSize: 30, weight: .bold)
    if let d = font.fontDescriptor.withDesign(.rounded), let f = NSFont(descriptor: d, size: 30) { font = f }
    let str = NSAttributedString(string: "Mado", attributes: [.font: font, .foregroundColor: ink])
    let sz = str.size()
    str.draw(at: NSPoint(x: (W - sz.width) / 2, y: H - 96 - 18 - sz.height))
    cg.restoreGState()
    NSGraphicsContext.restoreGraphicsState()
    try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "\(out)/\(file)"))
}

func hex(_ v: UInt32) -> NSColor { NSColor(srgbRed: CGFloat((v >> 16) & 255) / 255, green: CGFloat((v >> 8) & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: 1) }
try? FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)
render(ink: hex(0x201f1e), bg: hex(0xeeecea), file: "LaunchLogo-light@3x.png")
render(ink: hex(0xe8e8e7), bg: hex(0x171717), file: "LaunchLogo-dark@3x.png")
let json = """
{
  "images" : [
    { "filename" : "LaunchLogo-light@3x.png", "idiom" : "universal", "scale" : "3x" },
    { "appearances" : [ { "appearance" : "luminosity", "value" : "dark" } ], "filename" : "LaunchLogo-dark@3x.png", "idiom" : "universal", "scale" : "3x" }
  ],
  "info" : { "author" : "xcode", "version" : 1 }
}
"""
try! json.write(toFile: "\(out)/Contents.json", atomically: true, encoding: .utf8)
print("ok")
