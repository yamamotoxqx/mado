// 出力の大きさの画像を作る: ライブ映像の縮小 (縦向きは左右を黒で埋める)、切断中のぼかし、待っているときの Mado のマーク。
// 文字は出さない (会議の相手にも見えるため)
import CoreGraphics
import CoreImage
import CoreVideo
import Foundation
import VideoToolbox

final class Renderer {
    private(set) var mode = OutputMode.initial
    private var pool: CVPixelBufferPool?
    private var transfer: VTPixelTransferSession?
    private lazy var ci = CIContext(options: [.workingColorSpace: NSNull(), .outputColorSpace: NSNull(), .cacheIntermediates: false])

    func setMode(_ m: OutputMode) {
        guard m != mode || pool == nil else { return }
        let sameSize = m.width == mode.width && m.height == mode.height
        mode = m
        if sameSize && pool != nil { return }   // fps だけの変更は画像の大きさに関係ない
        pool = nil
        let attrs: [CFString: Any] = [
            kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey: Int(m.width),
            kCVPixelBufferHeightKey: Int(m.height),
            kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
        ]
        let poolAttrs: [CFString: Any] = [kCVPixelBufferPoolMinimumBufferCountKey: 4]
        CVPixelBufferPoolCreate(kCFAllocatorDefault, poolAttrs as CFDictionary, attrs as CFDictionary, &pool)
    }

    private func newBuffer() -> CVPixelBuffer? {
        guard let pool else { return nil }
        var pb: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &pb)
        return pb
    }

    /// ライブ映像を出力の大きさに。縦横比はそのまま、余りは黒 (縦向きなら左右)
    func live(_ src: CVImageBuffer) -> CVPixelBuffer? {
        guard let dst = newBuffer() else { return nil }
        if transfer == nil {
            var t: VTPixelTransferSession?
            VTPixelTransferSessionCreate(allocator: kCFAllocatorDefault, pixelTransferSessionOut: &t)
            if let t { VTSessionSetProperty(t, key: kVTPixelTransferPropertyKey_ScalingMode, value: kVTScalingMode_Letterbox) }
            transfer = t
        }
        guard let transfer else { return nil }
        let sw = CVPixelBufferGetWidth(src), sh = CVPixelBufferGetHeight(src)
        let same = abs(Double(sw) * Double(mode.height) - Double(sh) * Double(mode.width)) < Double(sh) // 縦横比が (ほぼ) 同じ
        if !same { fill(dst, gray: 0) }
        guard VTPixelTransferSessionTransferImage(transfer, from: src, to: dst) == noErr else { return nil }
        return dst
    }

    /// 切断中: 最後のフレームをぼかして (1080p で 18px) 暗くする。ビューアーの ?clean=1 (blur 18px, brightness .78) と同じ
    func blurred(_ src: CVPixelBuffer) -> CVPixelBuffer? {
        guard let dst = newBuffer() else { return nil }
        let img = CIImage(cvPixelBuffer: src)
        let radius = 18 * Double(mode.height) / 1080
        let dark: CGFloat = 0.78
        let out = img.clampedToExtent()
            .applyingGaussianBlur(sigma: radius)
            .applyingFilter("CIColorMatrix", parameters: [
                "inputRVector": CIVector(x: dark, y: 0, z: 0, w: 0),
                "inputGVector": CIVector(x: 0, y: dark, z: 0, w: 0),
                "inputBVector": CIVector(x: 0, y: 0, z: dark, w: 0),
            ])
            .cropped(to: img.extent)
        ci.render(out, to: dst)
        return dst
    }

    /// iPhone を待っている / サーバーにつながらない: すみ色 (#171717) の真ん中に Mado のマーク (#5c5b59)
    func mark() -> CVPixelBuffer? {
        guard let dst = newBuffer() else { return nil }
        CVPixelBufferLockBaseAddress(dst, [])
        defer { CVPixelBufferUnlockBaseAddress(dst, []) }
        let w = CVPixelBufferGetWidth(dst), h = CVPixelBufferGetHeight(dst)
        guard let base = CVPixelBufferGetBaseAddress(dst),
              let ctx = CGContext(data: base, width: w, height: h, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(dst),
                                  space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
        else { return nil }
        let bg = CGColor(srgbRed: 0x17 / 255, green: 0x17 / 255, blue: 0x17 / 255, alpha: 1)
        let fg = CGColor(srgbRed: 0x5C / 255, green: 0x5B / 255, blue: 0x59 / 255, alpha: 1)
        ctx.setFillColor(bg)
        ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))

        // マークは viewBox 100 (SPEC 7.3 のアプリ内ロゴ。線 7、点は半径 3.6)。高さの 15% くらい
        let size = CGFloat(h) * 0.15
        ctx.translateBy(x: (CGFloat(w) - size) / 2, y: (CGFloat(h) + size) / 2)
        ctx.scaleBy(x: size / 100, y: -size / 100) // SVG と同じ向き (y は下へ)
        ctx.setStrokeColor(fg)
        ctx.setFillColor(fg)
        ctx.setLineWidth(7)
        ctx.addPath(CGPath(roundedRect: CGRect(x: 18.5, y: 18.5, width: 63, height: 63), cornerWidth: 10, cornerHeight: 10, transform: nil))
        ctx.move(to: CGPoint(x: 50, y: 18.5)); ctx.addLine(to: CGPoint(x: 50, y: 81.5))
        ctx.move(to: CGPoint(x: 18.5, y: 50)); ctx.addLine(to: CGPoint(x: 81.5, y: 50))
        ctx.strokePath()
        let lens = CGRect(x: 39, y: 39, width: 22, height: 22)
        ctx.setFillColor(bg)
        ctx.fillEllipse(in: lens)
        ctx.strokeEllipse(in: lens)
        ctx.setFillColor(fg)
        ctx.fillEllipse(in: CGRect(x: 50 - 3.6, y: 50 - 3.6, width: 7.2, height: 7.2))
        ctx.fillEllipse(in: CGRect(x: 71.5 - 3.6, y: 28.5 - 3.6, width: 7.2, height: 7.2))
        return dst
    }

    /// BGRA を黒 (不透明) で埋める
    private func fill(_ pb: CVPixelBuffer, gray: UInt8) {
        CVPixelBufferLockBaseAddress(pb, [])
        defer { CVPixelBufferUnlockBaseAddress(pb, []) }
        guard let base = CVPixelBufferGetBaseAddress(pb) else { return }
        var px: UInt32 = 0xFF00_0000 | UInt32(gray) << 16 | UInt32(gray) << 8 | UInt32(gray)
        memset_pattern4(base, &px, CVPixelBufferGetBytesPerRow(pb) * CVPixelBufferGetHeight(pb))
    }
}
