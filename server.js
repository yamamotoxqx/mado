#!/usr/bin/env node
/*
 * Mado
 *  - iPhone アプリ Mado に接続し (USB / Wi-Fi)、録画断片を受け取って PC のフォルダへ保存する
 *  - /viewer で低遅延プレビュー (H.264 を WebCodecs で) と遠隔操作。/viewer?clean=1 は OBS 用
 *
 * 設定 (環境変数 or コマンドライン引数):
 *   HTTP_PORT  / --http-port   既定 8080  (ビューアー・OBS 用)
 *   REC_DIR    / --rec-dir     既定 ./recordings (PC アプリの設定で選んだ保存先 data/app.json があればそちらが優先)
 *   DATA_DIR   / --data-dir    既定 ./data  (config.json / native.json)
 *   REMUX      / --remux       既定 on (録画の確定時に fMP4 を moov が先頭の普通の mp4 に仕上げる。fmp4.js。off で仕上げない)
 *   NATIVE_CAMERA              ネイティブアプリ (iPhone の Mado) の接続先 "192.168.x.x:8765"
 *   (USB)                      usbmuxd に直接つないで USB の iPhone の 8765 も待ち受ける (usbmux.js)。NATIVE_USB=0 で無効
 *   USBMUXD_SOCKET_ADDRESS     usbmuxd の場所 (既定 macOS/Linux: /var/run/usbmuxd、Windows: 127.0.0.1:27015)
 *   PUBLIC_DIR                 ビューアーのファイルの場所 (既定 ./public)
 *   MDNS=0                     同じネットワークの iPhone を mDNS で探さない。MDNS_ADDRESS=host:port はテスト用の問い合わせ先
 *   MADO_LAN=1                 ほかの PC からも開けるようにする (設定「ほかの PC からも開く」と同じ。SPEC 5)
 *   MADO_APP_TOKEN / MADO_EXIT_ON_STDIN_END   PC アプリ (desktop/) が sidecar として起動するときに渡す (SPEC 5, 6)
 */
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { WebSocketServer, WebSocket } = require('ws');
const usbmux = require('./usbmux');
const mdns = require('./mdns');
const fmp4 = require('./fmp4');
const access = require('./access');
const secure = require('./secure');

// ---------------------------------------------------------------- 設定
function arg(name, envName, def) {
  const i = process.argv.indexOf('--' + name);
  if (i !== -1 && process.argv[i + 1] !== undefined) return process.argv[i + 1];
  if (process.env[envName] !== undefined) return process.env[envName];
  return def;
}

const ROOT = __dirname;
const HTTP_PORT = parseInt(arg('http-port', 'HTTP_PORT', '8080'), 10);
const DATA_DIR = path.resolve(arg('data-dir', 'DATA_DIR', path.join(ROOT, 'data')));
// 保存先。PC アプリの設定 (/api/app/rec-dir) で変えたら data/app.json に覚え、次の起動からもそこを使う (SPEC 5, 6)
const APP_PREFS_FILE = path.join(DATA_DIR, 'app.json');
let REC_DIR = path.resolve(arg('rec-dir', 'REC_DIR', path.join(ROOT, 'recordings')));
// 言語 (SPEC 9.1): 'auto' (既定。PC アプリは OS、ブラウザーはブラウザーの言語) / 'ja' / 'en'。data/app.json の lang
let LANG_SETTING = 'auto';
// メイン画面のガイド線 (SPEC 9)。data/app.json の guide
const GUIDES = ['off', 'center', 'thirds', 'golden'];
let GUIDE_SETTING = 'off';
// ほかの PC からも開く (SPEC 5)。既定はこの PC からだけ。data/app.json の lan。MADO_LAN=1 なら常にオン
const LAN_ENV = process.env.MADO_LAN === '1';
let LAN_SETTING = false;
// iPhone がつながっていないときに通話・配信へ映すもの (SPEC 6.5)。data/app.json の standby。画像は data/standby.jpg の 1 枚だけ
const STANDBY_MODES = ['mark', 'image', 'green'];
const STANDBY_FILE = path.join(DATA_DIR, 'standby.jpg');
const STANDBY_MAX = 4 * 1024 * 1024;
let standby = { mode: 'mark', rev: 0 };
let appPrefs = {};
try {
  const saved = JSON.parse(fs.readFileSync(APP_PREFS_FILE, 'utf8'));
  if (saved && typeof saved === 'object') appPrefs = saved;
  if (saved && typeof saved.recDir === 'string' && path.isAbsolute(saved.recDir)) REC_DIR = saved.recDir;
  if (saved && ['auto', 'ja', 'en'].includes(saved.lang)) LANG_SETTING = saved.lang;
  if (saved && GUIDES.includes(saved.guide)) GUIDE_SETTING = saved.guide;
  if (saved && saved.lan === true) LAN_SETTING = true;
  const sb = saved && saved.standby;
  if (sb && STANDBY_MODES.includes(sb.mode)) standby = { mode: sb.mode, rev: Number.isSafeInteger(sb.rev) && sb.rev >= 0 ? sb.rev : 0 };
} catch { /* 未設定 */ }
function saveAppPrefs(patch) {
  appPrefs = { ...appPrefs, ...patch };
  fs.writeFile(APP_PREFS_FILE, JSON.stringify(appPrefs, null, 2), () => {});
}
// PC アプリが渡す OS の言語 (ja / en)。無ければ (npm start) ja
const OS_LANG = ['ja', 'en'].includes(process.env.MADO_OS_LANG) ? process.env.MADO_OS_LANG : '';
// バージョン (SPEC 9.2)。version は desktop/src-tauri/tauri.conf.json の version。ビルド番号は git のコミット数 (自動で増える)。
// PC アプリは環境変数で渡す。npm start のときは tauri.conf.json と git を読む (git が無ければ bundle.macOS.bundleVersion)
const { version: APP_VERSION, build: APP_BUILD } = (() => {
  if (process.env.MADO_VERSION) return { version: process.env.MADO_VERSION, build: process.env.MADO_BUILD || '' };
  let git = '';
  try {
    const r = spawnSync('git', ['rev-list', '--count', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
    if (r.status === 0 && /^\d+$/.test(r.stdout.trim())) git = r.stdout.trim();
  } catch { /* git が無い */ }
  try {
    const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'desktop', 'src-tauri', 'tauri.conf.json'), 'utf8'));
    return { version: c.version, build: git || (c.bundle && c.bundle.macOS && c.bundle.macOS.bundleVersion) || '' };
  } catch { return { version: require('./package.json').version, build: git }; }
})();
/** PC アプリ (メニュー・ダイアログ・/api/app の文言) の言語 */
function appLang() { return LANG_SETTING !== 'auto' ? LANG_SETTING : (OS_LANG || 'ja'); }
/** ブラウザーへ返す HTML の言語: 設定が自動ならブラウザーの言語 (Accept-Language の先頭が ja なら ja、ほかは en) */
function reqLang(req) {
  if (LANG_SETTING !== 'auto') return LANG_SETTING;
  const first = String(req.headers['accept-language'] || '').split(',')[0].trim().toLowerCase();
  return first ? (first.startsWith('ja') ? 'ja' : 'en') : appLang();
}
// サーバーが作る文言 (案内ページ・保存先のエラー)。ビューアーの文言は public/strings.js
const SERVER_STRINGS = {
  ja: {
    'handoff.title': 'Mado サーバーで開きました', 'handoff.body': 'iPhone ({ip}) につなぎます。このタブは閉じてかまいません。', 'handoff.here': 'このブラウザーで開く',
    'deny.title': 'この PC からだけ開けます', 'deny.body': 'Mado の設定「この PC」で変えられます。',
    'dir.bad': 'フォルダの指定が正しくありません', 'dir.rec': '録画中は保存先を変えられません', 'dir.noWrite': 'このフォルダには保存できません ({e})',
  },
  en: {
    'handoff.title': 'Opened in Mado Server', 'handoff.body': 'Connecting to iPhone ({ip}). You can close this tab.', 'handoff.here': 'Open in This Browser',
    'deny.title': 'Only available on this computer', 'deny.body': 'You can change this in Mado Settings, under This Computer.',
    'dir.bad': 'Invalid folder', 'dir.rec': "Can't change the folder while recording", 'dir.noWrite': "Can't save to this folder ({e})",
  },
};
function st(lang, key, vars) {
  const s = (SERVER_STRINGS[lang] || SERVER_STRINGS.ja)[key] || SERVER_STRINGS.ja[key] || key;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m)) : s;
}
// PC アプリ (desktop/) に同梱するときは、単体実行ファイルの外に置いた public/ を指す
const PUBLIC_DIR = path.resolve(process.env.PUBLIC_DIR || path.join(ROOT, 'public'));
// PC アプリからの操作 (/api/app/*) 用の合言葉。PC アプリが起動時に渡す。無ければ /api/app/* は使えない
const APP_TOKEN = process.env.MADO_APP_TOKEN || '';
let appFocusSeq = 0;   // 増えたら PC アプリが窓を前に出す (/api/app/status の focusSeq)
// 録画の仕上げ (fMP4 → 普通の mp4)。サーバー自身が行うので OS・ffmpeg の有無に関係なく同じ (SPEC 3.2)。REMUX=off で止める
const REMUX = !['0', 'false', 'off'].includes(String(arg('remux', 'REMUX', 'on')).toLowerCase());

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(REC_DIR, { recursive: true });

// ---------------------------------------------------------------- 共有設定 (サーバーが正、ファイルに保存)
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const DEFAULT_CONFIG = {
  resolution: '1080p',   // 720p / 1080p / 4k
  fps: 30,               // 24 / 30 / 60
  audio: true,
  codec: 'hevc',         // hevc / h264
  stabilization: 'off',  // off / standard / cinematic
  orientation: 'landscape', // landscape / portrait
  torch: false,          // ライト
  nativeDeviceId: 'back-wide', // カメラ (iPhone とは config.deviceId でやりとりする)
  zoom: null,            // 落ち着いた倍率 (広角が 1。SPEC 3.1)。null はまだ分からない (iPhone に送らない)
  webcam: '1080p60',     // ライブ映像の画質 (SPEC 3.4)
  lensSwitch: 'smooth',  // 背面レンズの切り替え smooth (ズームでなめらかに) / instant (すぐ。SPEC 3.1)
  bitrate: 0,            // 録画のビットレート Mbps。0 は自動 (SPEC 3.2)
  liveBitrate: 0,        // ライブ映像のビットレート Mbps。0 は自動 (SPEC 3.4)
};
const WEBCAM_CHOICES = ['720p30', '720p60', '1080p30', '1080p60', '4k30'];
const BITRATE_CHOICES = [0, 20, 35, 50, 70, 100];
const LIVE_BITRATE_CHOICES = [0, 2, 4, 6, 10, 20];

const ZOOM_LIVE_MS = 34;
const validZoom = v => typeof v === 'number' && v >= 0.1 && v <= 20;

const CONFIG_RULES = {
  resolution: v => ['720p', '1080p', '4k'].includes(v),
  fps: v => [15, 24, 25, 30, 48, 50, 60].includes(v),
  audio: v => typeof v === 'boolean',
  codec: v => ['h264', 'hevc'].includes(v),
  stabilization: v => ['off', 'standard', 'cinematic'].includes(v),
  orientation: v => ['landscape', 'portrait'].includes(v),
  torch: v => typeof v === 'boolean',
  nativeDeviceId: v => /^(back-(ultrawide|wide|tele)|front)$/.test(v),
  zoom: validZoom,
  webcam: v => WEBCAM_CHOICES.includes(v),
  lensSwitch: v => ['smooth', 'instant'].includes(v),
  bitrate: v => BITRATE_CHOICES.includes(v),
  liveBitrate: v => LIVE_BITRATE_CHOICES.includes(v),
};
// iPhone アプリの録画中は変えられない項目 (SPEC 4: 設定は 1 つを共有、録画中は変更不可)
const NATIVE_REC_LOCKED = ['resolution', 'fps', 'codec', 'stabilization', 'orientation', 'audio', 'bitrate'];

// 保存済みの設定を読む。知らない項目 (廃止した Web 版の previewMode など) と、使えない値 (古い選択肢の webcam 540p30 や codec auto など) は読み飛ばして既定に戻す
let config = { ...DEFAULT_CONFIG };
// iPhone ごとの設定 (SPEC 14.5)。iPhone の ID -> {PHONE_KEYS}。config.json の phones に保存する。
// config の同じ項目は、はじめてつなぐ iPhone に写す値 (1 台だけのときは一緒に変わる)
const PHONE_KEYS = ['nativeDeviceId', 'zoom', 'torch', 'orientation'];
const phoneConfig = new Map();
try {
  const saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  if (saved && saved.nativeDeviceId === 'back-auto') saved.nativeDeviceId = 'back-wide';   // 前の版の「自動切替」
  for (const k of Object.keys(DEFAULT_CONFIG)) if (saved && CONFIG_RULES[k](saved[k])) config[k] = saved[k];
  for (const [id, o] of Object.entries((saved && saved.phones) || {})) {
    if (o && typeof o === 'object') phoneConfig.set(id, Object.fromEntries(PHONE_KEYS.map(k => [k, k in o && CONFIG_RULES[k](o[k]) ? o[k] : config[k]])));
  }
} catch { /* first run */ }

function saveConfig() {
  fs.writeFile(CONFIG_FILE, JSON.stringify({ ...config, phones: Object.fromEntries(phoneConfig) }, null, 2), () => {});
}
/** この iPhone の設定 (共通 + iPhone ごと) */
function configOf(phone) { return { ...config, ...(phone && phoneConfig.get(phone.id)) }; }
/** はじめての iPhone に、今の値を写す */
function initPhoneConfig(phone) {
  if (!phone.id || phoneConfig.has(phone.id)) return;
  const own = Object.fromEntries(PHONE_KEYS.map(k => [k, config[k]]));
  if (hub.phones.some(p => p !== phone && p.connected)) own.torch = false;   // ほかの iPhone のライトは写さない
  phoneConfig.set(phone.id, own);
}
/** 設定を変える。iPhone ごとの項目は phone のものだけ。変わった項目を返す */
function applyConfigPatch(patch, phone) {
  const changed = {}, now = configOf(phone), own = phone && phoneConfig.get(phone.id);
  const alone = hub.phones.filter(p => p.connected).length < 2;
  if (patch && patch.nativeDeviceId === 'back-auto') patch.nativeDeviceId = 'back-wide';
  const set = (k, v) => { if (PHONE_KEYS.includes(k)) { if (own) own[k] = v; if (alone) config[k] = v; } else config[k] = v; };
  for (const [k, v] of Object.entries(patch || {})) {
    if (!CONFIG_RULES[k] || !CONFIG_RULES[k](v) || now[k] === v) continue;
    if (PHONE_KEYS.includes(k) && !own && !alone) continue;   // どの iPhone か分からない
    set(k, v); changed[k] = v;
  }
  // ズームの無い iPhone でレンズを替えた: 前の倍率は合わないので忘れる
  if (changed.nativeDeviceId && !('zoom' in patch) && phone && phone.connected && !phone.canZoom()) set('zoom', null);
  if (Object.keys(changed).length) saveConfig();
  return changed;
}
/** 変わった設定を画面に知らせる。iPhone ごとの項目だけなら、その iPhone を見せている画面にだけ */
function tellConfig(changed, by, phone) {
  const shared = Object.keys(changed).some(k => !PHONE_KEYS.includes(k));
  const own = k => !PHONE_KEYS.includes(k);
  const part = p => (p === phone ? changed : Object.fromEntries(Object.entries(changed).filter(([k]) => own(k))));
  for (const c of clients.values()) {
    if (c.multi) { for (const p of hub.listed()) if (shared || p === phone) sendTo(c.ws, { type: 'config', config: configOf(p), changed: part(p), by, phone: p.id }); continue; }
    const v = viewOf(c);
    if (shared || v === phone || !v.connected) sendTo(c.ws, { type: 'config', config: configOf(v), changed: part(v), by });
  }
}
/** 選んだ画質をこの iPhone (のカメラ) が使えなければ、一番近いものにする: 解像度を守って fps を下げる → 解像度を 1 段下げる */
function fitConfig(c, hello) {
  const h = hello || {}, out = { ...c };
  const codecs = h.caps && Array.isArray(h.caps.codecs) ? h.caps.codecs : null;
  if (codecs && !codecs.includes(out.codec)) out.codec = 'h264';
  const cam = (Array.isArray(h.cameras) ? h.cameras : []).find(x => x.id === c.nativeDeviceId);
  const modes = cam && Array.isArray(cam.modes) ? cam.modes : [];
  if (!modes.length || modes.includes(`${c.resolution}${c.fps}`)) return out;
  const res = ['4k', '1080p', '720p'], fps = [60, 30, 24];
  for (const r of res.slice(Math.max(0, res.indexOf(c.resolution)))) {
    const f = fps.find(x => x <= c.fps && modes.includes(`${r}${x}`));
    if (f) return Object.assign(out, { resolution: r, fps: f });
  }
  return out;
}

// ---------------------------------------------------------------- ネットワーク情報
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.internal) continue;
      if (a.family === 'IPv4' || a.family === 4) out.push({ name, address: a.address });
    }
  }
  return out;
}

// ---------------------------------------------------------------- 静的ファイル & API
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
};
const ROUTES = { '/viewer': 'viewer.html', '/settings': 'settings.html' };

function send(res, code, body, headers = {}) {
  // 長さを付けて返す (付けないと chunked になり、PC アプリの簡単な HTTP クライアントが読めない)
  const buf = Buffer.from(body == null ? '' : body);
  res.writeHead(code, { 'Cache-Control': 'no-store', 'Content-Length': buf.length, ...headers });
  res.end(buf);
}
function sendJson(res, obj) { send(res, 200, JSON.stringify(obj), { 'Content-Type': 'application/json' }); }

function serveFile(req, res, file, extraHeaders = {}) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'Not found');
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
    if (range) {
      let start = range[1] === '' ? st.size - parseInt(range[2], 10) : parseInt(range[1], 10);
      let end = range[1] !== '' && range[2] !== '' ? parseInt(range[2], 10) : st.size - 1;
      if (isNaN(start) || start < 0) start = 0;
      end = Math.min(end, st.size - 1);
      if (start > end) return send(res, 416, '', { 'Content-Range': `bytes */${st.size}` });
      res.writeHead(206, { 'Content-Type': type, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes', ...extraHeaders });
      fs.createReadStream(file, { start, end }).pipe(res);
    } else {
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', ...extraHeaders });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    }
  });
}

// mp4 の長さ (秒)。moov が先頭にある (faststart 済み) ときだけ mvhd から読む。読めなければ null
const durationCache = new Map(); // name -> { mtime, duration }
async function mp4Duration(file, mtime) {
  const c = durationCache.get(file);
  if (c && c.mtime === mtime) return c.duration;
  let duration = null;
  try {
    const fh = await fsp.open(file, 'r');
    const buf = Buffer.alloc(1024 * 1024);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    await fh.close();
    const i = buf.subarray(0, bytesRead).indexOf('mvhd');
    if (i > 0 && i + 40 < bytesRead) {
      const v = buf[i + 4], b = i + 8;
      const ts = v === 1 ? buf.readUInt32BE(b + 16) : buf.readUInt32BE(b + 8);
      const d = v === 1 ? Number(buf.readBigUInt64BE(b + 20)) : buf.readUInt32BE(b + 12);
      if (ts > 0 && d > 0) duration = d / ts;
    }
  } catch { /* noop */ }
  durationCache.set(file, { mtime, duration });
  return duration;
}

// 撮影の記録 (.json) から一覧に要るものだけ: 長さ・前のファイル・抜けた時間 (秒)
const jsonMetaCache = new Map(); // path -> { mtime, meta }
async function jsonMeta(file) {
  const st = await fsp.stat(file).catch(() => null);
  if (!st) return {};
  const c = jsonMetaCache.get(file);
  if (c && c.mtime === st.mtimeMs) return c.meta;
  let meta = {};
  try {
    const j = JSON.parse(await fsp.readFile(file, 'utf8'));
    meta = {
      duration: j.duration > 0 ? j.duration : null,
      previousFile: typeof j.previousFile === 'string' ? j.previousFile : null,
      gapSeconds: Number.isFinite(j.gapSeconds) ? j.gapSeconds : null,
    };
  } catch { /* noop */ }
  jsonMetaCache.set(file, { mtime: st.mtimeMs, meta });
  return meta;
}

const TAKE_DIR = /^\d{8}-\d{6}(_\d+)?$/;   // 2 台以上で録画した 1 回ごとのフォルダ (SPEC 14.3)
/** 録画の名前 (「a.mp4」か「<フォルダ>/a.mp4」) → 保存先の中のパス。外へ出るもの・ほかのフォルダは null */
function recPath(name) {
  const seg = String(name || '').split('/');
  if (seg.length > 2 || seg.some(x => !x || x.startsWith('.') || /[\\\0]/.test(x)) || (seg.length === 2 && !TAKE_DIR.test(seg[0]))) return null;
  const file = path.resolve(REC_DIR, ...seg);
  if (path.dirname(file) !== path.resolve(REC_DIR, ...seg.slice(0, -1))) return null;
  try {   // リンクで外へ出るものも断る
    const dir = fs.realpathSync(path.dirname(file)), root = fs.realpathSync(REC_DIR);
    if (dir !== path.join(root, ...seg.slice(0, -1))) return null;
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() && path.dirname(fs.realpathSync(file)) !== dir) return null;
  } catch { return null; }
  return file;
}

async function listRecordings() {
  const items = [];
  const scan = async (dir, prefix) => {
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    const set = new Set(entries.map(e => e.name));
    for (const e of entries) {
      if (e.isDirectory()) { if (!prefix && TAKE_DIR.test(e.name)) await scan(path.join(dir, e.name), e.name + '/'); continue; }
      const n = e.name;
      if (n.startsWith('.') || n.includes('.remux-tmp') || n.endsWith('.json')) continue;
      const file = path.join(dir, n), name = prefix + n;
      const st = await fsp.stat(file).catch(() => null);
      if (!st || !st.isFile()) continue;
      const active = [...recordings.values()].some(r => r.fileName === name && !r.closed);
      const base = n.replace(/\.[^.]+$/, '');
      const json = set.has(base + '.json') ? prefix + base + '.json' : null;
      const jm = json ? await jsonMeta(path.join(dir, base + '.json')) : {};
      let duration = active ? null : await mp4Duration(file, st.mtimeMs);
      if (duration === null && !active && jm.duration) duration = jm.duration;
      items.push({ name, size: st.size, mtime: st.mtimeMs, active, json, duration, previousFile: jm.previousFile ? prefix + jm.previousFile : null, gapSeconds: jm.gapSeconds ?? null });
    }
  };
  await scan(REC_DIR, '');
  items.sort((a, b) => b.mtime - a.mtime);
  return items;
}

// 接続元と接続先のアドレスが同じ = この PC のブラウザーから (IP アドレスで開いても分かる)
function fromThisPc(req) { return access.sameMachine(req.socket.remoteAddress, req.socket.localAddress); }
function lanOpen() { return LAN_ENV || LAN_SETTING; }
/** 開いてよい相手か。HTTP と /ws の入り口で必ず通す (access.js、SPEC 5) */
function allowRequest(req) {
  return access.allow({
    remote: req.socket.remoteAddress, local: req.socket.localAddress, host: req.headers.host, origin: req.headers.origin,
    lan: lanOpen(), addresses: lanAddresses().map(a => a.address), hostname: os.hostname(),
  });
}
function hostIsLocalhost(req) {
  const h = String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

// 共有の URL をブラウザーで開いたときの案内 (PC アプリの窓でつなぐ)
function handoffPage(ip, hereUrl, lang = 'ja') {
  return noticePage(lang, st(lang, 'handoff.title'), st(lang, 'handoff.body', { ip }), hereUrl, st(lang, 'handoff.here'));
}
// サーバーが作る短い案内のページ
function noticePage(lang, title, body, link, linkText) {
  const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Mado</title><style>
:root{--bg:#eeecea;--surface:#fbfaf8;--ink:#201f1e;--muted:#646361}
@media (prefers-color-scheme:dark){:root{--bg:#171717;--surface:#222121;--ink:#e8e8e7;--muted:#939290}}
html,body{height:100%;margin:0}
body{background:var(--bg);color:var(--ink);font-family:"LINE Seed JP",-apple-system,"Hiragino Sans","Segoe UI",sans-serif;display:flex;align-items:center;justify-content:center}
.card{background:var(--surface);border-radius:28px;padding:32px 36px;max-width:420px;margin:16px}
.logo{display:flex;align-items:center;gap:8px;font-weight:700;font-size:20px;margin-bottom:20px}
.logo svg{width:24px;height:24px}
h1{font-size:20px;margin:0 0 8px}
p{color:var(--muted);font-size:14px;line-height:1.7;margin:0 0 20px}
a{color:var(--ink);font-size:14px;font-weight:700}
</style></head><body><div class="card">
<div class="logo"><svg viewBox="0 0 100 100" fill="none" aria-hidden="true"><rect x="18.5" y="18.5" width="63" height="63" rx="10" stroke="currentColor" stroke-width="7"/><path d="M50 18.5v63M18.5 50h63" stroke="currentColor" stroke-width="7"/><circle cx="50" cy="50" r="11" fill="var(--surface)" stroke="currentColor" stroke-width="7"/><circle cx="50" cy="50" r="3.6" fill="currentColor"/><circle cx="71.5" cy="28.5" r="3.6" fill="currentColor"/></svg>Mado</div>
<h1>${esc(title)}</h1>
<p>${esc(body)}</p>
${link ? `<a href="${esc(link)}">${esc(linkText)}</a>` : ''}
</div></body></html>`;
}

function isLoopback(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

function readBody(req, max = 64 * 1024) {
  return new Promise(resolve => {
    let size = 0; const chunks = [];
    req.on('data', d => { size += d.length; if (size > max) { req.destroy(); resolve(null); } else chunks.push(d); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { resolve(null); } });
    req.on('error', () => resolve(null));
  });
}

// そのままのバイト列で受け取る。max を超えたら null
function readRaw(req, max) {
  return new Promise(resolve => {
    let size = 0; let chunks = [];
    req.on('data', d => { size += d.length; if (size > max) chunks = []; else chunks.push(d); if (size > max * 4) { req.destroy(); resolve(null); } });
    req.on('end', () => resolve(size > max ? null : Buffer.concat(chunks)));
    req.on('error', () => resolve(null));
  });
}

// ---------------------------------------------------------------- iPhone がつながっていないときの画面 (SPEC 6.5)
function hasStandbyImage() { try { return fs.statSync(STANDBY_FILE).size > 0; } catch { return false; } }
/** 画面に伝える形。画像のファイルが無くなっていたらマークとして扱う */
function standbyState() {
  const image = hasStandbyImage();
  return { mode: standby.mode === 'image' && !image ? 'mark' : standby.mode, rev: standby.rev, image };
}
/** Mac のカメラへ: 選んだ画面と、画像のときはその JPEG (0x05) */
function sendStandby(ws) {
  const s = standbyState();
  sendTo(ws, { type: 'standby', mode: s.mode, rev: s.rev });
  if (s.mode !== 'image' || ws.readyState !== WebSocket.OPEN) return;
  let jpeg; try { jpeg = fs.readFileSync(STANDBY_FILE); } catch { return; }
  const head = Buffer.from(JSON.stringify({ rev: s.rev }));
  const pre = Buffer.alloc(5); pre[0] = 0x05; pre.writeUInt32BE(head.length, 1);
  ws.send(Buffer.concat([pre, head, jpeg]));
}
function setStandby(mode) {
  if (!STANDBY_MODES.includes(mode) || (mode === 'image' && !hasStandbyImage())) return false;
  standby = { mode, rev: standby.rev + 1 };
  saveAppPrefs({ standby });
  console.log(`◎ iPhone がつながっていないとき: ${{ mark: 'マーク', image: '画像', green: 'グリーンバック' }[mode]}`);
  broadcastState();
  for (const c of clients.values()) if (c.role === 'vcam') sendStandby(c.ws);
  return true;
}
/** 設定の画面が 1920×1080 にした JPEG を覚えて、画像に切り替える。だめなら HTTP のコードを返す */
async function saveStandbyImage(req) {
  const jpeg = await readRaw(req, STANDBY_MAX);
  if (!jpeg) return 413;
  if (jpeg.length < 4 || jpeg[0] !== 0xFF || jpeg[1] !== 0xD8 || jpeg[2] !== 0xFF) return 415;
  const tmp = `${STANDBY_FILE}.${crypto.randomUUID()}.tmp`;
  try {
    await fsp.writeFile(tmp, jpeg);
    await fsp.rename(tmp, STANDBY_FILE);
  } catch (e) {
    console.error(`画像を保存できません: ${e.message}`);
    await fsp.rm(tmp, { force: true }).catch(() => {});
    return 500;
  }
  return setStandby('image') ? 200 : 500;
}

// ファイルマネージャーで開く。reveal = そのファイルを選んだ状態で (Mac は open -R、Windows は explorer /select,、Linux はフォルダ)
function openInFileManager(target, reveal) {
  if (process.env.MADO_DRY_OPEN === '1') return console.log(`(開く) ${reveal ? 'reveal' : 'open'} ${target}`);   // テスト用
  let cmd, args;
  if (process.platform === 'darwin') { cmd = 'open'; args = reveal ? ['-R', target] : [target]; }
  else if (process.platform === 'win32') { cmd = 'explorer'; args = reveal ? [`/select,${target}`] : [target]; }
  else { cmd = 'xdg-open'; args = [reveal ? path.dirname(target) : target]; }
  try { spawn(cmd, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); } catch { /* noop */ }
}

// 保存先を変える (PC アプリの設定から。録画中は断る)。成功なら null、失敗なら理由
function setRecDir(dir) {
  const L = appLang();
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return st(L, 'dir.bad');
  if (appStatus().recording) return st(L, 'dir.rec');
  const d = path.resolve(dir);
  try {
    fs.mkdirSync(d, { recursive: true });
    fs.accessSync(d, fs.constants.W_OK);
  } catch (e) { return st(L, 'dir.noWrite', { e: e.code || e.message }); }
  REC_DIR = d;
  durationCache.clear();
  saveAppPrefs({ recDir: d });
  console.log(`◎ 保存先を変えました: ${d}`);
  broadcastState();
  broadcastViewers({ type: 'recordings-changed' });
  return null;
}

async function handleHttp(req, res) {
  if (!allowRequest(req)) {
    if (!/text\/html/.test(req.headers.accept || '')) return send(res, 403, 'Forbidden');
    const L = reqLang(req);
    return send(res, 403, noticePage(L, st(L, 'deny.title'), st(L, 'deny.body')), { 'Content-Type': 'text/html; charset=utf-8' });
  }
  let url, p;
  try { url = new URL(req.url, 'http://x'); p = decodeURIComponent(url.pathname); } catch { return send(res, 400, 'Bad Request'); }

  // 同じ PC から IP アドレスで開かれたら localhost へ (http の IP アドレスは安全なコンテキストにならず WebCodecs が使えない。SPEC 5)
  if (['/', '/index.html', '/viewer'].includes(p) && fromThisPc(req) && !hostIsLocalhost(req)) {
    return send(res, 302, '', { Location: `http://localhost:${HTTP_PORT}/viewer${url.search}` });
  }
  // / はいつもビューアーへ (クエリはそのまま)。廃止したページ (旧ビューアー、Web 版カメラ) の古いブックマークもビューアーへ
  if (['/', '/index.html', '/viewer-web', '/camera', '/camera.html'].includes(p)) {
    return send(res, 302, '', { Location: '/viewer' + url.search });
  }

  // PC アプリで動いているとき、iPhone の「共有」の URL (?iphone=) をこの PC のブラウザーで開いたら、
  // アプリの窓でつなぎ、ブラウザーのタブには案内だけを出す (SPEC 5, 6)。&here=1 ならそのままビューアー
  if (p === '/viewer' && APP_TOKEN && fromThisPc(req) && url.searchParams.get('iphone') && url.searchParams.get('here') !== '1') {
    const want = url.searchParams.get('iphone');
    const t = parseNativeTarget(want);
    if (t) {
      console.log(`◎ 共有の URL から開かれました。Wi-Fi の接続先: ${t}`);
      hub.connectTo(t);
      appFocusSeq++;
    }
    const here = new URLSearchParams(url.search); here.set('here', '1');
    return send(res, 200, handoffPage(want, `http://localhost:${HTTP_PORT}/viewer?${here}`, reqLang(req)), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  }

  if (p === '/api/info') {
    return sendJson(res, {
      httpPort: HTTP_PORT, addresses: lanAddresses(), hostname: os.hostname(),
      recDir: REC_DIR, local: isLoopback(req),
      lang: LANG_SETTING, version: APP_VERSION, build: APP_BUILD,
    });
  }
  // 文言の辞書。先頭に言語の設定と PC アプリの OS の言語を付けて返す (ページは読み込んだときに言語を決める。SPEC 9.1)
  if (p === '/strings.js') {
    fs.readFile(path.join(PUBLIC_DIR, 'strings.js'), 'utf8', (err, body) => {
      if (err) return send(res, 404, 'Not found');
      const head = `window.MadoLangSetting = ${JSON.stringify(LANG_SETTING)};\nwindow.MadoAppLang = ${JSON.stringify(LANG_SETTING !== 'auto' ? LANG_SETTING : OS_LANG || null)};\n`;
      send(res, 200, head + body, { 'Content-Type': 'text/javascript; charset=utf-8' });
    });
    return;
  }
  // 保存先をファイルマネージャーで開く (この PC から開いたビューアーだけ)
  if (p === '/api/open-folder' && req.method === 'POST') {
    if (!isLoopback(req)) return send(res, 403, 'この PC からだけ使えます');
    // body: {name} なら、その録画の入っているフォルダ
    const body = await readBody(req), file = body && body.name ? recPath(body.name) : null;
    openInFileManager(file && fs.existsSync(path.dirname(file)) ? path.dirname(file) : REC_DIR, false);
    return sendJson(res, { ok: true });
  }
  // 録画ファイルを選んだ状態でファイルマネージャーを開く (この PC から開いたビューアーだけ)。body: {name}
  if (p === '/api/reveal' && req.method === 'POST') {
    if (!isLoopback(req)) return send(res, 403, 'この PC からだけ使えます');
    const body = await readBody(req);
    const file = body && typeof body.name === 'string' ? recPath(body.name) : null;
    if (!file || !fs.existsSync(file)) return send(res, 404, 'ファイルがありません');
    openInFileManager(file, true);
    return sendJson(res, { ok: true });
  }
  // iPhone がつながっていないときの画像 (SPEC 6.5)。変えられるのは設定のほかの項目と同じくこの PC からだけ
  if (p === '/api/standby-image' && req.method === 'POST') {
    if (!isLoopback(req)) return send(res, 403, 'この PC からだけ使えます');
    const code = await saveStandbyImage(req);
    return code === 200 ? sendJson(res, { ok: true }) : send(res, code, JSON.stringify({ ok: false }), { 'Content-Type': 'application/json' });
  }
  if (p === '/standby.jpg') return serveFile(req, res, STANDBY_FILE);
  // PC アプリの窓の中のリンク (/app/open-settings など) は Tauri 側が横取りする。ブラウザーで開かれても何もしない
  if (p.startsWith('/app/')) return send(res, 204, '');
  // PC アプリ (Tauri) のメニューバー・設定用 (SPEC 6)。合言葉のヘッダーが要る (ブラウザーのページからは送れない)
  if (p.startsWith('/api/app/')) {
    if (!APP_TOKEN || !isLoopback(req) || req.headers['x-mado-token'] !== APP_TOKEN) return send(res, 403, 'Forbidden');
    if (p === '/api/app/status') return sendJson(res, appStatus());
    if (p === '/api/app/shutdown' && req.method === 'POST') { sendJson(res, { ok: true }); return shutdown(); }
    if (p === '/api/app/rec-dir' && req.method === 'POST') {
      const body = await readBody(req);
      const err = setRecDir(body && body.dir);
      return err ? send(res, 409, JSON.stringify({ ok: false, error: err }), { 'Content-Type': 'application/json' }) : sendJson(res, { ok: true, recDir: REC_DIR });
    }
    return send(res, 404, 'Not Found');
  }
  if (p === '/api/recordings') return sendJson(res, await listRecordings().catch(() => []));
  if (p.startsWith('/recordings/')) {
    const file = recPath(p.slice('/recordings/'.length));
    if (!file) return send(res, 404, 'Not found');
    const name = path.basename(file);
    const disp = url.searchParams.has('download') ? { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` } : {};
    return serveFile(req, res, file, disp);
  }

  const rel = ROUTES[p] || p.replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, 'Forbidden');
  serveFile(req, res, file);
}

// ---------------------------------------------------------------- ビューアー (/ws: 制御・状態・プレビューの中継)
// role: 'viewer' (映像を出す画面) / 'settings' (設定の画面。状態と設定だけ受け取り、映像は送らない・ビューアーの数に入れない)
//       'cli' (コマンド mado。同じ PC からだけ。settings と同じく映像は送らず、今の録画のファイル rec-files も受け取る。SPEC 6.4)
//       'vcam' (Mac のカメラ = Camera Extension。同じ PC からだけ。映像の中継・キーフレーム・プレビューを止めるかの数え方はビューアーと同じ)
const clients = new Map(); // id -> { ws, role }
const STREAM_ROLES = ['viewer', 'vcam'];

function sendTo(ws, obj) { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); }
function viewerIds() { return [...clients].filter(([, c]) => c.role === 'viewer').map(([id]) => id); }
// 映像を受け取る相手 (ビューアーと Mac のカメラ)。1 つも無ければ iPhone にエンコードを止めてもらう
function streamCount() { let n = 0; for (const c of clients.values()) if (STREAM_ROLES.includes(c.role)) n++; return n; }
/** 通話・配信に使われているか (Mac のカメラか、OBS 用の画面) */
function webcamInUse() { for (const c of clients.values()) if (STREAM_ROLES.includes(c.role) && !c.multi) return true; return false; }
function vcamActive() { for (const c of clients.values()) if (c.role === 'vcam') return true; return false; }
function broadcastViewers(obj) {
  const s = JSON.stringify(obj);
  for (const c of clients.values()) if (c.ws.readyState === WebSocket.OPEN) c.ws.send(s);
}
/** 全部の画面に状態を配る。中身は相手で少し違う (viewOf) */
function broadcastState() {
  hub.pickWebcam();
  for (const c of clients.values()) {
    const v = viewOf(c);
    if (!c.multi && c.view !== v) {   // 見せる iPhone が替わった: その設定も
      if (c.view && v.connected) sendTo(c.ws, { type: 'config', config: configOf(v), changed: {}, by: 'server' });
      c.view = v;
    }
    sendTo(c.ws, serverState(c));
  }
  hub.sendGroup();
}
/** 1 台だけを見せる相手 (前の版の画面・設定・コマンド・通話・配信) に見せる iPhone。2 台以上を知っている画面 (multi) には phones も付ける */
function viewOf(c) { return STREAM_ROLES.includes(c.role) && !c.multi ? hub.streamPhone() : hub.rep(); }
/** この iPhone のことを、見せている相手に送る */
function tell(phone, obj) {
  for (const c of clients.values()) {
    if (c.multi) sendTo(c.ws, { ...obj, phone: phone.id });
    else if (viewOf(c) === phone) sendTo(c.ws, obj);
  }
}
function serverState(c) {
  const v = viewOf(c);
  return {
    type: 'server', cameraConnected: v.connected, viewers: viewerIds().length, recDir: REC_DIR,
    recording: appStatus().recording,
    native: v.info(),
    phones: hub.listed().map(p => p.brief()), maxPhones: MAX_PHONES, selected: hub.selected || null,
    vcam: { active: vcamActive() },
    lang: LANG_SETTING, version: APP_VERSION, build: APP_BUILD,
    lan: lanOpen(), lanEnv: LAN_ENV || undefined, guide: GUIDE_SETTING,
    standby: standbyState(),
  };
}
// PC アプリのメニューバーに出す状態。recording は「終了すると録画が途切れる」か (iPhone で録画中、または書きかけのファイルがある)
function appStatus() {
  const writing = [...recordings.values()].some(r => !r.closed);
  const recs = hub.phones.filter(p => p.isRecording());
  const p = hub.rep();   // 録画中の 1 台、いなければ最初の 1 台
  const i = p.info();
  const starts = recs.map(q => q.status.recording.startedAt).filter(Boolean);
  return {
    connected: p.connected, device: i.device, model: i.model || null, transport: i.transport,
    recording: recs.length > 0 || writing, startedAt: starts.length ? Math.min(...starts) : null, focusSeq: appFocusSeq,
    phones: hub.listed().map(q => ({ id: q.id, device: q.name(), connected: q.connected, transport: q.route || null, recording: q.isRecording() })),
    lang: appLang(), langSetting: LANG_SETTING,
    usbHelpKey: i.usb.helpKey || null,
    vcam: { active: vcamActive() },
  };
}
function notifyViewerList() {
  broadcastState();
  for (const p of hub.phones) p.sendPreviewEnabled();
}

const wssMain = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
wssMain.on('connection', (ws, req) => {
  const id = crypto.randomUUID();
  ws.isAlive = true;
  ws.fromThisPc = fromThisPc(req);
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    const me = clients.get(id);
    let msg; try { msg = JSON.parse(data); } catch { return; }

    if (msg.type === 'hello') {
      if (me) return;
      const role = ['settings', 'vcam', 'cli'].includes(msg.role) ? msg.role : 'viewer';
      // Mac のカメラは同じ PC (ループバック) からだけ。ほかの PC から映像を抜き出す口にしない
      if (role === 'vcam' && !isLoopback(req)) {
        sendTo(ws, { type: 'error', key: 'err.vcamLocal', message: 'vcam は同じ PC からだけ使えます' });
        return ws.close(4003, 'loopback only');
      }
      if (role === 'cli' && !isLoopback(req)) {
        sendTo(ws, { type: 'error', key: 'err.cliLocal', message: 'コマンドは同じ PC からだけ使えます' });
        return ws.close(4003, 'loopback only');
      }
      // multi: 複数の iPhone を知っている画面。live: キーフレームから流し始めた iPhone
      const c = { ws, role, multi: msg.multi === true && role !== 'vcam', live: new Set(), ip: req.socket.remoteAddress };
      clients.set(id, c);
      hub.pickWebcam();
      c.view = viewOf(c);
      sendTo(ws, { type: 'welcome', id, role, config: configOf(c.view) });
      sendTo(ws, serverState(c));
      for (const p of c.multi ? hub.listed() : [viewOf(c)]) {
        if (p.status) sendTo(ws, { type: 'native-status', status: p.status, rec: p.recInfo(), ...(c.multi ? { phone: p.id } : {}) });
      }
      if (role === 'cli') for (const p of hub.phones) p.sendRecFiles();
      if (role === 'vcam') { sendStandby(ws); console.log('Mac のカメラ: ほかのアプリが映し始めました'); }
      if (STREAM_ROLES.includes(role)) {
        for (const p of hub.phones) p.requestKeyframe(); // 途中から来たビューアーは次のキーフレームから表示する
        notifyViewerList();
      }
      return;
    }
    if (!me) return;

    switch (msg.type) {
      case 'setLang': { // 設定ウィンドウの「この PC」の言語 (同じ PC からだけ)
        if (!isLoopback(req) || !['auto', 'ja', 'en'].includes(msg.lang)) return;
        if (msg.lang !== LANG_SETTING) {
          LANG_SETTING = msg.lang;
          saveAppPrefs({ lang: LANG_SETTING });
          console.log(`◎ 言語: ${LANG_SETTING}`);
          broadcastState();
        }
        break;
      }
      case 'setLan': { // 設定ウィンドウの「ほかの PC からも開く」(同じ PC からだけ)
        if (!isLoopback(req) || typeof msg.on !== 'boolean') return;
        LAN_SETTING = msg.on;
        saveAppPrefs({ lan: LAN_SETTING });
        console.log(`◎ ほかの PC からも開く: ${lanOpen() ? 'オン' : 'オフ'}`);
        if (!lanOpen()) for (const w of wssMain.clients) if (!w.fromThisPc) w.terminate();
        broadcastState();
        break;
      }
      case 'setStandby': { // 設定の「iPhone がつながっていないとき」(同じ PC からだけ)
        if (isLoopback(req)) setStandby(msg.mode);
        break;
      }
      case 'setGuide': { // 設定の「ガイド線」。画面に重ねるだけで、iPhone には送らない
        if (!GUIDES.includes(msg.guide) || msg.guide === GUIDE_SETTING) return;
        GUIDE_SETTING = msg.guide;
        saveAppPrefs({ guide: GUIDE_SETTING });
        broadcastState();
        break;
      }
      case 'setConfig': {
        let patch = { ...(msg.patch || {}) };
        // iPhone ごとの項目の相手。番号が無ければ 1 台のときだけ
        const to = msg.phone !== undefined ? hub.byId(msg.phone) : hub.phones.filter(p => p.connected).length < 2 ? hub.rep() : null;
        const cur = configOf(to);
        const back = () => sendTo(ws, { type: 'config', config: cur, changed: {}, by: 'server', ...(me.multi && to ? { phone: to.id } : {}) });
        if (!to) for (const k of PHONE_KEYS) delete patch[k];
        if (hub.anyRecording()) {
          const locked = k => NATIVE_REC_LOCKED.includes(k) && (!PHONE_KEYS.includes(k) || to.isRecording());
          const blocked = Object.keys(patch).filter(k => locked(k) && patch[k] !== cur[k]);
          // ライブ映像の 4K30 は録画中は選べない (ほかの画質には変えられる)
          if (patch.webcam === '4k30' && config.webcam !== '4k30') blocked.push('webcam');
          if (blocked.length) {
            for (const k of blocked) delete patch[k];
            sendTo(ws, { type: 'error', key: 'err.recLocked', message: '録画中は変更できません。止めてから変えてください' });
            back();
          }
        }
        // Wi-Fi でつながっているあいだは、ライブ映像を 4K30 にできない。録画中は 1080p60 にもできない (SPEC 3.4)
        const on = hub.phones.filter(p => p.connected);
        if (on.length && on.every(p => p.route === 'wifi') && 'webcam' in patch && patch.webcam !== config.webcam) {
          const no = patch.webcam === '4k30' ? ['err.wifi4k', 'Wi-Fi では 4K30 にできません']
            : patch.webcam === '1080p60' && hub.anyRecording() ? ['err.wifiRec60', 'Wi-Fi で録画中は 1080p60 にできません'] : null;
          if (no) {
            delete patch.webcam;
            sendTo(ws, { type: 'error', key: no[0], message: no[1] });
            back();
          }
        }
        const changed = applyConfigPatch(patch, to);
        if (Object.keys(changed).length) {
          tellConfig(changed, 'viewer', to);
          hub.shareConfig(changed, to);
        }
        break;
      }
      case 'native-connect': { // 「つなぐ」・IP 入力欄。USB は {usb: <一覧の id>}
        if (msg.usb !== undefined) { const no = hub.connectUsb(String(msg.usb)); if (no) sendTo(ws, no); break; }
        const t = parseNativeTarget(msg.target);
        if (msg.target && !t) return sendTo(ws, { type: 'error', key: 'err.badIp', message: 'IPアドレスの形が違います (例 192.168.1.23)' });
        const no = hub.connectTo(t);
        if (no) sendTo(ws, no);
        break;
      }
      case 'native-disconnect': { // 「接続を切る」。開き直すか、もう一度「つなぐ」まで自動でつながない
        const p = hub.byId(msg.phone);
        if (!p) break;
        if (p.busy()) return sendTo(ws, { type: 'error', key: 'err.phoneBusy', message: '録画中か、送っている途中です' });
        hub.turnOff(p);
        break;
      }
      case 'view': // 大きく出している iPhone (「並べる」なら null)。それ以外は小さい映像でよい
        if (me.role !== 'viewer') return;
        me.big = typeof msg.big === 'string' ? msg.big : null;
        if (hub.byId(msg.phone)) hub.selected = msg.phone;   // 操作する iPhone (コマンド mado が使う)
        for (const p of hub.phones) p.sendPreviewEnabled();
        break;
      case 'set-name': case 'identify': { // 名前を変える・iPhone に名前を表示
        const p = hub.byId(msg.phone);
        if (!p) break;
        if (msg.type === 'identify') p.send({ type: 'identify' });
        else if (typeof msg.name === 'string') p.send({ type: 'set-name', name: msg.name.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 40) });
        break;
      }
      case 'webcam': // 「通話・配信に映す」
        if (hub.byId(msg.phone)) hub.setWebcam(msg.phone);
        break;
      case 'pair-code': hub.enterCode(msg.code); break;       // iPhone に出た 6 桁
      case 'pair-cancel': hub.cancelPairing(); broadcastState(); break;
      case 'native-forget': { // 設定の「保存した iPhone」の「削除」(同じ PC からだけ)
        if (!isLoopback(req) || typeof msg.id !== 'string') return;
        if (hub.anyRecording()) return sendTo(ws, { type: 'error', key: 'err.recLocked', message: '録画中は変更できません。止めてから変えてください' });
        hub.forget(msg.id);
        break;
      }
      case 'record': { // ビューアー → iPhone アプリ
        if (msg.action !== 'start' && msg.action !== 'stop') return;
        const one = msg.phone !== undefined ? hub.byId(msg.phone) : undefined;   // 「録画に加える」
        const err = one === null ? 'none' : hub.record(msg.action, one);
        if (err === 'none') sendTo(ws, { type: 'error', key: 'err.notConnected', message: 'iPhone がつながっていません' });
        break;
      }
      case 'zoom': { // SPEC 4
        if (me.role !== 'viewer' && me.role !== 'cli') return;
        const p = hub.pick(msg);
        if (!p) return;
        if (msg.dir !== undefined) {
          if (![-1, 0, 1].includes(msg.dir)) return;
          me.zooming = msg.dir !== 0 ? p : null;
          p.zoom({ type: 'zoom', dir: msg.dir });
        } else if (validZoom(msg.to)) p.zoom({ type: 'zoom', to: msg.to, ...(msg.live === true ? { live: true } : {}) });
        break;
      }
      case 'keyframe': { // ビューアーがデコードに失敗した / 取りこぼした
        const p = me.multi ? hub.pick(msg) : viewOf(me);
        if (!p) return;
        me.live.delete(p);
        p.requestKeyframe();
        break;
      }
      case 'dim': { // iPhone の画面を暗くする
        const p = hub.pick(msg);
        if (p) p.send({ type: 'dim', on: msg.on !== false });
        break;
      }
      case 'stats': { // ビューアーの遅れの内訳 (調査用。MADO_LOG_LATENCY=1 のときだけ書く)
        if (process.env.MADO_LOG_LATENCY === '1' && msg.latency && typeof msg.latency === 'object') {
          const v = viewOf(me), q = v.status && v.status.preview;
          console.log(`[遅れ${me.role === 'vcam' ? ' Mac のカメラ' : ''}] ${JSON.stringify(msg.latency).slice(0, 300)} 経路=${v.route} ライブ=${q ? `${q.quality} ${q.fps}fps ${q.kbps}kbps rtt${q.rttMs}ms` : '-'}`);
        }
        break;
      }
      case 'ping': { // 遅延の目安のための時計合わせ
        sendTo(ws, { type: 'pong', t: msg.t, st: Date.now() });
        break;
      }
    }
  });

  ws.on('close', () => {
    const c = clients.get(id);
    if (c && c.role === 'vcam') console.log('Mac のカメラ: 止めました');
    if (c && c.zooming) c.zooming.zoom({ type: 'zoom', dir: 0 });   // 長押しのまま閉じた
    if (clients.delete(id)) notifyViewerList();
  });
});

// ---------------------------------------------------------------- 録画ファイル (iPhone アプリの part ごとに 1 本)
const recordings = new Map(); // recId -> rec

function safePart(s, max = 40) { return String(s || '').replace(/[^0-9A-Za-z_\-]+/g, '').slice(0, max); }
function stamp(d = new Date()) {
  const z = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}
function uniqueName(base, ext, dir = '') {
  let name = `${base}.${ext}`; let i = 2;
  while (fs.existsSync(path.join(REC_DIR, dir, name))) name = `${base}_${i++}.${ext}`;
  return dir ? `${dir}/${name}` : name;
}
/** iPhone の名前をファイル名に使える形にする (Windows でも)。40 文字まで */
function fileSafe(name) {
  const trim = v => v.replace(/^[\s.]+|[\s.]+$/g, '');
  const n = trim([...trim(String(name || '').normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_'))].slice(0, 40).join('')) || 'iPhone';
  return /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i.test(n) ? `_${n}` : n;
}

// ---------------------------------------------------------------- テイク (録画ボタン 1 回分。SPEC 14.2・14.3)
const TAKES_FILE = path.join(DATA_DIR, 'takes.json');
const TAKES_KEEP = 50;
const START_ONCE_MS = 1000;       // ほぼ同時に押された開始は 1 回と数える
const START_CHECK_MS = 5000;      // 始められなかった iPhone を知らせるまで
const takes = {
  map: null,   // id -> {id, startedAt, stamp, count, folder, names: {<iPhone の ID>: 名前}, recs: {<iPhone の ID>/<recId>: 1}}
  load() {
    if (this.map) return this.map;
    this.map = new Map();
    try { for (const t of JSON.parse(fs.readFileSync(TAKES_FILE, 'utf8'))) if (t && t.id && t.names && t.recs) this.map.set(t.id, t); } catch { /* まだ無い */ }
    return this.map;
  },
  save() {
    const list = [...this.load().values()].slice(-TAKES_KEEP);
    this.map = new Map(list.map(t => [t.id, t]));
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(TAKES_FILE + '.tmp', JSON.stringify(list));
      fs.renameSync(TAKES_FILE + '.tmp', TAKES_FILE);
    } catch (e) { console.warn('録画のまとまりを保存できません', e.message); }
  },
  create(members, count, stampText) {
    const now = Date.now();
    const t = { id: crypto.randomUUID(), startedAt: now, stamp: stampText || stamp(new Date(now)), count, folder: null, names: {}, recs: {} };
    this.load().set(t.id, t);
    for (const p of members) this.nameOf(t, p);
    this.save();
    return t;
  },
  /** このテイクでの iPhone の名前。同じ名前は _2。録画中に変えてもそのまま */
  nameOf(t, p) {
    if (!t.names[p.id]) {
      const base = fileSafe(p.name()), used = new Set(Object.values(t.names).map(n => n.toLowerCase()));
      let n = base, i = 2;
      while (used.has(n.toLowerCase())) n = `${base}_${i++}`;
      t.names[p.id] = n;
    }
    return t.names[p.id];
  },
  /** この録画のテイク。iPhone が返してきた ID か、前に覚えたもの。無ければ、始めたばかりのテイクのメンバーなら同じと見る */
  find(p, recId, info) {
    const all = this.load(), key = `${p.id}/${recId}`;
    const known = [...all.values()].find(t => t.recs[key]);
    if (known) return known;
    const id = info && info.take && info.take.id, cur = hub.take;
    const t = (id && all.get(id)) || (cur && cur.names[p.id] && Date.now() - cur.startedAt < 15e3 && !Object.keys(cur.recs).some(k => k.startsWith(p.id + '/')) ? cur : null);
    if (t) { t.recs[key] = 1; this.nameOf(t, p); this.save(); }
    return t;
  },
  /** 保存するフォルダと名前。1 台で始めた録画の 1 台目は null (今までと同じ) */
  place(t, p) {
    if (t.count < 2) return Object.keys(t.names)[0] === p.id ? null : { dir: '', stamp: t.stamp, name: this.nameOf(t, p) };
    if (!t.folder) {
      let f = t.stamp, i = 2;
      while (fs.existsSync(path.join(REC_DIR, f))) f = `${t.stamp}_${i++}`;
      t.folder = f; this.save();
    }
    fs.mkdirSync(path.join(REC_DIR, t.folder), { recursive: true });
    return { dir: t.folder, stamp: '', name: this.nameOf(t, p) };
  },
};

// resume = {filePath, size} のときは、そのファイルを size に切り詰めて後ろに足す (サーバー再起動をまたいだ続き。下の resume)
function createRecording(recId, meta = {}, resume = null) {
  if (resume) {
    const fileName = path.relative(REC_DIR, resume.filePath).split(path.sep).join('/');
    cancelRemuxLater(resume.filePath);
    const rec = {
      recId, fileName, filePath: resume.filePath, meta, nextSeq: 0, bytes: resume.size, closed: false, orphanTimer: null,
      stream: fs.createWriteStream(resume.filePath, { flags: 'r+', start: resume.size }),
    };
    rec.stream.on('error', e => console.error('書き込みエラー', fileName, e.message));
    recordings.set(recId, rec);
    console.log(`● 録画の続きを前のファイルに足します ${fileName}  (${(resume.size / 1048576).toFixed(1)} MB のあとから)`);
    return rec;
  }
  const ext = ['mp4', 'mov'].includes(meta.ext) ? meta.ext : 'mp4';
  // 同じ録画の 2 つめ以降の part は、1 本目と同じ時刻で始めて末尾に -2, -3 … (前の録画の続きと分かるように。SPEC 5)
  const at = meta.place;
  const parts = at ? [at.stamp, at.name] : [meta.baseStamp || stamp(meta.startedAt ? new Date(meta.startedAt) : new Date())];
  if (meta.width && meta.height) parts.push(`${meta.width | 0}x${meta.height | 0}`);
  if (meta.fps) parts.push(`${Math.round(meta.fps)}fps`);
  if (meta.segment && meta.segment > 1) parts[parts.length - 1] += `-${meta.segment | 0}`;
  if (meta.label) parts.push(safePart(meta.label, 24));
  const fileName = uniqueName(parts.filter(Boolean).join('_'), ext, at ? at.dir : '');
  const filePath = path.join(REC_DIR, fileName);
  const rec = {
    recId, fileName, filePath, meta, nextSeq: 0, bytes: 0, closed: false, orphanTimer: null,
    stream: fs.createWriteStream(filePath, { flags: 'w' }),
  };
  rec.stream.on('error', e => console.error('書き込みエラー', fileName, e.message));
  recordings.set(recId, rec);
  console.log(`● 録画開始 ${fileName}  (${meta.mimeType || '?'})`);
  return rec;
}

// keepFmp4: 仕上げず fMP4 のまま閉じる (iPhone から残りが来たら後ろに足せるように)。しばらく続きが来なければ整える (remuxLater)
function finalizeRecording(rec, reason, { keepFmp4 = false } = {}) {
  if (rec.closed) return;
  rec.closed = true;
  clearTimeout(rec.orphanTimer);
  rec.stream.end(async () => {
    const mb = (rec.bytes / 1048576).toFixed(1);
    console.log(`■ 録画終了 ${rec.fileName}  ${mb} MB  (${reason})`);
    let remuxed = false;
    if (REMUX && rec.bytes > 0 && !shuttingDown && !keepFmp4) remuxed = await remux(rec).then(() => true, e => { console.warn('仕上げに失敗 (fMP4 のまま残します):', e.message); return false; });
    // 仕上げたファイルは fMP4 ではなくなるので、もう続きを足せない。
    // iPhone が録画を終えた (rec-end) ときも続きは来ない。送り直されたら重複として ack だけ返すために「終わった」とだけ覚える
    if (rec.resumeKey && rec.ended) resume.markEnded(rec.resumeKey);
    else if (rec.resumeKey && remuxed) resume.forget(rec.resumeKey);
    rec.done = true;
    for (const p of hub.phones) p.sendRecFiles();
    if (rec.onFinalized) { try { rec.onFinalized(); } catch (e) { console.warn(e.message); } }
    if (keepFmp4 && REMUX && rec.bytes > 0 && !shuttingDown) remuxLater(rec);
    broadcastViewers({ type: 'recordings-changed' });
    broadcastState();
    setTimeout(() => recordings.delete(rec.recId), 60e3);
  });
}

// PC で止めたあと、続きが来ないまま時間がたったら整える (faststart と撮影情報)。そのあとに続きが来たら cont の別ファイルになる
const DEFERRED_REMUX_MS = parseInt(process.env.MADO_DEFERRED_REMUX_MS || String(10 * 60e3), 10);
const deferredRemux = new Map(); // filePath -> timer
function remuxLater(rec) {
  clearTimeout(deferredRemux.get(rec.filePath));
  deferredRemux.set(rec.filePath, setTimeout(async () => {
    deferredRemux.delete(rec.filePath);
    if ([...recordings.values()].some(r => r.filePath === rec.filePath && !r.done)) return;   // 続きを足している
    const ok = await remux(rec).then(() => true, e => { console.warn('仕上げに失敗 (fMP4 のまま残します):', e.message); return false; });
    if (ok) {
      console.log(`  ${rec.fileName}: 続きが来ないので普通の mp4 に仕上げました`);
      if (rec.resumeKey) resume.forget(rec.resumeKey);
      broadcastViewers({ type: 'recordings-changed' });
    }
  }, DEFERRED_REMUX_MS));
}
function cancelRemuxLater(filePath) {
  clearTimeout(deferredRemux.get(filePath));
  deferredRemux.delete(filePath);
}

// iPhone から届くのは断片化 MP4 (fMP4) なので、moov が先頭の普通の mp4 に仕上げる (無劣化。撮影情報も入れる。fmp4.finalize)。
// 一時ファイルに書いてから置き換える。失敗したら fMP4 のまま残す
async function remux(rec) {
  const ext = path.extname(rec.filePath);
  const tmp = rec.filePath.slice(0, -ext.length) + `.remux-tmp${ext}`;
  try {
    const r = await fmp4.finalize(rec.filePath, tmp, rec.metadata);   // tools/fix-recording.js と同じ処理
    await fsp.rename(tmp, rec.filePath);
    if (r.droppedBytes) console.log(`  ${rec.fileName}: 書きかけの末尾 ${r.droppedBytes} B は入れませんでした`);
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    throw e;
  }
}

// ---------------------------------------------------------------- ネイティブカメラ (iPhone アプリ Mado)
// iPhone が ws://<iPhone>:8765/ で待ち受け、サーバーがそこへ 2 本接続する (SPEC 4)。
//   main    : 最初に {type:'channel', name:'main'}。録画断片・ack・設定・状態
//   preview : 最初に {type:'channel', name:'preview'}。プレビュー映像 (0x03) だけ。録画の大きな断片に待たされないよう TCP を分ける
// バイナリ: [1 byte kind][uint32 BE N][N bytes header JSON][payload]
//   0x01 録画の初期化セグメント {recId, part, mime, width, height, fps, info?}
//   0x02 録画のセグメント       {recId, part, seq, log?}
//   0x03 プレビュー映像 (H.264 Annex B) {pts, key, codec, width, height, lat, net}
// 録画は書き込み完了後に ack {recId, part, init:true | seq | end:true} を返す。プレビューは受け取ったら preview-ack {pts}。
const NATIVE_FILE = path.join(DATA_DIR, 'native.json');
const NATIVE_ORPHAN_TIMEOUT = 6 * 3600e3; // 切断中も iPhone は録画を続けるので長めに待つ
const NATIVE_RETRY_MS = 2000;
const USB_PORT = 8765;
const USB_RETRY_MS = 3000;                // usbmuxd につながらないときの再試行
const VIEWER_MAX_BUFFER = 1e6;            // ビューアーへの送信が詰まったら、そのビューアーには次のキーフレームまで送らない
const PREVIEW_STALL_MS = 2000;            // プレビューの接続があるのにこれ以上フレームが来なければキーフレームを頼む (保険)

function parseNativeTarget(s) {
  const m = /^\s*(?:wss?:\/\/)?([0-9A-Za-z.\-]+|\[[0-9a-fA-F:]+\])(?::(\d{1,5}))?\/?\s*$/.exec(String(s || ''));
  if (!m) return null;
  const port = m[2] ? parseInt(m[2], 10) : 8765;
  if (!(port > 0 && port < 65536)) return null;
  return `${m[1]}:${port}`;
}

// usbmuxd が無いとき (つながらないとき) の案内 (OS ごと)。ビューアーは usb.helpKey で訳す
// Windows は画面が「Apple Devices が入っていません」とストアのボタンを出す (SPEC 6.1)
const USB_PLATFORM = process.env.MADO_TEST_PLATFORM || process.platform;   // テストで Windows の案内を確かめるため
function usbHelpKey() { return USB_PLATFORM === 'darwin' ? 'usb.helpMac' : USB_PLATFORM === 'win32' ? 'usb.noAppleDevices' : 'usb.helpLinux'; }
function usbHelp() {
  switch (USB_PLATFORM) {
    case 'darwin': return 'Mac の USB の仕組み (usbmuxd) に接続できません。Mac を再起動してください';
    case 'win32': return 'Apple Devices が入っていません (Microsoft Store から入れられます)';
    default: return 'sudo apt install usbmuxd (Debian / Ubuntu)、sudo dnf install usbmuxd (Fedora) などで入れてください';
  }
}

// iPhone への WebSocket。USB は usbmuxd 経由で iPhone の 8765 に直接つなぐ (target = "usb:<DeviceID>")
const WIFI_ERROR_AFTER_MS = 10000;
function wifiErrorReason(e) {
  const code = e.code || '';
  if (code === 'ECONNREFUSED') return '接続が拒否されました';
  if (code === 'ETIMEDOUT' || code === 'EHOSTDOWN' || /timed out/i.test(e.message || '')) return '応答がありません';
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'EADDRNOTAVAIL') {
    // macOS でローカルネットワークの許可が無いときもこれになる
    return process.platform === 'darwin' ? 'この PC から届きません (ローカルネットワークの許可を確認)' : 'この PC から届きません';
  }
  if (/Unexpected server response/i.test(e.message || '')) return 'Mado 以外が応答しました';
  return code || e.message || '不明なエラー';
}

// ビューアーで訳すためのキー ({key, vars})。wifiErrorReason と同じ分け方
function wifiErrorKey(e) {
  if (SECURE_ERRORS[e.mado]) return { key: SECURE_ERRORS[e.mado][0], full: true };
  const code = e.code || '';
  if (code === 'ECONNREFUSED') return { key: 'wifi.refused' };
  if (code === 'ETIMEDOUT' || code === 'EHOSTDOWN' || /timed out/i.test(e.message || '')) return { key: 'wifi.timeout' };
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'EADDRNOTAVAIL') return { key: process.platform === 'darwin' ? 'wifi.unreachableMac' : 'wifi.unreachable' };
  if (/Unexpected server response/i.test(e.message || '')) return { key: 'wifi.notMado' };
  return { key: 'wifi.other', vars: { e: code || e.message || '?' } };
}

function nativeWs(target, maxPayload) {
  const opts = { perMessageDeflate: false, maxPayload, handshakeTimeout: 5000 };
  const m = /^usb:(\d+)$/.exec(target);
  if (!m) return new WebSocket(`ws://${target}/`, opts);
  const id = +m[1];
  return new WebSocket(`ws://127.0.0.1:${USB_PORT}/`, {
    ...opts,
    createConnection: (_o, cb) => {
      usbmux.connect(id, USB_PORT).then(sock => { cb(null, sock); sock.resume(); }, e => cb(e));
    },
  });
}

function usbmuxLabel() {
  const a = usbmux.muxAddress();
  return a.path || `${a.host}:${a.port}`;
}

function parseNativeFrame(buf) {
  if (buf.length < 5) return null;
  const kind = buf[0];
  const n = buf.readUInt32BE(1);
  if (5 + n > buf.length) return null;
  let header;
  try { header = JSON.parse(buf.subarray(5, 5 + n).toString('utf8')); } catch { return null; }
  return { kind, header, payload: buf.subarray(5 + n) };
}

// mp4 に入れる撮影情報 (SPEC 3.2)。iPhone の init ヘッダーの info から。位置情報は入れない
const nativeMetadata = fmp4.nativeMetadata;   // mp4 のメタデータ (SPEC 3.2。fmp4.js)

// 録画ごとの撮影記録 (mp4 と同じ名前の .json。SPEC 3.2)
function logEvents(rec, events) {
  if (!rec.log || !Array.isArray(events)) return;
  for (const e of events.slice(0, 2000)) {
    if (e && typeof e === 'object' && !Array.isArray(e) && typeof e.type === 'string') rec.log.events.push(e);
  }
  scheduleLogWrite(rec);
}
function scheduleLogWrite(rec) {
  if (rec.logTimer) return;
  rec.logTimer = setTimeout(() => { rec.logTimer = null; writeLog(rec); }, 3000);
}
function writeLog(rec, final = false) {
  if (!rec.log) return;
  clearTimeout(rec.logTimer); rec.logTimer = null;
  rec.log.file = path.basename(rec.fileName);
  rec.log.updatedAt = new Date().toISOString();
  if (final) { rec.log.complete = true; rec.log.closedAt = rec.log.updatedAt; }
  try { fs.writeFileSync(rec.jsonPath, JSON.stringify(rec.log, null, 1)); } catch (e) { console.warn('記録の保存に失敗', e.message); }
}

// ---------------------------------------------------------------- 続きを前のファイルにつなぐ (SPEC 5「録画の保存」)
// サーバーを終了・再起動しても、iPhone は同じ録画 (recId・part) の init と ack の無い断片から送り直す。
// それを前のファイル (fMP4 のまま。終了時は仕上げない) の後ろに足して 1 本にするための覚え書き。
//   data/resume.json: { "<recId>:<part>": {file, initHash, nextSeq, size, tfdtBase, at} }
//   tfdtBase は断片の tfdt から引いている秒数 (下の onSegment)。続きにも同じ値を引けば時刻がつながる
//   ack を返す前に「どの seq まで・何バイトまで書いたか」を書く。つなぐときはファイルをその長さに切り詰めてから足す
//   (ack していない途中までの書きかけは捨てる。iPhone が送り直す)。
// つながない (今まで通り 'cont' の別ファイル) とき: init が違う (画質・向きなど)、ファイルが無い・短い・先頭が init でない (仕上げ済み)、保存先が変わった
const RESUME_FILE = path.join(DATA_DIR, 'resume.json');
const RESUME_KEEP_MS = 7 * 24 * 3600e3;
const resume = {
  map: null,
  load() {
    if (this.map) return this.map;
    let j = {};
    try { j = JSON.parse(fs.readFileSync(RESUME_FILE, 'utf8')); } catch { /* 無い・壊れている */ }
    this.map = {};
    const now = Date.now();
    for (const [k, e] of Object.entries(j && typeof j === 'object' ? j : {})) {
      if (!e || !(now - (e.at || 0) < RESUME_KEEP_MS)) continue;
      if (e.ended === true || (typeof e.file === 'string' && typeof e.initHash === 'string' && Number.isFinite(e.size))) this.map[k] = e;
    }
    return this.map;
  },
  save() {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = RESUME_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.load()));
      fs.renameSync(tmp, RESUME_FILE);
    } catch (e) { console.warn('続きの覚え書きを保存できません', e.message); }
  },
  // 書き込みが終わった分を覚える (ack の前に呼ぶ)
  note(rec) {
    if (!rec.resumeKey) return;
    this.load()[rec.resumeKey] = { file: rec.filePath, initHash: rec.initHash, nextSeq: rec.writtenSeq, size: rec.written, tfdtBase: rec.tfdtBase, at: Date.now() };
    this.save();
  },
  forget(key) {
    if (!(key in this.load())) return;
    delete this.map[key];
    this.save();
  },
  // iPhone が終えた (rec-end まで全部届いて確定した) part。ack が届かずに送り直されても、重複として ack だけ返す
  markEnded(key) {
    this.load()[key] = { ended: true, at: Date.now() };
    this.save();
  },
  isEnded(key) { const e = this.load()[key]; return !!(e && e.ended); },
  // つなげるなら {filePath, size, nextSeq}、つなげないなら {reason}。覚え書きが無ければ null
  check(key, initPayload, initHash) {
    const e = this.load()[key];
    if (!e || e.ended) return null;
    if (e.initHash !== initHash) return { reason: '初期化部分 (ftyp/moov) が前と違う (画質・向きなど)' };
    if (recPath(path.relative(REC_DIR, e.file).split(path.sep).join('/')) !== path.resolve(e.file)) return { reason: '保存先が変わった' };
    let st; try { st = fs.statSync(e.file); } catch { return { reason: '前のファイルが無い' }; }
    if (st.size < e.size) return { reason: `前のファイルが短い (${st.size} < ${e.size})` };
    if ([...recordings.values()].some(r => r.filePath === e.file && !r.done)) return { reason: '前のファイルをまだ書いている・整えている' };
    // 先頭が同じ init か (仕上げ済みなら moov の形が変わっている)
    try {
      const fd = fs.openSync(e.file, 'r');
      const head = Buffer.alloc(initPayload.length);
      fs.readSync(fd, head, 0, head.length, 0);
      fs.closeSync(fd);
      if (!head.equals(initPayload)) return { reason: '前のファイルが fMP4 のままでない (仕上げ済みなど)' };
    } catch (err) { return { reason: `前のファイルを読めない (${err.message})` }; }
    return { filePath: e.file, size: e.size, nextSeq: Number.isInteger(e.nextSeq) ? e.nextSeq : null, tfdtBase: Number.isFinite(e.tfdtBase) ? e.tfdtBase : null };
  },
};

// part の撮り始め (iPhone の時刻 ms)。info.startedAt (ミリ秒) が無い古い iPhone アプリは createdAt (秒まで)
function partStart(info) {
  if (!info) return null;
  if (Number.isFinite(info.startedAt) && info.startedAt > 0) return info.startedAt;
  const t = Date.parse(info.createdAt || '');
  return Number.isFinite(t) ? t : null;
}
// part の撮り終わり (iPhone の時刻 ms): 撮り始め + 長さ (rec-end の duration)。無ければ記録の最後の時刻
function partEnd(rec) {
  const l = rec.log;
  if (!l) return null;
  const s = partStart(l.info);
  if (s && l.duration > 0) return s + l.duration * 1000;
  let last = null;
  for (const e of l.events || []) if (Number.isFinite(e.at) && e.by !== 'pc' && (last === null || e.at > last)) last = e.at;
  return last;
}

function readLog(jsonPath) {
  try { const j = JSON.parse(fs.readFileSync(jsonPath, 'utf8')); return j && Array.isArray(j.events) ? j : null; } catch { return null; }
}

// Wi-Fi の iPhone に断られた理由 (secure.js の e.mado)。10 秒待たずに出す
const SECURE_ERRORS = {
  old: ['wifi.updateIphone', 'iPhone の Mado を更新してください'],
  version: ['wifi.updateBoth', 'iPhone と PC の Mado を更新してください'],
  busy: ['wifi.busy', 'ほかの PC が使用中です'],
  wait: ['wifi.wait', '数字が 5 回違いました。1 分後につないでください'],
};
const PAIR_MS = 130e3;                    // iPhone は 2 分で数字を捨てる。PC 側の保険
const USB_BUSY_MS = 10e3;                 // 有線でほかの PC が使用中のとき、次に試すまで

// この PC の名前 (iPhone の「保存したPC」に出る)。Mac はコンピュータ名
let PC_NAME = os.hostname().replace(/\.local$/, '').slice(0, 60);
if (process.platform === 'darwin') {
  require('child_process').execFile('/usr/sbin/scutil', ['--get', 'ComputerName'], (e, out) => { if (!e && out.trim()) PC_NAME = out.trim().slice(0, 60); });
}

// iPhone 1 台ごと: main / preview の接続、暗号の状態、hello と status、経路と切り替え、録画の受け取り
class Phone {
  constructor(init = {}) {
    this.id = null;           // iPhone の ID (hello.id。前の版などで無ければ、鍵の項目か端末から)。まだ分からなければ null
    this.udid = null;         // USB の端末 (分かっていれば)
    this.lostAt = 0;          // 切れた時刻
    this.target = null;       // "host:port" / "usb:<DeviceID>"
    this.ws = null;
    this.pws = null;          // プレビュー用の接続
    this.connected = false;
    this.hello = null;
    this.status = null;
    this.pvRetry = null;
    this.pingTimer = null;
    this.parts = new Map();   // `${recId}:${part}` -> rec (createRecording の戻り値 + nextSeq 管理)
    this.lastKeyReq = 0;
    this.lastRecId = null;
    this.route = null;        // 今使っている経路: 'usb' | 'wifi'
    this.wifiTarget = null;   // Wi-Fi の接続先 "host:port" (未設定なら Wi-Fi は待ち受けない)
    this.cand = { usb: null, wifi: null };   // 接続を試している最中の WebSocket
    this.wifiErr = null;      // Wi-Fi の最後の接続エラー (Error)
    this.wifiSince = 0;       // Wi-Fi を試し始めた時刻 (接続先を変えた・切れた)。10 秒つながらなければ理由を出す
    this.wifiErrShown = '';
    this.hold = false;        // 版が合わない。もう一度「つなぐ」を押すまで自動で試さない
    this.wifiEntry = null;    // Wi-Fi で今使っている known の項目
    this.usbBusyUntil = 0;
    this.pendingStop = new Set(); // つながっていないあいだに PC で止めた録画の recId (つながり直したら iPhone でも止める)
    this.joined = 0;          // 初めてつながった順番 (0 = まだ)
    this.helloed = false;     // 今の接続で hello が来たか
    this.extra = false;       // 4 台つながっているところへ来た、だれか分からない有線の端末 (hello で決める)
    this.refusedAt = -1;      // 断ったときの hub.epoch (台数が変わるか挿し直すまで試さない)
    this.owed = false;        // 切れたときに録画中か、未送信が残っていた
    Object.assign(this, init);
  }

  /** 名前の優先順 (SPEC 3.5): アプリで付けた名前 (hello.device) > USB なら lockdown の端末名 > 'iPhone' */
  name() {
    const d = this.route === 'usb' ? this.usbDev() : null;
    return (this.hello && this.hello.device) || (d && d.name) || 'iPhone';
  }
  info() {
    const h = this.hello || {};
    const u = hub.usb;
    const dev = hub.usbDevice();
    return {
      target: this.connected && this.route !== 'usb' ? this.target : this.wifiTarget, connected: this.connected, device: this.name(), model: h.model, version: h.version, build: h.build, cameras: h.cameras || [], features: Array.isArray(h.features) ? h.features : [],
      transport: this.route || 'wifi', error: this.wifiErrorText() || undefined, errorKey: this.wifiErrorText() ? wifiErrorKey(this.wifiErr) : undefined,
      usb: { ready: u.ready, missing: u.missing, disabled: u.disabled || undefined, help: u.missing ? usbHelp() : undefined, helpKey: u.missing ? usbHelpKey() : undefined, error: u.lastErr || undefined, device: dev ? (dev.name || 'iPhone') : undefined },
      // mDNS で見つかった iPhone。known = 一度つないだことがある (自動でつなぐ)。初めての iPhone は「つなぐ」を押すまでつながない
      found: hub.found.map(d => ({ id: d.id, name: d.name, ip: d.ip, port: d.port, target: `${d.ip}:${d.port}`, known: hub.usable(d.id), current: hub.phones.some(p => p.connected && p.id === d.id) })),
      // 「つなぐ」を押せば加えられる iPhone (つながっているものは入れない)
      addable: hub.addable(),
      // 今つなごうとしている Wi-Fi の接続先 (「つないでいます…」)
      trying: this.connected ? null : hub.pairing ? hub.pairing.target : hub.entryFor(this.wifiTarget) && !this.hold ? this.wifiTarget : null,
      // 鍵と数字は入れない
      saved: [...hub.known.values()].filter(k => k.key).sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0))
        .map(k => ({ id: k.id, name: k.name, lastUsed: k.lastUsed || null, current: hub.phones.some(p => p.connected && p.id === k.id) })),
      pairing: hub.pairing ? { stage: hub.pairing.p.stage, name: hub.pairing.name, error: hub.pairing.error || undefined } : null,
      // 加えようとして失敗した理由 (もうつながっている iPhone があるとき)
      addError: hub.asked && hub.asked !== this && hub.asked.wifiErrorText() ? { ...wifiErrorKey(hub.asked.wifiErr), text: hub.asked.wifiErrorText() } : undefined,
    };
  }
  /** 複数の iPhone を知っている画面へ。1 台ごと */
  brief() {
    const h = this.hello || {};
    return {
      id: this.id, connected: this.connected, device: this.name(), model: h.model, version: h.version, build: h.build, cameras: h.cameras || [], features: Array.isArray(h.features) ? h.features : [],
      transport: this.route || this.lastRoute || 'wifi', webcam: this.id === hub.webcamId, busy: this.busy(), recording: this.isRecording(), writing: this.writing(), config: configOf(this), limited: this.limited(),
    };
  }
  /** この iPhone の USB の端末 (挿さっていれば) */
  usbDev() {
    if (this.route === 'usb') { const d = hub.usb.devices.get(+String(this.target).slice(4)); if (d) return d; }
    if (!this.udid) return null;
    for (const d of hub.usb.devices.values()) if (d.udid === this.udid) return d;
    return null;
  }
  /** PC で書きかけの録画があるか */
  writing() { return [...this.parts.values()].some(r => !r.closed); }
  /** 録画中か、未送信が残っているか */
  busy() {
    return this.isRecording() || this.writing() || !!(this.status && this.status.pendingBytes > 0)
      || (!this.connected && this.owed && Date.now() - this.lostAt < NATIVE_ORPHAN_TIMEOUT);
  }

  isRecording() { return !!(this.connected && this.status && this.status.recording); }

  // hello が来た: 保存した iPhone の名前と最後に使った日を直す。有線なら端末の UDID も (次に挿したとき、どの鍵か分かるように)
  touch(name) {
    const id = this.id;
    const k = hub.known.get(id);
    if (!k) return;
    if (name) k.name = name;
    if (k.key) {
      k.lastUsed = Date.now();
      if (this.route === 'usb') k.udid = this.usbUdid(); else k.lastIp = String(this.target).replace(/:\d+$/, '');
    }
    hub.save();
  }
  usbUdid() { const d = hub.usb.devices.get(+String(this.target).slice(4)); return (d && d.udid) || ''; }

  // Wi-Fi の接続先を変える
  setTarget(target, save) {
    this.wifiTarget = target;
    this.wifiErr = null; this.wifiSince = Date.now(); this.hold = false;
    if (save) hub.save();
    this.dropCandidate('wifi');
    if (this.route === 'wifi' && this.connected && this.target !== target) this.disconnect();
    this.tick();
  }

  dropCandidate(route) {
    const w = this.cand[route];
    this.cand[route] = null;
    if (w) { w.removeAllListeners(); w.on('error', () => {}); try { w.terminate(); } catch { /* noop */ } }
  }

  /** 2 秒ごと: つながっていなければ両方の経路を試す。Wi-Fi でつながっていて USB が使えるなら USB に切り替える。
   *  録画中でも切り替える (断片は順序番号付きで、iPhone は ack を受けるまで持っていて、新しい main で送り直すので欠けない。SPEC 5) */
  tick() {
    // Wi-Fi で 10 秒つながらなければ、理由をビューアーに出す (変わったときだけ送る)
    const err = this.wifiErrorText();
    if (err !== this.wifiErrShown) {
      this.wifiErrShown = err;
      if (err) console.warn(`Wi-Fi (${this.wifiTarget}): ${err} [${this.wifiErr && (this.wifiErr.code || this.wifiErr.message)}]`);
      broadcastState();
    }
    const usbOk = !!this.usbDev() && !hub.usb.disabled && !this.cand.usb && Date.now() > this.usbBusyUntil;
    if (!this.connected) {
      if (usbOk && this.refusedAt !== hub.epoch) this.attempt('usb');
      if (this.wifiTarget && !this.cand.wifi && !(hub.pairing && hub.pairing.target === this.wifiTarget) && !this.hold) this.attempt('wifi');
    } else if (this.route === 'wifi' && usbOk && this.status) {
      this.attempt('usb');   // iPhone の状態をまだ受け取っていない接続直後は待つ (受け取ってから切り替える)
    }
  }

  attempt(route) {
    if (!hub.phones.includes(this)) return;
    const dev = route === 'usb' && this.usbDev();
    const target = route === 'usb' ? dev && `usb:${dev.id}` : this.wifiTarget;
    const entry = route === 'wifi' ? hub.entryFor(target) : null;
    if (!target || (route === 'wifi' && !entry)) return;   // 鍵が無ければ、使う人が「つなぐ」を押すまで待つ
    let ws;
    try { ws = this.open(target, 'main', entry); } catch { return; }
    this.cand[route] = ws;
    ws.on('error', e => {
      if (route !== 'wifi' || this.cand.wifi !== ws) return;
      this.wifiErr = e;
      if (e.mado === 'pair-required') { hub.rejected.add(entry.id); this.wifiErr = null; console.log(`○ ${entry.name || 'iPhone'}: 鍵が合いません。「つなぐ」からつなぎ直してください`); }
      if (e.mado === 'old' || e.mado === 'version') this.hold = true;
      if (e.mado) broadcastState();
    });
    ws.on('close', () => { if (this.cand[route] === ws) this.cand[route] = null; });
    ws.on('open', () => {
      if (this.cand[route] !== ws) return;
      const go = () => { if (this.cand[route] === ws && ws.readyState === WebSocket.OPEN) this.adopt(route, ws, target, entry); };
      // USB を試している最中に Wi-Fi が先に開いたら、少し待って USB を優先する
      if (route === 'wifi' && !this.connected && this.cand.usb && this.cand.usb.readyState === WebSocket.CONNECTING) setTimeout(go, 400);
      else go();
    });
  }

  // iPhone への接続を開く。有線は平文のまま (ケーブルの中)、Wi-Fi は鍵で暗号化する
  open(target, channel, entry) {
    const ws = nativeWs(target, (channel === 'main' ? 512 : 32) * 1024 * 1024);
    return entry ? new secure.SecureSocket(ws, { mode: 'session', pair: entry.pair, key: entry.key, channel }) : ws;
  }

  // この経路を使う。使っていた経路 (Wi-Fi) があれば切り替え、ほかの試行は止める
  adopt(route, ws, target, entry) {
    this.cand[route] = null;
    const dev = route === 'usb' ? hub.usb.devices.get(+target.slice(4)) : null;
    const saved = entry || (dev && hub.knownByUdid(dev.udid));
    if (!this.id && saved) this.id = saved.id;
    // 5 台目はつながない。だれか分からない有線の端末は、もうつながっている iPhone かもしれないので hello を待つ (onHello)
    this.extra = !this.connected && hub.full(this);
    if (this.extra && this.id) { this.extra = false; this.refuse(ws); return; }
    this.dropCandidate(route === 'usb' ? 'wifi' : 'usb');
    ws.send(JSON.stringify({ type: 'channel', name: 'main', version: APP_VERSION, build: APP_BUILD, pc: { id: hub.pcId, name: PC_NAME }, pair: saved ? saved.pair : null }));
    this.attach(route, ws, target, entry);
  }
  refuse(ws) {
    this.refusedAt = hub.epoch;
    ws.removeAllListeners(); ws.on('error', () => {}); try { ws.terminate(); } catch { /* noop */ }
  }

  /** main の接続をこの iPhone のものにする */
  attach(route, ws, target, entry) {
    const swap = !!this.ws && this.ws !== ws;
    if (swap) {
      const old = this.ws; this.ws = null;
      old.removeAllListeners(); old.on('error', () => {}); try { old.terminate(); } catch { /* noop */ }
      this.closePreview();
      console.log(`◎ ${route === 'usb' ? 'USB' : 'Wi-Fi'} に切り替え ${hub.label(route, target)}`);
    }
    this.ws = ws; this.route = this.lastRoute = route; this.target = target;
    this.wifiErr = null; this.wifiEntry = entry;
    this.helloed = false; this.owed = false; this.groupSent = null;
    ws.isAlive = true;
    for (const e of ['close', 'pong', 'message']) ws.removeAllListeners(e);
    if (!this.connected && !this.extra) hub.epoch++;
    this.connected = true;
    if (!this.joined) this.joined = ++hub.joins;
    if (hub.asked === this) hub.asked = null;
    console.log(`◎ ネイティブカメラに接続 ${hub.label(route, target)} (${route === 'usb' ? 'USB' : 'Wi-Fi'})`);
    for (const rec of this.parts.values()) {
      clearTimeout(rec.orphanTimer);
      if (rec.closed || !rec.log) continue;
      // 撮影の記録 (.json) に経路を残す: 切れて戻った (restored) / つながったまま経路を替えた (switched)
      if (rec.lostAt) { logEvents(rec, [{ type: 'connection', state: 'restored', by: 'pc', transport: route, at: Date.now() }]); rec.lostAt = null; }
      else if (swap) logEvents(rec, [{ type: 'connection', state: 'switched', by: 'pc', transport: route, at: Date.now() }]);
    }
    clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      if (!ws.isAlive) { console.warn('ネイティブカメラの応答がありません。切断します'); try { ws.terminate(); } catch { /* noop */ } return; }
      ws.isAlive = false; try { ws.ping(); } catch { /* noop */ }
    }, 4000);
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', (data, isBinary) => {
      ws.isAlive = true;
      if (isBinary) return this.onBinary(Buffer.isBuffer(data) ? data : Buffer.concat(data));
      let msg; try { msg = JSON.parse(data); } catch { return; }
      this.onJson(msg);
    });
    ws.on('close', () => {
      const lost = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        console.log(`○ ネイティブカメラから切断 ${hub.label(this.route, this.target)}`);
        this.onClosed();
      };
      // 同じ iPhone が別の経路でつながり直したところかもしれない (iPhone は新しい main が来ると前の main を閉じる)。
      // その hello が来れば onHello がまとめるので、少しだけ待つ
      if (hub.phones.some(p => p !== this && p.connected && !p.helloed)) setTimeout(lost, 500); else lost();
    });
    if (!this.extra) this.connectPreview();
    broadcastState();
  }

  // 「つながりません: …」。Wi-Fi の接続先があり、つながらないまま 10 秒たってから出す
  wifiErrorText() {
    const e = this.wifiErr;
    if (this.connected || (hub.pairing && hub.pairing.target === this.wifiTarget) || !e) return '';
    if (SECURE_ERRORS[e.mado]) return SECURE_ERRORS[e.mado][1];
    if (!this.wifiTarget || (!e.now && Date.now() - this.wifiSince < WIFI_ERROR_AFTER_MS)) return '';
    return 'つながりません: ' + wifiErrorReason(e);
  }

  // 今の接続を切る (すぐ tick が繋ぎ直す)
  disconnect() {
    if (this.ws) { const w = this.ws; this.ws = null; w.removeAllListeners(); w.on('error', () => {}); try { w.terminate(); } catch { /* noop */ } }
    this.onClosed();
  }

  // プレビュー用の 2 本目の接続 (main がつながっている間だけ)
  connectPreview() {
    clearTimeout(this.pvRetry); this.pvRetry = null;
    if (!this.connected || !this.target || this.pws) return;
    const ws = this.open(this.target, 'preview', this.wifiEntry);
    this.pws = ws;
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'channel', name: 'preview' }));
      this.lastPreviewAt = Date.now();
      if (streamCount() > 0) { this.lastKeyReq = 0; this.requestKeyframe(); }
    });
    // 保険: 接続は開いていて映像を流したいのに 2 秒以上フレームが来ないときは、2 秒おきにキーフレームを頼む
    // (iPhone がホームから戻ったあとなど。本命の直しは iPhone 側でエンコーダーを作り直すこと。SPEC 3.4)
    clearInterval(this.pvStallTimer);
    this.pvStallTimer = setInterval(() => {
      if (this.pws !== ws || ws.readyState !== WebSocket.OPEN || streamCount() === 0) return;
      const now = Date.now();
      if (now - this.lastPreviewAt < PREVIEW_STALL_MS || now - (this.lastStallKeyAt || 0) < PREVIEW_STALL_MS) return;
      this.lastStallKeyAt = now;
      this.lastKeyReq = 0;
      this.requestKeyframe();
    }, 500);
    ws.on('message', (data, isBinary) => { if (isBinary) this.onPreview(ws, Buffer.isBuffer(data) ? data : Buffer.concat(data)); });
    ws.on('error', () => {});
    ws.on('close', () => {
      if (this.pws !== ws) return;
      this.pws = null;
      if (this.connected) this.pvRetry = setTimeout(() => this.connectPreview(), 1000);
    });
  }

  closePreview() {
    clearTimeout(this.pvRetry); this.pvRetry = null;
    clearInterval(this.pvStallTimer); this.pvStallTimer = null;
    if (this.pws) { const p = this.pws; this.pws = null; p.removeAllListeners(); p.on('error', () => {}); try { p.terminate(); } catch { /* noop */ } }
  }

  onClosed() {
    const was = this.connected;
    if (was) {
      this.owed = !!(this.status && (this.status.recording || this.status.pendingBytes > 0));
      this.lostRec = this.status && this.status.recording ? this.status.recording.recId : null;
      this.lostAt = this.wifiSince = Date.now();
      if (!this.extra) hub.epoch++;
    }
    this.connected = false; this.route = null; this.extra = false;
    clearInterval(this.pingTimer); this.pingTimer = null;
    clearInterval(this.clockTimer);
    this.closePreview();
    this.status = null;
    // つながり直した iPhone の映像は、ビューアー・Mac のカメラともキーフレームから渡す (前の映像の続きは使えない)
    for (const c of clients.values()) c.live.delete(this);
    for (const rec of this.parts.values()) {
      if (rec.closed) continue;
      if (was && rec.log) { logEvents(rec, [{ type: 'connection', state: 'lost', by: 'pc', at: Date.now() }]); rec.lostAt = Date.now(); }
      clearTimeout(rec.orphanTimer);
      rec.orphanTimer = setTimeout(() => finalizeRecording(rec, 'iPhone から長時間届かないため受信済み分で確定'), NATIVE_ORPHAN_TIMEOUT);
    }
    if (!was) return;
    broadcastState();
    for (const c of clients.values()) {
      if (c.multi) sendTo(c.ws, { type: 'native-status', status: null, phone: this.id });
      else if (viewOf(c) === this || !viewOf(c).connected) sendTo(c.ws, { type: 'native-status', status: null });
    }
  }

  send(obj) { if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj)); }
  // iPhone へは config.deviceId でカメラを渡す (サーバーでは nativeDeviceId として持つ)
  sendConfig(changed) {
    const own = configOf(this);
    // 1 台だけで前の版の iPhone なら、今までどおり選んだ値のまま渡す (iPhone が自分で下げて知らせる)
    const c = this.isMulti() || hub.phones.filter(p => p.connected).length > 1 ? fitConfig(own, this.hello) : { ...own };
    c.deviceId = c.nativeDeviceId;
    if (c.zoom === null) delete c.zoom;
    this.send({ type: 'config', config: c, ...(changed ? { changed: Object.keys(changed).map(k => (k === 'nativeDeviceId' ? 'deviceId' : k)) } : {}) });
  }
  isMulti() { return !!(this.hello && Array.isArray(this.hello.features) && this.hello.features.includes('multi')); }
  /** 選んだ画質から下げているときの、実際の画質と理由 */
  limited() {
    const own = configOf(this), st = this.status || {};
    if (st.limitedBy === 'thermal' && st.limited) return { resolution: st.limited.resolution, fps: st.limited.fps, by: 'thermal' };
    const f = fitConfig(own, this.hello);
    return f.resolution !== own.resolution || f.fps !== own.fps ? { resolution: f.resolution, fps: f.fps, by: 'device' } : null;
  }
  canZoom() { return !!(this.hello && Array.isArray(this.hello.features) && this.hello.features.includes('zoom')); }
  // ズームの命令。live は 1 秒に 30 回まで (多すぎる分は最後の 1 つだけ送る)
  zoom(m) {
    clearTimeout(this.zoomTimer); this.zoomTimer = null;
    if (!this.connected || !this.canZoom()) return;
    const wait = m.live ? (this.zoomAt || 0) + ZOOM_LIVE_MS - Date.now() : 0;
    if (wait > 0) { this.zoomTimer = setTimeout(() => this.zoom(m), wait); return; }
    if (m.live) this.zoomAt = Date.now();
    this.send(m);
  }
  // ビューアーが 1 つも無いときはプレビューを止めてもらう (電池・発熱)
  // 2 台以上のとき、どの画面でも小さくしか出していない iPhone は「小」(720p30)。通話・配信に使っている 1 台は下げない (SPEC 14.7)
  sendPreviewEnabled() {
    const stream = webcamInUse() && hub.streamPhone() === this, screens = [...clients.values()].filter(c => c.multi && c.role === 'viewer');
    const big = stream || hub.phones.filter(p => p.connected).length < 2 || screens.some(c => c.big === undefined || c.big === this.id);
    this.send({ type: 'preview', enabled: stream || screens.length > 0, ...(this.isMulti() ? { size: big ? 'full' : 'small' } : {}) });
  }
  requestKeyframe() {
    const now = Date.now();
    if (now - this.lastKeyReq < 500) return;
    this.lastKeyReq = now;
    this.send({ type: 'keyframe' });
  }

  // ビューアーの「録画」カード用: 今の録画のファイル名と PC に届いた量
  recInfo() {
    const r = this.status && this.status.recording;
    if (r) this.lastRecId = r.recId;
    const id = this.lastRecId;
    if (!id) return null;
    let best = null, total = 0;
    for (const rec of this.parts.values()) {
      if (rec.native.recId !== id) continue;
      total += rec.bytes;
      if (!best || rec.native.part > best.native.part) best = rec;
    }
    return best ? {
      recId: id, fileName: best.fileName, bytes: best.bytes, totalBytes: total, part: best.native.part, closed: best.closed,
      gapSeconds: best.log && Number.isFinite(best.log.gapSeconds) ? best.log.gapSeconds : null,
    } : null;
  }

  // 今の (止めた直後なら最後の) 録画のファイル。コマンド mado が、仕上がった場所を出すために使う
  sendRecFiles() {
    const to = [...clients.values()].filter(c => c.role === 'cli');
    const rec = to.length && this.recInfo();
    if (!rec) return;
    const files = [...this.parts.values()].filter(r => r.native.recId === rec.recId).sort((a, b) => a.native.part - b.native.part || a.order - b.order)
      .map(r => ({ path: r.filePath, done: !!r.done, duration: r.log && Number.isFinite(r.log.duration) ? r.log.duration : null }));
    for (const c of to) sendTo(c.ws, { type: 'rec-files', recId: rec.recId, files, ...(c.multi ? { phone: this.id } : {}) });
  }

  // 同じ録画の、この part より前でいちばん新しいファイル
  prevPart(recId, part) {
    let prev = null;
    for (const r of this.parts.values()) {
      if (r.native.recId !== recId || r.native.part >= part) continue;
      if (!prev || r.native.part > prev.native.part || (r.native.part === prev.native.part && r.order > prev.order)) prev = r;
    }
    return prev;
  }

  // 録画中に切れたまま PC で「録画を止める」: 届いた分でファイルを閉じる。
  // fMP4 のまま閉じるので、あとから iPhone が残りを送ってきたら前のファイルの後ろに足せる (続きが来なければ remuxLater で整える)。
  // iPhone がまだ録画していたら、つながり直したときに止める (pendingStop)。閉じるものが無ければ false
  stopWhileLost() {
    const open = [...this.parts.values()].filter(r => !r.closed);
    if (this.owed && this.lostRec) this.pendingStop.add(this.lostRec);
    if (!open.length) return !!(this.owed && this.lostRec);
    for (const rec of open) {
      this.pendingStop.add(rec.native.recId);
      if (rec.log) logEvents(rec, [{ type: 'stopped', by: 'pc', connected: false, at: Date.now() }]);
      finalizeRecording(rec, 'つながっていないあいだに PC で停止。届いた分で閉じる', { keepFmp4: true });
    }
    return true;
  }

  /** hello の相手がだれかを決める。同じ iPhone がもう 1 本つながっていたら、新しいほうの接続を引き継いで 1 つにまとめる。
   *  戻り値は受け持つ Phone (断ったら null) */
  whoIs(msg) {
    const entry = this.wifiEntry, udid = this.route === 'usb' ? this.usbUdid() : '';
    // ID を送らない iPhone は、もうつながっている同じ名前・機種の iPhone (これも ID なし) と同じと見る
    const twin = !entry && !msg.id && hub.phones.find(p => p !== this && p.connected && p.id && p.hello && !p.hello.id && p.hello.device === msg.device && p.hello.model === msg.model);
    const id = (entry && entry.id) || (typeof msg.id === 'string' && msg.id.slice(0, 80)) || (twin && twin.id) || this.id || (udid && crypto.createHash('sha256').update(udid).digest('hex').slice(0, 16)) || this.target;
    const { ws, route, target } = this;
    const same = hub.phones.find(p => p !== this && p.id === id);
    if (same) {
      console.log(`  同じ iPhone の 2 本目の接続です。1 つにまとめます`);
      this.ws = null;
      this.onMerged();
      if (udid) same.udid = udid;
      if (route === 'wifi') same.wifiTarget = target;
      same.dropCandidate('usb'); same.dropCandidate('wifi');
      same.attach(route, ws, target, entry);
      return same;
    }
    if (hub.off.has(id) || (this.extra && hub.full(this))) {
      if (hub.off.has(id) && udid) hub.off.add(udid);
      this.ws = null;
      this.onClosed();
      this.refuse(ws);
      hub.tick();
      return null;
    }
    if (this.id && this.id !== id && hub.webcamId === this.id) hub.webcamId = id;   // アプリを入れ直した
    this.id = id;
    if (udid) this.udid = udid;
    if (this.extra) { this.extra = false; hub.epoch++; this.connectPreview(); }
    return this;
  }
  /** 接続を別の Phone に渡したあとの片付け */
  onMerged() {
    clearInterval(this.pingTimer); this.pingTimer = null;
    clearInterval(this.clockTimer);
    this.closePreview();
    this.connected = false; this.route = null; this.extra = false; this.udid = null; this.wifiTarget = null; this.joined = 0;
    for (const c of clients.values()) c.live.delete(this);
    hub.remove(this);
  }

  onJson(msg) {
    switch (msg.type) {
      case 'hello': {
        const me = this.whoIs(msg);
        if (me !== this) { if (me) me.onJson(msg); return; }
        this.hello = msg; this.helloed = true;
        console.log(`  iPhone: ${msg.device || '?'} (${msg.model || '?'}) Mado ${msg.version || '?'}`);
        const f = hub.found.find(d => d.id === msg.id);
        this.touch(msg.device || (f && f.name) || '');
        initPhoneConfig(this);
        this.syncClock();
        this.sendConfig();
        for (const p of hub.phones) p.sendPreviewEnabled();   // 台数が変わると、ほかの iPhone の大きさも変わる
        broadcastState();
        break;
      }
      case 'status':
        this.status = msg;
        // つながっていないあいだに PC で止めた録画を、iPhone がまだ続けていたら止める (つながり直して最初の状態で判断)
        if (this.pendingStop.size) {
          const r = msg.recording;
          if (r && this.pendingStop.has(r.recId)) {
            console.log(`◎ つながっていないあいだに PC で止めた録画 (${r.recId}) を iPhone でも止めます`);
            this.send({ type: 'record', action: 'stop' });
          }
          this.pendingStop.clear();
        }
        tell(this, { type: 'native-status', status: msg, rec: this.recInfo() });
        {   // 下げている画質・録画中の台数が変わったら、状態も配り直す
          const key = JSON.stringify([this.limited(), this.isRecording(), this.busy()]);
          if (key !== this.stateKey) { this.stateKey = key; broadcastState(); }
        }
        this.sendRecFiles();
        break;
      case 'zoom-state': // ズームが動いているあいだ
        if (validZoom(msg.factor)) tell(this, { type: 'zoom-state', factor: msg.factor });
        break;
      case 'config': { // iPhone 側で設定を変えた / PC の設定を当てた結果
        const p = { ...(msg.config || {}) };
        if ('deviceId' in p) { p.nativeDeviceId = p.deviceId; delete p.deviceId; }
        const others = hub.phones.some(q => q !== this && q.connected);
        // by が無い (前の版): 1 台だけなら全部、2 台以上なら iPhone ごとの分だけ使う。
        // by:"user" は人が変えた項目だけ。by:"device" (PC の設定を当てた結果・熱や機種の都合) は共通の設定に書き戻さない。
        // offline (つながっていないあいだに変えた分) は、ほかの iPhone がもうつながっていれば共通の分を使わない (SPEC 14.5)
        const user = msg.by === 'user', keys = Array.isArray(msg.changed) ? msg.changed.map(k => (k === 'deviceId' ? 'nativeDeviceId' : k)) : [];
        const shared = msg.by === undefined ? !others : user && !(msg.offline && others);
        let put = false;
        for (const k of Object.keys(p)) {
          if (user && !keys.includes(k)) delete p[k];
          else if (!PHONE_KEYS.includes(k) && !shared) { if (user) put = true; delete p[k]; }
        }
        const changed = applyConfigPatch(p, this);
        if (Object.keys(changed).length) {
          tellConfig(changed, 'native', this);
          hub.shareConfig(changed, null, this);
        }
        if (put) this.sendConfig();   // 共通の分は PC の今の値に合わせてもらう
        break;
      }
      case 'pair-key': { // 有線でつないだ iPhone から、Wi-Fi 用の鍵 (SPEC 4.1)
        const v = this.route === 'usb' && secure.readKey(msg);
        if (!v) break;
        hub.saveKey(v, { udid: this.usbUdid() });
        this.send({ type: 'pair-ok', pair: v.pair });
        broadcastState();
        break;
      }
      case 'secure': // 有線で断られた (ほかの PC が録画中)
        if (this.route !== 'usb' || msg.error !== 'busy') break;
        this.usbBusyUntil = Date.now() + USB_BUSY_MS;
        this.disconnect();
        this.wifiErr = Object.assign(new Error('busy'), { mado: 'busy' });
        broadcastState();
        break;
      case 'rec-end': this.onRecEnd(msg); break;
      case 'record-request': // iPhone の録画ボタン (2 台以上のとき)。全台へ配る
        if (msg.by === 'user' && (msg.action === 'start' || msg.action === 'stop')) hub.record(msg.action);
        break;
      case 'record-failed': this.startFailed(typeof msg.reason === 'string' ? msg.reason : ''); break;
      case 'clock': this.onClock(msg); break;
      case 'log': console.log('[iPhone]', String(msg.message).slice(0, 500)); break;
    }
  }

  // プレビュー (0x03): 受け取ったことを返し、サーバーの時刻 st を足してビューアーへ
  onPreview(ws, buf) {
    const f = parseNativeFrame(buf);
    if (!f || f.kind !== 0x03 || !f.header) return;
    this.lastPreviewAt = Date.now();
    const h = f.header;
    if (Number.isFinite(h.pts) && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'preview-ack', pts: h.pts }));
    h.st = Date.now();
    const pack = o => {
      const hb = Buffer.from(JSON.stringify(o));
      const head = Buffer.alloc(5);
      head[0] = 0x03; head.writeUInt32BE(hb.length, 1);
      return Buffer.concat([head, hb, f.payload]);
    };
    const key = !!h.key, one = hub.streamPhone() === this;
    let plain = null, tagged = null;
    for (const c of clients.values()) {
      if (!STREAM_ROLES.includes(c.role) || c.ws.readyState !== WebSocket.OPEN) continue;
      if (!c.multi && !one) continue;   // 通話・配信には、選んだ 1 台だけ
      if (!key && !c.live.has(this)) continue;
      if (c.ws.bufferedAmount > VIEWER_MAX_BUFFER) { c.live.delete(this); this.requestKeyframe(); continue; }
      c.live.add(this);
      c.ws.send(c.multi ? tagged || (tagged = pack({ ...h, phone: this.id })) : plain || (plain = pack(h)), { binary: true });
    }
  }

  /** 全台で始めたのに、この 1 台は始められなかった */
  startFailed(reason) {
    if (this.recFail || hub.phones.filter(p => p.connected).length < 2) return;
    this.recFail = reason || 'unknown';
    const why = reason === 'storage' ? 'err.recStartFull' : 'err.recStart';
    broadcastViewers({ type: 'error', key: why, vars: { name: this.name() }, message: `「${this.name()}」は録画を始められませんでした${reason === 'storage' ? '。iPhone の空き容量が足りません' : ''}` });
  }

  /** 時計合わせ: 往復が一番速かった回を使う。つながった直後と、そのあと 30 秒ごと。offset = iPhone の時計 - PC の時計 (ミリ秒) */
  syncClock() {
    clearInterval(this.clockTimer);
    if (!this.isMulti()) return;
    const round = () => {
      this.clockNew = null;
      for (let i = 0; i < CLOCK_TRIES; i++) setTimeout(() => this.send({ type: 'clock', t: Date.now() }), i * 60);
    };
    round();
    this.clockTimer = setInterval(round, CLOCK_EVERY_MS);
  }
  onClock(msg) {
    const now = Date.now(), rtt = now - msg.t;
    if (!Number.isFinite(msg.t) || !Number.isFinite(msg.at) || rtt < 0 || rtt > 5000) return;
    if (this.clockNew && this.clockNew.rtt <= rtt) return;
    this.clock = this.clockNew = { rtt, offset: Math.round(msg.at - (msg.t + now) / 2) };
  }

  onBinary(buf) {
    const f = parseNativeFrame(buf);
    if (!f) return;
    const h = f.header || {};
    if (f.kind === 0x03) return this.onPreview(this.ws, buf); // 念のため (通常は preview の接続で来る)
    if (f.kind !== 0x01 && f.kind !== 0x02) return;
    if (typeof h.recId !== 'string' || !/^[\w-]{1,80}$/.test(h.recId)) return;
    const part = Number.isInteger(h.part) && h.part >= 1 ? h.part : 1;
    const key = `${h.recId}:${part}`;
    if (f.kind === 0x01) return this.onInit(key, h, part, f.payload);
    this.onSegment(key, h, part, f.payload);
  }

  onInit(key, h, part, payload) {
    let rec = this.parts.get(key);
    if (rec && !rec.closed) { // 重複
      if (h.recovered) rec.allowGaps = true;
      return this.send({ type: 'ack', recId: h.recId, part, init: true });
    }
    // rec-end まで届いて確定した part の送り直し (確定の ack が iPhone に届く前に切れた・アプリが閉じられた)。
    // 中身は全部ファイルにあるので、別のファイルは作らず ack だけ返す (セグメント・rec-end も同じ)
    if ((rec && rec.ended) || resume.isEnded(key)) {
      console.log(`  ${h.recId} part${part}: 確定済みの part が送り直されました。重複として ack だけ返します`);
      return this.send({ type: 'ack', recId: h.recId, part, init: true });
    }
    // 初めて / 確定済みの part に init が来たら (サーバー再起動・長時間切断の続き): 同じ録画の前のファイルにつなげるなら後ろに足す。
    // つなげなければ新しいファイル (前のファイルがあると分かっているときは 'cont')
    const initHash = crypto.createHash('sha256').update(payload).digest('hex');
    let r = rec && !rec.done ? { reason: '前のファイルをまだ整えている' } : resume.check(key, payload, initHash);
    if (r && r.filePath) {
      // init は前のファイルの先頭にある。覚えた長さより後ろ (ack していない書きかけ) は切り詰めて捨てる (iPhone が送り直す)
      try { fs.truncateSync(r.filePath, r.size); } catch (e) { r = { reason: `切り詰められない (${e.message})` }; }
    }
    if (r && r.filePath && r.tfdtBase === null) {
      // 基準 (tfdtBase) を覚えていない古い覚え書き = 前のサーバーが tfdt をそのまま書いたファイル。
      // 前のファイルの最初の moof から基準を読み、前の分も 0 起点に直してから続きを足す (moof の中の同じ長さの書き換えだけ)
      try {
        const b = fmp4.inspectFile(r.filePath).base;
        if (b > 0) {
          const s = fmp4.shiftFile(r.filePath, b);
          console.log(`  ${path.basename(r.filePath)}: 前の分の時刻を 0 起点に直しました (${b.toFixed(3)} 秒を引く。${s.changed} か所)`);
        }
        r.tfdtBase = b === null ? null : Math.max(0, b);   // moof がまだ無ければ、続きの最初の断片で決める
      } catch (e) { r = { reason: `前のファイルの時刻を読めない (${e.message})` }; }
    }
    if (r && r.reason) console.warn(`  ${h.recId} part${part}: 続きを前のファイルにつなげないので別のファイルにします (${r.reason})`);
    const join = r && r.filePath ? r : null;
    const continued = !!rec || !!r;
    const info = h.info && typeof h.info === 'object' ? h.info : null;
    // 同じ録画の前の part (中断などで区切られた)。名前をそろえ、あいだに撮れていない時間がどれだけあるかを記録に残す
    const prev = part > 1 && !join ? this.prevPart(h.recId, part) : null;
    const startedAt = partStart(info);
    const prevEnd = prev ? partEnd(prev) : null;
    const gapSeconds = startedAt && prevEnd ? Math.max(0, Math.round((startedAt - prevEnd) / 100) / 10) : null;
    const take = takes.find(this, h.recId, info);
    const meta = {
      place: take && !join ? takes.place(take, this) : null,
      ext: 'mp4', width: h.width, height: h.height, fps: h.fps, segment: part,
      label: continued && !join ? 'cont' : '', mimeType: h.mime || 'video/mp4',
      baseStamp: part > 1 ? (prev && (/^\d{8}-\d{6}/.exec(prev.fileName) || [])[0]) || (/^(\d{8}-\d{6})/.exec(h.recId) || [])[1] : undefined,
    };
    rec = createRecording(`native-${++hub.counter}-${key}`, meta, join);
    rec.order = hub.counter;
    // 1 台で始めた録画: あとから加わる iPhone のファイルを、同じ開始時刻の名前にする
    if (take && take.count < 2 && !meta.place) { const m = /^\d{8}-\d{6}/.exec(rec.fileName); if (m && m[0] !== take.stamp) { take.stamp = m[0]; takes.save(); } }
    rec.native = { recId: h.recId, part };
    if (part > 1 && !join) console.log(`  前のファイル: ${prev ? prev.fileName : '(不明)'}  抜けた時間: ${gapSeconds === null ? '不明' : `${gapSeconds} 秒`}`);
    rec.nextSeq = join ? join.nextSeq : null; // 最初に来た seq から受け付ける (つなぐときは前のファイルの続きから。それより前は重複)
    rec.allowGaps = !!h.recovered; // アプリが落ちて iPhone 側で欠けた part は飛びを許す
    rec.resumeKey = key;
    rec.initHash = initHash;
    rec.written = join ? join.size : 0;
    rec.writtenSeq = rec.nextSeq;
    // 断片の tfdt を part の先頭が 0 秒になるように書き換える (iPhone の tfdt はキャプチャの時計のまま。issue #19)。
    // 基準はこの part の最初に書く断片で決める。前のファイルにつなぐときは前と同じ基準を引く
    rec.tracks = fmp4.parseInit(payload);
    rec.tfdtBase = join ? join.tfdtBase : null;
    // 撮影情報: mp4 のメタデータ (仕上げ時) と同じ名前の .json
    rec.metadata = nativeMetadata(info);
    rec.jsonPath = rec.filePath.replace(/\.mp4$/, '.json');
    const hello = this.hello || {};
    const prevLog = join ? readLog(rec.jsonPath) : null;
    if (prevLog) {
      rec.log = prevLog;
      rec.log.complete = false;
      delete rec.log.closedAt;
      rec.log.resumed = [...(Array.isArray(rec.log.resumed) ? rec.log.resumed : []), new Date().toISOString()];
      rec.log.events.push({ type: 'connection', state: 'resumed', by: 'pc', at: Date.now() });
    } else rec.log = {
      app: 'Mado', format: 1, file: path.basename(rec.fileName), recId: h.recId, part, continued, recovered: !!h.recovered,
      device: info && info.model || hello.device || hello.model || null, version: info && info.version || hello.version || null,
      info: info || { width: h.width, height: h.height, fps: h.fps }, receivedAt: new Date().toISOString(),
      // 2 つめ以降の part: 前のファイルと、そのあいだの撮れていない時間 (秒。iPhone の時刻から。分からなければ null)
      ...(part > 1 ? { previousFile: prev ? path.basename(prev.fileName) : null, gapSeconds } : {}),
      ...(take && (take.count > 1 || meta.place) ? { take: {
        id: take.id, count: take.count, phone: this.id, clockOffsetMs: this.clock ? this.clock.offset : null, rttMs: this.clock ? this.clock.rtt : null,
        // PC の時計にそろえた、最初の映像の時刻
        startedAtPc: startedAt && this.clock ? Math.round(startedAt - this.clock.offset) : null,
      } } : {}),
      note: 't はこのファイルの先頭からの秒数、at は iPhone の時刻 (ミリ秒)。by:"pc" の項目は PC 側で記録したもの (t なし)',
      events: [],
    };
    if (join && !prevLog) rec.log.continued = true;
    rec.onFinalized = () => writeLog(rec, true);
    writeLog(rec);
    this.parts.set(key, rec);
    if (join) {
      resume.note(rec);
      this.send({ type: 'ack', recId: h.recId, part, init: true });
    } else {
      rec.bytes += payload.length;
      rec.stream.write(payload, () => {
        rec.written += payload.length;
        resume.note(rec);
        this.send({ type: 'ack', recId: h.recId, part, init: true });
      });
    }
    broadcastViewers({ type: 'recordings-changed' });
  }

  onSegment(key, h, part, payload) {
    const rec = this.parts.get(key);
    const seq = h.seq;
    if (!Number.isInteger(seq) || seq < 0) return;
    if (!rec || rec.closed) {
      // 確定済みの part の送り直しは重複なので ack だけ。それ以外は init が来ていない (再接続時に init から送り直される)
      if ((rec && rec.ended) || resume.isEnded(key)) this.send({ type: 'ack', recId: h.recId, part, seq });
      return;
    }
    if (rec.nextSeq === null) rec.nextSeq = seq;
    if (seq < rec.nextSeq) return this.send({ type: 'ack', recId: h.recId, part, seq }); // 重複は捨てて ack だけ
    if (seq > rec.nextSeq) {
      if (!rec.allowGaps) return; // 欠け。iPhone が未 ack 分を順に送り直すので捨てる
      console.warn(`  ${rec.fileName}: seq ${rec.nextSeq}〜${seq - 1} が iPhone 側で失われています`);
      rec.nextSeq = seq;
    }
    rec.nextSeq++;
    this.zeroTimes(rec, payload);
    rec.bytes += payload.length;
    if (Array.isArray(h.log)) logEvents(rec, h.log);
    rec.stream.write(payload, () => {
      rec.written += payload.length;
      rec.writtenSeq = seq + 1;
      resume.note(rec); // ack の前に「ここまで書いた」を覚える (再起動後につなぐため)
      this.send({ type: 'ack', recId: h.recId, part, seq });
      if (rec.pendingEnd !== undefined && rec.nextSeq > rec.pendingEnd) this.finishPart(rec);
    });
  }

  // 断片の tfdt から基準の秒数を引く (payload をその場で。長さは変わらない)
  zeroTimes(rec, payload) {
    if (!rec.tracks || !rec.tracks.size) return;
    try {
      if (rec.tfdtBase === null) {
        const b = fmp4.baseSeconds(payload, rec.tracks);
        if (b === null) return;
        rec.tfdtBase = b;
        if (b > 0) console.log(`  ${rec.fileName}: 断片の時刻を 0 起点にします (${b.toFixed(3)} 秒を引く)`);
      }
      const r = fmp4.shiftSegment(payload, rec.tracks, rec.tfdtBase);
      if (r.clamped && !rec.clampWarned) { rec.clampWarned = true; console.warn(`  ${rec.fileName}: 基準より前の時刻の断片があります (0 にしました)`); }
    } catch (e) { console.warn(`  ${rec.fileName}: 断片の時刻を読めません (そのまま書きます)`, e.message); }
  }

  onRecEnd(msg) {
    const part = Number.isInteger(msg.part) && msg.part >= 1 ? msg.part : 1;
    const rec = this.parts.get(`${msg.recId}:${part}`);
    const lastSeq = Number.isInteger(msg.lastSeq) ? msg.lastSeq : -1;
    if (!rec || rec.closed) return this.send({ type: 'ack', recId: msg.recId, part, end: true });
    if (!rec.endLogged) { // rec-end は ack まで再送されるので 1 回だけ取り込む
      rec.endLogged = true;
      if (Array.isArray(msg.log)) logEvents(rec, msg.log);
      if (rec.log && Number.isFinite(msg.duration)) rec.log.duration = Math.round(msg.duration * 1000) / 1000;
    }
    rec.pendingEnd = lastSeq;
    if (lastSeq < 0 || rec.allowGaps || (rec.nextSeq !== null && rec.nextSeq > lastSeq)) {
      // 書き込みが終わってから確定 (直前の write の完了を待つ)
      rec.stream.write(Buffer.alloc(0), () => this.finishPart(rec));
    }
  }

  finishPart(rec) {
    if (rec.closed) return;
    rec.ended = true;
    this.send({ type: 'ack', recId: rec.native.recId, part: rec.native.part, end: true });
    finalizeRecording(rec, '正常終了');
  }
}

const CLOCK_TRIES = 5, CLOCK_EVERY_MS = 30e3;
const MAX_PHONES = 4;             // 同時につなぐ iPhone (SPEC 14.1)
const LOST_SHOW_MS = 60e3;        // 切れた iPhone (録画も未送信も無い) を画面に残す時間
const WEBCAM_WAIT_MS = 5000;      // 起動してすぐは、前に映していた iPhone がつながるのを待つ
const TOO_MANY = { type: 'error', key: 'err.maxPhones', message: 'つなげるのは4台までです' };
const NO_PHONE = new Phone();     // 通話・配信に映す相手がいないとき

// 全体で 1 つ: USB の一覧、mDNS、保存した iPhone、ペアリング、つなぐ相手を決める係
const hub = {
  phones: [new Phone()],   // つながっている・つなごうとしている iPhone。空にはしない
  joins: 0,
  epoch: 0,           // つながっている台数が変わるたびに増える
  asked: null,        // 使う人が「つなぐ」を押した Phone (つながるまで)
  off: new Set(),     // 「接続を切る」を押した iPhone (ID と UDID)。もう一度「つなぐ」まで自動でつながない
  webcamId: null,     // 通話・配信に映す iPhone
  startedAt: Date.now(),
  shown: '',
  counter: 0,         // 録画のファイルの通し番号
  tickTimer: null,
  usb: { watcher: null, ready: false, missing: false, lastErr: null, disabled: false, devices: new Map() },   // devices: DeviceID -> {id, udid, name}
  browser: null,      // mDNS で同じネットワークの iPhone を探す (mdns.js)
  found: [],          // 見つかった iPhone [{id, name, ip, port}]
  // 保存した iPhone: id -> {id, name, pair, key (Buffer), lastUsed, lastIp, udid}。data/native.json に保存 (SPEC 4.1)。
  // key の無い項目は前の版が書いたもの。自動ではつながない
  known: new Map(),
  pcId: null,         // この PC の ID (UUID)
  rejected: new Set(), // 鍵が合わないと iPhone に断られた id。自動ではつながず、「つなぐ」でペアリングする
  pairing: null,      // 進んでいるペアリング {p, target, name, error}


  // USB でつながっている iPhone (案内に出す最初の 1 台)
  usbDevice() {
    for (const d of this.usb.devices.values()) return d;
    return null;
  },
  knownByUdid(udid) { return udid ? [...this.known.values()].filter(k => k.key && k.udid === udid).sort((a, b) => b.lastUsed - a.lastUsed)[0] || null : null; },

  // ---- どの iPhone か
  byId(id) { return (typeof id === 'string' && id && this.phones.find(p => p.id === id)) || null; },
  /** 1 台だけを見せる相手 (前の版の画面・設定・コマンド・メニューバー) に見せる iPhone: 録画中 > つながっている > つなごうとしている */
  rep() {
    const on = this.phones.filter(p => p.connected && !p.extra).sort((a, b) => a.joined - b.joined);
    return on.find(p => p.isRecording()) || on[0] || this.asked
      || this.phones.filter(p => p.joined).sort((a, b) => b.lostAt - a.lostAt)[0] || this.phones.find(p => p.wifiTarget) || this.phones[0];
  },
  /** 画面に並べる iPhone。切れたものは、録画か未送信が残っていれば残し、無ければ 1 分で外す */
  listed() {
    const all = this.phones.filter(p => p.id && p.joined && !p.extra).sort((a, b) => a.joined - b.joined);
    const l = all.filter(p => p.connected || p.busy() || p.pendingStop.size || Date.now() - p.lostAt < LOST_SHOW_MS);
    return l.length ? l : all.sort((a, b) => b.lostAt - a.lostAt).slice(0, 1);
  },
  /** 命令の相手。番号が無い命令は、1 台のときだけ受ける */
  pick(msg) {
    if (msg.phone !== undefined) return this.byId(msg.phone);
    const on = this.phones.filter(p => p.connected && !p.extra);
    return on.length === 1 ? on[0] : null;
  },
  anyRecording() { return this.phones.some(p => p.isRecording()); },
  /** この iPhone のほかに 4 台つながっているか (切れていても録画・未送信が残っている iPhone は数える) */
  full(p) { return this.phones.filter(q => q !== p && !q.extra && (q.connected || (q.joined && q.busy()))).length >= MAX_PHONES; },
  take: null,         // 今 (最後) のテイク
  /** 録画の開始・停止。one が無ければつながっている全台に、返事を待たずに同時に送る。相手がいなければ 'none' */
  record(action, one) {
    const on = this.phones.filter(p => p.connected && !p.extra && (!one || p === one));
    if (action === 'stop') {
      // 録画中に切れた: PC に届いた分でファイルを閉じる (あとから届いた残りは前のファイルにつなぐ。SPEC 5「録画の保存」)
      const lost = this.phones.filter(p => !p.connected && (!one || p === one) && p.stopWhileLost()).length;
      for (const p of on) p.send({ type: 'record', action });
      if (!one) this.startedOnce = 0;
      return on.length || lost ? null : 'none';
    }
    if (!on.length) return 'none';
    const going = this.phones.filter(p => p.isRecording());
    if (one) {
      if (one.isRecording()) return null;
      const t = this.take;
      if (!going.length || !t || !going.some(p => t.names[p.id])) {
        // iPhone のボタンで 1 台だけ始めた録画に加わる: その 1 台のテイクとして始める
        const first = going[0] && [...going[0].parts.values()].find(r => r.native.recId === going[0].status.recording.recId);
        this.take = takes.create(going.length ? [going[0], one] : [one], 1, first && (/^\d{8}-\d{6}/.exec(first.fileName) || [])[0]);
      } else { takes.nameOf(t, one); takes.save(); }
    } else {
      if (going.length || Date.now() - (this.startedOnce || 0) < START_ONCE_MS) return null;   // もう始まっている・ほぼ同時に押された
      this.startedOnce = Date.now();
      this.take = takes.create(on.filter(p => p.id), on.length);
    }
    const t = this.take;
    for (const p of on) { p.recFail = null; p.send({ type: 'record', action, take: { id: t.id, count: t.count } }); }
    if (on.length > 1 || one) setTimeout(() => { for (const p of on) if (this.take === t && this.startedOnce !== 0 && p.connected && !p.isRecording() && !Object.keys(t.recs).some(k => k.startsWith(p.id + '/'))) p.startFailed(); }, START_CHECK_MS);
    return null;
  },
  /** 何台つながっているかを iPhone に知らせる (SPEC 14.8)。変わったときだけ */
  sendGroup() {
    const on = this.phones.filter(p => p.connected && p.helloed && !p.extra), recording = on.filter(p => p.isRecording()).length;
    for (const p of on) {
      if (!p.isMulti()) continue;
      const g = JSON.stringify({ type: 'group', count: on.length, recording, webcam: on.length > 1 && p.id === this.webcamId });
      if (p.groupSent === g) continue;
      p.groupSent = g; p.send(JSON.parse(g));
    }
  },
  /** 変わった設定を iPhone に渡す。共通の項目は全部に (変えた本人 except は除く)、iPhone ごとの項目は phone にだけ */
  shareConfig(changed, phone, except) {
    const common = Object.fromEntries(Object.entries(changed).filter(([k]) => !PHONE_KEYS.includes(k)));
    for (const p of this.phones) {
      if (!p.connected || p === except) continue;
      const c = p === phone ? changed : common;
      if (Object.keys(c).length) p.sendConfig(c);
    }
  },
  remove(p) {
    this.phones = this.phones.filter(q => q !== p);
    if (this.asked === p) this.asked = null;
    if (!this.phones.length) this.phones.push(new Phone());
  },
  /** この ID の iPhone の Phone (まだ ID の分からない接続先も、保存した iPhone のものなら同じと見る) */
  slot(id) { return this.byId(id) || this.phones.find(p => !p.id && !p.connected && (this.entryFor(p.wifiTarget) || {}).id === id) || null; },
  blank() {
    let p = this.phones.find(q => !q.id && !q.udid && !q.wifiTarget && !q.connected);
    if (!p) this.phones.push(p = new Phone());
    return p;
  },

  // ---- 通話・配信に映す iPhone (Mac のカメラと ?clean=1)
  streamPhone() { return this.webcamId ? this.byId(this.webcamId) || NO_PHONE : this.rep(); },
  /** 相手がいなければ最初につながった iPhone にする。使われているあいだは、切れても自動で替えない (見せるつもりのない映像を出さない) */
  pickWebcam() {
    const cur = this.byId(this.webcamId);
    if (cur && cur.connected) return;
    const next = this.phones.filter(p => p.connected && p.id && p.helloed && !p.extra).sort((a, b) => a.joined - b.joined)[0];
    if (!next || next === cur) return;
    if (this.webcamId && (webcamInUse() || Date.now() - this.startedAt < WEBCAM_WAIT_MS)) return;
    this.setWebcam(next.id);
  },
  setWebcam(id) {
    if (this.webcamId === id) return;
    this.webcamId = id;
    this.save();
    const p = this.streamPhone();
    for (const c of clients.values()) {
      if (c.multi || !STREAM_ROLES.includes(c.role)) continue;
      c.live.clear();   // 新しい相手のキーフレームから
      sendTo(c.ws, { type: 'native-status', status: p.status, rec: p.recInfo() });
    }
    for (const q of this.phones) q.sendPreviewEnabled();
    p.lastKeyReq = 0; p.requestKeyframe();
    broadcastState();
  },

  // USB (usbmuxd) と Wi-Fi の両方を常に待ち受ける。先につながった方を使い、両方つながれば USB を優先する (SPEC 5)
  load() {
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(NATIVE_FILE, 'utf8')) || {}; } catch { /* 未設定 */ }
    const env = parseNativeTarget(process.env.NATIVE_CAMERA);
    this.webcamId = typeof saved.webcam === 'string' && saved.webcam ? saved.webcam : null;
    const targets = [env, parseNativeTarget(saved.target), ...(Array.isArray(saved.targets) ? saved.targets.map(parseNativeTarget) : [])].filter(Boolean);
    for (const t of new Set(env ? [env, ...targets.slice(2)] : targets)) Object.assign(this.blank(), { wifiTarget: t, wifiSince: Date.now() });
    for (const k of Array.isArray(saved.known) ? saved.known : []) {
      if (k && typeof k.id === 'string' && k.id) {
        const key = typeof k.key === 'string' ? Buffer.from(k.key, 'base64') : null;
        const ok = key && key.length === 32 && typeof k.pair === 'string';
        this.known.set(k.id, { id: k.id, name: typeof k.name === 'string' ? k.name : '', ...(ok ? { pair: k.pair, key, lastUsed: +k.lastUsed || 0, lastIp: k.lastIp || '', udid: k.udid || '' } : {}) });
      }
    }
    this.pcId = typeof saved.pcId === 'string' && saved.pcId ? saved.pcId : crypto.randomUUID();
    if (env || this.pcId !== saved.pcId) this.save();
    this.usb.disabled = process.env.NATIVE_USB === '0';   // テストや USB を使わない環境用
    this.startUsb();
    this.startMdns();
    clearInterval(this.tickTimer);
    this.tickTimer = setInterval(() => this.tick(), NATIVE_RETRY_MS);
    this.tick();
  },

  save() {
    // 鍵が入るので自分だけ読めるようにし、書きかけが残らないよう一時ファイルから置き換える
    const targets = [...new Set([...this.phones].sort((a, b) => b.connected - a.connected || (b === this.asked) - (a === this.asked)).map(p => p.wifiTarget).filter(Boolean))];
    const known = [...this.known.values()].map(k => (k.key ? { ...k, key: k.key.toString('base64') } : k));
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = NATIVE_FILE + '.tmp';
      fs.rmSync(tmp, { force: true });
      fs.writeFileSync(tmp, JSON.stringify({ target: targets[0] || '', targets: targets.slice(1, MAX_PHONES), pcId: this.pcId, webcam: this.webcamId || '', known }, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, NATIVE_FILE);
    } catch (e) { console.warn('iPhone の一覧を保存できません', e.message); }
  },

  // 自動でつないでよい iPhone か (鍵があり、断られていない)
  usable(id) { const k = this.known.get(id); return !!(k && k.key && !this.rejected.has(id)); },
  // この接続先に使う known の項目。mDNS で見つかっていればその id、無ければ最後の IP で選ぶ
  entryFor(target) {
    if (!target) return null;
    const d = this.found.find(f => `${f.ip}:${f.port}` === target);
    if (d) return this.usable(d.id) ? this.known.get(d.id) : null;
    const ip = target.replace(/:\d+$/, '');
    return [...this.known.values()].filter(k => this.usable(k.id) && k.lastIp === ip).sort((a, b) => b.lastUsed - a.lastUsed)[0] || null;
  },
  // iPhone からもらった鍵を保存する (有線の pair-key・ペアリングの最後)
  saveKey(v, extra) {
    this.known.set(v.id, { ...(this.known.get(v.id) || {}), id: v.id, name: v.name, pair: v.pair, key: v.key, lastUsed: Date.now(), ...extra });
    this.rejected.delete(v.id);
    this.save();
    console.log(`◎ iPhone を保存: ${v.name || 'iPhone'}`);
  },
  // 設定の「削除」。Wi-Fi でつながっていれば切る。次はもう一度ペアリングから
  forget(id) {
    const k = this.known.get(id), p = this.slot(id);
    if (!k || (p && p.isRecording())) return;
    this.known.delete(id);
    this.rejected.delete(id);
    const cur = p && p.connected && p.route === 'wifi' && p.wifiEntry === k;
    for (const q of this.phones) if (k.lastIp && q.wifiTarget && q.wifiTarget.replace(/:\d+$/, '') === k.lastIp) { q.wifiTarget = null; q.dropCandidate('wifi'); }
    this.save();
    if (cur) p.disconnect();
    broadcastState();
  },

  // 使う人が「つなぐ」を押した・IP を入れた・共有の URL を開いた: 鍵があればつなぎ、無ければペアリング。
  // 自動の再試行 (tick) はここを通らない = ペアリングを始めない。つながっている iPhone はそのままで、1 台加える。断るときはエラーを返す
  connectTo(target) {
    if (this.pairing && this.pairing.target === target) return null;
    this.cancelPairing();
    if (!target) {   // 接続先を消す
      const on = this.phones.filter(p => p.connected);
      if (on.length < 2) for (const p of [...this.phones]) p.setTarget(null, true);
      broadcastState();
      return null;
    }
    const d = this.found.find(f => `${f.ip}:${f.port}` === target);
    if (this.phones.some(p => p.connected && ((d && p.id === d.id) || (p.route === 'wifi' && p.target === target)))) { broadcastState(); return null; }
    let p = (d && this.slot(d.id)) || this.phones.find(q => !q.connected && q.wifiTarget === target);
    if (this.full(p)) return TOO_MANY;
    // 前に入れた接続先がつながっていなければ、置き換える
    if (!p && this.asked && !this.asked.connected && !this.asked.busy()) p = this.asked;
    if (!p) p = this.phones.find(q => !q.connected && !q.joined && !q.udid) || this.blank();
    const e = this.entryFor(target);
    for (const k of [d && d.id, e && e.id, e && e.udid]) if (k) this.off.delete(k);
    if (!p.connected && !p.joined) p.id = (d && d.id) || (e && e.id) || null;
    this.asked = p;
    p.setTarget(target, true);
    if (!e) this.startPairing(target);
    broadcastState();
    return null;
  },
  /** 有線の iPhone を「つなぐ」(「接続を切る」のあと) */
  connectUsb(devId) {
    const d = this.usb.devices.get(+devId);
    if (!d) return null;
    const k = this.knownByUdid(d.udid);
    if (this.full(k && this.byId(k.id))) return TOO_MANY;
    this.off.delete(d.udid);
    if (k) this.off.delete(k.id);
    this.epoch++;
    this.tick();
    broadcastState();
    return null;
  },
  /** 「接続を切る」 */
  turnOff(p) {
    for (const k of [p.id, p.udid, (this.known.get(p.id) || {}).udid]) if (k) this.off.add(k);
    p.dropCandidate('usb'); p.dropCandidate('wifi');
    p.wifiTarget = null;
    p.disconnect();
    this.remove(p);
    this.save();
    this.tick();
    broadcastState();
  },
  /** 「つなぐ」で加えられる iPhone。自動でつながるもの・つながっているものは出さない */
  addable() {
    const on = id => this.phones.some(p => p.connected && !p.extra && p.id === id);
    const out = [];
    for (const d of this.usb.devices.values()) {
      const k = this.knownByUdid(d.udid), p = this.phones.find(q => q.udid === d.udid);
      if ((k && on(k.id)) || (p && p.connected && !p.extra)) continue;
      if (this.off.has(d.udid) || (k && this.off.has(k.id)) || this.full(p)) out.push({ id: k ? k.id : null, name: d.name || (k && k.name) || 'iPhone', via: 'usb', usb: d.id });
    }
    for (const d of this.found) {
      if (on(d.id) || out.some(o => o.id === d.id)) continue;
      const p = this.byId(d.id);
      if (this.usable(d.id) && !this.off.has(d.id) && !(p && p.hold) && !this.full(p)) continue;
      out.push({ id: d.id, name: d.name, via: 'wifi', target: `${d.ip}:${d.port}` });
    }
    return out;
  },
  startPairing(target, error) {
    const d = this.found.find(f => `${f.ip}:${f.port}` === target);
    let ws;
    try { ws = nativeWs(target, 1024 * 1024); } catch { return; }
    const p = new secure.Pairing(ws, { id: this.pcId, name: PC_NAME });
    const me = this.pairing = { p, target, name: (d && d.name) || (this.pairing && this.pairing.name) || '', error };
    me.timer = setTimeout(() => { if (this.pairing === me) { this.cancelPairing(); broadcastState(); } }, PAIR_MS);
    p.on('shown', i => { if (typeof i.name === 'string' && i.name) me.name = i.name.slice(0, 60); broadcastState(); });
    p.on('key', v => this.saveKey(v, { lastIp: target.replace(/:\d+$/, '') }));
    p.on('done', () => {
      if (this.pairing !== me) return;
      clearTimeout(me.timer); this.pairing = null;
      const q = this.asked || this.phones.find(x => x.wifiTarget === target) || this.blank();
      const e = this.entryFor(target);
      if (e && !q.joined) q.id = e.id;
      q.setTarget(target, true);
      broadcastState();
    });
    p.on('fail', (reason, e) => {
      if (this.pairing !== me) return;
      clearTimeout(me.timer);
      if (reason === 'wrong') { this.startPairing(target, 'wrong'); broadcastState(); return; }   // 次の新しい数字を入れてもらう
      this.pairing = null;
      if (e && this.asked) { e.now = true; this.asked.wifiErr = e; }
      broadcastState();
    });
  },
  enterCode(code) {
    if (!this.pairing || !/^\d{6}$/.test(String(code))) return;
    this.pairing.error = null;
    this.pairing.p.enter(String(code));
    broadcastState();
  },
  cancelPairing() {
    const me = this.pairing;
    if (!me) return;
    this.pairing = null;
    clearTimeout(me.timer);
    me.p.cancel();
  },

  // mDNS で同じネットワークの iPhone を探す (SPEC 5)。覚えている iPhone は tick で自動でつなぐ
  startMdns() {
    if (process.env.MDNS === '0' || this.browser) return;
    const m = /^(.+):(\d+)$/.exec(process.env.MDNS_ADDRESS || '');
    const interval = parseInt(process.env.MDNS_INTERVAL || '3000', 10) || 3000;
    const b = new mdns.Browser({ address: m ? m[1] : undefined, port: m ? +m[2] : undefined, interval, expire: interval * 3 + 500, showSimulator: process.env.MADO_SHOW_SIMULATOR === '1' });
    this.browser = b;
    b.on('change', list => {
      const added = list.filter(d => !this.found.some(f => f.id === d.id && f.ip === d.ip));
      for (const d of added) console.log(`◎ Wi-Fi の iPhone を発見: ${d.name} (${d.ip}:${d.port})${this.usable(d.id) ? ' 保存した iPhone' : ''}`);
      this.found = list;
      broadcastState();
      this.tick();
    });
    let warned = false;
    b.on('error', e => { if (!warned) { warned = true; console.warn('mDNS で iPhone を探せません:', e.code || e.message); } });
    b.start();
  },

  // 挿さっている iPhone と、見つかった保存済みの iPhone のぶんの Phone を用意する。自動でつなぐのは鍵を持っている iPhone だけ (SPEC 4.1)
  sync() {
    for (const d of this.usb.disabled ? [] : this.usb.devices.values()) {
      const k = this.knownByUdid(d.udid);
      if (this.off.has(d.udid) || (k && this.off.has(k.id))) continue;
      const p = this.phones.find(q => q.udid === d.udid) || (k && this.slot(k.id)) || this.blank();
      p.udid = d.udid;
      if (k && !p.id) p.id = k.id;
    }
    for (const d of this.found) {
      if (!this.usable(d.id) || this.off.has(d.id)) continue;
      const t = `${d.ip}:${d.port}`;
      if (this.pairing && this.pairing.target === t) continue;
      const p = this.slot(d.id) || this.blank();
      if (!p.id) p.id = d.id;
      if (p.connected || p.wifiTarget === t || (p.cand.wifi && p.cand.wifi.readyState === WebSocket.OPEN)) continue;
      console.log(`◎ 保存した iPhone (${d.name}) が見つかったので Wi-Fi でつなぎます: ${t}`);
      p.wifiTarget = t; p.wifiErr = null; p.wifiSince = Date.now(); p.hold = false;
      p.dropCandidate('wifi');
      this.save();
    }
    for (const p of [...this.phones]) {
      if (p.connected || p === this.asked || p.wifiTarget || p.usbDev() || p.busy() || p.pendingStop.size) continue;
      if (p.joined && Date.now() - p.lostAt < LOST_SHOW_MS) continue;
      if ([...p.parts.values()].some(r => !r.done)) continue;
      if (this.phones.length > 1) this.remove(p);
    }
  },

  // 2 秒ごと。4 台になるまで、録画・未送信が残っている iPhone → 有線 → 最後に使った順につなぐ
  tick() {
    this.sync();
    this.pickWebcam();
    const shown = this.listed().map(p => p.id).join();
    if (shown !== this.shown) { this.shown = shown; broadcastState(); }
    const used = p => (this.known.get(p.id) || {}).lastUsed || 0;
    const want = this.phones.filter(p => !p.connected && !(p.id && this.full(p)))
      .sort((a, b) => b.busy() - a.busy() || !!b.usbDev() - !!a.usbDev() || used(b) - used(a));
    const free = MAX_PHONES - this.phones.filter(p => p.connected && !p.extra).length;
    // 空きより多ければ、あとの順番の iPhone は少し遅らせる (Mado を開いていない iPhone があっても待たせない)
    want.forEach((p, i) => { if (i < free) p.tick(); else setTimeout(() => { if (!(p.id && this.full(p))) p.tick(); }, 150 * (i - free + 1)); });
    for (const p of this.phones) if (p.connected) p.tick();
  },

  label(route, target) {
    if (route !== 'usb') return target;
    const d = this.usb.devices.get(+String(target).slice(4));
    return d ? `${d.name || d.udid}` : target;
  },

  // usbmuxd に直接つないで抜き差しを見張る。USB の iPhone がつながったら lockdown で端末名を読み、tick で 8765 につなぐ
  startUsb() {
    const u = this.usb;
    if (u.disabled || u.watcher) return;
    const w = new usbmux.DeviceWatcher({ retryMs: USB_RETRY_MS });
    u.watcher = w;
    w.on('up', () => {
      const changed = !u.ready || u.missing;
      u.ready = true; u.missing = false; u.lastErr = null;
      console.log(`◎ usbmuxd に接続 (${usbmuxLabel()})。USB の iPhone を待っています`);
      if (changed) broadcastState();
    });
    w.on('down', e => {
      const was = u.ready;
      const missing = ['ENOENT', 'ECONNREFUSED', 'EACCES'].includes(e.code);
      const changed = was || missing !== u.missing;   // 再試行のたびに同じ案内を出さない
      if (changed) {
        if (missing) console.warn(`\n✗ usbmuxd (${usbmuxLabel()}) に接続できません。USB は使えません (Wi-Fi は使えます)。\n  ${usbHelp()}\n`);
        else console.warn('usbmuxd との接続が切れました:', e.message);
      }
      u.ready = false; u.missing = missing; u.lastErr = missing ? null : e.message;
      u.devices.clear();
      for (const p of this.phones) p.dropCandidate('usb');
      if (changed) broadcastState();
    });
    w.on('attached', d => {
      if (d.type && d.type !== 'USB') return;   // Wi-Fi 同期 (Network) の端末は使わない
      const dev = { id: d.id, udid: d.udid, name: null };
      u.devices.set(d.id, dev);
      console.log(`◎ USB の iPhone を検出 (${d.udid})`);
      this.readUsbName(dev);
      broadcastState();
      this.tick();
    });
    w.on('detached', id => {
      const dev = u.devices.get(id);
      if (!dev) return;
      u.devices.delete(id);
      console.log(`○ USB の iPhone が外れました (${dev.name || dev.udid})`);
      for (const p of this.phones) if (p.udid === dev.udid) { p.dropCandidate('usb'); p.refusedAt = -1; }
      broadcastState();
    });
    w.start();
  },

  // lockdown で DeviceName を読む。挿した直後は応答しないことがあるので何度か試す
  async readUsbName(dev, tries = 4) {
    for (let i = 0; i < tries; i++) {
      if (this.usb.devices.get(dev.id) !== dev) return;
      try {
        const name = await usbmux.lockdownValue(dev.id, 'DeviceName');
        if (typeof name === 'string' && name && this.usb.devices.get(dev.id) === dev) {
          dev.name = name;
          console.log(`  端末名: ${name}`);
          broadcastState();
        }
        return;
      } catch (e) {
        if (i === tries - 1) console.warn(`端末名を読めません (${dev.udid}): ${e.message}`);
        await new Promise(r => setTimeout(r, 1000));
      }
    }
  },

  stopAll() {
    const u = this.usb;
    u.disabled = true;
    clearInterval(this.tickTimer); this.tickTimer = null;
    if (u.watcher) { u.watcher.removeAllListeners(); u.watcher.stop(); u.watcher = null; }
    u.ready = false; u.devices.clear();
    if (this.browser) { this.browser.stop(); this.browser = null; }
    this.cancelPairing();
    for (const p of [...this.phones]) { p.wifiTarget = null; p.dropCandidate('usb'); p.dropCandidate('wifi'); p.disconnect(); }
  },
};

// ---------------------------------------------------------------- 起動
setInterval(() => {
  for (const ws of wssMain.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false; try { ws.ping(); } catch { /* noop */ }
  }
}, 15000).unref();

(async () => {
  const httpServer = http.createServer((req, res) => handleHttp(req, res).catch(e => { console.warn('HTTP:', e.message); if (!res.headersSent) send(res, 500, 'Error'); else res.destroy(); }));
  httpServer.on('upgrade', (req, socket, head) => {
    if (!allowRequest(req)) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    if (!/^\/ws(\?|$)/.test(req.url)) return socket.destroy();
    wssMain.handleUpgrade(req, socket, head, ws => wssMain.emit('connection', ws, req));
  });
  await new Promise((resolve, reject) => httpServer.listen(HTTP_PORT, '0.0.0.0', resolve).on('error', reject));

  hub.load();
  const addrs = lanAddresses();
  console.log('\n=== Mado 起動 ===');
  console.log(`録画の保存先 : ${REC_DIR}`);
  console.log(`録画の仕上げ : ${REMUX ? '普通の mp4 にする' : 'しない (REMUX=off。fMP4 のまま)'}`);
  console.log('\n[PC で開く] ビューアー / 操作ページ');
  console.log(`  http://localhost:${HTTP_PORT}/viewer`);
  if (lanOpen()) for (const a of addrs) console.log(`  http://${a.address}:${HTTP_PORT}/viewer   (${a.name})`);
  console.log(`  OBS ブラウザソース: http://localhost:${HTTP_PORT}/viewer?clean=1`);
  console.log(`\n[iPhone アプリ Mado] USB (usbmuxd) と Wi-Fi の両方を待ち受け中 / Wi-Fi の接続先: ${hub.rep().wifiTarget || '未設定 (NATIVE_CAMERA=192.168.x.x:8765 か、ビューアーの入力欄で指定)'}`);
})().catch(e => {
  console.error('起動に失敗しました:', e.message);
  process.exit(1);
});

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) process.exit(0);
  shuttingDown = true;
  console.log('\n終了中… 録画中のファイルを確定します (もう一度 Ctrl+C で強制終了)');
  hub.stopAll();
  for (const rec of recordings.values()) finalizeRecording(rec, 'サーバー終了');
  setTimeout(() => process.exit(0), 800);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// PC アプリの sidecar として動くときは、親 (アプリ) が落ちて stdin が閉じたら自分も終わる (8080 を握ったまま残らないように)
if (process.env.MADO_EXIT_ON_STDIN_END === '1') {
  process.stdin.on('end', shutdown).on('error', shutdown).resume();
}
