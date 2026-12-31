// 画面の文言をここにまとめる (日本語と英語。SPEC 9.1)。
//   JS からは MadoT('key', {n: 1}) で。{n} は差し込み。
//   HTML は data-t="key" (中の文字)、data-t-title / data-t-aria / data-t-ph (title / aria-label / placeholder) で。
//   言語: サーバーが先頭に付ける window.MadoLangSetting ('auto' / 'ja' / 'en') が ja / en ならそれ。
//         auto なら PC アプリの中 (?app=1) は OS の言語 (window.MadoAppLang)、ブラウザーはブラウザーの言語。ja 以外は en。
//   ja と en のキーは同じにする (npm run test:strings で確かめる)
window.MadoStrings = {
  ja: {
    // ヘッダー・接続
    'settings': '設定',
    'conn.waiting': 'iPhone を待っています',
    'conn.reconnecting': '再接続中…',
    'conn.via': '{name} · {via}',

    // 映像
    'stage.waitingVideo': '映像を待っています…',
    'stage.insecure': 'この開き方では映像を出せません。Mado サーバーを動かしている PC で開いてください (http://localhost:8080/)。',
    'stage.noWebcodecs': 'このブラウザでは映像を表示できません（WebCodecs 非対応）。Chrome・Edge・Safari の新しい版で開いてください。',
    'stage.decodeError': '映像を表示できません: {err}',
    'stage.hot': '高温です',
    'stage.rec': '録画中 {t}',
    'stage.pending': '未送信 {n}',

    // 接続待ち
    'wait.title': 'iPhone で Mado クライアントを開いてください',
    'wait.sub': '開くと、ここに映像が出ます。',
    'wait.titleConn': '映像を待っています',
    'wait.subConn': 'iPhone から届くと、ここに映像が出ます。',
    'wait.usb': 'USBケーブルでつなぐ',
    'wait.usbIdle': 'ケーブルを挿すと始まります',
    'wait.usbOn': 'USB でつながっています',
    'wait.usbDisabled': 'このPCでは USB を使わない設定です',
    'wait.usbMissing': 'USB でつなぐには、準備が必要です',
    'wait.wifi': '同じWi-Fiでつなぐ',
    'wait.wifiIdle': 'iPhone に出ている番号を入れます。',
    'wait.wifiOn': 'Wi-Fi でつながっています',
    'wait.found': '見つかった iPhone',
    'wait.connect': 'つなぐ',
    'wait.connecting': '{ip} につないでいます…',
    'wait.ipLabel': 'iPhone の番号',

    // 操作バー
    'zoom.out': '縮小',
    'zoom.reset': '1×に戻す',
    'zoom.in': '拡大',
    'bar.flip': '前面と背面を切り替え',
    'bar.torch': 'ライト (L)',
    'bar.torchHot': '高温のためライトは使えません',
    'bar.dim': 'iPhone の画面を暗くする',
    'bar.rotate': '表示を回転（録画には影響しません）',
    'bar.full': '全画面 (F)',
    'bar.exitFull': '全画面を解除 (F・Esc)',
    'bar.recStart': '録画開始',
    'bar.recStop': '録画停止',
    'bar.recTitle': '録画開始 / 停止 (R)',
    'confirm.stop': '録画を止めますか？',
    'confirm.yes': '止める (R)',
    'confirm.no': '続ける (Esc)',

    // 録画カード
    'rec.title': '録画',
    'rec.writing': '書き込み中',
    'rec.saved': '保存しました',
    'rec.gap': '途中で {n} 秒抜けています',
    'rec.reveal': '表示',
    'rec.none': 'まだありません。',
    'rec.got': 'PCに届いた分',
    'rec.amount': '{got}・未送信 {pending}',
    'rec.openFolder': 'フォルダを開く',
    'rec.files': '録画したファイル',
    'rec.download': '保存',
    'rec.onlyHere': 'フォルダはこの PC で開いたときだけ開けます',
    'rec.revealFail': 'ファイルを表示できませんでした',

    // 画質
    'q.title': '画質',
    'q.rec': '録画',
    'q.live': 'ライブ映像',
    'q.lockedNote': '録画中は録画の画質を変えられません。',
    'q.liveNow': 'いまは {q}',
    // ライブ映像を自動で下げているとき: いつ元に戻るかだけ (q は選んでいた画質。iPhone の Str.liveBack と同じ文言)
    'live.backWired': '有線にすると {q} に戻ります',
    'live.backRecEnd': '録画が終わると {q} に戻ります',
    'live.backWiredIdle': '有線で録画していないときに {q} に戻ります',
    'live.backCool': 'iPhone が冷えると {q} に戻ります',

    // 設定
    'tab.rec': '録画',
    'tab.live': 'ライブ映像',
    'tab.pc': 'この PC',
    's.resolution': '解像度',
    's.fps': 'フレームレート',
    's.codec': '保存の形式',
    's.codecHevc': 'HEVC（容量が小さい）',
    's.codecH264': 'H.264（互換性が高い）',
    's.bitrate': 'ビットレート',
    's.auto': '自動 ({n}Mbps)',
    's.autoAbout': '自動 (約{n}Mbps)',
    's.mbps': '{n} Mbps',
    's.orientation': '向き',
    's.landscape': '横',
    's.portrait': '縦',
    's.lens': 'レンズ切り替え',
    's.lensSmooth': 'なめらか',
    's.lensInstant': 'すぐ',
    's.stab': '手ぶれ補正',
    's.stabSub': 'オフで画角が広く',
    's.audio': '音声',
    's.audioSub': 'iPhone のマイクで録音',
    's.recNote': 'iPhone と共有。録画中は変えられません。',
    's.liveNote': 'Wi-Fi で途切れるときは 720p に。',
    's.obsUrl': 'OBS に入れる URL',
    's.obsNote': 'OBS のブラウザソースに入れて「仮想カメラ開始」。',
    's.copy': 'コピー',
    's.copied': 'コピーしました',
    's.copyFail': 'コピーできませんでした。URL を選んでコピーしてください',
    's.lan': 'ほかの PC からも開く',
    's.lanSub': 'オンにすると、同じ Wi-Fi の人が操作でき、録画も見られます。',
    's.recDir': '保存先',
    's.change': '変更',
    's.recDirLocked': '録画中は変えられません。',
    's.login': 'ログイン時に起動',
    // Mac のカメラ (Camera Extension。この PC タブ、Mac のアプリだけ)
    's.vcam': 'Mac のカメラ',
    's.vcamNote': 'Zoom や FaceTime で「Mado」を選ぶと、ライブ映像が映ります。',
    'vcam.none': '入っていません',
    'vcam.noneSub': '入れると OBS なしで使えます',
    'vcam.install': '入れる',
    'vcam.waiting': '許可を待っています',
    'vcam.waitingSub': 'システム設定で「許可」を押してください',
    'vcam.openSettings': 'システム設定を開く',
    'vcam.enabled': '使えます',
    'vcam.inUse': '使用中',
    'vcam.listed': 'カメラの一覧に「Mado」',
    'vcam.uninstall': '外す',
    'vcam.outside': '使えません',
    'vcam.outsideSub': 'Mado を「アプリケーション」に入れてください',
    'vcam.error': 'Mac のカメラ: {err}',
    's.close': '閉じる',
    's.hot': '高温のため 4K・60fps は使えません。',

    // 注意 (要求と実際の違い)
    'warn.unsupported': '{cam}では {mode} は使えません。',
    'warn.actual': '実際は {mode} で撮っています。',
    'warn.seamless': 'この形式では、背面レンズの切り替えで映像が一瞬止まります（ファイルは同じまま続きます）。',

    // 言語 (この PC タブ)
    's.lang': '言語',
    'lang.auto': '自動',
    'lang.ja': '日本語',
    'lang.en': 'English',

    // 表示 (OS ごと。日本語はどれも「表示」)
    'rec.revealMac': '表示',
    'rec.revealWin': '表示',

    // カメラの名前 (iPhone の言語によらず、この画面の言語で出す)
    'cam.back-ultrawide': '超広角',
    'cam.back-wide': '広角',
    'cam.back-tele': '望遠',
    'cam.front': '前面',

    // サーバーからのエラー (キーで届く)
    'err.vcamLocal': 'Mac のカメラは同じ PC からだけ使えます',
    'err.recLocked': '録画中は変更できません。止めてから変えてください',
    'err.wifi4k': 'Wi-Fi では 4K30 にできません',
    'err.wifiRec60': 'Wi-Fi で録画中は 1080p60 にできません',
    'err.badIp': 'IP の形式が正しくありません (例 192.168.1.23)',
    'err.notConnected': 'iPhone がつながっていません',
    'pair.title': 'iPhone の数字を入力',
    'pair.wrong': '数字が違います。iPhone の新しい数字を入力',
    'pair.cancel': 'キャンセル',
    's.saved': '保存した iPhone',
    's.savedNone': 'まだありません',
    's.savedNow': '接続中 · {via}',
    's.savedLast': '{d} に接続',
    's.savedDelete': '削除',
    's.savedDeleteName': '{name} を削除',
    's.savedKeep': 'キャンセル',
    'wifi.updateIphone': 'iPhone の Mado を更新してください',
    'wifi.updateBoth': 'iPhone と PC の Mado を更新してください',
    'wifi.busy': 'ほかの PC が使用中です',
    'wifi.wait': '数字が 5 回違いました。1 分後につないでください',
    'wifi.fail': 'つながりません: {r}',
    'wifi.refused': '接続が拒否されました',
    'wifi.timeout': '応答がありません',
    'wifi.unreachableMac': 'この PC から届きません (ローカルネットワークの許可を確認)',
    'wifi.unreachable': 'この PC から届きません',
    'wifi.notMado': 'Mado クライアント以外が応答しました',
    'wifi.other': '{e}',
    'usb.helpMac': 'Mac の USB の仕組み (usbmuxd) に接続できません。Mac を再起動してください',
    'usb.helpWin': 'Microsoft Store の「Apple Devices」アプリ (または iTunes) を入れてください',
    'usb.helpLinux': 'sudo apt install usbmuxd (Debian / Ubuntu)、sudo dnf install usbmuxd (Fedora) などで入れてください',

    'err.iphone': 'iPhone: {err}',

    // Mado について (設定の一番下) とフィードバック
    'about.tagline': 'iPhone を PC の録画機と Web カメラに',
    'about.server': 'Mado サーバー',
    'about.client': 'Mado クライアント',
    'about.site': 'サイト',
    'about.github': 'GitHub',
    'about.privacy': 'プライバシー',
    'about.feedback': 'フィードバック',
    'about.notConnected': '未接続',
  },
  en: {
    'settings': 'Settings',
    'conn.waiting': 'Waiting for iPhone',
    'conn.reconnecting': 'Reconnecting…',
    'conn.via': '{name} · {via}',

    'stage.waitingVideo': 'Waiting for video…',
    'stage.insecure': "Video can't be shown when opened this way. Open it on the computer running Mado Server (http://localhost:8080/).",
    'stage.noWebcodecs': "This browser can't show the video (no WebCodecs). Use a recent Chrome, Edge, or Safari.",
    'stage.decodeError': "Can't show the video: {err}",
    'stage.hot': 'Too hot',
    'stage.rec': 'REC {t}',
    'stage.pending': 'Pending {n}',

    'wait.title': 'Open Mado Client on your iPhone',
    'wait.sub': 'The video will appear here.',
    'wait.titleConn': 'Waiting for video',
    'wait.subConn': 'The video will appear here when it arrives from iPhone.',
    'wait.usb': 'Connect with USB',
    'wait.usbIdle': 'Plug in the cable to start',
    'wait.usbOn': 'Connected via USB',
    'wait.usbDisabled': 'USB is turned off on this computer',
    'wait.usbMissing': 'USB needs some setup',
    'wait.wifi': 'Connect over Wi-Fi',
    'wait.wifiIdle': 'Enter the number shown on your iPhone.',
    'wait.wifiOn': 'Connected via Wi-Fi',
    'wait.found': 'iPhones nearby',
    'wait.connect': 'Connect',
    'wait.connecting': 'Connecting to {ip}…',
    'wait.ipLabel': 'iPhone address',

    'zoom.out': 'Zoom Out',
    'zoom.reset': 'Reset to 1×',
    'zoom.in': 'Zoom In',
    'bar.flip': 'Switch Between Front and Back',
    'bar.torch': 'Light (L)',
    'bar.torchHot': "Light isn't available while too hot",
    'bar.dim': 'Turn iPhone screen off',
    'bar.rotate': "Rotate view (doesn't affect recording)",
    'bar.full': 'Full Screen (F)',
    'bar.exitFull': 'Exit Full Screen (F · Esc)',
    'bar.recStart': 'Record',
    'bar.recStop': 'Stop',
    'bar.recTitle': 'Record / Stop (R)',
    'confirm.stop': 'Stop recording?',
    'confirm.yes': 'Stop (R)',
    'confirm.no': 'Continue (Esc)',

    'rec.title': 'Recording',
    'rec.writing': 'Writing…',
    'rec.saved': 'Saved',
    'rec.gap': '{n} s missing before this file',
    'rec.reveal': 'Show',
    'rec.none': 'Nothing yet.',
    'rec.got': 'Received',
    'rec.amount': '{got} · pending {pending}',
    'rec.openFolder': 'Open Folder',
    'rec.files': 'Recordings',
    'rec.download': 'Save',
    'rec.onlyHere': 'The folder can only be opened on this computer',
    'rec.revealFail': "Couldn't show the file",

    'q.title': 'Quality',
    'q.rec': 'Recording',
    'q.live': 'Live video',
    'q.lockedNote': "Recording quality can't be changed while recording.",
    'q.liveNow': 'Now {q}',
    'live.backWired': 'Back to {q} when wired',
    'live.backRecEnd': 'Back to {q} after recording',
    'live.backWiredIdle': 'Back to {q} when wired and not recording',
    'live.backCool': 'Back to {q} when iPhone cools down',

    'tab.rec': 'Recording',
    'tab.live': 'Live video',
    'tab.pc': 'This Computer',
    's.resolution': 'Resolution',
    's.fps': 'Frame rate',
    's.codec': 'Format',
    's.codecHevc': 'HEVC (smaller files)',
    's.codecH264': 'H.264 (more compatible)',
    's.bitrate': 'Bitrate',
    's.auto': 'Auto ({n} Mbps)',
    's.autoAbout': 'Auto (~{n} Mbps)',
    's.mbps': '{n} Mbps',
    's.orientation': 'Orientation',
    's.landscape': 'Landscape',
    's.portrait': 'Portrait',
    's.lens': 'Lens switch',
    's.lensSmooth': 'Smooth',
    's.lensInstant': 'Instant',
    's.stab': 'Stabilization',
    's.stabSub': 'Off for a wider view',
    's.audio': 'Audio',
    's.audioSub': "Record with iPhone's microphone",
    's.recNote': "Shared with iPhone. Can't be changed while recording.",
    's.liveNote': 'Use 720p if Wi-Fi stutters.',
    's.obsUrl': 'URL for OBS',
    's.obsNote': 'Add it as a Browser Source in OBS, then Start Virtual Camera.',
    's.copy': 'Copy',
    's.copied': 'Copied',
    's.copyFail': "Couldn't copy. Select the URL and copy it.",
    's.lan': 'Open from Other Computers',
    's.lanSub': 'Anyone on the same Wi-Fi can control Mado and view recordings.',
    's.recDir': 'Save to',
    's.change': 'Change',
    's.recDirLocked': "Can't be changed while recording.",
    's.login': 'Open at Login',
    's.vcam': 'Mac Camera',
    's.vcamNote': 'Choose "Mado" in Zoom or FaceTime to show the live video.',
    'vcam.none': 'Not installed',
    'vcam.noneSub': 'Install to use without OBS',
    'vcam.install': 'Install',
    'vcam.waiting': 'Waiting for approval',
    'vcam.waitingSub': 'Click "Allow" in System Settings',
    'vcam.openSettings': 'Open System Settings',
    'vcam.enabled': 'Ready',
    'vcam.inUse': 'In use',
    'vcam.listed': '"Mado" in the camera list',
    'vcam.uninstall': 'Remove',
    'vcam.outside': 'Not available',
    'vcam.outsideSub': 'Move Mado to the Applications folder',
    'vcam.error': 'Mac Camera: {err}',
    's.close': 'Close',
    's.hot': '4K and 60fps are unavailable while too hot.',

    'warn.unsupported': "{mode} isn't available on {cam}.",
    'warn.actual': 'Actually recording at {mode}.',
    'warn.seamless': 'In this format, switching back lenses briefly freezes the video (the file continues).',

    's.lang': 'Language',
    'lang.auto': 'Automatic',
    'lang.ja': '日本語',
    'lang.en': 'English',

    'rec.revealMac': 'Show in Finder',
    'rec.revealWin': 'Show in Explorer',

    'cam.back-ultrawide': 'Ultra Wide',
    'cam.back-wide': 'Wide',
    'cam.back-tele': 'Telephoto',
    'cam.front': 'Front',

    'err.vcamLocal': 'Mac Camera only works on this computer',
    'err.recLocked': "Can't change while recording. Stop first.",
    'err.wifi4k': "4K30 isn't available over Wi-Fi",
    'err.wifiRec60': "1080p60 isn't available while recording over Wi-Fi",
    'err.badIp': 'Invalid IP address (e.g. 192.168.1.23)',
    'err.notConnected': 'iPhone is not connected',
    'pair.title': 'Enter the code on your iPhone',
    'pair.wrong': 'Wrong code. Enter the new one on your iPhone',
    'pair.cancel': 'Cancel',
    's.saved': 'Saved iPhones',
    's.savedNone': 'None yet',
    's.savedNow': 'Connected · {via}',
    's.savedLast': 'Last connected {d}',
    's.savedDelete': 'Delete',
    's.savedDeleteName': 'Delete {name}',
    's.savedKeep': 'Cancel',
    'wifi.updateIphone': 'Update Mado on your iPhone',
    'wifi.updateBoth': 'Update Mado on your iPhone and computer',
    'wifi.busy': 'Another computer is using this iPhone',
    'wifi.wait': 'Wrong code 5 times. Try again in 1 minute',
    'wifi.fail': "Can't connect: {r}",
    'wifi.refused': 'Connection refused',
    'wifi.timeout': 'No response',
    'wifi.unreachableMac': "Can't reach it from this computer (check Local Network permission)",
    'wifi.unreachable': "Can't reach it from this computer",
    'wifi.notMado': 'Something other than Mado Client responded',
    'wifi.other': '{e}',
    'usb.helpMac': "Can't connect to the Mac's USB service (usbmuxd). Restart your Mac.",
    'usb.helpWin': 'Install the "Apple Devices" app from the Microsoft Store (or iTunes).',
    'usb.helpLinux': 'Install usbmuxd, e.g. sudo apt install usbmuxd (Debian / Ubuntu) or sudo dnf install usbmuxd (Fedora).',

    'err.iphone': 'iPhone: {err}',

    'about.tagline': 'Turn your iPhone into a recorder and webcam for your computer',
    'about.server': 'Mado Server',
    'about.client': 'Mado Client',
    'about.site': 'Website',
    'about.github': 'GitHub',
    'about.privacy': 'Privacy',
    'about.feedback': 'Feedback',
    'about.notConnected': 'Not connected',
  },
};

window.MadoT = (() => {
  // 言語を選ぶ (先頭のコメントの規則)
  const pick = v => (/^ja\b/i.test(String(v || '')) ? 'ja' : 'en');
  const setting = window.MadoLangSetting;
  let lang;
  if (setting === 'ja' || setting === 'en') lang = setting;
  else if (new URLSearchParams(location.search).get('app') === '1' && window.MadoAppLang) lang = window.MadoAppLang;
  else lang = pick((navigator.languages && navigator.languages[0]) || navigator.language);
  const dict = window.MadoStrings[lang] || window.MadoStrings.ja;
  document.documentElement.lang = lang;
  function t(key, vars) {
    let s = dict[key] !== undefined ? dict[key] : (window.MadoStrings.ja[key] !== undefined ? window.MadoStrings.ja[key] : key);
    if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));
    return s;
  }
  // data-t などの付いた要素に文言を入れる
  t.apply = (root = document) => {
    for (const el of root.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
    for (const el of root.querySelectorAll('[data-t-title]')) el.title = t(el.dataset.tTitle);
    for (const el of root.querySelectorAll('[data-t-aria]')) el.setAttribute('aria-label', t(el.dataset.tAria));
    for (const el of root.querySelectorAll('[data-t-ph]')) el.placeholder = t(el.dataset.tPh);
  };
  t.lang = lang;
  t.setting = setting || 'auto';
  // サーバーの言語の設定が変わったら読み込み直す (server メッセージの lang)
  t.watch = serverLang => {
    if (serverLang && serverLang !== t.setting && window.MadoLangSetting !== undefined) location.reload();
  };
  // サーバーからのメッセージ: key があれば訳し、無ければそのままの文
  t.msg = (key, vars, fallback) => (key && dict[key] !== undefined ? t(key, vars) : (fallback || ''));
  return t;
})();
