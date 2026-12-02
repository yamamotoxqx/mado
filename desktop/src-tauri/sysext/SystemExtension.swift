// Mac のカメラ「Mado」(Camera Extension) を入れる・外す・状態を確かめる (OSSystemExtensionRequest)。SPEC 6.3。
// build.rs が静的ライブラリにして Rust (main.rs の vcam) から呼ぶ。状態は JSON の文字列でコールバックに渡す:
//   {"state": "none" | "waiting" | "enabled" | "outside" | "unknown", "busy": bool, "error": "…" | null, "errorSeq": n}
//   outside = アプリケーションフォルダの外から開いた (macOS が入れさせない)
import AppKit
import AVFoundation
import Foundation
import SystemExtensions

public typealias MadoSysExtCallback = @convention(c) (UnsafePointer<CChar>) -> Void

private let extensionID = "im.yam.mado.desktop.camera"
/// 拡張のカメラの ID (camera-extension/Extension/Provider.swift の deviceID と同じ)
private let cameraUID = "6D61646F-0001-4000-8000-4D61634D6164"

private final class Manager: NSObject, OSSystemExtensionRequestDelegate {
    static let shared = Manager()

    enum Kind { case activate, deactivate, properties }

    let queue = DispatchQueue(label: "im.yam.mado.desktop.sysext")
    var callback: MadoSysExtCallback?
    private var kinds: [ObjectIdentifier: Kind] = [:]
    private var state = "unknown"
    private var busy = false
    private var error: String?
    private var errorSeq = 0

    var outside: Bool { !Bundle.main.bundlePath.hasPrefix("/Applications/") }
    private var replaceTried = false
    private var reactivateTried = false
    private var visibleChecked = false

    /// カメラの一覧に「Mado」が出ているか (一覧を見るだけならカメラの許可は要らない)
    var cameraVisible: Bool {
        AVCaptureDevice(uniqueID: cameraUID) != nil
    }

    /// 入っているのにカメラの一覧に出ないとき、activation をもう一度出す (1 回の起動につき 1 回)。
    /// 置き換えのとき、macOS が古い拡張を止めている最中に新しい拡張を登録しようとして失敗し
    /// (launchd: Submit job failed … Operation already in progress)、再起動するまで一覧から消えることがあるため
    func checkVisible(after seconds: Double) {
        queue.asyncAfter(deadline: .now() + seconds) {
            guard self.state == "enabled", !self.busy, !self.reactivateTried else { return }
            let visible = DispatchQueue.main.sync { self.cameraVisible }
            guard !visible else { return }
            self.reactivateTried = true
            NSLog("Mado: Mac のカメラが一覧に出ません。もう一度登録します")
            self.submit(.activate)
        }
    }

    /// このアプリに入っている拡張の CFBundleVersion
    var bundledVersion: String? {
        let plist = Bundle.main.bundleURL.appendingPathComponent("Contents/Library/SystemExtensions/\(extensionID).systemextension/Contents/Info.plist")
        return (NSDictionary(contentsOf: plist) as? [String: Any])?["CFBundleVersion"] as? String
    }

    func emit() {
        var obj: [String: Any] = ["state": state, "busy": busy, "errorSeq": errorSeq]
        obj["error"] = error ?? NSNull()
        guard let data = try? JSONSerialization.data(withJSONObject: obj), let s = String(data: data, encoding: .utf8) else { return }
        s.withCString { callback?($0) }
    }

    func submit(_ kind: Kind) {
        queue.async {
            if self.outside {
                self.state = "outside"
                self.busy = false
                return self.emit()
            }
            let r: OSSystemExtensionRequest
            switch kind {
            case .activate: r = .activationRequest(forExtensionWithIdentifier: extensionID, queue: self.queue)
            case .deactivate: r = .deactivationRequest(forExtensionWithIdentifier: extensionID, queue: self.queue)
            case .properties:
                guard #available(macOS 12.0, *) else { return }
                r = .propertiesRequest(forExtensionWithIdentifier: extensionID, queue: self.queue)
            }
            r.delegate = self
            self.kinds[ObjectIdentifier(r)] = kind
            if kind != .properties {
                self.busy = true
                self.error = nil
                self.emit()
            }
            OSSystemExtensionManager.shared.submitRequest(r)
        }
    }

    private func finish(_ r: OSSystemExtensionRequest) -> Kind? {
        kinds.removeValue(forKey: ObjectIdentifier(r))
    }

    // 置き換えの確認は常に置き換える (新しいビルドの拡張に入れ替える)
    func request(_ request: OSSystemExtensionRequest, actionForReplacingExtension existing: OSSystemExtensionProperties,
                 withExtension ext: OSSystemExtensionProperties) -> OSSystemExtensionRequest.ReplacementAction {
        .replace
    }

    func requestNeedsUserApproval(_ request: OSSystemExtensionRequest) {
        state = "waiting"
        busy = false
        emit()
    }

    func request(_ request: OSSystemExtensionRequest, didFinishWithResult result: OSSystemExtensionRequest.Result) {
        let kind = finish(request)
        busy = false
        switch kind {
        case .activate:
            state = "enabled"       // .willCompleteAfterReboot でも、再起動のあとは使える
            checkVisible(after: 4)
        case .deactivate: state = "none"
        default: break
        }
        emit()
    }

    func request(_ request: OSSystemExtensionRequest, didFailWithError e: Error) {
        let kind = finish(request)
        busy = false
        let code = (e as NSError).domain == OSSystemExtensionErrorDomain ? OSSystemExtensionError.Code(rawValue: (e as NSError).code) : nil
        switch (kind, code) {
        case (_, .unsupportedParentBundleLocation?):
            state = "outside"
        case (.deactivate?, .extensionNotFound?):
            state = "none"
        case (_, .requestCanceled?), (_, .requestSuperseded?):
            break
        case (.properties?, _):
            break
        default:
            error = e.localizedDescription
            errorSeq += 1
        }
        emit()
        // 失敗のあとは今の本当の状態を確かめ直す
        if kind != .properties { submit(.properties) }
    }

    @available(macOS 12.0, *)
    func request(_ request: OSSystemExtensionRequest, foundProperties properties: [OSSystemExtensionProperties]) {
        _ = finish(request)
        let live = properties.filter { !$0.isUninstalling }
        if let on = live.first(where: { $0.isEnabled }) {
            state = "enabled"
            // 入っているのがこのアプリの中の拡張と違う版なら、置き換える (アプリを入れ直しただけで新しい拡張になるように。1 回だけ)
            if let mine = bundledVersion, on.bundleVersion != mine, !replaceTried, !live.contains(where: { $0.bundleVersion == mine }) {
                replaceTried = true
                NSLog("Mado: Mac のカメラを置き換えます (\(on.bundleVersion) → \(mine))")
                emit()
                return submit(.activate)
            }
            if !visibleChecked {
                visibleChecked = true
                checkVisible(after: 2)
            }
        } else if live.contains(where: { $0.isAwaitingUserApproval }) {
            state = "waiting"
        } else {
            state = "none"
        }
        emit()
    }
}

@_cdecl("mado_sysext_init")
public func madoSysExtInit(_ cb: MadoSysExtCallback) {
    Manager.shared.queue.sync { Manager.shared.callback = cb }
}

@_cdecl("mado_sysext_activate")
public func madoSysExtActivate() { Manager.shared.submit(.activate) }

@_cdecl("mado_sysext_deactivate")
public func madoSysExtDeactivate() { Manager.shared.submit(.deactivate) }

/// 今の状態を確かめる (propertiesRequest)。結果はコールバックで
@_cdecl("mado_sysext_refresh")
public func madoSysExtRefresh() { Manager.shared.submit(.properties) }

/// 拡張を許可する画面を開く。macOS 15 以降は「一般 → ログイン項目と機能拡張」、14 までは「プライバシーとセキュリティ」
@_cdecl("mado_sysext_open_settings")
public func madoSysExtOpenSettings() {
    let s = ProcessInfo.processInfo.operatingSystemVersion.majorVersion >= 15
        ? "x-apple.systempreferences:com.apple.LoginItems-Settings.extension"
        : "x-apple.systempreferences:com.apple.preference.security?General"
    if let url = URL(string: s) {
        DispatchQueue.main.async { NSWorkspace.shared.open(url) }
    }
}
