// H.264 (Annex B、1 アクセスユニット) を VTDecompressionSession でデコードする
import CoreMedia
import Foundation
import VideoToolbox

final class H264Decoder {
    private var session: VTDecompressionSession?
    private var format: CMVideoFormatDescription?
    private var sps = Data()
    private var pps = Data()

    func reset() {
        if let session { VTDecompressionSessionInvalidate(session) }
        session = nil
        format = nil
        sps = Data()
        pps = Data()
    }

    /// デコードできたら画像を返す。nil ならキーフレームから出し直してもらう
    func decode(_ au: Data) -> CVImageBuffer? {
        var avcc = Data()
        var newSPS: Data?
        var newPPS: Data?
        for nal in Self.nalUnits(au) {
            guard let first = nal.first else { continue }
            switch first & 0x1F {
            case 7: newSPS = nal
            case 8: newPPS = nal
            case 9: continue // AUD
            default:
                var len = UInt32(nal.count).bigEndian
                avcc.append(Data(bytes: &len, count: 4))
                avcc.append(nal)
            }
        }
        if let s = newSPS, let p = newPPS, s != sps || p != pps || session == nil {
            sps = s
            pps = p
            guard makeSession() else { return nil }
        }
        guard let session, let format, !avcc.isEmpty else { return nil }

        var block: CMBlockBuffer?
        let len = avcc.count
        guard CMBlockBufferCreateWithMemoryBlock(allocator: kCFAllocatorDefault, memoryBlock: nil, blockLength: len,
                                                 blockAllocator: kCFAllocatorDefault, customBlockSource: nil,
                                                 offsetToData: 0, dataLength: len, flags: 0, blockBufferOut: &block) == noErr,
              let block,
              avcc.withUnsafeBytes({ CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: block, offsetIntoDestination: 0, dataLength: len) }) == noErr
        else { return nil }
        var sample: CMSampleBuffer?
        var size = len
        guard CMSampleBufferCreateReady(allocator: kCFAllocatorDefault, dataBuffer: block, formatDescription: format,
                                        sampleCount: 1, sampleTimingEntryCount: 0, sampleTimingArray: nil,
                                        sampleSizeEntryCount: 1, sampleSizeArray: &size, sampleBufferOut: &sample) == noErr,
              let sample
        else { return nil }

        var out: CVImageBuffer?
        // 同期でデコードする (フラグなし)。ハンドラーは戻る前に呼ばれる
        let st = VTDecompressionSessionDecodeFrame(session, sampleBuffer: sample, flags: [], infoFlagsOut: nil) { status, _, image, _, _ in
            if status == noErr { out = image }
        }
        if st == kVTInvalidSessionErr { self.session = nil }
        return st == noErr ? out : nil
    }

    private func makeSession() -> Bool {
        var fd: CMFormatDescription?
        let st = sps.withUnsafeBytes { s in
            pps.withUnsafeBytes { p in
                let ptrs = [s.bindMemory(to: UInt8.self).baseAddress!, p.bindMemory(to: UInt8.self).baseAddress!]
                let sizes = [sps.count, pps.count]
                return CMVideoFormatDescriptionCreateFromH264ParameterSets(allocator: kCFAllocatorDefault, parameterSetCount: 2,
                                                                           parameterSetPointers: ptrs, parameterSetSizes: sizes,
                                                                           nalUnitHeaderLength: 4, formatDescriptionOut: &fd)
            }
        }
        guard st == noErr, let fd else { return false }
        if let session, VTDecompressionSessionCanAcceptFormatDescription(session, formatDescription: fd) {
            format = fd
            return true
        }
        if let session { VTDecompressionSessionInvalidate(session) }
        session = nil
        let attrs: [CFString: Any] = [kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary]
        var s: VTDecompressionSession?
        guard VTDecompressionSessionCreate(allocator: kCFAllocatorDefault, formatDescription: fd, decoderSpecification: nil,
                                           imageBufferAttributes: attrs as CFDictionary, outputCallback: nil,
                                           decompressionSessionOut: &s) == noErr, let s
        else { return false }
        VTSessionSetProperty(s, key: kVTDecompressionPropertyKey_RealTime, value: kCFBooleanTrue)
        session = s
        format = fd
        return true
    }

    /// 開始コード (00 00 01 / 00 00 00 01) で区切った NAL ユニット
    static func nalUnits(_ d: Data) -> [Data] {
        var out: [Data] = []
        d.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            let b = raw.bindMemory(to: UInt8.self)
            let n = b.count
            var i = 0
            var start = -1
            while i + 2 < n {
                if b[i] == 0, b[i + 1] == 0, b[i + 2] == 1 {
                    if start >= 0 {
                        var end = i
                        if end > start, b[end - 1] == 0 { end -= 1 } // 4 バイトの開始コードの先頭の 0
                        if end > start { out.append(Data(b[start..<end])) }
                    }
                    i += 3
                    start = i
                } else {
                    i += 1
                }
            }
            if start >= 0, start < n { out.append(Data(b[start..<n])) }
        }
        return out
    }
}
