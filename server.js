#!/usr/bin/env node
/*
 * Mado
 *  - iPhone の Safari で /camera を開くとカメラ映像を送信
 *  - /viewer で低遅延プレビュー (iPhone アプリ: H.264 を WebCodecs で / Web 版: WebRTC・JPEG) と遠隔操作
 *  - 録画は MediaRecorder のフル画質データをサーバーのフォルダへ保存
 *
 * 設定 (環境変数 or コマンドライン引数):
 *   HTTPS_PORT / --https-port  既定 8443  (iPhone はこちら。カメラには HTTPS が必須)
 *   HTTP_PORT  / --http-port   既定 8080  (ビューアー・OBS 用。0 で無効)
 *   REC_DIR    / --rec-dir     既定 ./recordings
 *   DATA_DIR   / --data-dir    既定 ./data  (config.json / native.json)
 *   REMUX      / --remux       既定 auto (ffmpeg があれば録画終了後に faststart 付きで再mux)
 *   NATIVE_CAMERA              ネイティブアプリ (iPhone の Mado) の接続先 "192.168.x.x:8765"
 *   (USB)                      usbmuxd に直接つないで USB の iPhone の 8765 も待ち受ける (usbmux.js)。NATIVE_USB=0 で無効
 *   USBMUXD_SOCKET_ADDRESS     usbmuxd の場所 (既定 macOS/Linux: /var/run/usbmuxd、Windows: 127.0.0.1:27015)
 *   TLS_CERT, TLS_KEY          自前の証明書を使う場合のパス (mkcert 等)
 *   ICE_SERVERS                WebRTC の ICE サーバー (JSON)。LAN 内なら不要
 */
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { WebSocketServer, WebSocket } = require('ws');
const usbmux = require('./usbmux');

// ---------------------------------------------------------------- 設定
function arg(name, envName, def) {
  const i = process.argv.indexOf('--' + name);
  if (i !== -1 && process.argv[i + 1] !== undefined) return process.argv[i + 1];
  if (process.env[envName] !== undefined) return process.env[envName];
  return def;
}

const ROOT = __dirname;
const HTTPS_PORT = parseInt(arg('https-port', 'HTTPS_PORT', '8443'), 10);
const HTTP_PORT = parseInt(arg('http-port', 'HTTP_PORT', '8080'), 10);
const REC_DIR = path.resolve(arg('rec-dir', 'REC_DIR', path.join(ROOT, 'recordings')));
const DATA_DIR = path.resolve(arg('data-dir', 'DATA_DIR', path.join(ROOT, 'data')));
const CERT_DIR = path.join(ROOT, 'cert');
const PUBLIC_DIR = path.join(ROOT, 'public');
const REMUX_OPT = String(arg('remux', 'REMUX', 'auto')).toLowerCase();
let ICE_SERVERS = [];
try { ICE_SERVERS = JSON.parse(process.env.ICE_SERVERS || '[]'); } catch { console.warn('ICE_SERVERS の JSON が不正です。無視します。'); }

const FFMPEG = (() => {
  if (REMUX_OPT === '0' || REMUX_OPT === 'false' || REMUX_OPT === 'off') return null;
  const bin = process.env.FFMPEG_PATH || 'ffmpeg';
  try {
    const r = spawnSync(bin, ['-version'], { stdio: 'ignore' });
    if (r.status === 0) return bin;
  } catch { /* noop */ }
  if (REMUX_OPT !== 'auto') console.warn('ffmpeg が見つからないため再mux は無効です。');
  return null;
})();

fs.mkdirSync(REC_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------------------------------------------------------------- 共有設定 (サーバーが正、ファイルに保存)
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const DEFAULT_CONFIG = {
  deviceId: '',          // 空ならカメラ側の既定 (背面)
  facing: 'environment', // deviceId が見つからない場合のフォールバック
  resolution: '1080p',   // 720p / 1080p / 4k
  fps: 30,               // 24 / 30 / 60
  audio: true,
  codec: 'auto',         // auto / h264 / hevc / vp9
  recBitrate: 0,         // Mbps。0 = 解像度に応じて自動
  previewMode: 'webrtc', // webrtc / jpeg
  previewHeight: 540,    // プレビューの縦解像度 (上限)
  previewBitrate: 1.5,   // Mbps (WebRTC)
  previewFps: 30,        // WebRTC: 上限 fps / JPEG: 送信 fps
  jpegQuality: 0.6,
  stabilization: 'off',  // ネイティブ: off / standard / cinematic
  orientation: 'landscape', // ネイティブ: landscape / portrait
  torch: false,          // ネイティブ: ライト
  nativeDeviceId: 'back-wide', // ネイティブのカメラ (iPhone とは config.deviceId でやりとりする。Web 版の deviceId とは別に持つ)
  webcam: '1080p60',     // ネイティブ: ライブ映像の画質 (SPEC 3.4)
  lensSwitch: 'smooth',  // ネイティブ: 背面レンズの切り替え smooth (ズームでなめらかに) / instant (すぐ。SPEC 3.1)
};
let config = { ...DEFAULT_CONFIG };
try { config = { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) }; } catch { /* first run */ }

const CONFIG_RULES = {
  deviceId: v => typeof v === 'string' && v.length < 512,
  facing: v => ['user', 'environment'].includes(v),
  resolution: v => ['720p', '1080p', '4k'].includes(v),
  fps: v => [15, 24, 25, 30, 48, 50, 60].includes(v),
  audio: v => typeof v === 'boolean',
  codec: v => ['auto', 'h264', 'hevc', 'vp9'].includes(v),
  recBitrate: v => typeof v === 'number' && v >= 0 && v <= 200,
  previewMode: v => ['webrtc', 'jpeg'].includes(v),
  previewHeight: v => [180, 240, 360, 480, 540, 720, 1080].includes(v),
  previewBitrate: v => typeof v === 'number' && v >= 0.1 && v <= 20,
  previewFps: v => [5, 10, 15, 20, 24, 30, 60].includes(v),
  jpegQuality: v => typeof v === 'number' && v >= 0.1 && v <= 1,
  stabilization: v => ['off', 'standard', 'cinematic'].includes(v),
  orientation: v => ['landscape', 'portrait'].includes(v),
  torch: v => typeof v === 'boolean',
  nativeDeviceId: v => /^(back-(ultrawide|wide|tele|auto)|front)$/.test(v),
  webcam: v => ['1080p30', '1080p60', '4k30'].includes(v),
  lensSwitch: v => ['smooth', 'instant'].includes(v),
};
// iPhone アプリの録画中は変えられない項目 (SPEC 4: 設定は 1 つを共有、録画中は変更不可)
const NATIVE_REC_LOCKED = ['resolution', 'fps', 'codec', 'stabilization', 'orientation', 'audio'];
// 古い選択肢 (540p30 / 720p30 / 720p60) が保存されていたら既定に戻す
if (!CONFIG_RULES.webcam(config.webcam)) config.webcam = DEFAULT_CONFIG.webcam;

function applyConfigPatch(patch) {
  const changed = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (CONFIG_RULES[k] && CONFIG_RULES[k](v) && config[k] !== v) { config[k] = v; changed[k] = v; }
  }
  if (Object.keys(changed).length) {
    fs.writeFile(CONFIG_FILE, JSON.stringify(config, null, 2), () => {});
  }
  return changed;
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

// ---------------------------------------------------------------- TLS 証明書
async function loadOrCreateCert() {
  if (process.env.TLS_CERT && process.env.TLS_KEY) {
    return { cert: fs.readFileSync(process.env.TLS_CERT), key: fs.readFileSync(process.env.TLS_KEY), custom: true };
  }
  const certFile = path.join(CERT_DIR, 'cert.pem');
  const keyFile = path.join(CERT_DIR, 'key.pem');
  const metaFile = path.join(CERT_DIR, 'meta.json');
  const ips = lanAddresses().map(a => a.address);
  const host = os.hostname();

  // 既存証明書が今の IP をカバーしていて期限内なら再利用
  try {
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    const covers = ips.every(ip => meta.ips.includes(ip)) && meta.host === host;
    const valid = new Date(meta.notAfter) - Date.now() > 7 * 86400e3;
    if (covers && valid) return { cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) };
  } catch { /* regenerate */ }

  const selfsigned = require('selfsigned');
  const notBefore = new Date(Date.now() - 86400e3);
  const notAfter = new Date(notBefore.getTime() + 800 * 86400e3); // Apple の上限 825 日以内
  const altNames = [
    { type: 2, value: 'localhost' },
    { type: 2, value: host },
    { type: 2, value: host.endsWith('.local') ? host : host + '.local' },
    { type: 7, ip: '127.0.0.1' },
    ...ips.map(ip => ({ type: 7, ip })),
  ];
  const pems = await selfsigned.generate([{ name: 'commonName', value: 'Mado' }], {
    keyType: 'rsa', keySize: 2048, algorithm: 'sha256', notBeforeDate: notBefore, notAfterDate: notAfter,
    extensions: [
      { name: 'basicConstraints', cA: false, critical: true },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames },
    ],
  });
  fs.mkdirSync(CERT_DIR, { recursive: true });
  fs.writeFileSync(certFile, pems.cert);
  fs.writeFileSync(keyFile, pems.private, { mode: 0o600 });
  fs.writeFileSync(metaFile, JSON.stringify({ ips, host, notAfter }, null, 2));
  console.log('自己署名証明書を生成しました:', certFile);
  return { cert: pems.cert, key: pems.private };
}

// ---------------------------------------------------------------- 静的ファイル & API
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.pem': 'application/x-pem-file',
};
const ROUTES = { '/camera': 'camera.html', '/viewer': 'viewer.html' };

function send(res, code, body, headers = {}) {
  res.writeHead(code, { 'Cache-Control': 'no-store', ...headers });
  res.end(body);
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

async function listRecordings() {
  const names = await fsp.readdir(REC_DIR).catch(() => []);
  const set = new Set(names);
  const items = [];
  for (const name of names) {
    if (name.startsWith('.') || name.includes('.remux-tmp') || name.endsWith('.json')) continue;
    const file = path.join(REC_DIR, name);
    const st = await fsp.stat(file).catch(() => null);
    if (!st || !st.isFile()) continue;
    const active = [...recordings.values()].some(r => r.fileName === name && !r.closed);
    const base = name.replace(/\.[^.]+$/, '');
    const json = set.has(base + '.json') ? base + '.json' : null;
    let duration = active ? null : await mp4Duration(file, st.mtimeMs);
    if (duration === null && json && !active) {
      try { const j = JSON.parse(await fsp.readFile(path.join(REC_DIR, json), 'utf8')); if (j.duration > 0) duration = j.duration; } catch { /* noop */ }
    }
    items.push({ name, size: st.size, mtime: st.mtimeMs, active, json, duration });
  }
  items.sort((a, b) => b.mtime - a.mtime);
  return items;
}

function isLoopback(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

function makeHandler(isSecure) {
  return async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname);

    // 旧トップ・旧ビューアーは廃止。/ は iPhone / iPad (?iphone= なし) なら /camera、それ以外は /viewer へ
    if (p === '/' || p === '/index.html') {
      const ua = req.headers['user-agent'] || '';
      const toCamera = /iPhone|iPad|iPod/.test(ua) && !url.searchParams.has('iphone');
      return send(res, 302, '', { Location: (toCamera ? '/camera' : '/viewer') + url.search });
    }
    if (p === '/viewer-web') return send(res, 302, '', { Location: '/viewer' + url.search });

    // カメラページは HTTPS が必須なので HTTP からはリダイレクト
    if (!isSecure && (p === '/camera' || p === '/camera.html')) {
      const host = (req.headers.host || 'localhost').replace(/:\d+$/, '');
      return send(res, 302, '', { Location: `https://${host}:${HTTPS_PORT}/camera` });
    }

    if (p === '/api/info') {
      return sendJson(res, {
        httpsPort: HTTPS_PORT, httpPort: HTTP_PORT, addresses: lanAddresses(), hostname: os.hostname(),
        recDir: REC_DIR, ffmpeg: !!FFMPEG, iceServers: ICE_SERVERS, local: isLoopback(req),
      });
    }
    // 保存先をファイルマネージャーで開く (この PC から開いたビューアーだけ)
    if (p === '/api/open-folder' && req.method === 'POST') {
      if (!isLoopback(req)) return send(res, 403, 'この PC からだけ使えます');
      const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
      try { spawn(cmd, [REC_DIR], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); } catch { /* noop */ }
      return sendJson(res, { ok: true });
    }
    if (p === '/api/recordings') return sendJson(res, await listRecordings().catch(() => []));
    if (p.startsWith('/recordings/')) {
      const name = path.basename(p.slice('/recordings/'.length));
      const disp = url.searchParams.has('download') ? { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` } : {};
      return serveFile(req, res, path.join(REC_DIR, name), disp);
    }
    if (p === '/cert.pem' && fs.existsSync(path.join(CERT_DIR, 'cert.pem'))) {
      return serveFile(req, res, path.join(CERT_DIR, 'cert.pem'), { 'Content-Disposition': 'attachment; filename="mado.pem"' });
    }

    const rel = ROUTES[p] || p.replace(/^\/+/, '');
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, 'Forbidden');
    serveFile(req, res, file);
  };
}

// ---------------------------------------------------------------- リアルタイム (シグナリング / 制御 / JPEG 中継)
const clients = new Map(); // id -> { ws, role }
let cameraId = null;
let cameraStatus = null;

function sendTo(ws, obj) { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); }
function viewerIds() { return [...clients].filter(([, c]) => c.role === 'viewer').map(([id]) => id); }
function broadcastViewers(obj) {
  const s = JSON.stringify(obj);
  for (const c of clients.values()) if (c.role === 'viewer' && c.ws.readyState === WebSocket.OPEN) c.ws.send(s);
}
function camera() { return cameraId && clients.get(cameraId); }
function serverState() {
  return {
    type: 'server', cameraConnected: !!camera() || native.connected, viewers: viewerIds().length, ffmpeg: !!FFMPEG, recDir: REC_DIR,
    native: native.info(),
  };
}
function notifyViewerList() {
  const cam = camera();
  if (cam) sendTo(cam.ws, { type: 'viewers', ids: viewerIds() });
  broadcastViewers(serverState());
  native.sendPreviewEnabled();
}

const wssMain = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
wssMain.on('connection', (ws, req) => {
  const id = crypto.randomUUID();
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (data, isBinary) => {
    const me = clients.get(id);
    // JPEG フレーム (カメラ → 全ビューアー)
    if (isBinary) {
      if (!me || me.role !== 'camera') return;
      for (const c of clients.values()) {
        if (c.role === 'viewer' && c.ws.readyState === WebSocket.OPEN && c.ws.bufferedAmount < 1.5e6) c.ws.send(data, { binary: true });
      }
      return;
    }
    let msg; try { msg = JSON.parse(data); } catch { return; }

    if (msg.type === 'hello') {
      const role = msg.role === 'camera' ? 'camera' : 'viewer';
      if (role === 'camera') {
        const old = camera();
        if (old) { sendTo(old.ws, { type: 'replaced' }); old.role = 'replaced-camera'; }
        cameraId = id;
        cameraStatus = null;
      }
      clients.set(id, { ws, role, ip: req.socket.remoteAddress });
      sendTo(ws, { type: 'welcome', id, role, config, iceServers: ICE_SERVERS });
      if (role === 'viewer') {
        sendTo(ws, serverState());
        if (cameraStatus) sendTo(ws, { type: 'status', status: cameraStatus });
        if (native.status) sendTo(ws, { type: 'native-status', status: native.status, rec: native.recInfo() });
        native.requestKeyframe(); // 途中から来たビューアーは次のキーフレームから表示する
      }
      notifyViewerList();
      return;
    }
    if (!me) return;

    switch (msg.type) {
      case 'signal': { // WebRTC シグナリングの中継
        const target = clients.get(msg.to);
        if (!target) return;
        if (me.role === 'viewer' && msg.to !== cameraId) return;
        sendTo(target.ws, { type: 'signal', from: id, data: msg.data });
        break;
      }
      case 'setConfig': {
        let patch = { ...(msg.patch || {}) };
        if (native.isRecording()) {
          const blocked = Object.keys(patch).filter(k => NATIVE_REC_LOCKED.includes(k) && patch[k] !== config[k]);
          // ライブ映像の 4K30 は録画中は選べない (ほかの画質には変えられる)
          if (patch.webcam === '4k30' && config.webcam !== '4k30') blocked.push('webcam');
          if (blocked.length) {
            for (const k of blocked) delete patch[k];
            sendTo(ws, { type: 'error', message: '録画中は変更できません。止めてから変えてください' });
            sendTo(ws, { type: 'config', config, changed: {}, by: 'server' });
          }
        }
        const changed = applyConfigPatch(patch);
        if (Object.keys(changed).length) {
          for (const c of clients.values()) sendTo(c.ws, { type: 'config', config, changed, by: me.role });
          native.sendConfig();
        }
        break;
      }
      case 'native-connect': { // ビューアーの IP 入力欄から
        if (me.role !== 'viewer') return;
        const t = parseNativeTarget(msg.target);
        if (msg.target && !t) return sendTo(ws, { type: 'error', message: 'IP の形式が正しくありません (例 192.168.1.23)' });
        native.setTarget(t, true);
        broadcastViewers(serverState());
        break;
      }
      case 'record': { // ビューアー → カメラ (iPhone アプリがつながっていればそちら)
        const action = msg.action === 'stop' ? 'stop' : 'start';
        if (native.connected) { native.send({ type: 'record', action }); break; }
        const cam = camera();
        if (!cam) return sendTo(ws, { type: 'error', message: 'カメラが接続されていません' });
        sendTo(cam.ws, { type: 'record', action });
        break;
      }
      case 'keyframe': { // ビューアーがデコードに失敗した / 取りこぼした
        me.needKey = true;
        native.requestKeyframe();
        break;
      }
      case 'dim': { // iPhone の画面を暗くする
        if (me.role === 'viewer') native.send({ type: 'dim', on: msg.on !== false });
        break;
      }
      case 'ping': { // 遅延の目安のための時計合わせ
        sendTo(ws, { type: 'pong', t: msg.t, st: Date.now() });
        break;
      }
      case 'refreshPreview': { // ビューアーが接続のやり直しを要求
        const cam = camera();
        if (cam) sendTo(cam.ws, { type: 'refreshPreview', viewerId: id });
        break;
      }
      case 'status': { // カメラ → ビューアー
        if (me.role !== 'camera') return;
        cameraStatus = msg.status;
        broadcastViewers({ type: 'status', status: cameraStatus });
        break;
      }
      case 'log': {
        console.log(`[${me.role}]`, String(msg.message).slice(0, 500));
        break;
      }
    }
  });

  ws.on('close', () => {
    const me = clients.get(id);
    clients.delete(id);
    if (id === cameraId) {
      cameraId = null; cameraStatus = null;
      broadcastViewers({ type: 'status', status: null });
    }
    if (me) {
      const cam = camera();
      if (me.role === 'viewer' && cam) sendTo(cam.ws, { type: 'viewer-left', id });
      notifyViewerList();
    }
  });
});

// ---------------------------------------------------------------- 録画アップロード
// プロトコル (録画 1 本につき WebSocket 1 本):
//   C→S {type:'start', recId, meta}         S→C {type:'ready', nextSeq, fileName}
//   C→S binary [uint32 BE seq][data...]      S→C {type:'ack', seq, bytes}
//   C→S {type:'end', lastSeq}                S→C {type:'done', fileName, size}
// 接続が切れても recId で再開でき、未 ack のチャンクから再送されます。
const recordings = new Map(); // recId -> rec
const ORPHAN_TIMEOUT = 5 * 60e3;

function safePart(s, max = 40) { return String(s || '').replace(/[^0-9A-Za-z_\-]+/g, '').slice(0, max); }
function stamp(d = new Date()) {
  const z = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}
function uniqueName(base, ext) {
  let name = `${base}.${ext}`; let i = 2;
  while (fs.existsSync(path.join(REC_DIR, name))) name = `${base}_${i++}.${ext}`;
  return name;
}

function createRecording(recId, meta = {}) {
  const ext = ['mp4', 'webm', 'mov'].includes(meta.ext) ? meta.ext : 'mp4';
  const parts = [stamp(meta.startedAt ? new Date(meta.startedAt) : new Date())];
  if (meta.width && meta.height) parts.push(`${meta.width | 0}x${meta.height | 0}`);
  if (meta.fps) parts.push(`${Math.round(meta.fps)}fps`);
  if (meta.segment && meta.segment > 1) parts.push(`part${meta.segment | 0}`);
  if (meta.label) parts.push(safePart(meta.label, 24));
  const fileName = uniqueName(parts.filter(Boolean).join('_'), ext);
  const filePath = path.join(REC_DIR, fileName);
  const rec = {
    recId, fileName, filePath, meta, nextSeq: 0, bytes: 0, closed: false, ws: null, orphanTimer: null,
    stream: fs.createWriteStream(filePath, { flags: 'w' }),
  };
  rec.stream.on('error', e => console.error('書き込みエラー', fileName, e.message));
  recordings.set(recId, rec);
  console.log(`● 録画開始 ${fileName}  (${meta.mimeType || '?'})`);
  return rec;
}

function finalizeRecording(rec, reason) {
  if (rec.closed) return;
  rec.closed = true;
  clearTimeout(rec.orphanTimer);
  rec.stream.end(async () => {
    const mb = (rec.bytes / 1048576).toFixed(1);
    console.log(`■ 録画終了 ${rec.fileName}  ${mb} MB  (${reason})`);
    if (FFMPEG && rec.bytes > 0 && !shuttingDown) await remux(rec).catch(e => console.warn('再mux失敗 (元ファイルはそのまま):', e.message));
    if (rec.onFinalized) { try { rec.onFinalized(); } catch (e) { console.warn(e.message); } }
    const st = await fsp.stat(rec.filePath).catch(() => null);
    sendTo(rec.ws, { type: 'done', fileName: rec.fileName, size: st ? st.size : rec.bytes });
    broadcastViewers({ type: 'recordings-changed' });
    setTimeout(() => recordings.delete(rec.recId), 60e3);
  });
}

// MediaRecorder の出力は duration 情報が無い/断片化 MP4 なので、ストリームコピーで整える (無劣化・高速)
function remux(rec) {
  return new Promise((resolve, reject) => {
    const ext = path.extname(rec.filePath);
    const tmp = rec.filePath.replace(new RegExp(`${ext.replace('.', '\\.')}$`), `.remux-tmp${ext}`);
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-fflags', '+genpts', '-i', rec.filePath, '-map', '0', '-c', 'copy'];
    const meta = Object.entries(rec.metadata || {});
    if (meta.length) {
      // 撮影情報 (SPEC 3.2)。use_metadata_tags で QuickTime の mdta として書く (あとで ffmpeg で再 mux するときも同じ指定で残る)
      args.push('-map_metadata', '0', '-movflags', '+faststart+use_metadata_tags');
      for (const [k, v] of meta) args.push('-metadata', `${k}=${v}`);
    } else if (ext === '.mp4' || ext === '.mov') args.push('-movflags', '+faststart');
    args.push(tmp);
    const p = spawn(FFMPEG, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', code => {
      if (code === 0 && fs.existsSync(tmp) && fs.statSync(tmp).size > 0) {
        fs.renameSync(tmp, rec.filePath); resolve();
      } else {
        fs.rmSync(tmp, { force: true }); reject(new Error(err.trim() || `ffmpeg exit ${code}`));
      }
    });
  });
}

const wssUpload = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 * 1024 });
wssUpload.on('connection', ws => {
  let rec = null;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      if (!rec || rec.closed) return;
      const buf = Buffer.isBuffer(data) ? data : Buffer.concat(data);
      if (buf.length < 4) return;
      const seq = buf.readUInt32BE(0);
      if (seq < rec.nextSeq) return sendTo(ws, { type: 'ack', seq, bytes: rec.bytes }); // 重複
      if (seq > rec.nextSeq) return sendTo(ws, { type: 'ready', nextSeq: rec.nextSeq, fileName: rec.fileName }); // 欠落 → 再送要求
      const chunk = buf.subarray(4);
      rec.nextSeq++;
      rec.bytes += chunk.length;
      const bytesNow = rec.bytes;
      rec.stream.write(chunk, () => sendTo(ws, { type: 'ack', seq, bytes: bytesNow }));
      return;
    }
    let msg; try { msg = JSON.parse(data); } catch { return; }
    if (msg.type === 'start' && typeof msg.recId === 'string' && /^[\w-]{6,80}$/.test(msg.recId)) {
      rec = recordings.get(msg.recId) || createRecording(msg.recId, msg.meta || {});
      if (rec.ws && rec.ws !== ws) try { rec.ws.close(); } catch { /* noop */ }
      rec.ws = ws;
      clearTimeout(rec.orphanTimer);
      if (rec.closed) return sendTo(ws, { type: 'done', fileName: rec.fileName, size: rec.bytes });
      sendTo(ws, { type: 'ready', nextSeq: rec.nextSeq, fileName: rec.fileName });
      broadcastViewers({ type: 'recordings-changed' });
    } else if (msg.type === 'end' && rec) {
      if (rec.nextSeq >= (msg.lastSeq | 0) + 1 || msg.lastSeq < 0) finalizeRecording(rec, '正常終了');
      else rec.pendingEnd = msg.lastSeq; // 念のため (順序保証があるので通常は起きない)
    }
    if (rec && rec.pendingEnd !== undefined && rec.nextSeq >= rec.pendingEnd + 1) finalizeRecording(rec, '正常終了');
  });

  ws.on('close', () => {
    if (rec && !rec.closed && rec.ws === ws) {
      rec.ws = null;
      // 再接続を待ち、来なければ受信済みの分でファイルを確定
      rec.orphanTimer = setTimeout(() => finalizeRecording(rec, '接続断のため受信済み分で確定'), ORPHAN_TIMEOUT);
    }
  });
});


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

function parseNativeTarget(s) {
  const m = /^\s*(?:wss?:\/\/)?([0-9A-Za-z.\-]+|\[[0-9a-fA-F:]+\])(?::(\d{1,5}))?\/?\s*$/.exec(String(s || ''));
  if (!m) return null;
  const port = m[2] ? parseInt(m[2], 10) : 8765;
  if (!(port > 0 && port < 65536)) return null;
  return `${m[1]}:${port}`;
}

// usbmuxd が無いとき (つながらないとき) の案内 (OS ごと)
function usbHelp() {
  switch (process.platform) {
    case 'darwin': return 'Mac の USB の仕組み (usbmuxd) に接続できません。Mac を再起動してください';
    case 'win32': return 'Microsoft Store の「Apple Devices」アプリ (または iTunes) を入れてください';
    default: return 'sudo apt install usbmuxd (Debian / Ubuntu)、sudo dnf install usbmuxd (Fedora) などで入れてください';
  }
}

// iPhone への WebSocket。USB は usbmuxd 経由で iPhone の 8765 に直接つなぐ (target = "usb:<DeviceID>")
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
function nativeMetadata(info) {
  if (!info || typeof info !== 'object') return {};
  const s = v => String(v).replace(/[\r\n]/g, ' ').slice(0, 200);
  const m = { 'com.apple.quicktime.make': 'Apple' };
  if (info.model) m['com.apple.quicktime.model'] = s(info.model);
  m['com.apple.quicktime.software'] = s(`Mado ${info.version || ''}`.trim());
  if (info.createdAt) m['com.apple.quicktime.creationdate'] = s(info.createdAt);
  if (info.lens) m['com.mado.lens'] = s(info.lens);
  if (info.camera) m['com.mado.camera'] = s(info.camera);
  if (info.focal35) m['com.mado.focal_length_35mm'] = s(info.focal35);
  if (info.zoom) m['com.mado.zoom_factor'] = s(info.zoom);
  if (info.width && info.height) m['com.mado.resolution'] = `${info.width | 0}x${info.height | 0}`;
  if (info.fps) m['com.mado.fps'] = s(info.fps);
  if (info.codec) m['com.mado.codec'] = s(info.codec);
  if (info.os) m['com.mado.os'] = s(info.os);
  return m;
}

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
  rec.log.file = rec.fileName;
  rec.log.updatedAt = new Date().toISOString();
  if (final) { rec.log.complete = true; rec.log.closedAt = rec.log.updatedAt; }
  try { fs.writeFileSync(rec.jsonPath, JSON.stringify(rec.log, null, 1)); } catch (e) { console.warn('記録の保存に失敗', e.message); }
}

const native = {
  target: null,       // "host:port"
  ws: null,
  pws: null,          // プレビュー用の接続
  connected: false,
  hello: null,
  status: null,
  pvRetry: null,
  pingTimer: null,
  parts: new Map(),   // `${recId}:${part}` -> rec (createRecording の戻り値 + nextSeq 管理)
  counter: 0,
  lastKeyReq: 0,
  lastRecId: null,
  route: null,        // 今使っている経路: 'usb' | 'wifi'
  wifiTarget: null,   // Wi-Fi の接続先 "host:port" (未設定なら Wi-Fi は待ち受けない)
  cand: { usb: null, wifi: null },   // 接続を試している最中の WebSocket
  tickTimer: null,
  usb: { watcher: null, ready: false, missing: false, lastErr: null, disabled: false, devices: new Map() },   // devices: DeviceID -> {id, udid, name}

  info() {
    const h = this.hello || {};
    const u = this.usb;
    const dev = this.usbDevice();
    // 名前の優先順 (SPEC 3.5): アプリで付けた名前 (hello.device) > USB なら lockdown の端末名 > 'iPhone'
    const usbName = this.route === 'usb' && (u.devices.get(+String(this.target).slice(4)) || {}).name;
    return {
      target: this.connected && this.route !== 'usb' ? this.target : this.wifiTarget, connected: this.connected, device: h.device || usbName || 'iPhone', model: h.model, version: h.version, cameras: h.cameras || [],
      transport: this.route || 'wifi',
      usb: { ready: u.ready, missing: u.missing, disabled: u.disabled || undefined, help: u.missing ? usbHelp() : undefined, error: u.lastErr || undefined, device: dev ? (dev.name || 'iPhone') : undefined },
    };
  },

  // USB でつながっている iPhone (複数あれば最初の 1 台)
  usbDevice() {
    for (const d of this.usb.devices.values()) return d;
    return null;
  },

  isRecording() { return !!(this.connected && this.status && this.status.recording); },

  // USB (iproxy) と Wi-Fi の両方を常に待ち受ける。先につながった方を使い、両方つながれば USB を優先する (SPEC 5)
  load() {
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(NATIVE_FILE, 'utf8')) || {}; } catch { /* 未設定 */ }
    const env = parseNativeTarget(process.env.NATIVE_CAMERA);
    this.wifiTarget = env || parseNativeTarget(saved.target);
    if (env) this.save();
    this.usb.disabled = process.env.NATIVE_USB === '0';   // テストや USB を使わない環境用
    this.startUsb();
    clearInterval(this.tickTimer);
    this.tickTimer = setInterval(() => this.tick(), NATIVE_RETRY_MS);
    this.tick();
  },

  save() {
    fs.writeFile(NATIVE_FILE, JSON.stringify({ target: this.wifiTarget || '' }, null, 2), () => {});
  },

  // Wi-Fi の接続先を変える
  setTarget(target, save) {
    this.wifiTarget = target;
    if (save) this.save();
    this.dropCandidate('wifi');
    if (this.route === 'wifi' && this.connected && this.target !== target) this.disconnect();
    this.tick();
  },

  dropCandidate(route) {
    const w = this.cand[route];
    this.cand[route] = null;
    if (w) { w.removeAllListeners(); w.on('error', () => {}); try { w.terminate(); } catch { /* noop */ } }
  },

  // 2 秒ごと: つながっていなければ両方の経路を試す。Wi-Fi でつながっていて USB が使えるなら USB に切り替える
  tick() {
    const usbOk = !!this.usbDevice() && !this.usb.disabled;
    if (!this.connected) {
      if (usbOk && !this.cand.usb) this.attempt('usb');
      if (this.wifiTarget && !this.cand.wifi) this.attempt('wifi');
    } else if (this.route === 'wifi' && usbOk && !this.cand.usb && this.status && !this.status.recording) {
      this.attempt('usb');   // 録画中は切り替えない。iPhone の状態をまだ受け取っていない接続直後も、録画中かもしれないので待つ
    }
  },

  attempt(route) {
    const dev = route === 'usb' && this.usbDevice();
    const target = route === 'usb' ? dev && `usb:${dev.id}` : this.wifiTarget;
    if (!target) return;
    let ws;
    try { ws = nativeWs(target, 512 * 1024 * 1024); } catch { return; }
    this.cand[route] = ws;
    ws.on('error', e => { if (!this.connected) this._lastErr = e.message; });
    ws.on('close', () => { if (this.cand[route] === ws) this.cand[route] = null; });
    ws.on('open', () => {
      if (this.cand[route] !== ws) return;
      const go = () => { if (this.cand[route] === ws && ws.readyState === WebSocket.OPEN) this.adopt(route, ws, target); };
      // USB を試している最中に Wi-Fi が先に開いたら、少し待って USB を優先する
      if (route === 'wifi' && !this.connected && this.cand.usb && this.cand.usb.readyState === WebSocket.CONNECTING) setTimeout(go, 400);
      else go();
    });
  },

  // この経路を使う。使っていた経路 (Wi-Fi) があれば切り替え、ほかの試行は止める
  adopt(route, ws, target) {
    this.cand[route] = null;
    this.dropCandidate(route === 'usb' ? 'wifi' : 'usb');
    const swap = !!this.ws && this.ws !== ws;
    if (swap) {
      const old = this.ws; this.ws = null;
      old.removeAllListeners(); old.on('error', () => {}); try { old.terminate(); } catch { /* noop */ }
      this.closePreview();
      clearInterval(this.pingTimer);
      console.log(`◎ ${route === 'usb' ? 'USB' : 'Wi-Fi'} に切り替え ${this.label(route, target)}`);
    }
    this.ws = ws; this.route = route; this.target = target;
    ws.isAlive = true;
    ws.removeAllListeners('close');
    ws.send(JSON.stringify({ type: 'channel', name: 'main' }));
    this.connected = true;
    console.log(`◎ ネイティブカメラに接続 ${this.label(route, target)} (${route === 'usb' ? 'USB' : 'Wi-Fi'})`);
    for (const rec of this.parts.values()) {
      clearTimeout(rec.orphanTimer);
      if (!rec.closed && rec.log && rec.lostAt) { logEvents(rec, [{ type: 'connection', state: 'restored', by: 'pc', at: Date.now() }]); rec.lostAt = null; }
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
      if (this.ws !== ws) return;
      this.ws = null;
      console.log(`○ ネイティブカメラから切断 ${this.label(this.route, this.target)}`);
      this.onClosed();
    });
    this.connectPreview();
    broadcastViewers(serverState());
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
      if (changed) broadcastViewers(serverState());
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
      this.dropCandidate('usb');
      if (changed) broadcastViewers(serverState());
    });
    w.on('attached', d => {
      if (d.type && d.type !== 'USB') return;   // Wi-Fi 同期 (Network) の端末は使わない
      const dev = { id: d.id, udid: d.udid, name: null };
      u.devices.set(d.id, dev);
      console.log(`◎ USB の iPhone を検出 (${d.udid})`);
      this.readUsbName(dev);
      broadcastViewers(serverState());
      this.tick();
    });
    w.on('detached', id => {
      const dev = u.devices.get(id);
      if (!dev) return;
      u.devices.delete(id);
      console.log(`○ USB の iPhone が外れました (${dev.name || dev.udid})`);
      if (this.cand.usb) this.dropCandidate('usb');
      broadcastViewers(serverState());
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
          broadcastViewers(serverState());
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
    this.wifiTarget = null;
    this.dropCandidate('usb'); this.dropCandidate('wifi');
    this.disconnect();
  },

  // 今の接続を切る (すぐ tick が繋ぎ直す)
  disconnect() {
    if (this.ws) { const w = this.ws; this.ws = null; w.removeAllListeners(); w.on('error', () => {}); try { w.terminate(); } catch { /* noop */ } }
    this.onClosed();
  },

  // プレビュー用の 2 本目の接続 (main がつながっている間だけ)
  connectPreview() {
    clearTimeout(this.pvRetry); this.pvRetry = null;
    if (!this.connected || !this.target || this.pws) return;
    const ws = nativeWs(this.target, 32 * 1024 * 1024);
    this.pws = ws;
    ws.on('open', () => ws.send(JSON.stringify({ type: 'channel', name: 'preview' })));
    ws.on('message', (data, isBinary) => { if (isBinary) this.onPreview(ws, Buffer.isBuffer(data) ? data : Buffer.concat(data)); });
    ws.on('error', () => {});
    ws.on('close', () => {
      if (this.pws !== ws) return;
      this.pws = null;
      if (this.connected) this.pvRetry = setTimeout(() => this.connectPreview(), 1000);
    });
  },

  closePreview() {
    clearTimeout(this.pvRetry); this.pvRetry = null;
    if (this.pws) { const p = this.pws; this.pws = null; p.removeAllListeners(); p.on('error', () => {}); try { p.terminate(); } catch { /* noop */ } }
  },

  onClosed() {
    const was = this.connected;
    this.connected = false; this.route = null;
    clearInterval(this.pingTimer); this.pingTimer = null;
    this.closePreview();
    this.status = null;
    for (const rec of this.parts.values()) {
      if (rec.closed) continue;
      if (was && rec.log) { logEvents(rec, [{ type: 'connection', state: 'lost', by: 'pc', at: Date.now() }]); rec.lostAt = Date.now(); }
      clearTimeout(rec.orphanTimer);
      rec.orphanTimer = setTimeout(() => finalizeRecording(rec, 'iPhone から長時間届かないため受信済み分で確定'), NATIVE_ORPHAN_TIMEOUT);
    }
    if (was) { broadcastViewers(serverState()); broadcastViewers({ type: 'native-status', status: null }); }
  },

  send(obj) { if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj)); },
  // iPhone へは config.deviceId でカメラを渡す (サーバーでは nativeDeviceId として持つ)
  sendConfig() { this.send({ type: 'config', config: { ...config, deviceId: config.nativeDeviceId } }); },
  // ビューアーが 1 つも無いときはプレビューを止めてもらう (電池・発熱)
  sendPreviewEnabled() { this.send({ type: 'preview', enabled: viewerIds().length > 0 }); },
  requestKeyframe() {
    const now = Date.now();
    if (now - this.lastKeyReq < 500) return;
    this.lastKeyReq = now;
    this.send({ type: 'keyframe' });
  },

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
    return best ? { recId: id, fileName: best.fileName, bytes: best.bytes, totalBytes: total, part: best.native.part, closed: best.closed } : null;
  },

  onJson(msg) {
    switch (msg.type) {
      case 'hello':
        this.hello = msg;
        console.log(`  iPhone: ${msg.device || '?'} (${msg.model || '?'}) Mado ${msg.version || '?'}`);
        this.sendConfig();
        this.sendPreviewEnabled();
        broadcastViewers(serverState());
        break;
      case 'status':
        this.status = msg;
        broadcastViewers({ type: 'native-status', status: msg, rec: this.recInfo() });
        break;
      case 'config': { // iPhone 側で設定を変えた / PC の設定を当てた結果
        const p = { ...(msg.config || {}) };
        if ('deviceId' in p) { p.nativeDeviceId = p.deviceId; delete p.deviceId; }
        const changed = applyConfigPatch(p);
        if (Object.keys(changed).length) {
          for (const c of clients.values()) sendTo(c.ws, { type: 'config', config, changed, by: 'native' });
        }
        break;
      }
      case 'rec-end': this.onRecEnd(msg); break;
      case 'log': console.log('[iPhone]', String(msg.message).slice(0, 500)); break;
    }
  },

  // プレビュー (0x03): 受け取ったことを返し、サーバーの時刻 st を足してビューアーへ
  onPreview(ws, buf) {
    const f = parseNativeFrame(buf);
    if (!f || f.kind !== 0x03 || !f.header) return;
    const h = f.header;
    if (Number.isFinite(h.pts) && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'preview-ack', pts: h.pts }));
    h.st = Date.now();
    const hb = Buffer.from(JSON.stringify(h));
    const head = Buffer.alloc(5);
    head[0] = 0x03; head.writeUInt32BE(hb.length, 1);
    const out = Buffer.concat([head, hb, f.payload]);
    const key = !!h.key;
    for (const c of clients.values()) {
      if (c.role !== 'viewer' || c.ws.readyState !== WebSocket.OPEN) continue;
      if (c.needKey === undefined) c.needKey = true;
      if (!key && c.needKey) continue;
      if (c.ws.bufferedAmount > VIEWER_MAX_BUFFER) { c.needKey = true; this.requestKeyframe(); continue; }
      c.needKey = false;
      c.ws.send(out, { binary: true });
    }
  },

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
  },

  onInit(key, h, part, payload) {
    let rec = this.parts.get(key);
    if (rec && !rec.closed) { // 重複
      if (h.recovered) rec.allowGaps = true;
      return this.send({ type: 'ack', recId: h.recId, part, init: true });
    }
    // 初めて / 確定済みの part に init が来たら (サーバー再起動・長時間切断の続き) 新しいファイルを作る
    const continued = !!rec;
    rec = createRecording(`native-${++this.counter}-${key}`, {
      ext: 'mp4', width: h.width, height: h.height, fps: h.fps, segment: part,
      label: continued ? 'cont' : '', mimeType: h.mime || 'video/mp4',
    });
    rec.native = { recId: h.recId, part };
    rec.nextSeq = null; // 最初に来た seq から受け付ける
    rec.allowGaps = !!h.recovered; // アプリが落ちて iPhone 側で欠けた part は飛びを許す
    // 撮影情報: mp4 のメタデータ (再 mux 時) と同じ名前の .json
    const info = h.info && typeof h.info === 'object' ? h.info : null;
    rec.metadata = nativeMetadata(info);
    rec.jsonPath = rec.filePath.replace(/\.mp4$/, '.json');
    const hello = this.hello || {};
    rec.log = {
      app: 'Mado', format: 1, file: rec.fileName, recId: h.recId, part, continued, recovered: !!h.recovered,
      device: info && info.model || hello.device || hello.model || null, version: info && info.version || hello.version || null,
      info: info || { width: h.width, height: h.height, fps: h.fps }, receivedAt: new Date().toISOString(),
      note: 't はこのファイルの先頭からの秒数、at は iPhone の時刻 (ミリ秒)。by:"pc" の項目は PC 側で記録したもの (t なし)',
      events: [],
    };
    rec.onFinalized = () => writeLog(rec, true);
    writeLog(rec);
    this.parts.set(key, rec);
    rec.bytes += payload.length;
    rec.stream.write(payload, () => this.send({ type: 'ack', recId: h.recId, part, init: true }));
    broadcastViewers({ type: 'recordings-changed' });
  },

  onSegment(key, h, part, payload) {
    const rec = this.parts.get(key);
    const seq = h.seq;
    if (!Number.isInteger(seq) || seq < 0) return;
    if (!rec || rec.closed) return; // init が来ていない (再接続時に init から送り直される)
    if (rec.nextSeq === null) rec.nextSeq = seq;
    if (seq < rec.nextSeq) return this.send({ type: 'ack', recId: h.recId, part, seq }); // 重複は捨てて ack だけ
    if (seq > rec.nextSeq) {
      if (!rec.allowGaps) return; // 欠け。iPhone が未 ack 分を順に送り直すので捨てる
      console.warn(`  ${rec.fileName}: seq ${rec.nextSeq}〜${seq - 1} が iPhone 側で失われています`);
      rec.nextSeq = seq;
    }
    rec.nextSeq++;
    rec.bytes += payload.length;
    if (Array.isArray(h.log)) logEvents(rec, h.log);
    rec.stream.write(payload, () => {
      this.send({ type: 'ack', recId: h.recId, part, seq });
      if (rec.pendingEnd !== undefined && rec.nextSeq > rec.pendingEnd) this.finishPart(rec);
    });
  },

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
  },

  finishPart(rec) {
    if (rec.closed) return;
    this.send({ type: 'ack', recId: rec.native.recId, part: rec.native.part, end: true });
    finalizeRecording(rec, '正常終了');
  },
};

// ---------------------------------------------------------------- 起動
function attachUpgrade(server) {
  server.on('upgrade', (req, socket, head) => {
    const p = new URL(req.url, 'http://x').pathname;
    const wss = p === '/ws' ? wssMain : p === '/upload' ? wssUpload : null;
    if (!wss) return socket.destroy();
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  });
}

setInterval(() => {
  for (const wss of [wssMain, wssUpload]) {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false; try { ws.ping(); } catch { /* noop */ }
    }
  }
}, 15000).unref();

function printQR(text) {
  try { require('qrcode-terminal').generate(text, { small: true }, q => console.log(q)); } catch { /* optional */ }
}

(async () => {
  const tls = await loadOrCreateCert();
  const httpsServer = https.createServer({ cert: tls.cert, key: tls.key }, makeHandler(true));
  attachUpgrade(httpsServer);
  await new Promise((resolve, reject) => httpsServer.listen(HTTPS_PORT, '0.0.0.0', resolve).on('error', reject));

  if (HTTP_PORT > 0) {
    const httpServer = http.createServer(makeHandler(false));
    attachUpgrade(httpServer);
    await new Promise((resolve, reject) => httpServer.listen(HTTP_PORT, '0.0.0.0', resolve).on('error', reject));
  }

  native.load();
  const addrs = lanAddresses();
  const main = addrs[0] ? addrs[0].address : 'localhost';
  console.log('\n=== Mado 起動 ===');
  console.log(`録画の保存先 : ${REC_DIR}`);
  console.log(`再mux(ffmpeg): ${FFMPEG ? '有効' : '無効 (ffmpeg 未検出)'}`);
  console.log('\n[iPhone で開く] カメラ送信ページ');
  for (const a of addrs) console.log(`  https://${a.address}:${HTTPS_PORT}/camera   (${a.name})`);
  console.log('\n[PC で開く] ビューアー / 操作ページ');
  if (HTTP_PORT > 0) for (const a of addrs) console.log(`  http://${a.address}:${HTTP_PORT}/viewer`);
  for (const a of addrs) console.log(`  https://${a.address}:${HTTPS_PORT}/viewer`);
  if (HTTP_PORT > 0) console.log(`  OBS ブラウザソース: http://localhost:${HTTP_PORT}/viewer?clean=1`);
  console.log(`\n[iPhone アプリ Mado] USB (usbmuxd) と Wi-Fi の両方を待ち受け中 / Wi-Fi の接続先: ${native.wifiTarget || '未設定 (NATIVE_CAMERA=192.168.x.x:8765 か、ビューアーの入力欄で指定)'}`);
  console.log('\niPhone のカメラで読み取り:');
  printQR(`https://${main}:${HTTPS_PORT}/camera`);
})().catch(e => {
  console.error('起動に失敗しました:', e.message);
  process.exit(1);
});

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) process.exit(0);
  shuttingDown = true;
  console.log('\n終了中… 録画中のファイルを確定します (もう一度 Ctrl+C で強制終了)');
  native.stopAll();
  for (const rec of recordings.values()) finalizeRecording(rec, 'サーバー終了');
  setTimeout(() => process.exit(0), 800);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
