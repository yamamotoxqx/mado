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

    /// 共有レイヤーの持ち主は 1 つだけ。画面に入った (didMoveToWindow) ビューが持ち主になり、
    /// 持ち主でないビューの layoutSubviews では取り返さない。
    /// (以前は layoutSubviews のたびに付け替えていて、画面の切り替えのフェード中に 2 つのビューが同時にあると、
    ///  付け替え → 相手のレイアウト → 付け替え… が止まらず、メインスレッドが固まった)
    final class HostView: UIView {
        private static let hosts = NSHashTable<HostView>.weakObjects()

        private var owns: Bool { SharedPreview.shared.layer.superlayer === layer }

        /// 共有レイヤーをこのビューに付ける (別の画面に付いていれば移す)
        func claim() {
            let p = SharedPreview.shared.layer
            if p.superlayer !== layer {
                p.removeFromSuperlayer()
                layer.addSublayer(p)
            }
            fit()
        }

        private func fit() {
            let p = SharedPreview.shared.layer
            if p.frame != bounds {
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                p.frame = bounds
                CATransaction.commit()
            }
            SharedPreview.shared.fixRotation()
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil {
                Self.hosts.add(self)
                claim()
            } else {
                Self.hosts.remove(self)
                // 持ち主が画面から外れたら、まだ画面にあるほかのビューに渡す
                if owns {
                    SharedPreview.shared.layer.removeFromSuperlayer()
                    Self.hosts.allObjects.last(where: { $0.window != nil })?.claim()
                }
            }
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            guard window != nil else { return }
            if owns { fit() }
            else if SharedPreview.shared.layer.superlayer == nil { claim() }   // 誰も持っていないときだけ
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
