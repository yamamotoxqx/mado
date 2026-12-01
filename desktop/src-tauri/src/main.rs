// Mado の PC アプリ (SPEC 6)。
// - Node サーバー (server.js を単体実行ファイルにしたもの) を sidecar として起動する
// - 窓にはビューアー (http://localhost:8080/) をそのまま表示する
// - 窓を閉じてもサーバーは止めず、メニューバーに残る (窓を開く / 設定… / ブラウザーで開く / ログイン時に起動 / 終了)
// - 録画中に終了しようとしたら確認する
// - 設定は別の小さな窓で /settings?app=1 を開く。ページの中のリンク /app/* (設定を開く・保存先を選ぶ・ログイン時に起動) は
//   窓の on_navigation で横取りする (ページから Tauri の機能は呼ばない。保存先は合言葉つきの /api/app/rec-dir でサーバーに伝える)
// - Mac のカメラ (Camera Extension、SPEC 6.3) を入れる・外す。状態は設定の窓に window.MadoApp.set({vcam}) で伝える
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

const PORT: u16 = 8080;
const VIEWER_URL: &str = "http://localhost:8080/";
const SETTINGS_URL: &str = "http://localhost:8080/settings?app=1";
const AUTOSTART_ARG: &str = "--autostart";

struct AppState {
    token: String,
    child: Mutex<Option<CommandChild>>,
    server_exited: AtomicBool,
    /// true のあいだは終了を止めない (確認が済んだ、またはサーバーを止め終えた)
    allow_exit: AtomicBool,
    /// 終了の確認・後片付けの最中 (二重に出さない)
    quitting: AtomicBool,
    log: Mutex<Option<std::fs::File>>,
    /// /api/app/* の直近のエラー (ログに同じものを並べないため)
    api_err: Mutex<Option<String>>,
    /// メニューバーのメニューの「ログイン時に起動」(設定の窓から切り替えたときもチェックを合わせる)
    login_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
}

impl AppState {
    fn log(&self, line: &str) {
        if let Ok(mut g) = self.log.lock() {
            if let Some(f) = g.as_mut() {
                let _ = writeln!(f, "{line}");
            }
        }
        #[cfg(debug_assertions)]
        println!("{line}");
    }
}

fn main() {
    tauri::Builder::default()
        // 二重起動を止める (2 つ目はサーバーを起動できない)。2 つ目を開いたら 1 つ目の窓を前に出して、2 つ目は終わる
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_window(app)))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![AUTOSTART_ARG])))
        .on_menu_event(|app, ev| match ev.id().as_ref() {
            "app-quit" => request_quit(app),
            "app-settings" => open_settings(app),
            _ => {}
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let log = open_log(&handle);
            app.manage(AppState {
                token: random_token(),
                child: Mutex::new(None),
                server_exited: AtomicBool::new(false),
                allow_exit: AtomicBool::new(false),
                quitting: AtomicBool::new(false),
                log: Mutex::new(log),
                api_err: Mutex::new(None),
                login_item: Mutex::new(None),
            });

            start_server(&handle)?;
            #[cfg(target_os = "macos")]
            vcam::init(&handle);
            build_tray(&handle)?;
            app.set_menu(app_menu(&handle)?)?;

            // ログイン時の自動起動では窓を出さず、メニューバーにだけ置く
            let autostarted = std::env::args().any(|a| a == AUTOSTART_ARG);
            create_window(&handle, !autostarted)?;
            if autostarted {
                set_dock_visible(&handle, false);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Mado の起動に失敗しました")
        .run(|app, event| match event {
            // ⌘Q や Dock の「終了」も、メニューバーの「終了」と同じ確認を通す
            RunEvent::ExitRequested { api, .. } => {
                if !app.state::<AppState>().allow_exit.load(Ordering::SeqCst) {
                    api.prevent_exit();
                    request_quit(app);
                }
            }
            // ログアウトや AppleScript の quit などは ExitRequested を通らずここに来る。
            // 確認は出せないが、サーバーに終了を頼んで書きかけの録画を確定させてから終わる
            RunEvent::Exit => stop_server(app),
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => show_window(app),
            _ => {}
        });
}

// ---------------------------------------------------------------- サーバー (sidecar)

fn start_server(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let state = app.state::<AppState>();
    let resources = app.path().resource_dir()?;
    let rec_dir = app.path().video_dir().unwrap_or_else(|_| app.path().home_dir().unwrap_or_default()).join("Mado");
    let data_dir = app.path().data_dir()?.join("Mado");

    let mut cmd = app
        .shell()
        .sidecar("mado-server")?
        .env("PUBLIC_DIR", resources.join("public"))
        .env("REC_DIR", &rec_dir)
        .env("DATA_DIR", &data_dir)
        .env("HTTP_PORT", PORT.to_string())
        .env("MADO_APP_TOKEN", &state.token)
        .env("MADO_EXIT_ON_STDIN_END", "1");
    // Finder から開いたアプリには Homebrew などの PATH が通っていないので、ffmpeg (任意。再mux 用) を探して渡す
    if let Some(ff) = find_ffmpeg() {
        cmd = cmd.env("FFMPEG_PATH", ff);
    }

    let (mut rx, child) = cmd.spawn()?;
    state.log(&format!("[app] サーバーを起動しました (pid {})", child.pid()));
    *state.child.lock().unwrap() = Some(child);

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(ev) = rx.recv().await {
            let st = app.state::<AppState>();
            match ev {
                CommandEvent::Stdout(b) | CommandEvent::Stderr(b) => st.log(String::from_utf8_lossy(&b).trim_end()),
                CommandEvent::Terminated(p) => {
                    st.log(&format!("[app] サーバーが終了しました (code {:?})", p.code));
                    st.server_exited.store(true, Ordering::SeqCst);
                    st.child.lock().unwrap().take();
                }
                _ => {}
            }
        }
    });
    Ok(())
}

fn find_ffmpeg() -> Option<PathBuf> {
    ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/opt/local/bin/ffmpeg", "/usr/bin/ffmpeg"]
        .iter()
        .map(PathBuf::from)
        .find(|p| p.is_file())
}

/// サーバーの /api/app/* を呼ぶ (localhost だけなので標準ライブラリの TCP で足りる)。
/// 失敗は状態が変わったときだけログに出す (毎秒のポーリングで同じエラーを並べない)
fn api(app: &AppHandle, method: &str, path: &str) -> Option<serde_json::Value> {
    let st = app.state::<AppState>();
    let r = http_json(PORT, &st.token, method, path);
    let err = r.as_ref().err().cloned();
    let mut last = st.api_err.lock().unwrap();
    if *last != err {
        match &err {
            Some(e) => st.log(&format!("[app] サーバーの状態を読めません ({method} {path}): {e}")),
            None => st.log("[app] サーバーの状態を読めるようになりました"),
        }
        *last = err;
    }
    r.ok()
}

fn http_json(port: u16, token: &str, method: &str, path: &str) -> Result<serde_json::Value, String> {
    http_json_body(port, token, method, path, "")
}

fn http_json_body(port: u16, token: &str, method: &str, path: &str, body: &str) -> Result<serde_json::Value, String> {
    let addr = ([127, 0, 0, 1], port).into();
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_millis(500)).map_err(|e| format!("接続できません: {e}"))?;
    s.set_read_timeout(Some(Duration::from_secs(2))).map_err(|e| e.to_string())?;
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: localhost\r\nX-Mado-Token: {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    s.write_all(req.as_bytes()).map_err(|e| format!("送れません: {e}"))?;
    let mut buf = Vec::new();
    s.read_to_end(&mut buf).map_err(|e| format!("受け取れません: {e}"))?;
    parse_http_json(&buf)
}

/// HTTP/1.1 の応答から JSON を取り出す。Content-Length でも chunked でも読める
fn parse_http_json(buf: &[u8]) -> Result<serde_json::Value, String> {
    let sep = buf.windows(4).position(|w| w == b"\r\n\r\n").ok_or("応答の形が違います")?;
    let head = String::from_utf8_lossy(&buf[..sep]);
    let body = &buf[sep + 4..];
    let status = head.lines().next().unwrap_or("");
    let chunked = head.lines().any(|l| {
        let l = l.to_ascii_lowercase();
        l.starts_with("transfer-encoding:") && l.contains("chunked")
    });
    let body = if chunked { dechunk(body)? } else { body.to_vec() };
    if status.split_whitespace().nth(1) != Some("200") {
        // サーバーが {error} を返していれば、その文言を使う (保存先を変えられないときの理由など)
        let reason = serde_json::from_slice::<serde_json::Value>(&body).ok().and_then(|v| v["error"].as_str().map(String::from));
        return Err(reason.unwrap_or_else(|| format!("応答: {status}")));
    }
    serde_json::from_slice(&body).map_err(|e| format!("JSON を読めません: {e}"))
}

fn dechunk(mut b: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    loop {
        let eol = b.windows(2).position(|w| w == b"\r\n").ok_or("chunked の形が違います")?;
        let size_str = String::from_utf8_lossy(&b[..eol]);
        let size = usize::from_str_radix(size_str.split(';').next().unwrap_or("").trim(), 16).map_err(|_| "chunked の長さが読めません")?;
        b = &b[eol + 2..];
        if size == 0 {
            return Ok(out);
        }
        if b.len() < size + 2 {
            return Err("chunked が途中で切れています".into());
        }
        out.extend_from_slice(&b[..size]);
        b = &b[size + 2..];
    }
}

/// サーバーに終了を頼み (録画中のファイルを確定させる)、止まるまで少し待つ
fn stop_server(app: &AppHandle) {
    let st = app.state::<AppState>();
    if st.server_exited.load(Ordering::SeqCst) || st.child.lock().unwrap().is_none() {
        return;
    }
    let _ = api(app, "POST", "/api/app/shutdown");
    let t0 = Instant::now();
    while !st.server_exited.load(Ordering::SeqCst) && t0.elapsed() < Duration::from_secs(4) {
        std::thread::sleep(Duration::from_millis(100));
    }
    let left = st.child.lock().unwrap().take();
    if let Some(child) = left {
        st.log("[app] サーバーが止まらないので強制終了します");
        let _ = child.kill();
    }
}

// ---------------------------------------------------------------- 終了

fn request_quit(app: &AppHandle) {
    let st = app.state::<AppState>();
    if st.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let recording = api(&app, "GET", "/api/app/status")
            .and_then(|v| v.get("recording").and_then(|r| r.as_bool()))
            .unwrap_or(false);
        if !recording {
            return quit_now(&app);
        }
        show_window(&app);
        let app2 = app.clone();
        app.dialog()
            .message("録画中です。終了すると、PC に届いた分までで録画が止まります。")
            .title("録画中に終了しますか？")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom("終了".into(), "続ける".into()))
            .show(move |ok| {
                if ok {
                    std::thread::spawn(move || quit_now(&app2));
                } else {
                    app2.state::<AppState>().quitting.store(false, Ordering::SeqCst);
                }
            });
    });
}

fn quit_now(app: &AppHandle) {
    stop_server(app);
    app.state::<AppState>().allow_exit.store(true, Ordering::SeqCst);
    app.exit(0);
}

// ---------------------------------------------------------------- 窓

fn create_window(app: &AppHandle, visible: bool) -> tauri::Result<()> {
    let app_for_links = app.clone();
    let app_for_dl = app.clone();
    let app_for_nav = app.clone();
    let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Mado")
        .inner_size(1280.0, 840.0)
        .min_inner_size(720.0, 560.0)
        .visible(visible)
        // ビューアーの「設定」ボタン (リンク /app/open-settings) は、ページを移らずに設定の窓を開く
        .on_navigation(move |url| !handle_app_link(&app_for_nav, url))
        // 「再生」「OBS 用の画面を開く」など新しい窓で開くリンクは、いつものブラウザーで開く
        .on_new_window(move |url, _| {
            let _ = app_for_links.opener().open_url(url.as_str(), None::<&str>);
            NewWindowResponse::Deny
        })
        // 「保存」はダウンロードフォルダへ
        .on_download(move |_, ev| {
            if let DownloadEvent::Requested { url, destination } = ev {
                if let Ok(dir) = app_for_dl.path().download_dir() {
                    let name = url
                        .path_segments()
                        .and_then(|mut s| s.next_back().map(percent_decode))
                        .filter(|n| !n.is_empty())
                        .unwrap_or_else(|| "download".into());
                    *destination = unique_path(&dir, &name);
                }
            }
            true
        })
        .build()?;

    // 窓を閉じても終了しない (サーバーは動き続ける)。隠して Dock からも消す
    let app = app.clone();
    win.on_window_event(move |ev| {
        if let WindowEvent::CloseRequested { api, .. } = ev {
            api.prevent_close();
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.hide();
            }
            set_dock_visible(&app, false);
        }
    });
    Ok(())
}

/// ページの中のリンク /app/* をアプリの操作にする (SPEC 6)。横取りしたら true (ページは移らない)
fn handle_app_link(app: &AppHandle, url: &tauri::Url) -> bool {
    if url.host_str() != Some("localhost") || url.port_or_known_default() != Some(PORT) || !url.path().starts_with("/app/") {
        return false;
    }
    let app = app.clone();
    match url.path() {
        // 窓を作るのはイベントの処理の外で (処理中に作ると止まる OS がある)
        "/app/open-settings" => {
            std::thread::spawn(move || open_settings(&app));
        }
        "/app/pick-rec-dir" => pick_rec_dir(&app),
        "/app/login" => {
            let on = url.query_pairs().any(|(k, v)| k == "on" && v == "1");
            set_login(&app, on);
        }
        #[cfg(target_os = "macos")]
        "/app/vcam-install" => vcam::activate(),
        #[cfg(target_os = "macos")]
        "/app/vcam-uninstall" => vcam::deactivate(),
        #[cfg(target_os = "macos")]
        "/app/vcam-settings" => vcam::open_settings(),
        #[cfg(target_os = "macos")]
        "/app/vcam-refresh" => vcam::refresh(),
        _ => {}
    }
    true
}

/// 設定の窓 (幅 500・大きさ固定)。開いていれば新しく開かずに前に出す
fn open_settings(app: &AppHandle) {
    set_dock_visible(app, true);
    // Mac のカメラの状態は、設定の窓を開くたびに確かめる
    #[cfg(target_os = "macos")]
    vcam::refresh();
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let login = app.autolaunch().is_enabled().unwrap_or(false);
    #[allow(unused_mut)]
    let mut query = format!("&login={}", if login { 1 } else { 0 });
    // Mac のアプリで拡張が入っているときだけ「Mac のカメラ」の行を出す (&mac=1)。最後に分かった状態も渡しておく
    #[cfg(target_os = "macos")]
    if vcam::bundled(app) {
        query.push_str(&format!("&mac=1&vcam={}", vcam::last_state()));
    }
    let Ok(url) = format!("{SETTINGS_URL}{query}").parse() else { return };
    let app_for_nav = app.clone();
    let built = WebviewWindowBuilder::new(app, "settings", WebviewUrl::External(url))
        .title("設定")
        .inner_size(500.0, 820.0)
        .resizable(false)
        .maximizable(false)
        .minimizable(true)
        .on_navigation(move |url| !handle_app_link(&app_for_nav, url))
        .build();
    match built {
        Ok(w) => {
            let app = app.clone();
            w.on_window_event(move |ev| {
                // 設定を閉じたとき、メインの窓も隠れていれば Dock からも消す
                if let WindowEvent::Destroyed = ev {
                    let main_visible = app.get_webview_window("main").and_then(|m| m.is_visible().ok()).unwrap_or(false);
                    if !main_visible {
                        set_dock_visible(&app, false);
                    }
                }
            });
            let _ = w.set_focus();
        }
        Err(e) => app.state::<AppState>().log(&format!("[app] 設定ウィンドウを開けません: {e}")),
    }
}

/// 保存先を選ぶ (フォルダを選ぶダイアログ)。選んだら合言葉つきの /api/app/rec-dir でサーバーに伝える。録画中はサーバーが断る
fn pick_rec_dir(app: &AppHandle) {
    let app2 = app.clone();
    let mut dlg = app.dialog().file().set_title("保存先を選ぶ");
    if let Some(w) = app.get_webview_window("settings") {
        dlg = dlg.set_parent(&w);
    }
    dlg.pick_folder(move |picked| {
        let Some(path) = picked.and_then(|p| p.into_path().ok()) else { return };
        let body = serde_json::json!({ "dir": path.to_string_lossy() }).to_string();
        let st = app2.state::<AppState>();
        match http_json_body(PORT, &st.token, "POST", "/api/app/rec-dir", &body) {
            Ok(_) => st.log(&format!("[app] 保存先を変えました: {}", path.display())),
            Err(e) => {
                st.log(&format!("[app] 保存先を変えられません: {e}"));
                app2.dialog().message(e).title("保存先を変えられません").kind(MessageDialogKind::Warning).show(|_| {});
            }
        }
    });
}

/// ログイン時に起動 (メニューバーの項目と設定の窓で同じ設定)
fn set_login(app: &AppHandle, on: bool) {
    let al = app.autolaunch();
    let r = if on { al.enable() } else { al.disable() };
    if let Err(e) = r {
        app.state::<AppState>().log(&format!("[app] ログイン時に起動の切り替えに失敗: {e}"));
    }
    let now = al.is_enabled().unwrap_or(false);
    if let Some(item) = app.state::<AppState>().login_item.lock().unwrap().as_ref() {
        let _ = item.set_checked(now);
    }
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.eval(format!("window.MadoApp && window.MadoApp.set({{login: {now}}})"));
    }
}

fn show_window(app: &AppHandle) {
    set_dock_visible(app, true);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn set_dock_visible(app: &AppHandle, visible: bool) {
    #[cfg(target_os = "macos")]
    {
        let policy = if visible { tauri::ActivationPolicy::Regular } else { tauri::ActivationPolicy::Accessory };
        let _ = app.set_activation_policy(policy);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, visible);
}

// ---------------------------------------------------------------- アプリのメニュー
// 標準の「終了」(⌘Q) は確認を通らずに終わってしまうので、自前の「終了」に置き換える。
// 編集 (コピー・ペースト) はビューアーの入力欄で要るので残す

fn app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    use tauri::menu::Submenu;
    let sep = || PredefinedMenuItem::separator(app);
    let quit = MenuItem::with_id(app, "app-quit", "Mado を終了", true, Some("CmdOrCtrl+Q"))?;
    let settings = MenuItem::with_id(app, "app-settings", "設定…", true, Some("CmdOrCtrl+,"))?;
    let mado = Submenu::with_items(app, "Mado", true, &[
        &PredefinedMenuItem::about(app, Some("Mado について"), None)?,
        &sep()?,
        &settings,
        &sep()?,
        &PredefinedMenuItem::hide(app, Some("Mado を隠す"))?,
        &PredefinedMenuItem::hide_others(app, Some("ほかを隠す"))?,
        &PredefinedMenuItem::show_all(app, Some("すべてを表示"))?,
        &sep()?,
        &quit,
    ])?;
    let edit = Submenu::with_items(app, "編集", true, &[
        &PredefinedMenuItem::undo(app, Some("取り消す"))?,
        &PredefinedMenuItem::redo(app, Some("やり直す"))?,
        &sep()?,
        &PredefinedMenuItem::cut(app, Some("カット"))?,
        &PredefinedMenuItem::copy(app, Some("コピー"))?,
        &PredefinedMenuItem::paste(app, Some("ペースト"))?,
        &PredefinedMenuItem::select_all(app, Some("すべてを選択"))?,
    ])?;
    let window = Submenu::with_items(app, "ウインドウ", true, &[
        &PredefinedMenuItem::minimize(app, Some("しまう"))?,
        &PredefinedMenuItem::fullscreen(app, Some("フルスクリーン"))?,
        &sep()?,
        &PredefinedMenuItem::close_window(app, Some("閉じる"))?,
    ])?;
    Menu::with_items(app, &[&mado, &edit, &window])
}

// ---------------------------------------------------------------- メニューバー (トレイ)

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let status = MenuItem::with_id(app, "status", "iPhone を待っています", false, None::<&str>)?;
    let device = MenuItem::with_id(app, "device", "", false, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Mado を開く", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "設定…", true, None::<&str>)?;
    let browser = MenuItem::with_id(app, "browser", "ブラウザーで開く", true, None::<&str>)?;
    let autostart_on = app.autolaunch().is_enabled().unwrap_or(false);
    let login = CheckMenuItem::with_id(app, "login", "ログイン時に起動", true, autostart_on, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "終了", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    // 並び: 状態 / 端末名、窓を開く、設定…、ブラウザーで開く、ログイン時に起動、終了
    let menu = Menu::with_items(app, &[&status, &device, &sep1, &open, &settings, &browser, &login, &sep2, &quit])?;
    // 端末名は、つながっているときだけ出す
    menu.remove(&device)?;

    *app.state::<AppState>().login_item.lock().unwrap() = Some(login.clone());
    TrayIconBuilder::with_id("mado")
        .icon(TrayLook::Waiting.image()?)
        .icon_as_template(true)
        .tooltip("Mado")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(move |app, ev| match ev.id().as_ref() {
            "open" => show_window(app),
            "settings" => open_settings(app),
            "browser" => {
                let _ = app.opener().open_url(VIEWER_URL, None::<&str>);
            }
            "login" => {
                let want = !app.autolaunch().is_enabled().unwrap_or(false);
                set_login(app, want);
            }
            "quit" => request_quit(app),
            _ => {}
        })
        .build(app)?;

    // 1 秒ごとにサーバーの状態を読み、メニューバーのアイコン・横の文字と、メニューの一番上の行を更新する
    let app = app.clone();
    std::thread::spawn(move || {
        let mut last = (String::new(), String::new());
        let mut device_shown = false;
        let mut look = TrayLook::Waiting;
        let mut title = String::new();
        let mut focus_seq: Option<u64> = None;
        loop {
            let v = api(&app, "GET", "/api/app/status");
            // 共有の URL をこの PC のブラウザーで開いたら、サーバーが focusSeq を増やす → 窓を前に出す
            if let Some(seq) = v.as_ref().and_then(|v| v["focusSeq"].as_u64()) {
                if focus_seq.is_some_and(|old| seq > old) {
                    let a = app.clone();
                    let _ = app.run_on_main_thread(move || show_window(&a));
                }
                focus_seq = Some(seq);
            }
            let (s, d) = status_lines(v.as_ref());
            if (s.clone(), d.clone()) != last {
                let _ = status.set_text(&s);
                let _ = device.set_text(&d);
                if !d.is_empty() && !device_shown {
                    device_shown = menu.insert(&device, 1).is_ok();
                } else if d.is_empty() && device_shown {
                    device_shown = menu.remove(&device).is_err();
                }
                last = (s, d);
            }
            let (new_look, new_title) = tray_look(v.as_ref());
            if let Some(tray) = app.tray_by_id("mado") {
                if new_look != look {
                    let name = match new_look {
                        TrayLook::Waiting => "未接続 (薄いマーク)",
                        TrayLook::Connected => "接続中 (いつものマーク)",
                        TrayLook::Recording => "録画中 (赤いマーク)",
                    };
                    app.state::<AppState>().log(&format!("[app] メニューバー: {name} {new_title}"));
                    if let Ok(img) = new_look.image() {
                        // set_icon はテンプレートの指定を外してしまう (黒いままになる) ので、アイコンと指定を一度に替える
                        let _ = tray.set_icon_with_as_template(Some(img), new_look.is_template());
                        log_tray_template(&app, &tray);
                    }
                    look = new_look;
                }
                if new_title != title {
                    if new_title == "切断中" || title == "切断中" {
                        app.state::<AppState>().log(&format!("[app] メニューバーの文字: {new_title}"));
                    }
                    set_tray_title(&tray, &new_title);
                    title = new_title;
                }
            }
            std::thread::sleep(Duration::from_secs(1));
        }
    });
    Ok(())
}

/// メニューバーのアイコン (MadoRecIndicator.png の上段)
#[derive(Clone, Copy, PartialEq, Eq)]
enum TrayLook {
    /// 未接続: いつものマークを薄く (45%)
    Waiting,
    /// 接続中: いつものマーク
    Connected,
    /// 録画中 (切断中も): マーク全体を赤 #E5484D で
    Recording,
}

impl TrayLook {
    fn image(self) -> tauri::Result<tauri::image::Image<'static>> {
        let bytes: &'static [u8] = match self {
            TrayLook::Waiting => include_bytes!("../icons/tray-dim@2x.png"),
            TrayLook::Connected => include_bytes!("../icons/tray@2x.png"),
            TrayLook::Recording => include_bytes!("../icons/tray-rec@2x.png"),
        };
        tauri::image::Image::from_bytes(bytes)
    }
    /// 白黒のマークはテンプレート (macOS がメニューバーの明暗に合わせて色を付ける)。赤はそのままの色で出す
    fn is_template(self) -> bool {
        self != TrayLook::Recording
    }
}

/// アイコンと横の文字: 録画中は経過時間 (12:34、1 時間を超えたら 1:02:03)、録画中に iPhone と切れたら「切断中」
fn tray_look(v: Option<&serde_json::Value>) -> (TrayLook, String) {
    let Some(v) = v else { return (TrayLook::Waiting, String::new()) };
    let connected = v["connected"].as_bool().unwrap_or(false);
    if v["recording"].as_bool().unwrap_or(false) {
        let title = if !connected {
            "切断中".to_string()
        } else {
            v["startedAt"].as_u64().map(|t| fmt_short(elapsed_secs(t))).unwrap_or_default()
        };
        return (TrayLook::Recording, title);
    }
    (if connected { TrayLook::Connected } else { TrayLook::Waiting }, String::new())
}

/// 表示中のアイコンがテンプレート画像 (macOS が明暗に合わせて白黒を変える) かをログに出す (確認用)
fn log_tray_template(app: &AppHandle, tray: &tauri::tray::TrayIcon) {
    #[cfg(target_os = "macos")]
    {
        let r = tray.with_inner_tray_icon(|inner| {
            let mtm = objc2_foundation::MainThreadMarker::new()?;
            let image = inner.ns_status_item()?.button(mtm)?.image()?;
            Some(image.isTemplate())
        });
        if let Ok(Some(t)) = r {
            app.state::<AppState>().log(&format!("[app] メニューバーのアイコン: テンプレート {}", if t { "はい (白黒は macOS が決める)" } else { "いいえ (この色のまま)" }));
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, tray);
}

/// メニューバーのアイコンの横の文字。Mac は数字を等幅にして、毎秒の更新で幅が揺れないようにする
fn set_tray_title(tray: &tauri::tray::TrayIcon, title: &str) {
    #[cfg(target_os = "macos")]
    {
        let title = title.to_string();
        let _ = tray.with_inner_tray_icon(move |inner| {
            use objc2_app_kit::{NSFont, NSFontAttributeName, NSFontWeightRegular};
            use objc2_foundation::{MainThreadMarker, NSAttributedString, NSDictionary, NSString};
            let (Some(item), Some(mtm)) = (inner.ns_status_item(), MainThreadMarker::new()) else { return };
            let Some(button) = item.button(mtm) else { return };
            // 空のときに左右の余白が残らないよう、文字が無ければふつうの空タイトルにする
            if title.is_empty() {
                button.setTitle(&NSString::from_str(""));
                return;
            }
            let size = NSFont::menuBarFontOfSize(0.0).pointSize();
            let font = unsafe { NSFont::monospacedDigitSystemFontOfSize_weight(size, NSFontWeightRegular) };
            let key = unsafe { NSFontAttributeName };
            let attrs = NSDictionary::from_slices(&[key], &[font.as_ref() as &objc2::runtime::AnyObject]);
            // アイコンとのあいだを少し空ける
            let text = NSString::from_str(&format!(" {title}"));
            let attributed = unsafe { NSAttributedString::new_with_attributes(&text, &attrs) };
            button.setAttributedTitle(&attributed);
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = tray.set_title(if title.is_empty() { None } else { Some(title) });
    }
}

fn status_lines(v: Option<&serde_json::Value>) -> (String, String) {
    let Some(v) = v else { return ("サーバーを起動しています".into(), String::new()) };
    let connected = v["connected"].as_bool().unwrap_or(false);
    let device = if connected {
        let name = v["device"].as_str().unwrap_or("iPhone");
        let via = if v["transport"].as_str() == Some("usb") { "USB" } else { "Wi-Fi" };
        format!("{name} · {via}")
    } else {
        String::new()
    };
    let status = if v["recording"].as_bool().unwrap_or(false) {
        match v["startedAt"].as_u64() {
            Some(t) => format!("録画中 {}", fmt_elapsed(t)),
            None => "録画中".into(),
        }
    } else if connected {
        "待機中".into()
    } else {
        "iPhone を待っています".into()
    };
    (status, device)
}

fn elapsed_secs(started_ms: u64) -> u64 {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    now.saturating_sub(started_ms) / 1000
}

/// メニューバー用: 12:34、1 時間を超えたら 1:02:03
fn fmt_short(s: u64) -> String {
    if s >= 3600 {
        format!("{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60)
    } else {
        format!("{:02}:{:02}", s / 60, s % 60)
    }
}

fn fmt_elapsed(started_ms: u64) -> String {
    let s = elapsed_secs(started_ms);
    format!("{:02}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60)
}

// ---------------------------------------------------------------- Mac のカメラ (Camera Extension。SPEC 6.3)
// 入れる・外す・状態の確認は sysext/SystemExtension.swift (OSSystemExtensionRequest)。build.rs が静的ライブラリにしてリンクする。
// 状態は JSON で届く: {state: none|waiting|enabled|outside|unknown, busy, error, errorSeq}。「使用中」はサーバーの vcam.active で設定のページが出す

#[cfg(target_os = "macos")]
mod vcam {
    use std::ffi::{c_char, CStr};
    use std::sync::{Mutex, OnceLock};
    use tauri::{AppHandle, Manager};

    use super::AppState;

    /// 拡張の入れ物の名前 (Bundle ID と同じ)。Mado.app/Contents/Library/SystemExtensions/ に入れる
    const EXT_BUNDLE: &str = "im.yam.mado.desktop.camera.systemextension";

    extern "C" {
        fn mado_sysext_init(cb: extern "C" fn(*const c_char));
        fn mado_sysext_activate();
        fn mado_sysext_deactivate();
        fn mado_sysext_refresh();
        fn mado_sysext_open_settings();
    }

    static APP: OnceLock<AppHandle> = OnceLock::new();
    static LAST: Mutex<String> = Mutex::new(String::new());

    /// この .app に拡張が入っているか (ad-hoc 署名のビルドには入らない)
    pub fn bundled(app: &AppHandle) -> bool {
        let Ok(exe) = std::env::current_exe() else { return false };
        let _ = app;
        // …/Mado.app/Contents/MacOS/mado → …/Mado.app/Contents/Library/SystemExtensions/<EXT_BUNDLE>
        exe.parent().and_then(|p| p.parent()).map(|c| c.join("Library/SystemExtensions").join(EXT_BUNDLE).is_dir()).unwrap_or(false)
    }

    pub fn init(app: &AppHandle) {
        if !bundled(app) {
            app.state::<AppState>().log("[app] Mac のカメラ: このビルドには入っていません (署名のチームが無いビルド)");
            return;
        }
        let _ = APP.set(app.clone());
        unsafe { mado_sysext_init(on_state) };
        refresh();
    }

    pub fn last_state() -> String {
        let j = LAST.lock().unwrap().clone();
        serde_json::from_str::<serde_json::Value>(&j).ok().and_then(|v| v["state"].as_str().map(String::from)).unwrap_or_else(|| "unknown".into())
    }

    pub fn refresh() {
        if APP.get().is_some() {
            unsafe { mado_sysext_refresh() }
        }
    }

    pub fn activate() {
        if let Some(app) = APP.get() {
            app.state::<AppState>().log("[app] Mac のカメラ: 入れます");
            unsafe { mado_sysext_activate() }
        }
    }

    pub fn deactivate() {
        if let Some(app) = APP.get() {
            app.state::<AppState>().log("[app] Mac のカメラ: 外します");
            unsafe { mado_sysext_deactivate() }
        }
    }

    pub fn open_settings() {
        unsafe { mado_sysext_open_settings() }
    }

    extern "C" fn on_state(p: *const c_char) {
        if p.is_null() {
            return;
        }
        let json = unsafe { CStr::from_ptr(p) }.to_string_lossy().into_owned();
        let Some(app) = APP.get() else { return };
        {
            let mut last = LAST.lock().unwrap();
            if *last != json {
                app.state::<AppState>().log(&format!("[app] Mac のカメラ: {json}"));
            }
            *last = json.clone();
        }
        if let Some(w) = app.get_webview_window("settings") {
            let _ = w.eval(format!("window.MadoApp && window.MadoApp.set({{vcam: {json}}})"));
        }
    }
}

// ---------------------------------------------------------------- 小物

fn random_token() -> String {
    // RandomState はプロセスごとに OS の乱数で種を取るので、合言葉には十分
    let part = |salt: u64| {
        let mut h = RandomState::new().build_hasher();
        h.write_u64(salt);
        h.write_u128(SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        h.finish()
    };
    format!("{:016x}{:016x}", part(1), part(2))
}

fn open_log(app: &AppHandle) -> Option<std::fs::File> {
    let dir = app.path().app_log_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    let path = dir.join("server.log");
    // 大きくなりすぎたら作り直す
    if std::fs::metadata(&path).map(|m| m.len() > 5 * 1024 * 1024).unwrap_or(false) {
        let _ = std::fs::remove_file(&path);
    }
    std::fs::OpenOptions::new().create(true).append(true).open(path).ok()
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = |c: u8| (c as char).to_digit(16);
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).replace(['/', '\\'], "_")
}

fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let p = dir.join(name);
    if !p.exists() {
        return p;
    }
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) => (s.to_string(), format!(".{e}")),
        None => (name.to_string(), String::new()),
    };
    (2..).map(|i| dir.join(format!("{stem}_{i}{ext}"))).find(|p| !p.exists()).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_content_length_and_chunked() {
        let plain = b"HTTP/1.1 200 OK\r\nContent-Length: 13\r\n\r\n{\"connected\":1}";
        assert_eq!(parse_http_json(plain).unwrap()["connected"], 1);
        // Node が Content-Length を付けないときの形 (以前はこれを読めず、メニューバーが変わらなかった)
        let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n6\r\n{\"a\":1\r\n1\r\n}\r\n0\r\n\r\n";
        assert_eq!(parse_http_json(chunked).unwrap()["a"], 1);
        assert!(parse_http_json(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 9\r\n\r\nForbidden").is_err());
    }

    #[test]
    fn tray_states() {
        let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as u64;
        let t = |v: serde_json::Value| tray_look(Some(&v));
        assert!(tray_look(None) == (TrayLook::Waiting, String::new()), "サーバーを読めないときは未接続");
        assert!(t(json!({"connected": false, "recording": false})) == (TrayLook::Waiting, String::new()), "未接続");
        assert!(t(json!({"connected": true, "recording": false})) == (TrayLook::Connected, String::new()), "接続中");
        let (look, title) = t(json!({"connected": true, "recording": true, "startedAt": now_ms - 754_000}));
        assert!(look == TrayLook::Recording && title == "12:34", "録画中: {title}");
        let (_, title) = t(json!({"connected": true, "recording": true, "startedAt": now_ms - 3_723_000}));
        assert_eq!(title, "1:02:03");
        assert!(t(json!({"connected": false, "recording": true, "startedAt": null})) == (TrayLook::Recording, "切断中".into()), "録画中に切断");
        assert!(TrayLook::Waiting.is_template() && TrayLook::Connected.is_template() && !TrayLook::Recording.is_template());
        for l in [TrayLook::Waiting, TrayLook::Connected, TrayLook::Recording] {
            assert!(l.image().is_ok());
        }
    }

    /// 実物の server.js を起動して、/api/app/status を読めること (node が無ければ省略)
    #[test]
    fn reads_status_from_real_server() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let work = std::env::temp_dir().join(format!("mado-rs-test-{port}"));
        let Ok(mut child) = std::process::Command::new("node")
            .arg(root.join("server.js"))
            .env("HTTP_PORT", port.to_string())
            .env("NATIVE_USB", "0")
            .env("MADO_APP_TOKEN", "tok")
            .env("REC_DIR", work.join("rec"))
            .env("DATA_DIR", work.join("data"))
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
        else {
            eprintln!("node が無いので省略");
            return;
        };
        let mut got = Err(String::new());
        for _ in 0..100 {
            got = http_json(port, "tok", "GET", "/api/app/status");
            if got.is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let wrong = http_json(port, "nope", "GET", "/api/app/status");
        let _ = child.kill();
        let _ = std::fs::remove_dir_all(&work);
        let v = got.expect("/api/app/status を読めること");
        assert_eq!(v["connected"], false);
        assert_eq!(v["recording"], false);
        assert_eq!(v["focusSeq"], 0);
        assert!(tray_look(Some(&v)).0 == TrayLook::Waiting);
        assert!(wrong.is_err(), "合言葉が違えば読めない");
    }
}
