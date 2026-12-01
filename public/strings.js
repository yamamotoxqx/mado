// 画面の文言をここにまとめる (英語対応の準備。今は日本語だけ)。
//   JS からは MadoT('key', {n: 1}) で。{n} は差し込み。
//   HTML は data-t="key" (中の文字)、data-t-title / data-t-aria / data-t-ph (title / aria-label / placeholder) で。
window.MadoStrings = {
  ja: {
    // ヘッダー・接続
    'settings': '設定',
    'conn.waiting': 'iPhone を待っています',
    'conn.reconnecting': '再接続中…',
    'conn.via': '{name} · {via}',

    // 映像
    'stage.waitingVideo': '映像を待っています…',
    'stage.insecure': 'この開き方では映像を出せません。Mado を動かしている PC で開いてください (http://localhost:8080/)。',
    'stage.noWebcodecs': 'このブラウザでは映像を表示できません（WebCodecs 非対応）。Chrome・Edge・Safari の新しい版で開いてください。',
    'stage.decodeError': '映像を表示できません: {err}',
    'stage.hot': '高温です',
    'stage.rec': '録画中 {t}',
    'stage.pending': '未送信 {n}',

    // 接続待ち
    'wait.title': 'iPhone の Mado を開いてください',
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

    'err.iphone': 'iPhone: {err}',
  },
};

window.MadoT = (() => {
  const lang = 'ja';   // 英語対応のときに navigator.language などで選ぶ
  const dict = window.MadoStrings[lang] || window.MadoStrings.ja;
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
  return t;
})();
