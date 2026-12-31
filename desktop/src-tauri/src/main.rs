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
use tauri_plugin_autostart::MacosLauncher;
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
    /// メニュー・ダイアログの言語 (ja / en)。サーバーの /api/app/status の lang (設定が自動なら OS の言語)
    lang: Mutex<&'static str>,
    /// メニューバーのメニュー (言語を変えたら作り直す)
    tray_menu: Mutex<Option<TrayMenu>>,
}

/// 今の言語の文言 (i18n::tr)
fn t(app: &AppHandle, key: &str) -> &'static str {
    i18n::tr(*app.state::<AppState>().lang.lock().unwrap(), key)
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
    // Linux: 引数が付いていたらコマンド mado (SPEC 6.4)。窓を出さず、同梱の mado-server にそのまま渡す
    #[cfg(target_os = "linux")]
    if std::env::args().nth(1).is_some_and(|a| a != AUTOSTART_ARG) {
        use std::os::unix::process::CommandExt;
        let exe = std::env::current_exe().ok().and_then(|p| Some(p.parent()?.join("mado-server")));
        if let Some(exe) = exe {
            let e = std::process::Command::new(exe).args(std::env::args_os().skip(1)).env_remove("MADO_APP_TOKEN").exec();
            eprintln!("mado: {e}");
        }
        std::process::exit(1);
    }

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
            "app-feedback" => open_feedback(app),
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
                lang: Mutex::new(i18n::initial_lang(&handle)),
                tray_menu: Mutex::new(None),
            });

            start_server(&handle)?;
            #[cfg(target_os = "macos")]
            vcam::init(&handle);
            build_tray(&handle)?;
            // アプリのメニュー (Mado・編集・ウインドウ) は Mac の画面上のメニューバーのもの。
            // Windows・Linux では窓ごとのメニューの帯になってしまうので付けない (操作はトレイのメニューから)
            #[cfg(target_os = "macos")]
            app.set_menu(app_menu(&handle)?)?;

            // ログイン時の自動起動では窓を出さず、メニューバーにだけ置く
            let autostarted = login_item::launched_at_login();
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

    let cmd = app
        .shell()
        .sidecar("mado-server")?
        .env("PUBLIC_DIR", resources.join("public"))
        .env("REC_DIR", &rec_dir)
        .env("DATA_DIR", &data_dir)
        .env("HTTP_PORT", PORT.to_string())
        .env("MADO_APP_TOKEN", &state.token)
        .env("MADO_EXIT_ON_STDIN_END", "1")
        .env("MADO_OS_LANG", i18n::os_lang().unwrap_or(""))
        // バージョンの出どころは tauri.conf.json だけ (SPEC 9.2)
        .env("MADO_VERSION", app.package_info().version.to_string())
        .env("MADO_BUILD", env!("MADO_BUILD"));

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
            .message(t(&app, "quit_body"))
            .title(t(&app, "quit_title"))
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(t(&app, "quit_ok").into(), t(&app, "quit_cancel").into()))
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
        // 設定の足元のリンク (サイト・プライバシー・GitHub・ライセンス) はいつものブラウザーで。フィードバックは事前入力して
        "/app/feedback" => open_feedback(&app),
        "/app/open-url" => {
            if let Some((_, u)) = url.query_pairs().find(|(k, _)| k == "u") {
                if u == links::APPLE_DEVICES {
                    // ストアのアプリで開く。開けなければストアのページをブラウザーで
                    if app.opener().open_url(links::APPLE_DEVICES_STORE, None::<&str>).is_err() {
                        let _ = app.opener().open_url(links::APPLE_DEVICES, None::<&str>);
                    }
                } else if links::allowed(&u) {
                    let _ = app.opener().open_url(u.to_string(), None::<&str>);
                }
            }
        }
        "/app/login" => {
            let on = url.query_pairs().any(|(k, v)| k == "on" && v == "1");
            set_login(&app, on);
        }
        #[cfg(target_os = "macos")]
        "/app/cli-install" => cli_link::change(&app, true),
        #[cfg(target_os = "macos")]
        "/app/cli-remove" => cli_link::change(&app, false),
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
    let login = login_item::enabled(app);
    #[allow(unused_mut)]
    let mut query = format!("&login={}", if login { 1 } else { 0 });
    // Mac のアプリで拡張が入っているときだけ「Mac のカメラ」の行を出す (&mac=1)。最後に分かった状態も渡しておく
    #[cfg(target_os = "macos")]
    if vcam::bundled(app) {
        query.push_str(&format!("&mac=1&vcam={}", vcam::last_state()));
    }
    // Mac のアプリだけ「コマンド」の行を出す (SPEC 6.4)
    #[cfg(target_os = "macos")]
    query.push_str(&format!("&cli={}", cli_link::state()));
    // Windows のアプリだけ「USB で使う」の行を出す (SPEC 6.1)
    #[cfg(target_os = "windows")]
    query.push_str("&win=1");
    let Ok(url) = format!("{SETTINGS_URL}{query}").parse() else { return };
    let app_for_nav = app.clone();
    let built = WebviewWindowBuilder::new(app, "settings", WebviewUrl::External(url))
        .title(t(app, "settings_title"))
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
    let mut dlg = app.dialog().file().set_title(t(app, "pick_dir"));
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
                app2.dialog().message(e).title(t(&app2, "dir_fail")).kind(MessageDialogKind::Warning).show(|_| {});
            }
        }
    });
}

/// ログイン時に起動 (メニューバーの項目と設定の窓で同じ設定)
fn set_login(app: &AppHandle, on: bool) {
    if let Err(e) = login_item::set(app, on) {
        app.state::<AppState>().log(&format!("[app] ログイン時に起動の切り替えに失敗: {e}"));
    }
    let now = login_item::enabled(app);
    // ロックを持ったまま set_checked (メインスレッドを待つ) を呼ばない
    let item = app.state::<AppState>().login_item.lock().unwrap().clone();
    if let Some(item) = item {
        let _ = item.set_checked(now);
    }
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.eval(format!("window.MadoApp && window.MadoApp.set({{login: {now}}})"));
    }
}

/// コマンド mado (SPEC 6.4)。/usr/local/bin/mado から、アプリの中の mado-server へのリンクを作る・消す。
/// 管理者の確認は macOS のダイアログ。シェルに渡すのは下の決まった文字だけ (外からの文字をつなげない)
#[cfg(target_os = "macos")]
mod cli_link {
    use tauri::{AppHandle, Manager};

    const LINK: &str = "/usr/local/bin/mado";
    const TARGET: &str = "/Applications/Mado.app/Contents/MacOS/mado-server";
    const INSTALL: &str = "/bin/mkdir -p /usr/local/bin && /bin/ln -s /Applications/Mado.app/Contents/MacOS/mado-server /usr/local/bin/mado";
    const REMOVE: &str = "[ $(/usr/bin/readlink /usr/local/bin/mado) = /Applications/Mado.app/Contents/MacOS/mado-server ] && /bin/rm /usr/local/bin/mado";

    /// none: 入っていない / installed: 入っている / used: 同じ名前の別のものがある / moved: アプリが /Applications に無い
    pub fn state() -> &'static str {
        let link = std::path::Path::new(LINK);
        match link.symlink_metadata() {
            Ok(_) if std::fs::read_link(link).is_ok_and(|t| t.as_os_str() == TARGET) => "installed",
            Ok(_) => "used",
            Err(_) if !std::env::current_exe().is_ok_and(|p| p.starts_with("/Applications/Mado.app")) => "moved",
            Err(_) => "none",
        }
    }

    pub fn change(app: &AppHandle, on: bool) {
        if state() != if on { "none" } else { "installed" } {
            return notify(app);
        }
        let app = app.clone();
        std::thread::spawn(move || {
            let script = format!("do shell script \"{}\" with administrator privileges", if on { INSTALL } else { REMOVE });
            match std::process::Command::new("/usr/bin/osascript").args(["-e", &script]).output() {
                Ok(o) if o.status.success() => {}
                // キャンセルしたときもここに来る。画面は今の状態のまま
                Ok(o) => app.state::<super::AppState>().log(&format!("[app] コマンドの{}: {}", if on { "追加" } else { "削除" }, String::from_utf8_lossy(&o.stderr).trim())),
                Err(e) => app.state::<super::AppState>().log(&format!("[app] osascript を動かせません: {e}")),
            }
            notify(&app);
        });
    }

    fn notify(app: &AppHandle) {
        if let Some(w) = app.get_webview_window("settings") {
            let _ = w.eval(format!("window.MadoApp && window.MadoApp.set({{cli: '{}'}})", state()));
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn scripts_use_the_same_paths() {
            assert!(INSTALL.ends_with(&format!("/bin/ln -s {TARGET} {LINK}")));
            assert!(REMOVE.contains(&format!("readlink {LINK}) = {TARGET} ]")) && REMOVE.ends_with(&format!("/bin/rm {LINK}")));
        }
    }
}

/// ログイン時に起動の実体。Mac は LaunchAgent、Linux は .desktop、Windows の .exe は Run キー (tauri-plugin-autostart)。
/// Windows のストア版 (MSIX) では Run キーへの書き込みがパッケージの中に移されて効かないので、
/// マニフェストの StartupTask (desktop/msix/AppxManifest.xml) を使う (SPEC 6.1)
mod login_item {
    use tauri::AppHandle;
    use tauri_plugin_autostart::ManagerExt;

    pub fn enabled(app: &AppHandle) -> bool {
        #[cfg(target_os = "windows")]
        if msix::packaged() {
            return msix::enabled();
        }
        app.autolaunch().is_enabled().unwrap_or(false)
    }

    pub fn set(app: &AppHandle, on: bool) -> Result<(), String> {
        #[cfg(target_os = "windows")]
        if msix::packaged() {
            return msix::set(on);
        }
        let al = app.autolaunch();
        if on { al.enable() } else { al.disable() }.map_err(|e| e.to_string())
    }

    /// ログイン時の自動起動か (画面を出さない)
    pub fn launched_at_login() -> bool {
        #[cfg(target_os = "windows")]
        if msix::packaged() {
            return msix::launched_at_login();
        }
        std::env::args().any(|a| a == super::AUTOSTART_ARG)
    }

    #[cfg(target_os = "windows")]
    mod msix {
        use std::sync::OnceLock;
        use windows::core::{Result, HSTRING};
        use windows::ApplicationModel::Activation::ActivationKind;
        use windows::ApplicationModel::{AppInstance, StartupTask, StartupTaskState};
        use windows::Win32::Foundation::APPMODEL_ERROR_NO_PACKAGE;
        use windows::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;

        const TASK_ID: &str = "MadoStartup";

        /// パッケージ (MSIX) の中で動いているか
        pub fn packaged() -> bool {
            static P: OnceLock<bool> = OnceLock::new();
            *P.get_or_init(|| {
                let mut len = 0u32;
                unsafe { GetCurrentPackageFullName(&mut len, None) != APPMODEL_ERROR_NO_PACKAGE }
            })
        }

        /// WinRT の結果を待つので、窓のスレッドの外で動かす
        fn off_main<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> std::result::Result<T, String> {
            std::thread::spawn(f).join().map_err(|_| "スレッドが止まりました".to_string())?.map_err(|e| e.to_string())
        }

        fn is_on(s: StartupTaskState) -> bool {
            s == StartupTaskState::Enabled || s == StartupTaskState::EnabledByPolicy
        }

        pub fn enabled() -> bool {
            off_main(|| StartupTask::GetAsync(&HSTRING::from(TASK_ID))?.join()?.State()).map(is_on).unwrap_or(false)
        }

        pub fn set(on: bool) -> std::result::Result<(), String> {
            let state = off_main(move || {
                let task = StartupTask::GetAsync(&HSTRING::from(TASK_ID))?.join()?;
                if on {
                    task.RequestEnableAsync()?.join()
                } else {
                    task.Disable()?;
                    task.State()
                }
            })?;
            // Windows の設定で切ってあると、アプリからはオンにできない
            if on && !is_on(state) {
                return Err(format!("Windows の「スタートアップ」の設定で切られています ({state:?})"));
            }
            Ok(())
        }

        pub fn launched_at_login() -> bool {
            off_main(|| AppInstance::GetActivatedEventArgs()?.Kind()).map(|k| k == ActivationKind::StartupTask).unwrap_or(false)
        }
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

#[cfg(target_os = "macos")]
fn app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    use tauri::menu::Submenu;
    let tr = |k: &str| t(app, k);
    let sep = || PredefinedMenuItem::separator(app);
    let quit = MenuItem::with_id(app, "app-quit", tr("quit_app"), true, Some("CmdOrCtrl+Q"))?;
    let settings = MenuItem::with_id(app, "app-settings", tr("settings"), true, Some("CmdOrCtrl+,"))?;
    // フィードバック (フォームが未設定のあいだは出さない。SPEC 9.3)
    let feedback = MenuItem::with_id(app, "app-feedback", tr("feedback"), true, None::<&str>)?;
    let mado = Submenu::with_items(app, "Mado", true, &[
        &PredefinedMenuItem::about(app, Some(tr("about")), None)?,
        &sep()?,
        &settings,
        &feedback,
        &sep()?,
        &PredefinedMenuItem::hide(app, Some(tr("hide")))?,
        &PredefinedMenuItem::hide_others(app, Some(tr("hide_others")))?,
        &PredefinedMenuItem::show_all(app, Some(tr("show_all")))?,
        &sep()?,
        &quit,
    ])?;
    let edit = Submenu::with_items(app, tr("edit"), true, &[
        &PredefinedMenuItem::undo(app, Some(tr("undo")))?,
        &PredefinedMenuItem::redo(app, Some(tr("redo")))?,
        &sep()?,
        &PredefinedMenuItem::cut(app, Some(tr("cut")))?,
        &PredefinedMenuItem::copy(app, Some(tr("copy")))?,
        &PredefinedMenuItem::paste(app, Some(tr("paste")))?,
        &PredefinedMenuItem::select_all(app, Some(tr("select_all")))?,
    ])?;
    let window = Submenu::with_items(app, tr("window"), true, &[
        &PredefinedMenuItem::minimize(app, Some(tr("minimize")))?,
        &PredefinedMenuItem::fullscreen(app, Some(tr("fullscreen")))?,
        &sep()?,
        &PredefinedMenuItem::close_window(app, Some(tr("close")))?,
    ])?;
    if !links::feedback_ready() {
        mado.remove(&feedback)?;
    }
    Menu::with_items(app, &[&mado, &edit, &window])
}

/// フィードバックのフォームを、いつものブラウザーで開く (事前入力: アプリ・端末・つなぎ方。名前・IP・端末名は入れない)
fn open_feedback(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let v = api(&app, "GET", "/api/app/status");
        let lang = *app.state::<AppState>().lang.lock().unwrap();
        let conn = match v.as_ref() {
            Some(v) if v["connected"].as_bool() == Some(true) => {
                let via = if v["transport"].as_str() == Some("usb") { "USB" } else { "Wi-Fi" };
                match v["model"].as_str() {
                    Some(m) if !m.is_empty() => format!("{via} · {m}"),
                    _ => via.to_string(),
                }
            }
            _ => i18n::tr(lang, "not_connected").to_string(),
        };
        let app_label = format!("{} {}", links::platform_name(), version_label(&app));
        let device = format!("{} · {} · {lang}", links::os_label(), std::env::consts::ARCH);
        if let Some(url) = links::feedback_url(&app_label, &device, &conn) {
            let _ = app.opener().open_url(url, None::<&str>);
        }
    });
}

/// 「1.0.0 (12)」。tauri.conf.json の version と bundle.macOS.bundleVersion (build.rs が MADO_BUILD として埋め込む。SPEC 9.2)
fn version_label(app: &AppHandle) -> String {
    let v = app.package_info().version.to_string();
    let b = env!("MADO_BUILD");
    format!("{v} ({b})")
}

/// 言語が変わったとき: アプリのメニュー・メニューバーのメニュー・設定の窓のタイトルを作り直す
fn apply_lang(app: &AppHandle, lang: &'static str) {
    {
        let state = app.state::<AppState>();
        let mut cur = state.lang.lock().unwrap();
        if *cur == lang {
            return;
        }
        *cur = lang;
    }
    app.state::<AppState>().log(&format!("[app] 言語: {lang}"));
    let a = app.clone();
    let _ = app.run_on_main_thread(move || {
        #[cfg(target_os = "macos")]
        if let Ok(m) = app_menu(&a) {
            let _ = a.set_menu(m);
        }
        if let Ok(tm) = TrayMenu::build(&a) {
            if let Some(tray) = a.tray_by_id("mado") {
                let _ = tray.set_menu(Some(tm.menu.clone()));
            }
            *a.state::<AppState>().login_item.lock().unwrap() = Some(tm.login.clone());
            *a.state::<AppState>().tray_menu.lock().unwrap() = Some(tm);
        }
        if let Some(w) = a.get_webview_window("settings") {
            let _ = w.set_title(t(&a, "settings_title"));
        }
    });
}

// ---------------------------------------------------------------- メニューバー (トレイ)

/// メニューバーのメニュー。並び: 状態 / 端末名、窓を開く、設定…、ブラウザーで開く、ログイン時に起動、終了。
/// 中身は Arc なので複製は安い。更新するスレッドは複製してから (ロックを持たずに) 文字を変える。
/// ロックを持ったまま set_text (メインスレッドで動くのを待つ) を呼ぶと、言語を変えたときにメインスレッドの作り直しと
/// 互いに待ち合って止まった (2026-12-02)
#[derive(Clone)]
struct TrayMenu {
    /// 作り直すたびに増える (更新するスレッドが、端末名の行の出し入れの状態を初めからにする)
    gen: u64,
    menu: Menu<tauri::Wry>,
    status: MenuItem<tauri::Wry>,
    device: MenuItem<tauri::Wry>,
    login: CheckMenuItem<tauri::Wry>,
}

/// 更新するスレッドが持つ、メニューに出した状態
#[derive(Default)]
struct TrayShown {
    gen: u64,
    device_shown: bool,
    last: (String, String),
}

static TRAY_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

impl TrayMenu {
    fn build(app: &AppHandle) -> tauri::Result<TrayMenu> {
        let tr = |k: &str| t(app, k);
        let status = MenuItem::with_id(app, "status", tr("waiting"), false, None::<&str>)?;
        let device = MenuItem::with_id(app, "device", "", false, None::<&str>)?;
        let open = MenuItem::with_id(app, "open", tr("open"), true, None::<&str>)?;
        let settings = MenuItem::with_id(app, "settings", tr("settings"), true, None::<&str>)?;
        let browser = MenuItem::with_id(app, "browser", tr("browser"), true, None::<&str>)?;
        let autostart_on = login_item::enabled(app);
        let login = CheckMenuItem::with_id(app, "login", tr("login"), true, autostart_on, None::<&str>)?;
        let quit = MenuItem::with_id(app, "quit", tr("quit"), true, None::<&str>)?;
        let sep1 = PredefinedMenuItem::separator(app)?;
        let sep2 = PredefinedMenuItem::separator(app)?;
        let menu = Menu::with_items(app, &[&status, &device, &sep1, &open, &settings, &browser, &login, &sep2, &quit])?;
        // 端末名は、つながっているときだけ出す
        menu.remove(&device)?;
        let gen = TRAY_GEN.fetch_add(1, Ordering::SeqCst);
        Ok(TrayMenu { gen, menu, status, device, login })
    }

    /// 状態の行と端末名の行を書き換える (ロックの外で呼ぶ)
    fn update(&self, shown: &mut TrayShown, s: &str, d: &str) {
        if shown.gen != self.gen {
            *shown = TrayShown { gen: self.gen, ..Default::default() };
        }
        if (s, d) == (shown.last.0.as_str(), shown.last.1.as_str()) {
            return;
        }
        let _ = self.status.set_text(s);
        let _ = self.device.set_text(d);
        if !d.is_empty() && !shown.device_shown {
            shown.device_shown = self.menu.insert(&self.device, 1).is_ok();
        } else if d.is_empty() && shown.device_shown {
            shown.device_shown = self.menu.remove(&self.device).is_err();
        }
        shown.last = (s.to_string(), d.to_string());
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let tm = TrayMenu::build(app)?;
    *app.state::<AppState>().login_item.lock().unwrap() = Some(tm.login.clone());
    TrayIconBuilder::with_id("mado")
        .icon(TrayLook::Waiting.image()?)
        .icon_as_template(true)
        .tooltip("Mado")
        .menu(&tm.menu)
        .show_menu_on_left_click(true)
        .on_menu_event(move |app, ev| match ev.id().as_ref() {
            "open" => show_window(app),
            "settings" => open_settings(app),
            "browser" => {
                let _ = app.opener().open_url(VIEWER_URL, None::<&str>);
            }
            "login" => {
                let want = !login_item::enabled(app);
                set_login(app, want);
            }
            "quit" => request_quit(app),
            _ => {}
        })
        .build(app)?;
    *app.state::<AppState>().tray_menu.lock().unwrap() = Some(tm);

    // 1 秒ごとにサーバーの状態を読み、メニューバーのアイコン・横の文字と、メニューの一番上の行を更新する
    let app = app.clone();
    std::thread::spawn(move || {
        let mut look = TrayLook::Waiting;
        let mut title = String::new();
        let mut focus_seq: Option<u64> = None;
        let mut shown = TrayShown::default();
        let mut tip = String::from("Mado");
        loop {
            let v = api(&app, "GET", "/api/app/status");
            // 言語 (設定の窓で変えたら、メニューを作り直す)
            if let Some(l) = v.as_ref().and_then(|v| v["lang"].as_str()) {
                apply_lang(&app, if l == "en" { "en" } else { "ja" });
            }
            // 共有の URL をこの PC のブラウザーで開いたら、サーバーが focusSeq を増やす → 窓を前に出す
            if let Some(seq) = v.as_ref().and_then(|v| v["focusSeq"].as_u64()) {
                if focus_seq.is_some_and(|old| seq > old) {
                    let a = app.clone();
                    let _ = app.run_on_main_thread(move || show_window(&a));
                }
                focus_seq = Some(seq);
            }
            let (s, d) = status_lines(&app, v.as_ref());
            // 複製してからロックを放し、それから書き換える
            let tm = app.state::<AppState>().tray_menu.lock().unwrap().clone();
            if let Some(tm) = tm {
                tm.update(&mut shown, &s, &d);
            }
            let (new_look, new_title) = tray_look(&app, v.as_ref());
            if let Some(tray) = app.tray_by_id("mado") {
                // Apple Devices が無いことは、窓を出さずに起動したときもツールチップで分かるようにする (Windows)
                let warn = t(&app, "no_apple_devices");
                let new_tip = if s == warn { format!("Mado: {warn}") } else { "Mado".to_string() };
                if new_tip != tip {
                    let _ = tray.set_tooltip(Some(&new_tip));
                    tip = new_tip;
                }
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
                    let lost = t(&app, "lost");
                    if new_title == lost || title == lost {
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
fn tray_look(app: &AppHandle, v: Option<&serde_json::Value>) -> (TrayLook, String) {
    tray_look_in(*app.state::<AppState>().lang.lock().unwrap(), v)
}

fn tray_look_in(lang: &str, v: Option<&serde_json::Value>) -> (TrayLook, String) {
    let Some(v) = v else { return (TrayLook::Waiting, String::new()) };
    let connected = v["connected"].as_bool().unwrap_or(false);
    if v["recording"].as_bool().unwrap_or(false) {
        let title = if !connected {
            i18n::tr(lang, "lost").to_string()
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

/// つながっている iPhone が 2 台以上なら、その数 (SPEC 14.6)
fn phone_count(v: &serde_json::Value) -> Option<usize> {
    let n = v["phones"].as_array()?.iter().filter(|p| p["connected"].as_bool() == Some(true)).count();
    (n > 1).then_some(n)
}

fn status_lines(app: &AppHandle, v: Option<&serde_json::Value>) -> (String, String) {
    let Some(v) = v else { return (t(app, "starting").into(), String::new()) };
    let connected = v["connected"].as_bool().unwrap_or(false);
    let device = if let Some(n) = phone_count(v) {
        t(app, "phones").replace("{n}", &n.to_string())
    } else if connected {
        let name = v["device"].as_str().unwrap_or("iPhone");
        let via = if v["transport"].as_str() == Some("usb") { "USB" } else { "Wi-Fi" };
        format!("{name} · {via}")
    } else {
        String::new()
    };
    let status = if v["recording"].as_bool().unwrap_or(false) {
        match v["startedAt"].as_u64() {
            Some(st) => format!("{} {}", t(app, "recording"), fmt_elapsed(st)),
            None => t(app, "recording").into(),
        }
    } else if connected {
        t(app, "idle").into()
    } else if v["usbHelpKey"].as_str() == Some("usb.noAppleDevices") {
        t(app, "no_apple_devices").into()
    } else {
        t(app, "waiting").into()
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
        let t = |v: serde_json::Value| tray_look_in("ja", Some(&v));
        assert!(tray_look_in("ja", None) == (TrayLook::Waiting, String::new()), "サーバーを読めないときは未接続");
        assert!(t(json!({"connected": false, "recording": false})) == (TrayLook::Waiting, String::new()), "未接続");
        assert!(t(json!({"connected": true, "recording": false})) == (TrayLook::Connected, String::new()), "接続中");
        let (look, title) = t(json!({"connected": true, "recording": true, "startedAt": now_ms - 754_000}));
        assert!(look == TrayLook::Recording && title == "12:34", "録画中: {title}");
        let (_, title) = t(json!({"connected": true, "recording": true, "startedAt": now_ms - 3_723_000}));
        assert_eq!(title, "1:02:03");
        assert!(t(json!({"connected": false, "recording": true, "startedAt": null})) == (TrayLook::Recording, "切断中".into()), "録画中に切断");
        assert!(tray_look_in("en", Some(&json!({"connected": false, "recording": true}))).1 == "Disconnected", "英語");
        let ph = |a: bool, b: bool| json!({"phones": [{"connected": a}, {"connected": b}]});
        assert!(phone_count(&ph(true, true)) == Some(2) && phone_count(&ph(true, false)).is_none() && phone_count(&json!({})).is_none(), "iPhone の数");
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
        assert!(tray_look_in("ja", Some(&v)).0 == TrayLook::Waiting);
        assert_eq!(v["lang"], "ja", "言語の設定が無く OS の言語も渡していなければ ja");
        assert!(wrong.is_err(), "合言葉が違えば読めない");
    }
}

// ---------------------------------------------------------------- 言語 (SPEC 9.1)
// メニュー・ダイアログ・メニューバーの文字の ja / en の表。言語はサーバーの設定 (data/app.json の lang) が ja / en ならそれ、
// 自動なら OS の言語 (日本語以外は英語)。起動したときはサーバーより先にメニューを作るので、app.json を自分で読む

mod i18n {
    use tauri::{AppHandle, Manager};

    const TABLE: &[(&str, &str, &str)] = &[
        ("quit_app", "Mado を終了", "Quit Mado"),
        ("settings", "設定…", "Settings…"),
        ("about", "Mado について", "About Mado"),
        ("hide", "Mado を隠す", "Hide Mado"),
        ("hide_others", "ほかを隠す", "Hide Others"),
        ("show_all", "すべてを表示", "Show All"),
        ("edit", "編集", "Edit"),
        ("undo", "取り消す", "Undo"),
        ("redo", "やり直す", "Redo"),
        ("cut", "カット", "Cut"),
        ("copy", "コピー", "Copy"),
        ("paste", "ペースト", "Paste"),
        ("select_all", "すべてを選択", "Select All"),
        ("window", "ウインドウ", "Window"),
        ("minimize", "しまう", "Minimize"),
        ("fullscreen", "フルスクリーン", "Enter Full Screen"),
        ("close", "閉じる", "Close"),
        ("waiting", "接続待ち", "Waiting"),
        ("no_apple_devices", "Apple Devices が入っていません", "Apple Devices isn't installed"),
        ("starting", "サーバーを起動しています", "Starting server…"),
        ("recording", "録画中", "REC"),
        ("idle", "待機中", "Ready"),
        ("lost", "切断中", "Disconnected"),
        ("phones", "iPhone {n}台", "{n} iPhones"),
        ("open", "Mado を開く", "Open Mado"),
        ("browser", "ブラウザーで開く", "Open in Browser"),
        ("login", "ログイン時に起動", "Open at Login"),
        ("quit", "終了", "Quit"),
        ("quit_title", "録画中に終了しますか？", "Quit while recording?"),
        ("quit_body", "録画中です。終了すると、PC に届いた分までで録画が止まります。", "Recording is in progress. If you quit, the recording stops at what has reached this computer."),
        ("quit_ok", "終了", "Quit"),
        ("quit_cancel", "続ける", "Continue"),
        ("settings_title", "設定", "Settings"),
        ("pick_dir", "保存先を選ぶ", "Choose Folder"),
        ("dir_fail", "保存先を変えられません", "Can't Change the Folder"),
        ("feedback", "フィードバックを送る…", "Send Feedback…"),
        ("not_connected", "未接続", "Not connected"),
    ];

    pub fn tr(lang: &str, key: &str) -> &'static str {
        TABLE.iter().find(|(k, _, _)| *k == key).map(|(_, ja, en)| if lang == "en" { *en } else { *ja }).unwrap_or("")
    }

    /// 言語の名前 (ja-JP / ja_JP.UTF-8 / en など) を ja / en に。日本語以外は en
    pub fn normalize(tag: &str) -> &'static str {
        if tag.trim().trim_matches('"').to_ascii_lowercase().starts_with("ja") { "ja" } else { "en" }
    }

    /// OS の言語。分からなければ None (そのときサーバーとページはブラウザー側の言語に任せる)
    pub fn os_lang() -> Option<&'static str> {
        #[cfg(target_os = "macos")]
        {
            // 優先する言語の一覧の先頭 ( "ja-JP", ... )
            let out = std::process::Command::new("/usr/bin/defaults").args(["read", "-g", "AppleLanguages"]).output().ok()?;
            let text = String::from_utf8_lossy(&out.stdout);
            let first = text.lines().map(|l| l.trim().trim_end_matches(',')).find(|l| !l.is_empty() && *l != "(" && *l != ")")?;
            return Some(normalize(first));
        }
        #[cfg(target_os = "windows")]
        {
            let out = std::process::Command::new("reg").args(["query", r"HKCU\Control Panel\International", "/v", "LocaleName"]).output().ok()?;
            let text = String::from_utf8_lossy(&out.stdout);
            let tag = text.lines().find(|l| l.contains("LocaleName"))?.split_whitespace().last()?.to_string();
            return Some(normalize(&tag));
        }
        #[allow(unreachable_code)]
        {
            for k in ["LC_ALL", "LC_MESSAGES", "LANG"] {
                if let Ok(v) = std::env::var(k) {
                    if !v.is_empty() && v != "C" && v != "POSIX" {
                        return Some(normalize(&v));
                    }
                }
            }
            None
        }
    }

    /// 起動したときの言語: data/app.json の lang が ja / en ならそれ、ほかは OS の言語 (分からなければ ja)
    pub fn initial_lang(app: &AppHandle) -> &'static str {
        let saved = app
            .path()
            .data_dir()
            .ok()
            .and_then(|d| std::fs::read_to_string(d.join("Mado").join("app.json")).ok())
            .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
            .and_then(|v| v["lang"].as_str().map(String::from));
        match saved.as_deref() {
            Some("ja") => "ja",
            Some("en") => "en",
            _ => os_lang().unwrap_or("ja"),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn normalize_tags() {
            assert_eq!(normalize("ja-JP"), "ja");
            assert_eq!(normalize("\"ja-JP\""), "ja");
            assert_eq!(normalize("ja_JP.UTF-8"), "ja");
            assert_eq!(normalize("en-US"), "en");
            assert_eq!(normalize("fr-FR"), "en");
        }

        #[test]
        fn every_key_has_both() {
            for (k, ja, en) in TABLE {
                assert!(!ja.is_empty() && !en.is_empty(), "{k}");
            }
            assert_eq!(tr("en", "quit"), "Quit");
            assert_eq!(tr("ja", "quit"), "終了");
        }
    }
}

// ---------------------------------------------------------------- 外へのリンクとフィードバック (SPEC 9.3)
// 値は public/links.js・ios/Mado/Util/Links.swift と同じ (npm run test:strings が確かめる)

mod links {
    pub const SITE: &str = "https://mado.yam.im/";
    pub const PRIVACY: &str = "https://mado.yam.im/#privacy";
    pub const GITHUB: &str = "https://github.com/yamamotoxqx/mado";
    pub const LICENSE: &str = "https://github.com/yamamotoxqx/mado/blob/main/LICENSE";
    /// Windows で USB に要る Apple Devices (SPEC 6.1)
    pub const APPLE_DEVICES: &str = "https://apps.microsoft.com/detail/9np83lwlpz9k";
    pub const APPLE_DEVICES_STORE: &str = "ms-windows-store://pdp/?ProductId=9NP83LWLPZ9K";
    /// リポジトリを公開するまでは false (GitHub のリンクを出さない)
    pub const REPO_PUBLIC: bool = true;
    /// Google フォームの「事前入力した URL」の ID。空のあいだは「フィードバックを送る」を出さない
    pub const FEEDBACK_FORM: &str = "1FAIpQLSfacJphLK4AvlMcn-CHcWUp3RldJkp-HowlFsqtGDKk9zsMWA";
    /// 事前入力の項目の番号 (entry.<番号>): アプリ・端末・つなぎ方
    pub const FEEDBACK_ENTRY_APP: &str = "1235439822";
    pub const FEEDBACK_ENTRY_DEVICE: &str = "578293657";
    pub const FEEDBACK_ENTRY_CONNECTION: &str = "912961709";

    // アプリのメニュー (Mac だけ) から使う
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub fn feedback_ready() -> bool {
        !FEEDBACK_FORM.is_empty() && !FEEDBACK_ENTRY_APP.is_empty() && !FEEDBACK_ENTRY_DEVICE.is_empty() && !FEEDBACK_ENTRY_CONNECTION.is_empty()
    }

    fn enc(s: &str) -> String {
        s.bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
                _ => format!("%{b:02X}"),
            })
            .collect()
    }

    pub fn feedback_url(app: &str, device: &str, conn: &str) -> Option<String> {
        feedback_url_with(FEEDBACK_FORM, [FEEDBACK_ENTRY_APP, FEEDBACK_ENTRY_DEVICE, FEEDBACK_ENTRY_CONNECTION], app, device, conn)
    }

    fn feedback_url_with(form: &str, e: [&str; 3], app: &str, device: &str, conn: &str) -> Option<String> {
        if form.is_empty() || e.iter().any(|x| x.is_empty()) {
            return None;
        }
        Some(format!(
            "https://docs.google.com/forms/d/e/{}/viewform?usp=pp_url&entry.{}={}&entry.{}={}&entry.{}={}",
            enc(form), e[0], enc(app), e[1], enc(device), e[2], enc(conn)
        ))
    }

    /// 設定のページから開いてよい URL (足元のリンクだけ)
    pub fn allowed(u: &str) -> bool {
        [SITE, PRIVACY, LICENSE].contains(&u) || (REPO_PUBLIC && u == GITHUB)
    }

    pub fn platform_name() -> &'static str {
        if cfg!(target_os = "macos") { "Mac" } else if cfg!(target_os = "windows") { "Windows" } else { "Linux" }
    }

    /// 「macOS 15.1」など
    pub fn os_label() -> String {
        #[cfg(target_os = "macos")]
        {
            let v = std::process::Command::new("/usr/bin/sw_vers").arg("-productVersion").output().ok()
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
            return format!("macOS {v}").trim().to_string();
        }
        #[allow(unreachable_code)]
        platform_name().to_string()
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn feedback_url_is_built_only_when_set() {
            assert_eq!(feedback_url_with("", ["1", "2", "3"], "a", "b", "c"), None);
            assert_eq!(feedback_url_with("F", ["1", "", "3"], "a", "b", "c"), None);
            assert_eq!(
                feedback_url_with("F", ["1", "2", "3"], "Mac 1.0.0 (12)", "macOS 15.1 · arm64 · ja", "USB · iPhone12,1").unwrap(),
                "https://docs.google.com/forms/d/e/F/viewform?usp=pp_url&entry.1=Mac%201.0.0%20%2812%29&entry.2=macOS%2015.1%20%C2%B7%20arm64%20%C2%B7%20ja&entry.3=USB%20%C2%B7%20iPhone12%2C1"
            );
            assert!(allowed(SITE) && allowed(PRIVACY) && !allowed("https://example.com/"));
        }
    }
}
