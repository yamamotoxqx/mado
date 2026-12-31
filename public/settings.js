'use strict';
// 設定 (SPEC 9)。録画 / ライブ映像 / この PC (PC アプリのときだけ) の 3 つのタブ。
//   ?app=1      PC アプリの窓 (「この PC」を出す)。保存先の「変更」とログイン時に起動は /app/* へのリンクをアプリが横取りして行う
//               (保存先はアプリが合言葉つきの /api/app/rec-dir でサーバーに伝えるので、ブラウザーで ?app=1 を付けても変えられない)
//   &login=1    ログイン時に起動がオン (アプリが渡す)。変わったらアプリが window.MadoApp.set({login}) を呼ぶ
//   &mac=1      Mac のアプリで、Mac のカメラ (Camera Extension) が入っているビルド。「Mac のカメラ」の行を出す
//   &vcam=…     Mac のカメラの最後に分かった状態。変わったらアプリが window.MadoApp.set({vcam: {state, busy, error, errorSeq}}) を呼ぶ
//               入れる・外す・システム設定を開く・確かめ直すは /app/vcam-* へのリンク (アプリが横取り)
//   &cli=…      Mac のアプリ。コマンド mado の状態 (none / installed / used / moved)。「コマンド」の行を出す (SPEC 6.4)
//   &win=1      Windows のアプリ。「USB で使う」の行を出す (SPEC 6.1)
//   ?overlay=1  ブラウザーでメイン画面の上に重ねて出すとき (閉じるボタンと Esc)
(() => {
const C = window.CamCommon;
const T = window.MadoT;
const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const IN_APP = params.get('app') === '1';
const MAC_CAMERA = IN_APP && params.get('mac') === '1';
const WINDOWS_APP = IN_APP && params.get('win') === '1';
const OVERLAY = params.get('overlay') === '1';
T.apply();
document.title = T("settings");

const S = { ws: null, config: null, server: {}, native: null, tab: 'rec', login: params.get('login') === '1', cli: params.get('cli'), info: {},
  vcam: { state: params.get('vcam') || 'unknown', busy: false, errorSeq: 0 } };
function send(obj) { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(obj)); }
function setConfig(patch) { send({ type: 'setConfig', patch }); }
let toastTimer = null;
function toast(msg, kind) {
  const t = $('toast'); t.textContent = msg; t.className = 'toast' + (kind ? ' ' + kind : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), 4000);
}

C.setBlocked(why => toast(why));

// PC アプリから状態を伝えてもらう口
window.MadoApp = {
  set(v) {
    if (v && 'login' in v) S.login = !!v.login;
    if (v && v.cli) S.cli = v.cli;
    if (v && v.vcam) {
      if (v.vcam.error && v.vcam.errorSeq !== S.vcam.errorSeq) toast(T('vcam.error', { err: v.vcam.error }), 'err');
      S.vcam = v.vcam;
    }
    render();
  },
};

function connect() {
  const ws = new WebSocket(C.wsUrl('/ws'));
  S.ws = ws;
  ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', role: 'settings' }));
  ws.onmessage = e => {
    if (typeof e.data !== 'string') return;
    const m = JSON.parse(e.data);
    if (m.type === 'welcome' || m.type === 'config') S.config = m.config;
    else if (m.type === 'server') { S.server = m; T.watch(m.lang); }
    else if (m.type === 'native-status') S.native = m.status;
    else if (m.type === 'error') toast(T.msg(m.key, m.vars, m.message), 'err');
    render();
  };
  ws.onclose = () => { S.native = null; setTimeout(connect, 1500); };
}

const TABS = [['rec', T('tab.rec')], ['live', T('tab.live')], ...(IN_APP ? [['pc', T('tab.pc')]] : [])];
function pickTab(t) {
  S.tab = t;
  for (const [k] of [['rec'], ['live'], ['pc']]) $('pane-' + k).classList.toggle('hidden', k !== t);
  try { sessionStorage.setItem('mado.settingsTab', t); } catch { /* noop */ }
  render();
}

function render() {
  C.segment($('tabs'), TABS, S.tab, pickTab, false);
  renderAbout();
  const cfg = S.config;
  if (!cfg) return;
  const n = S.server.native || {};
  const connected = !!n.connected;
  const st = connected ? S.native || {} : {};
  const recording = !!(connected && st.recording);
  const crit = connected && st.thermal === 'critical' ? T('s.hot') : false;
  const lock = recording ? T('s.locked') : false;
  $('recLocked').classList.toggle('hidden', !recording);
  const wifi = connected && n.transport !== 'usb';

  // ---- 録画 (iPhone と共有。録画中はレンズ切り替えだけ変えられる)
  C.segment($('resSeg'), [['720p', '720p'], ['1080p', '1080p'], ['4k', '4K', crit]], cfg.resolution, v => setConfig({ resolution: v }), lock);
  C.segment($('fpsSeg'), [[24, '24fps'], [30, '30fps'], [60, '60fps', crit]], cfg.fps, v => setConfig({ fps: v }), lock);
  const codecs = [['hevc', T('s.codecHevc')], ['h264', T('s.codecH264')]];
  const cs = $('codecSel');
  if (!cs.options.length) C.fillSelect(cs, codecs, cfg.codec);
  if (document.activeElement !== cs) cs.value = cfg.codec;
  cs.disabled = recording;
  const auto = C.autoRecMbps(cfg);
  const rates = [[0, T('s.autoAbout', { n: auto })], ...[20, 35, 50, 70, 100].map(v => [v, T('s.mbps', { n: v })])];
  const bs = $('bitrateSel');
  if (bs._auto !== auto) { bs._auto = auto; C.fillSelect(bs, rates, cfg.bitrate || 0); }
  if (document.activeElement !== bs) bs.value = String(cfg.bitrate || 0);
  bs.disabled = recording;
  C.segment($('oriSeg'), [['landscape', T('s.landscape')], ['portrait', T('s.portrait')]], cfg.orientation, v => setConfig({ orientation: v }), lock);
  C.segment($('lensSeg'), [['smooth', T('s.lensSmooth')], ['instant', T('s.lensInstant')]], cfg.lensSwitch, v => setConfig({ lensSwitch: v }), false);
  $('stabSw').setAttribute('aria-checked', String(!!cfg.stabilization && cfg.stabilization !== 'off'));
  $('stabSw').disabled = recording;
  $('audioSw').setAttribute('aria-checked', String(!!cfg.audio));
  $('audioSw').disabled = recording;
  const warn = connected ? C.modeWarnings(cfg, st, n.cameras) : [];
  if (crit) warn.unshift(T('s.hot'));
  $('modeWarn').textContent = warn.join(' ');
  $('modeWarn').classList.toggle('hidden', !warn.length);

  // ---- ライブ映像 (録画中も変えられる)。4K60 は無い。4K は有線で録画していないときだけ、1080p60 は Wi-Fi で録画中は選べない。
  //      選択は選んでいた画質のまま、自動で下げているときは下に「いつ元に戻るか」(SPEC 3.4)
  const q = cfg.webcam || '1080p60';
  const m = /^(720p|1080p|4k)(\d+)$/.exec(q) || [, '1080p', '60'];
  const lres = m[1], lfps = +m[2];
  const valid = (r, f) => !(r === '4k' && (f !== 30 || recording || wifi)) && !(wifi && recording && r === '1080p' && f === 60);
  const pickLive = (r, f) => {
    if (!valid(r, f)) f = 30;
    if (valid(r, f)) setConfig({ webcam: `${r}${f}` });
  };
  C.segment($('liveResSeg'), [['720p', '720p'], ['1080p', '1080p', !valid('1080p', 30)], ['4k', '4K', !valid('4k', 30)]], lres, r => pickLive(r, lfps), false);
  C.segment($('liveFpsSeg'), [[30, '30fps'], [60, '60fps', !valid(lres, 60)]], lfps, f => pickLive(lres, f), false);
  const lstate = { wifi, recording, hot: connected && (st.thermal === 'serious' || st.thermal === 'critical') };
  const lauto = C.autoLiveMbps(C.liveState(q, lstate).quality);
  const lrates = [[0, T('s.auto', { n: lauto })], ...[2, 4, 6, 10, 20].map(v => [v, T('s.mbps', { n: v })])];
  const ls = $('liveBitrateSel');
  if (ls._auto !== lauto) { ls._auto = lauto; C.fillSelect(ls, lrates, cfg.liveBitrate || 0); }
  if (document.activeElement !== ls) ls.value = String(cfg.liveBitrate || 0);
  const back = C.liveNote(q, lstate);
  $('liveNote').textContent = back;
  $('liveNote').classList.toggle('hidden', !back);
  // ガイド線 (メイン画面に重ねるだけ。iPhone とは別の設定。SPEC 9)
  C.segment($('guideSeg'), ['off', 'center', 'thirds', 'golden'].map(v => [v, T('guide.' + v)]), S.server.guide || 'off', v => send({ type: 'setGuide', guide: v }), false);

  // ---- iPhone がつながっていないとき (SPEC 6.5)。変えられるのはこの PC からだけ
  const sb = S.server.standby;
  $('standbyBlock').classList.toggle('hidden', !sb || !S.info.local);
  if (sb && S.info.local) {
    C.segment($('standbySeg'), [['mark', T('s.sbMark')], ['image', T('s.sbImage')], ['green', T('s.sbGreen')]], sb.mode, pickStandby, false);
    $('standbyRow').classList.toggle('hidden', sb.mode !== 'image');
    if (sb.mode === 'image' && $('standbyImg')._rev !== sb.rev) { $('standbyImg')._rev = sb.rev; $('standbyImg').src = `/standby.jpg?rev=${sb.rev}`; }
  }

  // ---- この PC (アプリのときだけ)
  if (IN_APP) {
    $('recDir').textContent = S.server.recDir || '—';
    const busy = !!S.server.recording || recording;
    $('changeDir').disabled = busy;
    $('dirNote').classList.toggle('hidden', !busy);
    renderSaved(busy);
    $('lanSw').setAttribute('aria-checked', String(!!S.server.lan));
    $('lanSw').disabled = !!S.server.lanEnv;   // MADO_LAN=1 で起動しているときは変えられない
    $('loginSw').setAttribute('aria-checked', String(S.login));
    // 言語 (SPEC 9.1)。変えるとサーバーが覚え、開いている画面はすべて読み込み直す。アプリのメニューも作り直す
    const langNow = S.server.lang || T.setting;
    C.segment($('langSeg'), [['auto', T('lang.auto')], ['ja', T('lang.ja')], ['en', T('lang.en')]], langNow, v => send({ type: 'setLang', lang: v }), false);
    if (S.cli) {
      const on = S.cli === 'installed';
      $('cliRow').classList.remove('hidden');
      $('cliNote').textContent = T(S.cli === 'used' ? 's.cliUsed' : 's.cliSub');
      $('cliBtn').textContent = T(on ? 's.cliRemove' : 's.cliInstall');
      $('cliBtn').disabled = S.cli === 'used' || S.cli === 'moved';
      $('cliBtn').title = S.cli === 'moved' ? T('s.cliMoved') : '';
    }
    if (WINDOWS_APP) {
      const usb = n.usb || {};
      $('usbRow').classList.toggle('hidden', !!usb.disabled || !(usb.missing || usb.ready));
      $('usbState').textContent = T(usb.missing ? 'usb.noAppleDevices' : 's.usbReady');
      $('usbState').classList.toggle('attn', !!usb.missing);
      $('usbStore').classList.toggle('hidden', !usb.missing);
    }
    if (MAC_CAMERA) renderVcam();
  }
}

// まだ画像が無ければ、そのまま選ぶ画面を開く (やめたら元の選択のまま)
function pickStandby(mode) {
  if (mode === 'image' && !S.server.standby.image) return $('standbyFile').click();
  send({ type: 'setStandby', mode });
}
$('standbyBtn').onclick = () => $('standbyFile').click();
$('standbyFile').onchange = async () => {
  const file = $('standbyFile').files[0];
  $('standbyFile').value = '';   // 同じ画像をもう一度選べるように
  if (!file) return;
  try {
    const jpeg = await standbyJpeg(file);
    const r = await fetch('/api/standby-image', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: jpeg });
    if (!r.ok) throw new Error(String(r.status));
  } catch { toast(T('s.sbBad'), 'err'); }
};
// 1920×1080 に切り抜いた JPEG にする (中央。撮影情報は残らない。透明の部分はすみ色)
async function standbyJpeg(file) {
  const url = URL.createObjectURL(file);
  try {
    const im = new Image();
    im.src = url;
    await im.decode();
    const c = document.createElement('canvas');
    c.width = 1920; c.height = 1080;
    const x = c.getContext('2d');
    x.fillStyle = '#171717'; x.fillRect(0, 0, 1920, 1080);
    const k = Math.max(1920 / im.naturalWidth, 1080 / im.naturalHeight);
    if (!Number.isFinite(k)) throw new Error('大きさが分からない');
    const w = im.naturalWidth * k, h = im.naturalHeight * k;
    x.drawImage(im, (1920 - w) / 2, (1080 - h) / 2, w, h);
    for (const q of [0.92, 0.8, 0.6]) {
      const b = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
      if (b && b.type === 'image/jpeg' && b.size <= 4 * 1024 * 1024) return b;
    }
    throw new Error('JPEG にできない');
  } finally { URL.revokeObjectURL(url); }
}

// ---- Mado について (どのタブでも一番下。SPEC 9.2)。リンクはアプリの中ではいつものブラウザーで (/app/open-url・/app/feedback)
function renderAbout() {
  const L = window.MadoLinks;
  const n = S.server.native || {};
  const ver = (v, b) => (v ? `${v}${b ? ` (${b})` : ''}` : '');
  const parts = [];
  if (S.server.version) parts.push(`${T('about.server')} ${ver(S.server.version, S.server.build)}`);
  if (n.connected && n.version) parts.push(`${T('about.client')} ${ver(n.version, n.build)}`);
  $('aboutVer').textContent = parts.join(' · ');
  const fb = feedbackUrl();
  const links = [['about.site', L.site], ...(L.repoPublic ? [['about.github', L.github]] : []), ['about.privacy', L.privacy], ...(fb ? [['about.feedback', fb, true]] : [])];
  const key = JSON.stringify(links.map(l => [l[0], l[2] ? 'fb' : l[1]]));
  const box = $('aboutLinks');
  if (box._key !== key) {
    box._key = key;
    box.textContent = '';
    links.forEach(([k, href, isFb], i) => {
      if (i) { const s = document.createElement('span'); s.className = 'sep'; s.textContent = '·'; box.appendChild(s); }
      box.appendChild(aboutLink(T(k), href, isFb));
    });
    const lic = $('aboutLicense');
    lic.textContent = '';
    // MIT License の文字は今から出す。リンク (LICENSE) は GitHub を出すときから
    if (L.repoPublic) lic.appendChild(aboutLink('MIT License', L.license)); else lic.textContent = 'MIT License';
  }
}
function aboutLink(text, href, isFeedback) {
  const a = document.createElement('a');
  a.textContent = text;
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  if (IN_APP) {
    // アプリが横取りして、いつものブラウザーで開く (フィードバックはアプリが事前入力し直す)
    a.removeAttribute('target');
    a.href = isFeedback ? '/app/feedback' : `/app/open-url?u=${encodeURIComponent(href)}`;
  } else if (isFeedback) {
    a.onclick = e => { e.preventDefault(); const u = feedbackUrl(); if (u) window.open(u, '_blank', 'noopener'); };
  }
  return a;
}
// ブラウザーの設定から開くフィードバック (SPEC 9.3): アプリ・端末 (OS と言語だけ)・つなぎ方 (相手の機種も)
function feedbackUrl() {
  const n = S.server.native || {};
  const ua = navigator.userAgent;
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Mac/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /Linux/.test(ua) ? 'Linux' : 'Other';
  const ver = S.server.version ? `${S.server.version}${S.server.build ? ` (${S.server.build})` : ''}` : '';
  return window.MadoLinks.feedbackUrl({
    app: `Browser · Mado Server ${ver}`.trim(),
    device: `${os} · ${T.lang}`,
    connection: n.connected ? `${n.transport === 'usb' ? 'USB' : 'Wi-Fi'}${n.model ? ` · ${n.model}` : ''}` : T('about.notConnected'),
  });
}

// ---- Mac のカメラ (SPEC 6.3)。「使用中」はサーバーの vcam.active (ほかのアプリが映している)
function renderVcam() {
  const v = S.vcam || {};
  const active = !!(S.server.vcam && S.server.vcam.active);
  const rows = {
    none: ['', 'vcam.none', 'vcam.noneSub', 'vcam.install', '/app/vcam-install', 'dark'],
    waiting: ['wait', 'vcam.waiting', 'vcam.waitingSub', 'vcam.openSettings', '/app/vcam-settings', ''],
    enabled: ['ok', active ? 'vcam.inUse' : 'vcam.enabled', 'vcam.listed', 'vcam.uninstall', '/app/vcam-uninstall', ''],
    outside: ['', 'vcam.outside', 'vcam.outsideSub', '', '', ''],
  };
  const [dot, title, sub, btn, link, look] = rows[v.state] || rows.none;
  $('vcamDot').className = 'dot' + (dot ? ' ' + dot : '');
  $('vcamTitle').textContent = T(title);
  $('vcamSub').textContent = T(sub);
  const b = $('vcamBtn');
  b.classList.toggle('hidden', !btn);
  if (btn) b.textContent = T(btn);
  b.classList.toggle('dark', look === 'dark');
  b.disabled = !!v.busy || (v.state === 'enabled' && active);
  b.dataset.link = link;
}
if (MAC_CAMERA) {
  $('vcamBlock').classList.remove('hidden');
  $('vcamBtn').onclick = e => { const l = e.currentTarget.dataset.link; if (l) location.href = l; };
  // 許可を待っているあいだは、システム設定から戻ったとき・3 秒ごとに確かめ直す (アプリを開き直したあとは結果が届かないため)
  const recheck = () => { if (S.vcam.state === 'waiting' && !S.vcam.busy) location.href = '/app/vcam-refresh'; };
  window.addEventListener('focus', recheck);
  setInterval(recheck, 3000);
}

$('codecSel').onchange = e => setConfig({ codec: e.target.value });
$('bitrateSel').onchange = e => setConfig({ bitrate: Number(e.target.value) });
$('liveBitrateSel').onchange = e => setConfig({ liveBitrate: Number(e.target.value) });
$('stabSw').onclick = () => setConfig({ stabilization: S.config && S.config.stabilization !== 'off' ? 'off' : 'standard' });
$('audioSw').onclick = () => setConfig({ audio: !(S.config && S.config.audio) });
// 保存した iPhone (SPEC 4.1)。録画中は消せない (録画の送り先がなくなるため)
function renderSaved(busy) {
  const n = S.server.native || {}, box = $('savedList');
  const key = JSON.stringify([n.saved, n.transport, busy, S.forget]);
  if (box._key === key) return;
  box._key = key;
  box.innerHTML = '';
  if (!(n.saved || []).length) { const p = document.createElement('p'); p.className = 'note'; p.textContent = T('s.savedNone'); box.appendChild(p); return; }
  for (const d of n.saved) {
    const row = document.createElement('div'); row.className = 'savedrow';
    row.innerHTML = '<svg class="ic"><use href="#i-phone"/></svg><div class="grow"><b></b><span></span></div>';
    row.querySelector('b').textContent = d.name || 'iPhone';
    const day = d.lastUsed ? new Date(d.lastUsed).toLocaleDateString(T.lang, { month: 'numeric', day: 'numeric' }) : '';
    row.querySelector('span').textContent = d.current ? T('s.savedNow', { via: n.transport === 'usb' ? 'USB' : 'Wi-Fi' }) : day ? T('s.savedLast', { d: day }) : '';
    const ask = S.forget === d.id;
    const add = (label, cls, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn pill ' + cls; b.textContent = label; b.disabled = busy; if (busy) b.title = T('err.recLocked'); b.onclick = fn; row.appendChild(b); return b; };
    // 1 回確かめてから消す
    if (ask) {
      add(T('s.savedKeep'), '', () => { S.forget = null; render(); });
      add(T('s.savedDelete'), 'danger', () => { S.forget = null; send({ type: 'native-forget', id: d.id }); }).focus();
    } else add(T('s.savedDelete'), '', () => { S.forget = d.id; render(); }).setAttribute('aria-label', T('s.savedDeleteName', { name: d.name || 'iPhone' }));
    box.appendChild(row);
  }
}
C.appleDevicesLink($('usbStore'), IN_APP);
$('lanSw').onclick = () => send({ type: 'setLan', on: !S.server.lan });
$('copyBtn').onclick = () => C.copyText($('obsUrl'), toast);
// アプリが横取りするリンク (ブラウザーではサーバーが 204 を返すだけで何も起きない)
$('changeDir').onclick = () => { location.href = '/app/pick-rec-dir'; };
$('cliBtn').onclick = () => { location.href = S.cli === 'installed' ? '/app/cli-remove' : '/app/cli-install'; };
$('loginSw').onclick = () => { S.login = !S.login; render(); location.href = `/app/login?on=${S.login ? 1 : 0}`; };

// 閉じる (ブラウザーで重ねて出しているとき)
function close() { if (window.parent !== window) window.parent.postMessage({ type: 'mado-close-settings' }, location.origin); }
if (OVERLAY) {
  $('shead').classList.remove('hidden');
  $('closeBtn').onclick = close;
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
}

fetch('/api/info').then(r => r.json()).then(info => {
  S.info = info;
  const base = info.local && info.httpPort ? `http://localhost:${info.httpPort}` : location.origin;
  $('obsUrl').value = `${base}/viewer?clean=1`;
}).catch(() => {});

let first = 'rec';
try { const t = sessionStorage.getItem('mado.settingsTab'); if (t && TABS.some(x => x[0] === t)) first = t; } catch { /* noop */ }
if (params.get('tab') && TABS.some(x => x[0] === params.get('tab'))) first = params.get('tab');   // ?tab=pc などで開くタブを決める
window.addEventListener('resize', () => { for (const b of document.querySelectorAll('.seg')) b.querySelector('.thumb') && (b.querySelector('.thumb')._placed = false); render(); });
connect();
pickTab(first);
setInterval(render, 1000);   // 重ねて出すとき (非表示→表示) にもセグメントの丸を置き直す
})();
