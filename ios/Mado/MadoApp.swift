import SwiftUI

@main
struct MadoApp: App {
    @StateObject private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
                .onChange(of: scenePhase) { _, p in model.scenePhaseChanged(p) }
        }
    }
}

struct RootView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        ZStack {
            switch model.phase {
            case .launch: LaunchView()
            case .welcome: WelcomeView()
            case .permission: PermissionView()
            case .denied: DeniedView()
            case .main:
                if model.showsCamera { CameraView() } else { ConnectView() }
            }
            // 録画中は画面のフチを赤くする (PC と切れていても。黒画面では出さない。SPEC 8.1)
            if model.phase == .main && model.isRecording && !model.dimmed { RecBorder() }
            if model.dimmed { DimView().transition(.opacity) }
            if model.identifying { NameView(name: model.shownName).transition(.opacity) }
        }
        .animation(.easeOut(duration: 0.2), value: model.dimmed)
        .animation(.easeOut(duration: 0.2), value: model.identifying)
        .statusBarHidden(model.dimmed)
        // 設定は撮影画面と接続待ちの両方から開く。ここに付けると、開いたままつながって画面が替わっても閉じない
        .sheet(isPresented: $model.showSettings) { SettingsSheet().environmentObject(model) }
        .sheet(isPresented: $model.showGuide) { GuideView().environmentObject(model) }
    }
}
