// Mac のカメラ「Mado」(CoreMediaIO Camera Extension。SPEC 6.3)。
// ほかのアプリ (Zoom・Meet・FaceTime・Photo Booth など) がカメラを使い始めたとき (startStream) だけ、
// 同じ PC の Mado のサーバー (ws://127.0.0.1:8080/ws) に role: 'vcam' でつなぎ、ビューアーと同じライブ映像 (0x03、H.264) を受け取って映す。
import CoreMediaIO
import Foundation

let providerSource = MadoProviderSource(clientQueue: nil)
CMIOExtensionProvider.startService(provider: providerSource.provider)
CFRunLoopRun()
