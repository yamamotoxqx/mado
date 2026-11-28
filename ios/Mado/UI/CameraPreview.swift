import AVFoundation
import SwiftUI

/// プレビュー用のレイヤーはアプリで 1 つだけ持ち、表示中の画面に付け替える。
/// (画面ごとに AVCaptureVideoPreviewLayer を作ると、古い方が外れるときに新しい方の映像まで止まり真っ黒になることがある)
final class SharedPreview {
    static let shared = SharedPreview()
    let layer = AVCaptureVideoPreviewLayer()

    private init() {
        layer.videoGravity = .resizeAspectFill
    }

    func attach(session: AVCaptureSession) {
        if layer.session !== session { layer.session = session }
    }

    /// 画面は縦固定なので表示の回転は 90° (録画の向きとは別)
    func fixRotation() {
        if let c = layer.connection, c.isVideoRotationAngleSupported(90), c.videoRotationAngle != 90 {
            c.videoRotationAngle = 90
        }
    }
}

/// カメラのプレビュー
struct CameraPreview: UIViewRepresentable {
    let session: AVCaptureSession

    final class HostView: UIView {

        /// 共有レイヤーをこのビューに付ける (別の画面に付いていれば移す)
        func claim() {
            let p = SharedPreview.shared.layer
            if p.superlayer !== layer {
                p.removeFromSuperlayer()
                layer.addSublayer(p)
            }
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            p.frame = bounds
            CATransaction.commit()
            SharedPreview.shared.fixRotation()
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { claim() }
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            if window != nil { claim() }
        }
    }

    func makeUIView(context: Context) -> HostView {
        SharedPreview.shared.attach(session: session)
        let v = HostView()
        v.backgroundColor = UIColor(named: "surface3")
        v.clipsToBounds = true
        return v
    }

    func updateUIView(_ v: HostView, context: Context) {
        SharedPreview.shared.attach(session: session)
        v.setNeedsLayout()
    }
}
