#!/usr/bin/env node
// iPhone アプリ Mado の代わりに録画断片を送り、server.js の受信を確かめるテスト。
//   npm run test:native
// 確認: hello/config、init・セグメントの ack、重複 seq、欠けの破棄、切断 → 再接続後の再送、
//       rec-end → 確定 → サーバーが自分で仕上げた普通の mp4 (moov が先頭・co64・撮影情報。ffmpeg は使わない。ffprobe・ffmpeg・AVFoundation は確認だけ)、サーバー再起動をまたいだ続き (前のファイルにつなぐ。init が違えば cont)、ビューアーへの状態配信、
//       確定した part の送り直しは 1 本のまま、撮れていない時間のある次の part は -2 の別ファイルで記録に抜けた時間、
//       切れたまま PC で「録画を止める」→ 開き直して届いた残りは前のファイルにつながる、
//       (フェーズ 2) main / preview の 2 本の接続、プレビューの中継と preview-ack、設定の共有 (deviceId ↔ nativeDeviceId)、
//       録画中の設定変更の拒否、撮影情報 (mp4 のメタデータと .json の記録)、
//       録画中に Wi-Fi → USB へ切り替わっても 1 本の mp4 になる (偽 usbmuxd)、
//       Mac のカメラ (role: vcam) だけでもプレビューが流れる・ほかの PC からの vcam は断る・状態の vcam.active、
//       仕上げを止めても (REMUX=off) 先頭が 0 秒のファイルになる (断片の tfdt を書き換える。サーバー再起動をまたいだ続き・古い覚え書きも。issue #19)、
//       tools/fix-recording.js で古い fMP4 を直して仕上げる、0 起点で送る iPhone (今のアプリ)、PC で止めて続きが来ないときの仕上げ。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const net = require('net');
const { WebSocketServer, WebSocket } = require('ws');
const { plistEncode, plistDecode } = require('../usbmux');
const fmp4 = require('../fmp4');
const fakePhone = require('./fake-phone');

const ROOT = path.join(__dirname, '..');
const PORT = 18765;
const HTTP_PORT = 18080;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'mado-test-'));
const REC_DIR = path.join(WORK, 'rec');
const DATA_DIR = path.join(WORK, 'data');
const FX = path.join(WORK, 'fx');
// この PC の IPv4 (ループバック以外)。「ほかの PC から」の vcam をまねる
const lan = Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a.address);

let failures = 0;
function ok(cond, msg) { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures++; }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------------------------------------------------------------- 断片を用意
// iPhone と同じく断片の時刻 (tfdt) は 0 起点でない: 映像は 100 秒から、音声はその少し前から (issue #19)
console.log('fMP4 断片を作成 (test/make-fmp4.swift) …');
const T0 = 100;
const mk = spawnSync('swift', [path.join(__dirname, 'make-fmp4.swift'), FX, '6', '1280', '720', '30', 'hevc', String(T0)], { stdio: ['ignore', 'pipe', 'pipe'] });
if (mk.status !== 0) { console.error(mk.stderr.toString()); process.exit(1); }
const INIT = fs.readFileSync(path.join(FX, 'init.mp4'));
const SEGS = fs.readdirSync(FX).filter(n => n.startsWith('seg-')).sort().map(n => fs.readFileSync(path.join(FX, n)));
console.log(`  init ${INIT.length} B, セグメント ${SEGS.length} 個`);
// 今の iPhone アプリと同じく 0 起点の断片 ([9] 用)
const FX0 = path.join(WORK, 'fx0');
const mk0 = spawnSync('swift', [path.join(__dirname, 'make-fmp4.swift'), FX0, '6', '1280', '720', '30', 'hevc', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
if (mk0.status !== 0) { console.error(mk0.stderr.toString()); process.exit(1); }
const INIT0 = fs.readFileSync(path.join(FX0, 'init.mp4'));
const SEGS0 = fs.readdirSync(FX0).filter(n => n.startsWith('seg-')).sort().map(n => fs.readFileSync(path.join(FX0, n)));
// AVFoundation で開く確認 (QuickTime Player と同じ部品)
const AVF = path.join(WORK, 'avf-check');
const avfBuild = spawnSync('swiftc', ['-O', '-o', AVF, path.join(__dirname, 'avf-check.swift')], { stdio: ['ignore', 'pipe', 'pipe'] });
if (avfBuild.status !== 0) { console.error(avfBuild.stderr.toString()); process.exit(1); }

// 断片のトラックごとのサンプル数 (trun の sample_count の合計)。init の 1 が映像、2 が音声
function sampleCounts(segs) {
  const n = {};
  for (const seg of segs) for (const moof of fmp4.boxes(seg).filter(b => b.type === 'moof')) {
    for (const traf of fmp4.boxes(seg, moof.start + 8, moof.start + moof.size).filter(b => b.type === 'traf')) {
      const kids = fmp4.boxes(seg, traf.start + 8, traf.start + traf.size);
      const tfhd = kids.find(b => b.type === 'tfhd');
      const id = seg.readUInt32BE(tfhd.start + 12);
      for (const t of kids.filter(b => b.type === 'trun')) n[id] = (n[id] || 0) + seg.readUInt32BE(t.start + 12);
    }
  }
  return n;
}
const SENT = sampleCounts(SEGS);

// 送った断片での「映像の最初のフレーム」と「音声の中身 (priming のあと)」の時刻の差 (秒、映像 − 音声)。
// 映像は最小の表示時刻 = tfdt から積んだ DTS + composition offset (trun version 1 は符号付き。ISO 14496-12 の意味どおり)。
// 音声は最初の tfdt + AAC の priming (2112 サンプル)。init の 1 が映像、2 が音声
function srcOffset(init, segs) {
  const ts = fmp4.parseInit(init);
  let vFirst = Infinity, aFirst = Infinity;
  for (const seg of segs) for (const moof of fmp4.boxes(seg).filter(b => b.type === 'moof')) {
    for (const traf of fmp4.boxes(seg, moof.start + 8, moof.start + moof.size).filter(b => b.type === 'traf')) {
      const kids = fmp4.boxes(seg, traf.start + 8, traf.start + traf.size);
      const tfhd = kids.find(b => b.type === 'tfhd');
      const tf = seg.readUIntBE(tfhd.start + 9, 3);
      const id = seg.readUInt32BE(tfhd.start + 12);
      let o = tfhd.start + 16 + (tf & 0x01 ? 8 : 0) + (tf & 0x02 ? 4 : 0);
      const defDur = tf & 0x08 ? seg.readUInt32BE(o) : 0;
      const tfdt = kids.find(b => b.type === 'tfdt');
      let dts = Number(seg[tfdt.start + 8] === 1 ? seg.readBigUInt64BE(tfdt.start + 12) : seg.readUInt32BE(tfdt.start + 12));
      if (id === 2) { aFirst = Math.min(aFirst, (dts + 2112) / ts.get(2)); continue; }
      for (const t of kids.filter(b => b.type === 'trun')) {
        let q = t.start + 8;
        const ver = seg[q], rf = seg.readUIntBE(q + 1, 3), n = seg.readUInt32BE(q + 4);
        q += 8 + (rf & 0x01 ? 4 : 0) + (rf & 0x04 ? 4 : 0);
        for (let i = 0; i < n; i++) {
          const du = rf & 0x100 ? seg.readUInt32BE((q += 4) - 4) : defDur;
          if (rf & 0x200) q += 4;
          if (rf & 0x400) q += 4;
          const ct = rf & 0x800 ? (ver === 1 ? seg.readInt32BE((q += 4) - 4) : seg.readUInt32BE((q += 4) - 4)) : 0;
          vFirst = Math.min(vFirst, (dts + ct) / ts.get(1));
          dts += du;
        }
      }
    }
  }
  return vFirst - aFirst;
}
const SRC_OFF = srcOffset(INIT, SEGS);
const SRC_OFF0 = srcOffset(INIT0, SEGS0);
// 仕上げた mp4 で、映像・音声の最初のフレームの表示時刻 (ffprobe の best_effort_timestamp。編集リストを通した時刻)
function firstFrameTimes(file) {
  const first = s => {
    const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', `${s}:0`, '-read_intervals', '%+1', '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'csv=p=0', file]);
    const l = r.stdout.toString().split('\n').find(x => x.trim() !== '' && x.trim() !== 'N/A');
    return l === undefined ? NaN : Number(l.split(',')[0]);
  };
  return { v: first('v'), a: first('a') };
}

function frame(kind, header, payload) {
  const h = Buffer.from(JSON.stringify(header));
  const b = Buffer.alloc(5);
  b[0] = kind; b.writeUInt32BE(h.length, 1);
  return Buffer.concat([b, h, payload]);
}

// ---------------------------------------------------------------- 偽 iPhone
// Wi-Fi は鍵で暗号化した接続 (SPEC 4.1)。鍵は最初から保存してあることにする (ペアリングは test/pairing-sim.js)
const PHONE = { id: 'fake-iphone', name: 'Test iPhone', keys: new Map() };
let wss = null;
let phone = null;               // 今の main 接続
let pvSock = null;              // 今の preview 接続
const inbox = [];               // main で受け取った JSON
const pvInbox = [];             // preview で受け取った JSON
let waiters = [];
function onPhoneConnection(ws) {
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
}
// 偽 iPhone の待ち受けを開く・閉じる (閉じているあいだはサーバーからつながらない = iPhone のアプリを閉じた)
function listenPhone() { wss = new WebSocketServer({ port: PORT }); wss.on('connection', ws => fakePhone.accept(ws, PHONE, onPhoneConnection)); }
function closePhone() {
  for (const c of wss.clients) c.terminate();
  return new Promise(r => wss.close(r));
}
listenPhone();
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
// 先頭の時刻と長さ (format)
function times(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=start_time,duration', '-of', 'json', file]);
  if (r.status !== 0) return null;
  const f = JSON.parse(r.stdout).format;
  return { start: Number(f.start_time), duration: Number(f.duration) };
}
// 映像のパケットの pts (ファイルの並び = デコード順) と dts
function videoPackets(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'packet=pts_time,dts_time', '-of', 'json', file]);
  return r.status === 0 ? JSON.parse(r.stdout).packets.map(p => ({ pts: Number(p.pts_time), dts: Number(p.dts_time) })) : [];
}
// 時刻が飛ばず・戻らず続いているか: dts が増え続け、pts を並べた間隔が 1 フレーム程度
function continuous(file) {
  const pk = videoPackets(file);
  const dtsBack = pk.slice(1).some((p, i) => !(p.dts > pk[i].dts));
  const pts = pk.map(p => p.pts).sort((a, b) => a - b);
  const maxGap = Math.max(...pts.slice(1).map((t, i) => t - pts[i]));
  return { n: pk.length, dtsBack, maxGap };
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

// サーバー (fmp4.finalize) が仕上げた mp4 の確認。ffprobe・ffmpeg・AVFoundation は確かめるためだけに使う
function checkFinal(file, label, { secs = 6, video = SENT[1], audio = SENT[2], tags = null, src = SRC_OFF, truth = 0.125 } = {}) {
  const buf = fs.readFileSync(file);
  const top = fmp4.boxes(buf).map(b => b.type);
  ok(top[0] === 'ftyp' && top[1] === 'moov' && top.includes('mdat') && !top.includes('moof'), `${label}: 普通の mp4 (${top.join(' ')})`);
  ok(buf.indexOf('co64') > 0 && buf.indexOf('stco') < 0 && buf.indexOf('mvex') < 0 && buf.indexOf('hlsf') < 0, `${label}: チャンクの位置は co64 (4GB を超えても入る)、mvex は無い`);
  const t = times(file);
  ok(t && Math.abs(t.start) < 0.01 && Math.abs(t.duration - secs) < 0.3, `${label}: ffprobe で先頭 ${t && t.start} 秒・長さ ${t && t.duration} 秒 (送ったのは ${secs} 秒)`);
  const r = spawnSync('ffprobe', ['-v', 'error', '-count_packets', '-show_entries', 'stream=codec_type,nb_read_packets,start_time', '-of', 'json', file]);
  const st = r.status === 0 ? JSON.parse(r.stdout).streams : [];
  const v = st.find(x => x.codec_type === 'video'), a = st.find(x => x.codec_type === 'audio');
  ok(v && Number(v.nb_read_packets) === video && a && Number(a.nb_read_packets) === audio,
    `${label}: 映像 ${v && v.nb_read_packets} / 音声 ${a && a.nb_read_packets} サンプル (送ったのは ${video} / ${audio})`);
  // 音ずれ: 撮った時刻どおり (make-fmp4 は映像を音声の 0.125 秒あとから、0 起点のものは同時に撮る) と、
  // 送った断片の (映像の最初の表示時刻) − (音声の tfdt + priming) どおりを、最初のフレームどうしで比べる
  const want = src;
  const ff = firstFrameTimes(file);
  ok(Math.abs(ff.v - ff.a - want) < 0.001 && Math.abs(ff.v - ff.a - truth) < 0.002,
    `${label}: 映像の最初のフレームは音声の中身の ${(ff.v - ff.a).toFixed(4)} 秒あと (送った断片では ${want.toFixed(4)}・撮ったのは ${truth}。音ずれなし)`);
  const dec = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'null', '-']);
  ok(dec.status === 0 && dec.stderr.toString().trim() === '', `${label}: ffmpeg でデコードしてエラーなし${dec.stderr.length ? ` (${dec.stderr.toString().slice(0, 200)})` : ''}`);
  if (tags) {
    const got = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', file]).stdout).format.tags || {};
    const miss = Object.entries(tags).filter(([k, val]) => got[k] !== val);
    ok(!miss.length, `${label}: 撮影情報のタグ ${Object.keys(tags).length} 個が ffprobe の format_tags に出る${miss.length ? ` (違う: ${JSON.stringify(miss)} / ${JSON.stringify(got)})` : ''}`);
  }
  const avf = spawnSync(AVF, [file]);
  const A = avf.status === 0 ? JSON.parse(avf.stdout) : null;
  const av = A && A.tracks && A.tracks.find(x => x.type === 'vide');
  ok(A && !A.error && Math.abs(A.duration - secs) < 0.3 && av && av.samples === video && av.readerOK && A.firstFrame && A.lastFrame,
    `${label}: AVFoundation で長さ ${A && A.duration && A.duration.toFixed(3)} 秒・映像 ${av && av.samples} サンプル・最初と最後のフレームが読める${A && A.error ? ` (${A.error})` : ''}`);
  ok(A && A.frames === video && A.badFrames && !A.badFrames.length,
    `${label}: AVFoundation で映像の全 ${A && A.frames} フレームを表示時刻ちょうどで画像にできる (シークしても出ない所が無い)${A && A.badFrames && A.badFrames.length ? ` (出ない: ${A.badFrames.slice(0, 8).map(t => t.toFixed(3)).join(', ')})` : ''}`);
  const aa = A && A.tracks && A.tracks.find(x => x.type === 'soun');
  const avOff = av && aa ? av.contentStart - aa.contentStart : NaN;
  ok(Math.abs(avOff - want) < 0.001, `${label}: AVFoundation でも映像は音声の中身の ${avOff.toFixed(4)} 秒あと (送った断片どおり)`);
}

(async () => {
  // 廃止した Web 版の項目 (previewMode など) や使えない値が残った古い data/config.json でも起動できること
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, 'config.json'), JSON.stringify({
    deviceId: 'browser-camera-id', facing: 'environment', previewMode: 'webrtc', previewBitrate: 1.5, previewFps: 30, jpegQuality: 0.6,
    codec: 'auto', webcam: '540p30', stabilization: 'off',
  }));
  fs.writeFileSync(path.join(DATA_DIR, 'native.json'), JSON.stringify({ target: '', known: [fakePhone.savedEntry(PHONE, { lastIp: '127.0.0.1' })] }));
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

  console.log('\n[1c] Wi-Fi のときのライブ映像 (この偽 iPhone は Wi-Fi でつながっている。SPEC 3.4)');
  {
    const cfgFile = () => JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'config.json'), 'utf8'));
    const setWebcam = async v => { vmsgs.length = 0; viewer.send(JSON.stringify({ type: 'setConfig', patch: { webcam: v } })); await sleep(300); };
    await setWebcam('720p30');
    await setWebcam('1080p60');
    ok(cfgFile().webcam === '1080p60' && !vmsgs.some(m => m.type === 'error'), 'Wi-Fi で録画していないときは 1080p60 を選べる');
    await setWebcam('4k30');
    ok(cfgFile().webcam === '1080p60' && vmsgs.some(m => m.type === 'error' && /4K30/.test(m.message)), 'Wi-Fi では 4K30 は選べない (今まで通り)');
    ws.send(JSON.stringify({ type: 'status', recording: { recId: 'y', startedAt: Date.now() }, pendingBytes: 0 }));
    await sleep(200);
    await setWebcam('1080p30');
    await setWebcam('1080p60');
    ok(vmsgs.some(m => m.type === 'error' && /1080p60/.test(m.message)), 'Wi-Fi で録画中は 1080p60 を選べない');
    ws.send(JSON.stringify({ type: 'status', recording: null, pendingBytes: 0 }));
    await sleep(200);
    await setWebcam('1080p60');
    ok(cfgFile().webcam === '1080p60', '録画を止めたあとは 1080p60 に戻せる (config.webcam は選んだ画質)');
    // 録画の開始・停止だけでは config.webcam は変わらない (自動で下げるのは iPhone の中だけ)
    ws.send(JSON.stringify({ type: 'status', recording: { recId: 'z', startedAt: Date.now() }, pendingBytes: 0 }));
    await sleep(200);
    const during = cfgFile().webcam;
    ws.send(JSON.stringify({ type: 'status', recording: null, pendingBytes: 0 }));
    await sleep(200);
    ok(during === '1080p60' && cfgFile().webcam === '1080p60', `録画の開始・停止で config.webcam は 1080p60 のまま (${during} → ${cfgFile().webcam})`);

    // 下げる規則と注意書き: iPhone (Swift) とビューアー (JS) が全部の組み合わせで同じ答えか
    const vm = require('vm');
    const ctx = { window: { MadoLangSetting: 'ja' }, location: { search: '' }, navigator: { language: 'ja' }, document: { documentElement: {} }, URLSearchParams };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/strings.js'), 'utf8') + fs.readFileSync(path.join(ROOT, 'public/common.js'), 'utf8'), ctx);
    const Cj = ctx.window.CamCommon;
    const js = s => ({ live: Cj.liveState(s.q, { wifi: s.wifi, recording: s.rec, hot: s.hot }).quality, note: Cj.liveNote(s.q, { wifi: s.wifi, recording: s.rec, hot: s.hot }) });
    const w = js({ q: '1080p60', wifi: true, rec: false, hot: false });
    const wr = js({ q: '1080p60', wifi: true, rec: true, hot: false });
    ok(w.live === '1080p60' && !w.note, 'ビューアー: Wi-Fi・録画していない 1080p60 はそのまま');
    ok(wr.live === '1080p30' && wr.note === '録画が終わると 1080p60 に戻ります', `ビューアー: Wi-Fi で録画を始めると 1080p30、注意書き「${wr.note}」`);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mado-live-'));
    // つながっていないあいだに変えた項目だけ iPhone の値を残す (SPEC 4)
    {
      const sm = path.join(dir, 'settings-merge');
      const c = spawnSync('swiftc', ['-o', sm, path.join(__dirname, 'settings-merge.swift'), path.join(ROOT, 'ios/Mado/Recording/RecSettings.swift')], { stdio: ['ignore', 'pipe', 'pipe'] });
      const lines = c.status === 0 ? spawnSync(sm).stdout.toString().trim().split('\n') : [`NG コンパイルできない ${String(c.stderr).slice(0, 300)}`];
      for (const l of lines) ok(l.startsWith('ok '), `つながっていないあいだの変更: ${l.replace(/^\w+ /, '')}`);
    }
    // ガイド線の位置と水平の傾き (SPEC 8.1)
    {
      const gr = path.join(dir, 'guide-rule');
      const c = spawnSync('swiftc', ['-o', gr, path.join(__dirname, 'guide-rule.swift'), path.join(ROOT, 'ios/Mado/Camera/GuideMath.swift')], { stdio: ['ignore', 'pipe', 'pipe'] });
      const lines = c.status === 0 ? spawnSync(gr).stdout.toString().trim().split('\n') : [`NG コンパイルできない ${String(c.stderr).slice(0, 600)}`];
      ok(lines.length > 15, `ガイド線と水平: ${lines.length} 件を確認`);
      for (const l of lines) ok(l.startsWith('ok '), `ガイド線と水平: ${l.replace(/^\w+ /, '')}`);
    }
    // ズームの計算 (SPEC 3.1)
    {
      const zr = path.join(dir, 'zoom-rule');
      const c = spawnSync('swiftc', ['-o', zr, path.join(__dirname, 'zoom-rule.swift'), path.join(ROOT, 'ios/Mado/Camera/ZoomMath.swift'), path.join(ROOT, 'ios/Mado/Recording/RecSettings.swift')], { stdio: ['ignore', 'pipe', 'pipe'] });
      const lines = c.status === 0 ? spawnSync(zr).stdout.toString().trim().split('\n') : [`NG コンパイルできない ${String(c.stderr).slice(0, 600)}`, '[]'];
      const rows = JSON.parse(lines.pop());
      for (const l of lines) ok(l.startsWith('ok '), `ズーム: ${l.replace(/^\w+ /, '')}`);
      const bad = rows.find(r => Cj.zoomNext(r.f, r.up, r.min, 5) !== r.next || Cj.zoomLabel(r.f) !== r.label);
      const n = (f, up) => (rows.find(r => r.f === f && r.up === up && r.min === 0.5) || {}).next;
      ok(rows.length > 100 && !bad, `ズーム: ＋− の次の値と表示が iPhone とビューアーで全 ${rows.length} 通り一致${bad ? ` (違い ${JSON.stringify(bad)})` : ''}`);
      ok(n(2.4, true) === 2.5 && n(2.5, true) === 3 && n(2.4, false) === 2 && n(1, false) === 0.5 && n(0.5, true) === 1, 'ズーム: 2.4→2.5→3、2.4→2、1→0.5→1');
    }
    fs.copyFileSync(path.join(__dirname, 'live-rule.swift'), path.join(dir, 'main.swift'));
    const bin = path.join(dir, 'live-rule');
    const cc = spawnSync('swiftc', ['-o', bin, path.join(ROOT, 'ios/Mado/Recording/RecSettings.swift'), path.join(ROOT, 'ios/Mado/UI/Strings.swift'), path.join(dir, 'main.swift')], { stdio: ['ignore', 'pipe', 'pipe'] });
    if (cc.status !== 0) ok(false, `iPhone の規則をコンパイルできない: ${String(cc.stderr).slice(0, 300)}`);
    else {
      const all = JSON.parse(spawnSync(bin).stdout.toString());
      const rows = all.live;
      // カメラを動かす形式 (録画していないあいだ。PreviewQuality.captureMode / common.js の captureMode)
      const cjs = r => { const m = Cj.captureMode(r.q, r.resolution, r.fps); return m ? `${m.resolution}${m.fps}` : ''; };
      const cdiff = all.capture.filter(r => cjs(r) !== r.camera);
      ok(all.capture.length === 45 && !cdiff.length, `カメラの形式の規則が iPhone とビューアーで全 ${all.capture.length} 通り一致${cdiff.length ? ` (違い: ${JSON.stringify(cdiff[0])} / JS ${cjs(cdiff[0])})` : ''}`);
      const cam = (q, resolution, fps) => all.capture.find(r => r.q === q && r.resolution === resolution && r.fps === fps).camera;
      ok(cam('1080p60', '1080p', 30) === '1080p60' && cam('720p60', '720p', 30) === '1080p60' && cam('1080p30', '720p', 30) === '1080p30'
        && cam('1080p60', '4k', 30) === '1080p60' && cam('1080p30', '1080p', 24) === '1080p30' && cam('4k30', '1080p', 60) === '4k30'
        && cam('1080p60', '4k', 60) === '' && cam('1080p30', '1080p', 30) === '',
        'カメラの形式: 1080p30+1080p60→1080p60 / 720p30+720p60→1080p60 / 720p30+1080p30→1080p30 / 4K30+1080p60→1080p60 / 1080p24+1080p30→1080p30 / 1080p60+4K30→4K30 / 4K60+1080p60・1080p30+1080p30 は変えない');
      // ビューアーの「実際は … で撮っています」: 録画していないあいだにライブ映像のために上げた形式なら出さない。録画中は出す
      const cfg = { resolution: '1080p', fps: 30, webcam: '1080p60', nativeDeviceId: 'back-wide' };
      const st60 = { actual: { width: 1920, height: 1080, frameRate: 60 }, recording: null, transport: 'usb', thermal: 'nominal', preview: { quality: '1080p60' } };
      ok(!Cj.modeWarnings(cfg, st60, []).length, 'ビューアー: 録画 1080p30 + ライブ映像 1080p60 で実際 1080p60 → 注意を出さない');
      ok(Cj.modeWarnings(cfg, { ...st60, recording: { recId: 'x' } }, []).length === 1, 'ビューアー: 録画中に実際 1080p60 なら注意を出す');
      ok(Cj.modeWarnings(cfg, { ...st60, preview: { quality: '1080p30' } }, []).length === 1, 'ビューアー: ライブ映像が 1080p30 に下がっているのに実際 1080p60 なら注意を出す');
      const diff = rows.filter(r => { const j = js(r); return j.live !== r.live || j.note !== r.note; });
      ok(rows.length === 40 && !diff.length, `iPhone とビューアーの規則・文言が全 ${rows.length} 通りで一致${diff.length ? ` (違い: ${JSON.stringify(diff[0])} / JS ${JSON.stringify(js(diff[0]))})` : ''}`);
      const swr = rows.find(r => r.q === '1080p60' && r.wifi && r.rec && !r.hot);
      const sw = rows.find(r => r.q === '1080p60' && r.wifi && !r.rec && !r.hot);
      ok(sw.live === '1080p60' && swr.live === '1080p30', 'iPhone: Wi-Fi で 1080p60、録画中は 1080p30、止めると 1080p60');
      const s4 = rows.find(r => r.q === '4k30' && !r.wifi && r.rec && !r.hot), sh = rows.find(r => r.q === '1080p60' && !r.wifi && !r.rec && r.hot);
      const s4w = rows.find(r => r.q === '4k30' && r.wifi && !r.rec && !r.hot), s4wr = rows.find(r => r.q === '4k30' && r.wifi && r.rec && !r.hot);
      ok(s4.note === '録画が終わると 4K30 に戻ります' && s4w.note === '有線にすると 4K30 に戻ります' && s4wr.note === '有線で録画していないときに 4K30 に戻ります' && sh.note === 'iPhone が冷えると 1080p60 に戻ります',
        '注意書き: 有線で録画中の 4K30 / Wi-Fi の 4K30 / Wi-Fi で録画中の 4K30 / 高温');
    }
    fs.rmSync(dir, { recursive: true, force: true });
    // ここで iPhone に届いた config は、あとの確認 ([7] の経路の切り替え) で拾わないように捨てる
    for (let i = inbox.length - 1; i >= 0; i--) if (inbox[i].type === 'config') inbox.splice(i, 1);
  }

  console.log('\n[1d] Mac のカメラ (role: vcam) だけでもライブ映像が流れる');
  {
    viewer.close();
    ok(await waitMsg(m => m.type === 'preview' && m.enabled === false).then(() => true, () => false), 'ビューアーがいなくなると preview {enabled:false}');
    inbox.length = 0;
    const vcam = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
    const cmsgs = [], cbins = [];
    vcam.on('message', (d, bin) => { if (bin) cbins.push(Buffer.from(d)); else cmsgs.push(JSON.parse(d)); });
    await new Promise(r => vcam.on('open', r));
    vcam.send(JSON.stringify({ type: 'hello', role: 'vcam' }));
    ok(await waitMsg(m => m.type === 'preview' && m.enabled === true).then(() => true, () => false), 'vcam だけでも preview {enabled:true} (エンコードを続ける)');
    ok(await waitMsg(m => m.type === 'keyframe').then(() => true, () => false), 'vcam が来たらキーフレームを要求する');
    await sleep(200);
    const srv = [...cmsgs].reverse().find(m => m.type === 'server');
    ok(srv && srv.vcam && srv.vcam.active === true && srv.viewers === 0, `状態に vcam.active が出る (viewers は ${srv && srv.viewers} のまま)`);
    pvSock.send(frame(3, { pts: 3000, key: false, codec: 'avc1.4D401F', width: 1280, height: 720, lat: 20, net: 3 }, AU));
    pvSock.send(frame(3, { pts: 4000, key: true, codec: 'avc1.4D401F', width: 1280, height: 720, lat: 20, net: 3 }, AU));
    pvSock.send(frame(3, { pts: 5000, key: false, codec: 'avc1.4D401F', width: 1280, height: 720, lat: 20, net: 3 }, AU));
    await sleep(300);
    const ch = cbins.filter(b => b[0] === 3).map(b => JSON.parse(b.subarray(5, 5 + b.readUInt32BE(1)).toString()));
    ok(ch.length === 2 && ch[0].pts === 4000 && ch[0].key && ch[1].pts === 5000 && typeof ch[0].st === 'number', `vcam にもキーフレームから中継される (${ch.map(h => h.pts).join(', ')})`);
    if (lan.length) {
      const far = new WebSocket(`ws://${lan[0]}:${HTTP_PORT}/ws`);
      const closed = new Promise(r => far.on('close', code => r(code)));
      far.on('open', () => far.send(JSON.stringify({ type: 'hello', role: 'vcam' })));
      far.on('error', () => {});
      const code = await Promise.race([closed, sleep(3000).then(() => 'timeout')]);
      ok(code === 4003, `ほかのアドレス (${lan[0]}) からの vcam は断る (${code})`);
    } else ok(true, '(LAN のアドレスが無いので、ほかの PC からの vcam の確認は省略)');
    // iPhone がつながり直す (新しい main の hello と preview の channel)。vcam はつながったまま
    {
      const oldPv = pvSock;
      const before = cbins.length;
      phone.terminate();
      ws = await waitConnection(ws, 15000);
      ws.send(JSON.stringify({ type: 'hello', app: 'mado-ios', version: 'test', device: 'Test iPhone', model: 'iPhone12,1', cameras: [] }));
      const t0 = Date.now();
      while ((pvSock === oldPv || !pvSock || pvSock.readyState !== WebSocket.OPEN) && Date.now() - t0 < 8000) await sleep(50);
      ok(pvSock !== oldPv, 'iPhone がつながり直すと preview の接続も張り直す');
      ok(await waitMsg(m => m.type === 'keyframe').then(() => true, () => false), 'preview がつながり直したらキーフレームを要求する (vcam がいるため)');
      await sleep(200);
      const srv2 = [...cmsgs].reverse().find(m => m.type === 'server');
      ok(srv2 && srv2.cameraConnected === true, 'vcam にも cameraConnected: true が届く');
      pvSock.send(frame(3, { pts: 6000, key: false, codec: 'avc1.4D401F', width: 1280, height: 720, lat: 20, net: 3 }, AU));
      pvSock.send(frame(3, { pts: 7000, key: true, codec: 'avc1.4D401F', width: 1280, height: 720, lat: 20, net: 3 }, AU));
      pvSock.send(frame(3, { pts: 8000, key: false, codec: 'avc1.4D401F', width: 1280, height: 720, lat: 20, net: 3 }, AU));
      await sleep(300);
      const ch2 = cbins.slice(before).filter(b => b[0] === 3).map(b => JSON.parse(b.subarray(5, 5 + b.readUInt32BE(1)).toString()));
      ok(ch2.length === 2 && ch2[0].pts === 7000 && ch2[0].key && ch2[1].pts === 8000, `つながり直したあとも vcam にキーフレームから届く (${ch2.map(h => h.pts).join(', ')})`);
      // vcam のキーフレームの要求も iPhone に届く
      inbox.length = 0;
      vcam.send(JSON.stringify({ type: 'keyframe' }));
      ok(await waitMsg(m => m.type === 'keyframe', 3000).then(() => true, () => false), 'vcam の keyframe の要求が iPhone に届く');
      // ping には pong が返る (拡張は無応答を見てつなぎ直すのに使う)
      vcam.send(JSON.stringify({ type: 'ping', t: 1 }));
      await sleep(200);
      ok(cmsgs.some(m => m.type === 'pong' && m.t === 1), 'vcam の ping に pong が返る');
    }
    vcam.close();
    ok(await waitMsg(m => m.type === 'preview' && m.enabled === false).then(() => true, () => false), 'vcam が切れると preview {enabled:false}');
    for (let i = inbox.length - 1; i >= 0; i--) if (inbox[i].type === 'config') inbox.splice(i, 1);
  }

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
  await sleep(1500); // 仕上げを待つ
  const p = probe(file);
  const v = p && p.streams.find(s => s.codec_type === 'video');
  const a = p && p.streams.find(s => s.codec_type === 'audio');
  ok(!!p, `ffprobe で読める: ${path.basename(file)}`);
  ok(v && Number(v.nb_read_frames) === 180, `映像フレーム数 ${v && v.nb_read_frames} (期待 180 = 6 秒 × 30fps、欠けなし)`);
  ok(a && Number(a.nb_read_frames) > 250, `音声あり (${a && a.nb_read_frames} フレーム)`);
  ok(p && Math.abs(Number(p.format.duration) - 6) < 0.5, `長さ ${p && p.format.duration} 秒`);
  checkFinal(file, '[4]', { tags: {
    'com.apple.quicktime.make': 'Apple', 'com.apple.quicktime.model': 'iPhone 11', 'com.apple.quicktime.software': 'Mado test',
    'com.apple.quicktime.creationdate': '2026-11-29T10:00:00+09:00', 'com.mado.lens': '超広角', 'com.mado.camera': 'back-ultrawide',
    'com.mado.focal_length_35mm': '13', 'com.mado.zoom_factor': '1', 'com.mado.resolution': '1280x720', 'com.mado.fps': '30', 'com.mado.codec': 'hevc',
  } });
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

  console.log('\n[4b] 確定した part の送り直し (確定の ack が届く前に切れた) は 1 本のまま');
  {
    const before = new Set(fs.readdirSync(REC_DIR));
    ws.send(frame(1, { recId: R, part: 1, mime: 'video/mp4', width: 1280, height: 720, fps: 30, info: INFO }, INIT));
    await waitMsg(ackOf(R, 1, 'init', true));
    for (let i = 4; i < SEGS.length; i++) ws.send(frame(2, { recId: R, part: 1, seq: i }, SEGS[i]));
    ws.send(JSON.stringify({ type: 'rec-end', recId: R, part: 1, lastSeq: SEGS.length - 1, duration: 6.0 }));
    for (let i = 4; i < SEGS.length; i++) await waitMsg(ackOf(R, 1, 'seq', i));
    await waitMsg(ackOf(R, 1, 'end', true));
    await sleep(500);
    const added = fs.readdirSync(REC_DIR).filter(n => !before.has(n));
    ok(added.length === 0, `新しいファイルを作らず ack だけ返す (増えたファイル: ${added.join(', ') || 'なし'})`);
    const rj = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'resume.json'), 'utf8'));
    ok(rj[`${R}:1`] && rj[`${R}:1`].ended === true && !rj[`${R}:1`].file, '終わった part は resume.json に ended だけ残る (再起動後の送り直しも重複にする)');
  }

  console.log('\n[4c] 撮れていない時間のある次の part (中断のあと) は 2 本。名前は -2、記録に前のファイルと抜けた時間');
  {
    const before = new Set(fs.readdirSync(REC_DIR));
    // part 1 は 10:00:00 から 6 秒 (createdAt。startedAt の無い古い iPhone アプリ)。part 2 は 10:00:18.5 から → 12.5 秒抜けている
    const INFO2 = { ...INFO, createdAt: '2026-11-29T10:00:18+09:00', startedAt: Date.parse('2026-11-29T10:00:18.500+09:00') };
    ws.send(frame(1, { recId: R, part: 2, mime: 'video/mp4', width: 1280, height: 720, fps: 30, info: INFO2 }, INIT));
    await waitMsg(ackOf(R, 2, 'init', true));
    for (let i = 0; i < 2; i++) { ws.send(frame(2, { recId: R, part: 2, seq: i }, SEGS[i])); await waitMsg(ackOf(R, 2, 'seq', i)); }
    ws.send(JSON.stringify({ type: 'rec-end', recId: R, part: 2, lastSeq: 1, duration: 2.0 }));
    await waitMsg(ackOf(R, 2, 'end', true), 10000);
    await sleep(1500);
    const added = fs.readdirSync(REC_DIR).filter(n => !before.has(n) && n.endsWith('.mp4') && !n.includes('remux-tmp'));
    const firstBase = path.basename(file).replace(/\.mp4$/, '');
    ok(added.length === 1 && added[0] === `${firstBase}-2.mp4`, `2 本目は前のファイルの名前の末尾に -2 (${added.join(', ')})`);
    const j2 = added[0] && JSON.parse(fs.readFileSync(path.join(REC_DIR, added[0].replace(/\.mp4$/, '.json')), 'utf8'));
    ok(j2 && j2.previousFile === path.basename(file) && j2.gapSeconds === 12.5, `記録に前のファイルと抜けた時間 (${j2 && j2.previousFile}, ${j2 && j2.gapSeconds} 秒)`);
    const list2 = await (await fetch(`http://127.0.0.1:${HTTP_PORT}/api/recordings`)).json();
    const it2 = list2.find(x => x.name === added[0]);
    ok(it2 && it2.gapSeconds === 12.5 && it2.previousFile === path.basename(file), `/api/recordings にも抜けた時間 (${it2 && it2.gapSeconds})`);
  }

  console.log('\n[4d] 録画中に iPhone のアプリが閉じられた → PC で停止 → 開き直して残りが届くと 1 本');
  {
    const R6 = 'rec-test-6';
    const before = new Set(fs.readdirSync(REC_DIR));
    const v6 = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
    const vmsgs = [];
    v6.on('message', (d, bin) => { if (!bin) vmsgs.push(JSON.parse(d)); });
    await new Promise(r => v6.on('open', r));
    v6.send(JSON.stringify({ type: 'hello', role: 'settings' }));
    ws.send(JSON.stringify({ type: 'status', recording: { recId: R6, startedAt: Date.now() }, pendingBytes: 0 }));
    ws.send(frame(1, { recId: R6, part: 1, mime: 'video/mp4', width: 1280, height: 720, fps: 30 }, INIT));
    await waitMsg(ackOf(R6, 1, 'init', true));
    for (let i = 0; i < 3; i++) { ws.send(frame(2, { recId: R6, part: 1, seq: i }, SEGS[i])); await waitMsg(ackOf(R6, 1, 'seq', i)); }
    vmsgs.length = 0;
    await closePhone();
    const lastSrv = () => [...vmsgs].reverse().find(m => m.type === 'server');
    for (let i = 0; i < 50 && !(lastSrv() && !lastSrv().cameraConnected); i++) await sleep(100);
    ok(lastSrv() && !lastSrv().cameraConnected && lastSrv().recording === true, 'つながっていないが録画中 (server.recording) とビューアーに出る');
    vmsgs.length = 0;
    v6.send(JSON.stringify({ type: 'record', action: 'stop' }));
    for (let i = 0; i < 50 && !(lastSrv() && lastSrv().recording === false); i++) await sleep(100);
    ok(!vmsgs.some(m => m.type === 'error') && lastSrv() && lastSrv().recording === false, 'つながっていなくても「録画を止める」が効く (エラーなし・録画中でなくなる)');
    const closed = fs.readdirSync(REC_DIR).filter(n => !before.has(n) && n.endsWith('.mp4'));
    const closedBuf = closed.length === 1 && fs.readFileSync(path.join(REC_DIR, closed[0]));
    ok(closedBuf && closedBuf.indexOf('moof') > 0, `PC に届いた分で閉じた (${closed.join(', ')}。続きを足せるよう fMP4 のまま)`);
    const jc = closed[0] && JSON.parse(fs.readFileSync(path.join(REC_DIR, closed[0].replace(/\.mp4$/, '.json')), 'utf8'));
    ok(jc && jc.complete === true && jc.events.some(e => e.type === 'stopped' && e.by === 'pc'), '記録に PC で止めたことが残る');
    // アプリを開き直した: iPhone はつながると tmp に残った分 (init → ack の無いセグメント → rec-end) を送る
    listenPhone();
    ws = await waitConnection(ws, 15000);
    ws.send(JSON.stringify({ type: 'hello', app: 'mado-ios', version: 'test', device: 'Test iPhone', model: 'iPhone12,1', cameras: [] }));
    ws.send(JSON.stringify({ type: 'status', recording: { recId: R6, startedAt: Date.now() }, pendingBytes: 0 }));
    const stopMsg = await waitMsg(m => m.type === 'record' && m.action === 'stop', 3000).catch(() => null);
    ok(!!stopMsg, 'iPhone がまだ同じ録画を続けていたら、つながり直したときに止める');
    ws.send(frame(1, { recId: R6, part: 1, mime: 'video/mp4', width: 1280, height: 720, fps: 30, recovered: true }, INIT));
    await waitMsg(ackOf(R6, 1, 'init', true));
    for (let i = 3; i < SEGS.length; i++) ws.send(frame(2, { recId: R6, part: 1, seq: i }, SEGS[i]));
    ws.send(JSON.stringify({ type: 'rec-end', recId: R6, part: 1, lastSeq: SEGS.length - 1 }));
    for (let i = 3; i < SEGS.length; i++) await waitMsg(ackOf(R6, 1, 'seq', i));
    await waitMsg(ackOf(R6, 1, 'end', true), 10000);
    await sleep(1500);
    const fl = fs.readdirSync(REC_DIR).filter(n => !before.has(n) && n.endsWith('.mp4') && !n.includes('remux-tmp'));
    ok(fl.length === 1 && fl[0] === closed[0], `残りは前のファイルにつながって 1 本 (${fl.join(', ')})`);
    if (fl.length === 1) {
      const pk = Number(JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v', '-show_entries', 'stream=nb_read_packets', '-of', 'json', path.join(REC_DIR, fl[0])]).stdout).streams[0].nb_read_packets);
      ok(pk === 180, `映像パケット ${pk} (期待 180)`);
      checkFinal(path.join(REC_DIR, fl[0]), '[4d] 残りをつないだファイル');
    }
    v6.close();
  }

  console.log('\n[5] サーバー再起動をまたいだ続き (前のファイルにつなげて 1 本)');
  const R2 = 'rec-test-2';
  const packets = f => Number(JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v', '-show_entries', 'stream=nb_read_packets', '-of', 'json', path.join(REC_DIR, f)]).stdout).streams[0].nb_read_packets);
  const before5 = new Set(fs.readdirSync(REC_DIR));
  ws.send(frame(1, { recId: R2, part: 2, mime: 'video/mp4', width: 1280, height: 720, fps: 30 }, INIT));
  await waitMsg(ackOf(R2, 2, 'init', true));
  for (let i = 0; i < 3; i++) ws.send(frame(2, { recId: R2, part: 2, seq: i }, SEGS[i]));
  for (let i = 0; i < 3; i++) await waitMsg(ackOf(R2, 2, 'seq', i));
  await stopServer();
  ok(true, 'サーバーを停止 (受信済み分は確定される)');
  const first5 = fs.readdirSync(REC_DIR).filter(n => !before5.has(n) && n.endsWith('.mp4'));
  ok(first5.length === 1, `停止した時点のファイル ${first5.join(', ')}`);
  // 書きかけ (ack していない途中までの断片) が残った場合をまねて、後ろにごみを足しておく。つなぐときに切り詰められること
  const f5 = path.join(REC_DIR, first5[0]);
  const size5 = fs.statSync(f5).size;
  fs.appendFileSync(f5, SEGS[3].subarray(0, 1000));
  const resumeJson = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'resume.json'), 'utf8'));
  const ent = resumeJson[`${R2}:2`];
  ok(ent && ent.size === size5 && ent.nextSeq === 3, `data/resume.json に書いた長さと次の seq を覚えている (${ent && `${ent.size} B, seq ${ent.nextSeq}`})`);
  startServer();
  ws = await waitConnection(ws, 15000);
  ws.send(JSON.stringify({ type: 'hello', app: 'mado-ios', version: 'test', device: 'Test iPhone', model: 'iPhone12,1', cameras: [] }));
  ws.send(frame(1, { recId: R2, part: 2, mime: 'video/mp4', width: 1280, height: 720, fps: 30 }, INIT));
  await waitMsg(ackOf(R2, 2, 'init', true));
  // iPhone は ack の無い断片から送り直す。ack が届かなかった seq 2 も来ることがある (重複は ack だけ)
  for (let i = 2; i < SEGS.length; i++) ws.send(frame(2, { recId: R2, part: 2, seq: i }, SEGS[i]));
  ws.send(JSON.stringify({ type: 'rec-end', recId: R2, part: 2, lastSeq: SEGS.length - 1 }));
  for (let i = 2; i < SEGS.length; i++) await waitMsg(ackOf(R2, 2, 'seq', i));
  await waitMsg(ackOf(R2, 2, 'end', true), 10000);
  await sleep(1500);
  const files = fs.readdirSync(REC_DIR).filter(n => !before5.has(n) && n.endsWith('.mp4') && !n.includes('remux-tmp'));
  ok(files.length === 1 && files[0] === first5[0], `1 本にまとまる (${files.join(', ')})`);
  if (files.length === 1) {
    const total = packets(files[0]);
    ok(total === 180, `映像パケット ${total} (期待 180。欠け・重複・書きかけの残りなし)`);
    const q = probe(path.join(REC_DIR, files[0]));
    const dur = q && Number(q.format.duration);
    ok(dur > 5.9 && dur < 6.3, `長さ ${dur} 秒 (6 秒)`);
    // 時刻が飛ばずに続いているか (パケットの pts の間隔がそろっている)
    const pts = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'packet=pts_time', '-of', 'json', path.join(REC_DIR, files[0])]).stdout)
      .packets.map(p => Number(p.pts_time)).sort((a, b) => a - b);
    const gaps = pts.slice(1).map((t, i) => t - pts[i]);
    ok(Math.max(...gaps) < 0.05, `pts が続いている (最大の間隔 ${Math.max(...gaps).toFixed(3)} 秒)`);
    checkFinal(path.join(REC_DIR, files[0]), '[5] つないだファイル');
    const j = JSON.parse(fs.readFileSync(path.join(REC_DIR, files[0].replace(/\.mp4$/, '.json')), 'utf8'));
    ok(j.complete === true && Array.isArray(j.resumed) && j.resumed.length === 1 && j.events.some(e => e.state === 'resumed'), '撮影の記録も 1 つのまま、つないだことが残る');
  }
  const resumeAfter = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'resume.json'), 'utf8'));
  ok(!(resumeAfter[`${R2}:2`] && resumeAfter[`${R2}:2`].file), '録画が終わったら覚え書き (ファイルと長さ) を消す');

  console.log('\n[5b] 初期化部分が違う続きは、つながず 2 本 (cont)');
  {
    const R5 = 'rec-test-5';
    const before = new Set(fs.readdirSync(REC_DIR));
    ws.send(frame(1, { recId: R5, part: 1, mime: 'video/mp4', width: 1280, height: 720, fps: 30 }, INIT));
    await waitMsg(ackOf(R5, 1, 'init', true));
    for (let i = 0; i < 3; i++) { ws.send(frame(2, { recId: R5, part: 1, seq: i }, SEGS[i])); await waitMsg(ackOf(R5, 1, 'seq', i)); }
    await stopServer();
    const firstFile = fs.readdirSync(REC_DIR).filter(n => !before.has(n) && n.endsWith('.mp4'))[0];
    const firstBytes = fs.readFileSync(path.join(REC_DIR, firstFile));
    startServer();
    ws = await waitConnection(ws, 15000);
    ws.send(JSON.stringify({ type: 'hello', app: 'mado-ios', version: 'test', device: 'Test iPhone', model: 'iPhone12,1', cameras: [] }));
    const INIT2 = Buffer.from(INIT); INIT2[15] ^= 1;   // ftyp の minor_version だけ変える (= 前と違う init)
    ws.send(frame(1, { recId: R5, part: 1, mime: 'video/mp4', width: 1280, height: 720, fps: 30 }, INIT2));
    await waitMsg(ackOf(R5, 1, 'init', true));
    for (let i = 3; i < SEGS.length; i++) ws.send(frame(2, { recId: R5, part: 1, seq: i }, SEGS[i]));
    ws.send(JSON.stringify({ type: 'rec-end', recId: R5, part: 1, lastSeq: SEGS.length - 1 }));
    await waitMsg(ackOf(R5, 1, 'end', true), 10000);
    await sleep(1500);
    const fl = fs.readdirSync(REC_DIR).filter(n => !before.has(n) && n.endsWith('.mp4') && !n.includes('remux-tmp'));
    ok(fl.length === 2 && fl.some(n => /_cont\.mp4$/.test(n)), `2 本 (${fl.join(', ')})`);
    ok(fs.readFileSync(path.join(REC_DIR, firstFile)).equals(firstBytes), '前のファイルは触らない');
    const total = fl.reduce((n, f) => n + packets(f), 0);
    ok(total === 180, `2 本の映像パケット合計 ${total} (期待 180)`);
  }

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
  await sleep(1500);   // 仕上げを待つ
  const newFiles = fs.readdirSync(REC_DIR).filter(n => !before.has(n) && !n.includes('remux-tmp'));
  const mp4s = newFiles.filter(n => n.endsWith('.mp4'));
  ok(mp4s.length === 1, `mp4 は 1 本 (${mp4s.join(', ')})`);
  if (mp4s.length === 1) {
    const pk = Number(JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v', '-show_entries', 'stream=nb_read_packets', '-of', 'json', path.join(REC_DIR, mp4s[0])]).stdout).streams[0].nb_read_packets);
    ok(pk === 180, `映像パケット ${pk} (期待 180。欠け・重複なし)`);
    const j = JSON.parse(fs.readFileSync(path.join(REC_DIR, mp4s[0].replace(/\.mp4$/, '.json')), 'utf8'));
    const sw = j.events.find(e => e.type === 'connection' && e.state === 'switched');
    ok(sw && sw.transport === 'usb' && sw.by === 'pc', `撮影の記録に経路の切り替えが残る (${JSON.stringify(sw)})`);
    checkFinal(path.join(REC_DIR, mp4s[0]), '[7]');
  }
  v7.close();
  await stopServer();
  mux.close(); for (const s of muxConns) s.destroy();

  console.log('\n[8] 仕上げを止めても (REMUX=off): 断片の時刻を 0 起点にして保存する (issue #19)');
  {
    const crypto = require('crypto');
    const hello = () => ws.send(JSON.stringify({ type: 'hello', app: 'mado-ios', version: 'test', device: 'Test iPhone', model: 'iPhone12,1', cameras: [] }));
    const newMp4 = before => fs.readdirSync(REC_DIR).filter(n => !before.has(n) && n.endsWith('.mp4') && !n.includes('remux-tmp'));
    startServer({ REMUX: 'off' });
    ws = await waitConnection(ws, 15000);
    hello();

    // [8a] iPhone で止めた (rec-end まで届いた)
    const R8 = 'rec-test-8';
    let before = new Set(fs.readdirSync(REC_DIR));
    ws.send(frame(1, { recId: R8, part: 1, mime: 'video/mp4', width: 1280, height: 720, fps: 30 }, INIT));
    await waitMsg(ackOf(R8, 1, 'init', true));
    for (let i = 0; i < SEGS.length; i++) ws.send(frame(2, { recId: R8, part: 1, seq: i }, SEGS[i]));
    ws.send(JSON.stringify({ type: 'rec-end', recId: R8, part: 1, lastSeq: SEGS.length - 1, duration: 6.0 }));
    await waitMsg(ackOf(R8, 1, 'end', true), 10000);
    await sleep(500);
    let fl = newMp4(before);
    const f8 = fl.length === 1 ? path.join(REC_DIR, fl[0]) : null;
    const t8 = f8 && times(f8);
    ok(f8 && fs.readFileSync(f8).indexOf('moof') > 0, `fMP4 のまま保存 (仕上げない) ${fl.join(', ')}`);
    ok(t8 && Math.abs(t8.start) < 0.01, `先頭が 0 秒 (start_time ${t8 && t8.start}。送った断片の tfdt は ${T0} 秒前後)`);
    ok(t8 && t8.duration > 5.9 && t8.duration < 6.6, `長さ ${t8 && t8.duration} 秒 (送ったのは 6 秒)`);
    const c8 = f8 ? continuous(f8) : null;
    ok(c8 && c8.n === 180 && !c8.dtsBack && c8.maxGap < 0.05, `映像 ${c8 && c8.n} パケット、時刻の逆転なし・最大の間隔 ${c8 && c8.maxGap.toFixed(3)} 秒`);
    ok(f8 && spawnSync('ffmpeg', ['-v', 'error', '-i', f8, '-f', 'null', '-']).stderr.toString().trim() === '', 'ffmpeg でデコードしてエラーなし');

    // [8b] PC で止めた (切れたまま) ファイルも 0 起点。録画中にサーバーを再起動して続きを足しても時刻がつながる
    const R9 = 'rec-test-9';
    before = new Set(fs.readdirSync(REC_DIR));
    ws.send(frame(1, { recId: R9, part: 1, mime: 'video/mp4', width: 1280, height: 720, fps: 30 }, INIT));
    await waitMsg(ackOf(R9, 1, 'init', true));
    for (let i = 0; i < 3; i++) { ws.send(frame(2, { recId: R9, part: 1, seq: i }, SEGS[i])); await waitMsg(ackOf(R9, 1, 'seq', i)); }
    await stopServer();
    fl = newMp4(before);
    const f9 = fl.length === 1 ? path.join(REC_DIR, fl[0]) : null;
    const t9 = f9 && times(f9);
    ok(t9 && Math.abs(t9.start) < 0.01 && t9.duration > 2.5 && t9.duration < 3.6, `途中で閉じたファイルも先頭 0 秒 (${t9 && t9.start}、長さ ${t9 && t9.duration} 秒)`);
    const ent9 = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'resume.json'), 'utf8'))[`${R9}:1`];
    ok(ent9 && ent9.tfdtBase > T0 - 1 && ent9.tfdtBase <= T0, `resume.json に基準の秒数を覚える (tfdtBase ${ent9 && ent9.tfdtBase})`);
    startServer({ REMUX: 'off' });
    ws = await waitConnection(ws, 15000);
    hello();
    ws.send(frame(1, { recId: R9, part: 1, mime: 'video/mp4', width: 1280, height: 720, fps: 30 }, INIT));
    await waitMsg(ackOf(R9, 1, 'init', true));
    for (let i = 3; i < SEGS.length; i++) ws.send(frame(2, { recId: R9, part: 1, seq: i }, SEGS[i]));
    ws.send(JSON.stringify({ type: 'rec-end', recId: R9, part: 1, lastSeq: SEGS.length - 1 }));
    await waitMsg(ackOf(R9, 1, 'end', true), 10000);
    await sleep(500);
    fl = newMp4(before);
    const t9b = f9 && times(f9);
    const c9 = f9 ? continuous(f9) : null;
    ok(fl.length === 1 && t9b && Math.abs(t9b.start) < 0.01 && t9b.duration > 5.9 && t9b.duration < 6.6, `続きを足して 1 本、先頭 0 秒・長さ ${t9b && t9b.duration} 秒 (${fl.join(', ')})`);
    ok(c9 && c9.n === 180 && !c9.dtsBack && c9.maxGap < 0.05, `つないだところで時刻が飛ばない・戻らない (${c9 && c9.n} パケット、最大の間隔 ${c9 && c9.maxGap.toFixed(3)} 秒)`);

    // [8c] 以前のサーバーが tfdt をそのまま書いたファイルと、基準を覚えていない覚え書き (更新の直後)。
    //      前の分も 0 起点に直してから続きを足す
    await stopServer();
    const R10 = 'rec-test-10';
    const oldFile = path.join(REC_DIR, '20261203-182435_1280x720_30fps.mp4');
    const oldHead = Buffer.concat([INIT, SEGS[0], SEGS[1], SEGS[2]]);
    fs.writeFileSync(oldFile, oldHead);
    const to = times(oldFile);
    ok(to && to.start > T0 - 1, `(準備) 以前のファイルは先頭が ${to && to.start} 秒`);
    const rj = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'resume.json'), 'utf8'));
    rj[`${R10}:1`] = { file: oldFile, initHash: crypto.createHash('sha256').update(INIT).digest('hex'), nextSeq: 3, size: oldHead.length, at: Date.now() };
    fs.writeFileSync(path.join(DATA_DIR, 'resume.json'), JSON.stringify(rj));
    before = new Set(fs.readdirSync(REC_DIR));
    startServer({ REMUX: 'off' });
    ws = await waitConnection(ws, 15000);
    hello();
    ws.send(frame(1, { recId: R10, part: 1, mime: 'video/mp4', width: 1280, height: 720, fps: 30 }, INIT));
    await waitMsg(ackOf(R10, 1, 'init', true));
    for (let i = 3; i < SEGS.length; i++) ws.send(frame(2, { recId: R10, part: 1, seq: i }, SEGS[i]));
    ws.send(JSON.stringify({ type: 'rec-end', recId: R10, part: 1, lastSeq: SEGS.length - 1 }));
    await waitMsg(ackOf(R10, 1, 'end', true), 10000);
    await sleep(500);
    fl = newMp4(before);
    const t10 = times(oldFile);
    const c10 = continuous(oldFile);
    ok(fl.length === 0 && t10 && Math.abs(t10.start) < 0.01 && t10.duration > 5.9 && t10.duration < 6.6, `以前のファイルにつないで 1 本、先頭 0 秒・長さ ${t10 && t10.duration} 秒`);
    ok(c10.n === 180 && !c10.dtsBack && c10.maxGap < 0.05, `前の分と続きの時刻がつながる (${c10.n} パケット、最大の間隔 ${c10.maxGap.toFixed(3)} 秒)`);
    await stopServer();

    // [8d] 保存済みの壊れたファイルを直す道具 (tools/fix-recording.js)
    const broken = path.join(WORK, 'broken.mp4');
    fs.writeFileSync(broken, Buffer.concat([INIT, ...SEGS]));
    const fx1 = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'fix-recording.js'), broken], { env: { ...process.env, REMUX: 'off' } });
    const tb = times(broken);
    ok(fx1.status === 0 && tb && Math.abs(tb.start) < 0.01 && tb.duration > 5.9 && tb.duration < 6.6 && fs.readFileSync(broken).indexOf('moof') > 0,
      `fix-recording.js (REMUX=off): 時刻だけ直した fMP4。先頭 0 秒・長さ ${tb && tb.duration} 秒`);
    ok(fs.readdirSync(WORK).filter(n => n.includes('broken')).length === 1, '一時ファイル・.bak を残さない');
    const fixedBytes = fs.readFileSync(broken);
    const fx2 = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'fix-recording.js'), broken], { env: { ...process.env, REMUX: 'off' } });
    ok(fx2.status === 0 && fs.readFileSync(broken).equals(fixedBytes) && /すでに/.test(fx2.stdout), 'もう一度かけても何もしない (すでに 0 起点)');
    const fx3 = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'fix-recording.js'), broken], { env: { ...process.env, PATH: '/usr/bin:/bin' } });
    ok(fx3.status === 0, `0 起点の fMP4 は仕上げだけする (ffmpeg の無い PATH で: ${fx3.stdout.toString().trim()})`);
    checkFinal(broken, '[8d] 0 起点の fMP4 を仕上げ');
    const broken2 = path.join(WORK, 'broken2.mp4');
    fs.writeFileSync(broken2, Buffer.concat([INIT, ...SEGS]));
    fs.writeFileSync(path.join(WORK, 'broken2.json'), JSON.stringify({ info: INFO }));
    const fx4 = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'fix-recording.js'), broken2], { env: { ...process.env, PATH: '/usr/bin:/bin' } });
    ok(fx4.status === 0, `古い (時刻が絶対時刻の) fMP4 を直して仕上げる (ffmpeg の無い PATH で: ${fx4.stdout.toString().trim().replace(/\n\s*/g, ' / ')})`);
    checkFinal(broken2, '[8d] 古い fMP4 を直して仕上げ', { tags: { 'com.mado.lens': '超広角', 'com.apple.quicktime.model': 'iPhone 11' } });
    const fx5 = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'fix-recording.js'), broken2]);
    ok(fx5.status === 0 && /普通の mp4 です/.test(fx5.stdout), 'もう一度かけても何もしない (普通の mp4)');
    // 書きかけの末尾 (最後の断片のデータが途中まで) は捨てて仕上げる
    const partial = path.join(WORK, 'partial.mp4');
    const whole6 = Buffer.concat([INIT, ...SEGS]);
    fs.writeFileSync(partial, whole6.subarray(0, whole6.length - Math.floor(SEGS[5].length / 2)));
    const fx6 = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'fix-recording.js'), partial]);
    const s5 = sampleCounts(SEGS.slice(0, 5));
    ok(fx6.status === 0 && /書きかけの末尾/.test(fx6.stdout), `書きかけの末尾を捨てて仕上げる (${fx6.stdout.toString().trim().split('\n').pop()})`);
    checkFinal(partial, '[8d] 書きかけの末尾を捨てた', { secs: 5, video: s5[1], audio: s5[2] });
  }

  console.log('\n[9] 0 起点で送る iPhone (今のアプリ) と、PC で止めて続きが来ないときの仕上げ');
  {
    const SENT0 = sampleCounts(SEGS0);
    const newMp4 = before => fs.readdirSync(REC_DIR).filter(n => !before.has(n) && n.endsWith('.mp4') && !n.includes('remux-tmp'));
    startServer({ MADO_DEFERRED_REMUX_MS: '1500' });
    ws = await waitConnection(ws, 15000);
    ws.send(JSON.stringify({ type: 'hello', app: 'mado-ios', version: 'test', device: 'Test iPhone', model: 'iPhone12,1', cameras: [] }));

    // [9a] 断片の時刻が 0 から始まる (サーバーが引く秒数は 0)
    const R11 = 'rec-test-11';
    let before = new Set(fs.readdirSync(REC_DIR));
    ws.send(frame(1, { recId: R11, part: 1, mime: 'video/mp4', width: 1280, height: 720, fps: 30 }, INIT0));
    await waitMsg(ackOf(R11, 1, 'init', true));
    for (let i = 0; i < SEGS0.length; i++) ws.send(frame(2, { recId: R11, part: 1, seq: i }, SEGS0[i]));
    ws.send(JSON.stringify({ type: 'rec-end', recId: R11, part: 1, lastSeq: SEGS0.length - 1, duration: 6.0 }));
    await waitMsg(ackOf(R11, 1, 'end', true), 10000);
    await sleep(1000);
    let fl = newMp4(before);
    ok(fl.length === 1, `1 本 (${fl.join(', ')})`);
    if (fl.length === 1) checkFinal(path.join(REC_DIR, fl[0]), '[9] 0 起点の断片', { video: SENT0[1], audio: SENT0[2], src: SRC_OFF0, truth: 0 });

    // [9b] 切れたまま PC で止めた → fMP4 のまま待つ → 続きが来ないので仕上げる (MADO_DEFERRED_REMUX_MS)
    const R12 = 'rec-test-12';
    before = new Set(fs.readdirSync(REC_DIR));
    const v9 = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
    await new Promise(r => v9.on('open', r));
    v9.send(JSON.stringify({ type: 'hello', role: 'settings' }));
    ws.send(JSON.stringify({ type: 'status', recording: { recId: R12, startedAt: Date.now() }, pendingBytes: 0 }));
    ws.send(frame(1, { recId: R12, part: 1, mime: 'video/mp4', width: 1280, height: 720, fps: 30 }, INIT0));
    await waitMsg(ackOf(R12, 1, 'init', true));
    for (let i = 0; i < 3; i++) { ws.send(frame(2, { recId: R12, part: 1, seq: i }, SEGS0[i])); await waitMsg(ackOf(R12, 1, 'seq', i)); }
    await closePhone();
    await sleep(500);
    v9.send(JSON.stringify({ type: 'record', action: 'stop' }));
    let f12 = null;
    for (let i = 0; i < 30 && !f12; i++) { await sleep(100); fl = newMp4(before); if (fl.length === 1) f12 = path.join(REC_DIR, fl[0]); }
    ok(f12 && fs.readFileSync(f12).indexOf('moof') > 0, `PC で止めたときは fMP4 のまま (続きを待つ) ${fl.join(', ')}`);
    await sleep(2500);
    const s3 = sampleCounts(SEGS0.slice(0, 3));
    if (f12) checkFinal(f12, '[9] 続きが来ないので仕上げた', { secs: 3, video: s3[1], audio: s3[2], src: SRC_OFF0, truth: 0 });
    v9.close();
    listenPhone();
    await stopServer();
  }

  console.log('\n[10] B フレームのある 60fps の断片の音ずれ (0 起点 / 100 秒から。サーバーを通さず fmp4.finalize を直接)');
  {
    // B フレームの並べ替えで composition offset は負にもなる (Apple は最初のフレームを cto 0 にして、前に出すフレームを負で書く)。
    // 映像の位置は表示時刻 (DTS + cto) で決めること。ffmpeg 流に負の分を足して読むと映像が 2 フレーム遅れる
    // 30fps は FX (100 秒から) と FX0 (0 起点) で上の [4] [9] などが確かめているので、ここでは 60fps
    const fps = 60;
    for (const start of [0, T0]) {
      const dir = path.join(WORK, `fx${fps}-${start}`);
      const g = spawnSync('swift', [path.join(__dirname, 'make-fmp4.swift'), dir, '3', '1280', '720', String(fps), 'hevc', String(start)], { stdio: ['ignore', 'pipe', 'pipe'] });
      if (g.status !== 0) { ok(false, `${fps}fps の断片を作れない: ${g.stderr}`); continue; }
      const init = fs.readFileSync(path.join(dir, 'init.mp4'));
      const segs = fs.readdirSync(dir).filter(n => n.startsWith('seg-')).sort().map(n => fs.readFileSync(path.join(dir, n)));
      const frag = path.join(dir, 'frag.mp4'), out = path.join(dir, 'out.mp4');
      fs.writeFileSync(frag, Buffer.concat([init, ...segs]));
      await fmp4.finalize(frag, out, {});
      const n = sampleCounts(segs);
      checkFinal(out, `[10] ${fps}fps・${start ? `${start} 秒から` : '0 起点'}`, { secs: 3, video: n[1], audio: n[2], src: srcOffset(init, segs), truth: start ? 0.125 : 0 });
    }
  }
  wss.close();
  console.log(failures ? `\n失敗 ${failures} 件 (作業フォルダ ${WORK})` : '\nすべて成功');
  if (!failures) fs.rmSync(WORK, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})().catch(async e => {
  console.error('\nテスト中断:', e.message);
  if (server) server.kill('SIGKILL');
  process.exit(1);
});
