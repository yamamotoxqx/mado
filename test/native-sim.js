#!/usr/bin/env node
// iPhone アプリ Mado の代わりに録画断片を送り、server.js の受信を確かめるテスト。
//   npm run test:native
// 確認: hello/config、init・セグメントの ack、重複 seq、欠けの破棄、切断 → 再接続後の再送、
//       rec-end → 確定 → ffmpeg 再 mux 済み mp4、サーバー再起動をまたいだ続き (cont)、ビューアーへの状態配信、
//       (フェーズ 2) main / preview の 2 本の接続、プレビューの中継と preview-ack、設定の共有 (deviceId ↔ nativeDeviceId)、
//       録画中の設定変更の拒否、撮影情報 (mp4 のメタデータと .json の記録)、
//       録画中に Wi-Fi → USB へ切り替わっても 1 本の mp4 になる (偽 usbmuxd)。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const net = require('net');
const { WebSocketServer, WebSocket } = require('ws');
const { plistEncode, plistDecode } = require('../usbmux');

const ROOT = path.join(__dirname, '..');
const PORT = 18765;
const HTTP_PORT = 18080;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'mado-test-'));
const REC_DIR = path.join(WORK, 'rec');
const DATA_DIR = path.join(WORK, 'data');
const FX = path.join(WORK, 'fx');

let failures = 0;
function ok(cond, msg) { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures++; }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------------------------------------------------------------- 断片を用意
console.log('fMP4 断片を作成 (test/make-fmp4.swift) …');
const mk = spawnSync('swift', [path.join(__dirname, 'make-fmp4.swift'), FX, '6', '1280', '720', '30', 'hevc'], { stdio: ['ignore', 'pipe', 'pipe'] });
if (mk.status !== 0) { console.error(mk.stderr.toString()); process.exit(1); }
const INIT = fs.readFileSync(path.join(FX, 'init.mp4'));
const SEGS = fs.readdirSync(FX).filter(n => n.startsWith('seg-')).sort().map(n => fs.readFileSync(path.join(FX, n)));
console.log(`  init ${INIT.length} B, セグメント ${SEGS.length} 個`);

function frame(kind, header, payload) {
  const h = Buffer.from(JSON.stringify(header));
  const b = Buffer.alloc(5);
  b[0] = kind; b.writeUInt32BE(h.length, 1);
  return Buffer.concat([b, h, payload]);
}

// ---------------------------------------------------------------- 偽 iPhone
const wss = new WebSocketServer({ port: PORT });
let phone = null;               // 今の main 接続
let pvSock = null;              // 今の preview 接続
const inbox = [];               // main で受け取った JSON
const pvInbox = [];             // preview で受け取った JSON
let waiters = [];
wss.on('connection', ws => {
  let role = null;              // 最初のメッセージ {type:'channel'} で決まる
  ws.on('message', (d, bin) => {
    if (bin) return;
    const m = JSON.parse(d);
    if (!role) {
      role = m.type === 'channel' && m.name === 'preview' ? 'preview' : 'main';
      if (role === 'preview') pvSock = ws; else phone = ws;
      if (m.type === 'channel') return;
    }
    if (role === 'preview') { pvInbox.push(m); return; }
    inbox.push(m);
    waiters = waiters.filter(w => !(w.pred(m) && (w.resolve(m), true)));
  });
});
function waitMsg(pred, ms = 5000) {
  const hit = inbox.find(pred);
  if (hit) { inbox.splice(inbox.indexOf(hit), 1); return Promise.resolve(hit); }
  return new Promise((resolve, reject) => {
    const w = { pred, resolve: m => { clearTimeout(t); inbox.splice(inbox.indexOf(m), 1); resolve(m); } };
    const t = setTimeout(() => { waiters = waiters.filter(x => x !== w); reject(new Error('timeout')); }, ms);
    waiters.push(w);
  });
}
async function waitConnection(prev, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (phone && phone !== prev && phone.readyState === WebSocket.OPEN) return phone; await sleep(50); }
  throw new Error('サーバーが接続してこない');
}
const ackOf = (recId, part, key, val) => m => m.type === 'ack' && m.recId === recId && m.part === part && m[key] === val;

// ---------------------------------------------------------------- サーバー
let server = null;
function startServer(extraEnv = {}) {
  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, MDNS: '0', NATIVE_USB: '0', NATIVE_CAMERA: `127.0.0.1:${PORT}`, REC_DIR, DATA_DIR, HTTP_PORT: String(HTTP_PORT), ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', d => process.env.VERBOSE && process.stdout.write('[server] ' + d));
  server.stderr.on('data', d => process.stdout.write('[server:err] ' + d));
}
function stopServer() {
  return new Promise(r => { server.once('exit', r); server.kill('SIGINT'); setTimeout(() => server.kill('SIGINT'), 100); });
}

// ---------------------------------------------------------------- 偽 usbmuxd ([7] 用)
// attachUsb() で USB の iPhone を挿したことにする。Connect 8765 は偽 iPhone (PORT) へのトンネルになる
const MUX_SOCK = path.join(WORK, 'usbmuxd');
const muxListeners = new Set();
const muxConns = new Set();
let muxAttached = false;
function muxPacket(tag, msg) {
  const body = Buffer.from(plistEncode(msg));
  const h = Buffer.alloc(16);
  h.writeUInt32LE(16 + body.length, 0); h.writeUInt32LE(1, 4); h.writeUInt32LE(8, 8); h.writeUInt32LE(tag, 12);
  return Buffer.concat([h, body]);
}
const USB_ATTACHED = { MessageType: 'Attached', DeviceID: 7, Properties: { ConnectionType: 'USB', DeviceID: 7, SerialNumber: 'FAKE-UDID' } };
function startMux() {
  const mux = net.createServer(sock => {
    muxConns.add(sock);
    sock.on('error', () => {});
    sock.on('close', () => { muxConns.delete(sock); muxListeners.delete(sock); });
    let buf = Buffer.alloc(0);
    const onData = d => {
      buf = Buffer.concat([buf, d]);
      if (buf.length < 16 || buf.length < buf.readUInt32LE(0)) return;
      const len = buf.readUInt32LE(0), tag = buf.readUInt32LE(12);
      const msg = plistDecode(buf.subarray(16, len).toString());
      buf = buf.subarray(len);
      if (msg.MessageType === 'Listen') {
        sock.write(muxPacket(tag, { MessageType: 'Result', Number: 0 }));
        muxListeners.add(sock);
        if (muxAttached) sock.write(muxPacket(0, USB_ATTACHED));
      } else if (msg.MessageType === 'Connect') {
        const port = ((msg.PortNumber & 0xff) << 8) | (msg.PortNumber >> 8);
        if (!muxAttached || port !== 8765) { sock.write(muxPacket(tag, { MessageType: 'Result', Number: 3 })); return; }   // lockdown は無し (端末名は読めなくてよい)
        sock.removeListener('data', onData);
        sock.write(muxPacket(tag, { MessageType: 'Result', Number: 0 }));
        const up = net.connect(PORT, '127.0.0.1');
        up.on('error', () => sock.destroy()); up.on('close', () => sock.destroy());
        sock.on('close', () => up.destroy());
        if (buf.length) up.write(buf);
        sock.pipe(up); up.pipe(sock);
      }
    };
    sock.on('data', onData);
  });
  return new Promise(r => mux.listen(MUX_SOCK, () => r(mux)));
}
function attachUsb() { muxAttached = true; for (const l of muxListeners) l.write(muxPacket(0, USB_ATTACHED)); }

function probe(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_type,nb_read_frames:format=duration', '-of', 'json', file]);
  if (r.status !== 0) return null;
  return JSON.parse(r.stdout);
}
async function waitFile(pred, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const f = fs.existsSync(REC_DIR) && fs.readdirSync(REC_DIR).find(n => pred(n) && !n.includes('remux-tmp'));
    if (f) return path.join(REC_DIR, f);
    await sleep(100);
  }
  return null;
}

(async () => {
  // 廃止した Web 版の項目 (previewMode など) や使えない値が残った古い data/config.json でも起動できること
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, 'config.json'), JSON.stringify({
    deviceId: 'browser-camera-id', facing: 'environment', previewMode: 'webrtc', previewBitrate: 1.5, previewFps: 30, jpegQuality: 0.6,
    codec: 'auto', webcam: '540p30', stabilization: 'off',
  }));
  startServer();

  console.log('\n[1] 接続と hello / config');
  let ws = await waitConnection(null);
  ok(true, 'サーバーが NATIVE_CAMERA へ接続した');
  ws.send(JSON.stringify({ type: 'hello', app: 'mado-ios', version: 'test', device: 'Test iPhone', model: 'iPhone12,1', cameras: [] }));
  const cfg = await waitMsg(m => m.type === 'config');
  ok(cfg.config && cfg.config.resolution && cfg.config.stabilization === 'off', `config を受信 (resolution=${cfg.config.resolution}, stabilization=${cfg.config.stabilization})`);
  ok(cfg.config.lensSwitch === 'smooth', `レンズ切り替えの既定は smooth (${cfg.config.lensSwitch})`);
  ok(!('previewMode' in cfg.config) && !('jpegQuality' in cfg.config) && cfg.config.codec === 'hevc' && cfg.config.webcam === '1080p60',
    `古い config.json の Web 版の項目・使えない値は読み飛ばす (codec=${cfg.config.codec}, webcam=${cfg.config.webcam})`);
  ws.send(JSON.stringify({ type: 'config', config: { resolution: '4k', fps: 60, codec: 'hevc', deviceId: 'back-ultrawide', lensSwitch: 'instant' } }));
  await sleep(300);
  const saved = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'config.json'), 'utf8'));
  ok(saved.resolution === '4k' && saved.fps === 60 && saved.nativeDeviceId === 'back-ultrawide' && saved.lensSwitch === 'instant', 'iPhone からの config (lensSwitch 含む) が data/config.json に保存された (カメラは nativeDeviceId)');
  ok(!('deviceId' in saved) && !('previewMode' in saved), 'data/config.json に deviceId (カメラは nativeDeviceId) や Web 版の項目を保存しない');

  // ビューアーから見えるか
  const viewer = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
  const vmsgs = [];
  const vbins = [];
  viewer.on('message', (d, bin) => { if (bin) vbins.push(d); else vmsgs.push(JSON.parse(d)); });
  await new Promise(r => viewer.on('open', r));
  viewer.send(JSON.stringify({ type: 'hello', role: 'viewer' }));
  ws.send(JSON.stringify({ type: 'status', pendingBytes: 1234, actual: { width: 3840, height: 2160, frameRate: 60 } }));
  await sleep(300);
  const srv = [...vmsgs].reverse().find(m => m.type === 'server');
  ok(srv && srv.native && srv.native.connected && srv.native.device === 'Test iPhone', 'ビューアーに接続状態 (native.connected) が届く');
  ok(vmsgs.some(m => m.type === 'native-status' && m.status && m.status.pendingBytes === 1234), 'ビューアーに native-status が届く');

  console.log('\n[1b] プレビュー (2 本目の接続) と操作の転送');
  ok(await waitMsg(m => m.type === 'preview' && m.enabled === true).then(() => true, () => false), 'ビューアーが来たら preview {enabled:true} が届く');
  ok(await waitMsg(m => m.type === 'keyframe').then(() => true, () => false), 'ビューアーが来たらキーフレームを要求される');
  for (let i = 0; i < 50 && !pvSock; i++) await sleep(100);
  ok(!!pvSock, 'サーバーが preview の接続を張った ({type:"channel", name:"preview"})');
  const AU = Buffer.from([0, 0, 0, 1, 0x67, 0x4d, 0x40, 0x1f, 0, 0, 0, 1, 0x68, 0xee, 0, 0, 0, 1, 0x65, 0x88]);
  pvSock.send(frame(3, { pts: 1000, key: false, codec: 'avc1.4D401F', width: 1280, height: 720, lat: 20, net: 3 }, AU));
  pvSock.send(frame(3, { pts: 2000, key: true, codec: 'avc1.4D401F', width: 1280, height: 720, lat: 20, net: 3 }, AU));
  await sleep(300);
  ok(pvInbox.some(m => m.type === 'preview-ack' && m.pts === 2000), 'プレビューのフレームに preview-ack {pts} が返る');
  const vb = vbins.map(b => Buffer.from(b)).filter(b => b[0] === 3);
  const vh = vb.map(b => JSON.parse(b.subarray(5, 5 + b.readUInt32BE(1)).toString()));
  ok(vb.length === 1 && vh[0].pts === 2000 && vh[0].key === true && typeof vh[0].st === 'number', 'ビューアーにはキーフレームから中継される (サーバー時刻 st 付き、その前の差分フレームは捨てる)');
  ok(vb.length === 1 && vb[0].subarray(vb[0].length - AU.length).equals(AU), '中継した映像データが同じ');
  viewer.send(JSON.stringify({ type: 'setConfig', patch: { nativeDeviceId: 'front', torch: true } }));
  const cfg2 = await waitMsg(m => m.type === 'config' && m.config.deviceId === 'front').catch(() => null);
  ok(cfg2 && cfg2.config.torch === true, 'ビューアーで変えたカメラ・ライトが iPhone に config.deviceId / torch として届く');
  viewer.send(JSON.stringify({ type: 'dim', on: true }));
  viewer.send(JSON.stringify({ type: 'record', action: 'start' }));
  ok(await waitMsg(m => m.type === 'dim' && m.on === true).then(() => true, () => false), '「暗くする」が iPhone に届く');
  ok(await waitMsg(m => m.type === 'record' && m.action === 'start').then(() => true, () => false), '録画開始が iPhone に届く');
  ws.send(JSON.stringify({ type: 'status', recording: { recId: 'x', startedAt: Date.now() }, pendingBytes: 0 }));
  await sleep(200);
  vmsgs.length = 0;
  viewer.send(JSON.stringify({ type: 'setConfig', patch: { resolution: '720p', nativeDeviceId: 'back-wide' } }));
  await sleep(300);
  const cfgNow = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'config.json'), 'utf8'));
  ok(vmsgs.some(m => m.type === 'error') && cfgNow.resolution === '4k', '録画中は解像度を変えられない (エラーを返す)');
  ok(cfgNow.nativeDeviceId === 'back-wide', '録画中もカメラの切り替えはできる');
  ws.send(JSON.stringify({ type: 'status', recording: null, pendingBytes: 0 }));
  await sleep(100);

  console.log('\n[2] init とセグメントの ack、重複、欠け');
  const R = 'rec-test-1';
  const INFO = { make: 'Apple', model: 'iPhone 11', app: 'Mado', version: 'test', createdAt: '2026-11-29T10:00:00+09:00',
    camera: 'back-ultrawide', lens: '超広角', zoom: 1, focal35: 13, width: 1280, height: 720, fps: 30, codec: 'hevc' };
  ws.send(frame(1, { recId: R, part: 1, mime: 'video/mp4; codecs="hvc1"', width: 1280, height: 720, fps: 30, info: INFO }, INIT));
  await waitMsg(ackOf(R, 1, 'init', true));
  ok(true, 'init の ack');
  for (let i = 0; i < 3; i++) {
    ws.send(frame(2, { recId: R, part: 1, seq: i, log: [{ type: 'exposure', iso: 100 + i, shutter: '1/60', t: i, at: Date.now() }] }, SEGS[i]));
  }
  for (let i = 0; i < 3; i++) await waitMsg(ackOf(R, 1, 'seq', i));
  ok(true, 'seq 0〜2 の ack');
  const file = await waitFile(n => n.endsWith('.mp4'));
  const sizeBefore = fs.statSync(file).size;
  ws.send(frame(1, { recId: R, part: 1, mime: 'video/mp4', width: 1280, height: 720, fps: 30 }, INIT)); // init の重複
  ws.send(frame(2, { recId: R, part: 1, seq: 1, log: [{ type: 'exposure', iso: 999, t: 1 }] }, SEGS[1])); // セグメントの重複 (記録も取り込まない)
  await waitMsg(ackOf(R, 1, 'init', true));
  await waitMsg(ackOf(R, 1, 'seq', 1));
  await sleep(200);
  ok(fs.statSync(file).size === sizeBefore, '重複した init / seq は ack だけ返して書き込まない');
  ws.send(frame(2, { recId: R, part: 1, seq: 5 }, SEGS[5])); // 欠け (3,4 が無い)
  let gapAck = await waitMsg(ackOf(R, 1, 'seq', 5), 700).catch(() => null);
  ok(!gapAck, '欠けた seq (5) は ack しない');

  console.log('\n[3] 切断 → サーバーが再接続 → 未 ack 分を再送');
  ws.send(frame(2, { recId: R, part: 1, seq: 3 }, SEGS[3]));
  ws.terminate(); // ack を受け取る前に切る想定
  const t0 = Date.now();
  ws = await waitConnection(ws);
  ok(true, `サーバーが再接続した (${Date.now() - t0} ms)`);
  // iPhone の再送手順: init → 未 ack のセグメント → rec-end
  ws.send(frame(1, { recId: R, part: 1, mime: 'video/mp4', width: 1280, height: 720, fps: 30 }, INIT));
  for (let i = 3; i < SEGS.length; i++) ws.send(frame(2, { recId: R, part: 1, seq: i, log: i === 4 ? [{ type: 'lens', camera: 'back-wide', label: '広角', zoomFactor: 2, t: 4 }] : undefined }, SEGS[i]));
  ws.send(JSON.stringify({ type: 'rec-end', recId: R, part: 1, lastSeq: SEGS.length - 1, duration: 6.0, log: [{ type: 'thermal', state: 'fair', t: 5.9 }] }));
  await waitMsg(ackOf(R, 1, 'init', true));
  for (let i = 3; i < SEGS.length; i++) await waitMsg(ackOf(R, 1, 'seq', i));
  ok(true, `seq 3〜${SEGS.length - 1} の ack (3 は重複だった可能性あり)`);
  await waitMsg(ackOf(R, 1, 'end', true), 10000);
  ok(true, 'rec-end の ack');

  console.log('\n[4] 確定した mp4');
  await sleep(1500); // 再 mux を待つ
  const p = probe(file);
  const v = p && p.streams.find(s => s.codec_type === 'video');
  const a = p && p.streams.find(s => s.codec_type === 'audio');
  ok(!!p, `ffprobe で読める: ${path.basename(file)}`);
  ok(v && Number(v.nb_read_frames) === 180, `映像フレーム数 ${v && v.nb_read_frames} (期待 180 = 6 秒 × 30fps、欠けなし)`);
  ok(a && Number(a.nb_read_frames) > 250, `音声あり (${a && a.nb_read_frames} フレーム)`);
  ok(p && Math.abs(Number(p.format.duration) - 6) < 0.5, `長さ ${p && p.format.duration} 秒`);
  const whole = fs.readFileSync(file);
  ok(whole.indexOf('moov') < whole.indexOf('mdat') && whole.indexOf('moof') === -1, '再 mux 済み (moof なし、moov が mdat より前 = faststart)');
  const tags = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', file]).stdout).format.tags || {};
  ok(tags['com.apple.quicktime.model'] === 'iPhone 11' && tags['com.mado.lens'] === '超広角' && tags['com.mado.focal_length_35mm'] === '13'
    && tags['com.apple.quicktime.software'] === 'Mado test' && tags['com.mado.resolution'] === '1280x720',
    `mp4 に撮影情報のメタデータ (機種 ${tags['com.apple.quicktime.model']}, レンズ ${tags['com.mado.lens']}, ${tags['com.mado.focal_length_35mm']}mm)`);
  const re = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-map', '0', '-c', 'copy', '-map_metadata', '0', '-movflags', 'use_metadata_tags', path.join(WORK, 'again.mp4')]);
  const tags2 = re.status === 0 ? JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', path.join(WORK, 'again.mp4')]).stdout).format.tags || {} : {};
  ok(tags2['com.mado.lens'] === '超広角', 'ffmpeg でもう一度 mux しても (-movflags use_metadata_tags) メタデータが残る');
  const jsonFile = file.replace(/\.mp4$/, '.json');
  const J = fs.existsSync(jsonFile) ? JSON.parse(fs.readFileSync(jsonFile, 'utf8')) : null;
  ok(!!J && J.complete === true && J.info.lens === '超広角' && J.duration === 6, `同じ名前の .json がある (${path.basename(jsonFile)})`);
  const types = J ? J.events.map(e => e.type) : [];
  ok(J && J.events.filter(e => e.type === 'exposure').length === 3 && !J.events.some(e => e.iso === 999), '記録: 露出 3 件 (重複セグメントの分は入らない)');
  ok(types.includes('lens') && types.includes('thermal'), '記録: レンズの切り替えと rec-end の分 (発熱) が入る');
  ok(J && J.events.some(e => e.type === 'connection' && e.state === 'lost' && e.by === 'pc') && J.events.some(e => e.type === 'connection' && e.state === 'restored'),
    '記録: PC 側で見た切断と再接続が入る');
  const list = await (await fetch(`http://127.0.0.1:${HTTP_PORT}/api/recordings`)).json();
  const item = list.find(x => x.name === path.basename(file));
  ok(item && item.json === path.basename(jsonFile) && Math.abs(item.duration - 6) < 0.5 && !list.some(x => x.name.endsWith('.json')),
    `/api/recordings に json と長さ (${item && item.duration} 秒) が載り、json 単体は並ばない`);
  const dupEnd = waitMsg(ackOf(R, 1, 'end', true), 2000);
  ws.send(JSON.stringify({ type: 'rec-end', recId: R, part: 1, lastSeq: SEGS.length - 1 }));
  ok(!!(await dupEnd.catch(() => null)), '確定後の rec-end の再送にも ack を返す');

  console.log('\n[5] サーバー再起動をまたいだ続き');
  const R2 = 'rec-test-2';
  ws.send(frame(1, { recId: R2, part: 2, mime: 'video/mp4', width: 1280, height: 720, fps: 30 }, INIT));
  await waitMsg(ackOf(R2, 2, 'init', true));
  for (let i = 0; i < 3; i++) ws.send(frame(2, { recId: R2, part: 2, seq: i }, SEGS[i]));
  for (let i = 0; i < 3; i++) await waitMsg(ackOf(R2, 2, 'seq', i));
  await stopServer();
  ok(true, 'サーバーを停止 (受信済み分は確定される)');
  startServer();
  ws = await waitConnection(ws, 15000);
  ws.send(JSON.stringify({ type: 'hello', app: 'mado-ios', version: 'test', device: 'Test iPhone', model: 'iPhone12,1', cameras: [] }));
  ws.send(frame(1, { recId: R2, part: 2, mime: 'video/mp4', width: 1280, height: 720, fps: 30 }, INIT));
  for (let i = 3; i < SEGS.length; i++) ws.send(frame(2, { recId: R2, part: 2, seq: i }, SEGS[i]));
  ws.send(JSON.stringify({ type: 'rec-end', recId: R2, part: 2, lastSeq: SEGS.length - 1 }));
  for (let i = 3; i < SEGS.length; i++) await waitMsg(ackOf(R2, 2, 'seq', i));
  await waitMsg(ackOf(R2, 2, 'end', true), 10000);
  await sleep(1500);
  const files = fs.readdirSync(REC_DIR).filter(n => n.includes('part2') && n.endsWith('.mp4'));
  ok(files.length === 2, `part2 が 2 ファイル (停止前 + 続き): ${files.join(', ')}`);
  for (const f of files) {
    const q = probe(path.join(REC_DIR, f));
    const vv = q && q.streams.find(s => s.codec_type === 'video');
    ok(vv && Number(vv.nb_read_frames) > 0, `${f}: 映像 ${vv && vv.nb_read_frames} フレーム`);
  }
  // 続きのファイルの先頭は前の GOP を参照するフレームがありデコード数は減るので、パケット数で欠けがないか見る
  const packets = f => Number(JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v', '-show_entries', 'stream=nb_read_packets', '-of', 'json', path.join(REC_DIR, f)]).stdout).streams[0].nb_read_packets);
  const total = files.reduce((n, f) => n + packets(f), 0);
  ok(total === 180, `2 ファイルの映像パケット合計 ${total} (期待 180)`);

  console.log('\n[6] アプリが落ちて欠けた part (recovered)');
  const R3 = 'rec-test-3';
  ws.send(frame(1, { recId: R3, part: 1, mime: 'video/mp4', width: 1280, height: 720, fps: 30, recovered: true }, INIT));
  for (const i of [0, 1, 4, 5]) ws.send(frame(2, { recId: R3, part: 1, seq: i }, SEGS[i])); // 2,3 が失われた
  ws.send(JSON.stringify({ type: 'rec-end', recId: R3, part: 1, lastSeq: 5 }));
  for (const i of [0, 1, 4, 5]) await waitMsg(ackOf(R3, 1, 'seq', i));
  await waitMsg(ackOf(R3, 1, 'end', true), 10000);
  ok(true, '飛びのある seq も ack され、rec-end で確定した');

  console.log('\n[7] 録画中に Wi-Fi → USB へ切り替え (1 本の mp4 になる)');
  viewer.close();
  await stopServer();
  const mux = await startMux();
  const before = new Set(fs.readdirSync(REC_DIR));
  startServer({ NATIVE_USB: '', USBMUXD_SOCKET_ADDRESS: `UNIX:${MUX_SOCK}` });
  ws = await waitConnection(ws, 15000);   // まだ USB が無いので Wi-Fi (NATIVE_CAMERA) で来る
  const wifiWs = ws;
  ws.send(JSON.stringify({ type: 'hello', app: 'mado-ios', version: 'test', device: 'Test iPhone', model: 'iPhone12,1', cameras: [] }));
  const cfgWifi = await waitMsg(m => m.type === 'config');
  const v7 = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
  const v7msgs = [];
  v7.on('message', (d, bin) => { if (!bin) v7msgs.push(JSON.parse(d)); });
  await new Promise(r => v7.on('open', r));
  v7.send(JSON.stringify({ type: 'hello', role: 'viewer' }));
  await sleep(300);
  const lastServer = () => [...v7msgs].reverse().find(m => m.type === 'server');
  ok(lastServer() && lastServer().native.transport === 'wifi', `はじめは Wi-Fi (${lastServer() && lastServer().native.transport})`);
  const R4 = 'rec-test-4';
  ws.send(JSON.stringify({ type: 'status', recording: { recId: R4, startedAt: Date.now() }, pendingBytes: 0 }));
  ws.send(frame(1, { recId: R4, part: 1, mime: 'video/mp4', width: 1280, height: 720, fps: 30 }, INIT));
  await waitMsg(ackOf(R4, 1, 'init', true));
  for (const i of [0, 1]) { ws.send(frame(2, { recId: R4, part: 1, seq: i }, SEGS[i])); await waitMsg(ackOf(R4, 1, 'seq', i)); }
  ws.send(frame(2, { recId: R4, part: 1, seq: 2 }, SEGS[2]));   // ack を待たずに USB を挿す (送り直しで重複するかもしれない)
  attachUsb();
  ws = await waitConnection(wifiWs, 8000);
  ok(true, '録画中でも USB の接続が来た');
  // iPhone の becomeMain: 送信状態を戻し、hello → init → ack の無い断片から送り直す
  ws.send(JSON.stringify({ type: 'hello', app: 'mado-ios', version: 'test', device: 'Test iPhone', model: 'iPhone12,1', cameras: [] }));
  const cfgUsb = await waitMsg(m => m.type === 'config');
  ws.send(JSON.stringify({ type: 'status', recording: { recId: R4, startedAt: Date.now() }, pendingBytes: 0 }));
  ws.send(frame(1, { recId: R4, part: 1, mime: 'video/mp4', width: 1280, height: 720, fps: 30 }, INIT));
  for (let i = 2; i < SEGS.length; i++) ws.send(frame(2, { recId: R4, part: 1, seq: i }, SEGS[i]));
  ws.send(JSON.stringify({ type: 'rec-end', recId: R4, part: 1, lastSeq: SEGS.length - 1 }));
  for (let i = 2; i < SEGS.length; i++) await waitMsg(ackOf(R4, 1, 'seq', i));
  await waitMsg(ackOf(R4, 1, 'end', true), 10000);
  await sleep(300);
  ok(wifiWs.readyState !== WebSocket.OPEN, 'Wi-Fi の main は閉じられた');
  ok(lastServer() && lastServer().native.transport === 'usb', `USB に切り替わった (${lastServer() && lastServer().native.transport})`);
  ok(cfgUsb.config.webcam === cfgWifi.config.webcam && cfgUsb.config.webcam !== '4k30', `ライブ映像の画質は経路で変わらない (${cfgWifi.config.webcam} → ${cfgUsb.config.webcam})`);
  await sleep(1500);   // 再 mux を待つ
  const newFiles = fs.readdirSync(REC_DIR).filter(n => !before.has(n) && !n.includes('remux-tmp'));
  const mp4s = newFiles.filter(n => n.endsWith('.mp4'));
  ok(mp4s.length === 1, `mp4 は 1 本 (${mp4s.join(', ')})`);
  if (mp4s.length === 1) {
    const pk = Number(JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v', '-show_entries', 'stream=nb_read_packets', '-of', 'json', path.join(REC_DIR, mp4s[0])]).stdout).streams[0].nb_read_packets);
    ok(pk === 180, `映像パケット ${pk} (期待 180。欠け・重複なし)`);
    const j = JSON.parse(fs.readFileSync(path.join(REC_DIR, mp4s[0].replace(/\.mp4$/, '.json')), 'utf8'));
    const sw = j.events.find(e => e.type === 'connection' && e.state === 'switched');
    ok(sw && sw.transport === 'usb' && sw.by === 'pc', `撮影の記録に経路の切り替えが残る (${JSON.stringify(sw)})`);
  }
  v7.close();
  await stopServer();
  mux.close(); for (const s of muxConns) s.destroy();
  wss.close();
  console.log(failures ? `\n失敗 ${failures} 件 (作業フォルダ ${WORK})` : '\nすべて成功');
  if (!failures) fs.rmSync(WORK, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})().catch(async e => {
  console.error('\nテスト中断:', e.message);
  if (server) server.kill('SIGKILL');
  process.exit(1);
});
