#!/usr/bin/env node
// コマンド mado (cli.js。SPEC 6.4) のテスト。npm run test:cli
// 本物のサーバーと偽 iPhone (録画の断片は test/make-fmp4.swift) で、録画・停止・ズームなどと終了コード・--json を確かめる。
//   MADO_CLI="/path/to/mado" を渡すと、node cli.js の代わりにその実行ファイル (アプリに入れる mado-server) で同じことを確かめる
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { WebSocketServer, WebSocket } = require('ws');
const fakePhone = require('./fake-phone');
const cli = require('../cli');

const ROOT = path.join(__dirname, '..');
const PORT = 18771, HTTP = 18087;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'mado-cli-'));
const DATA = path.join(WORK, 'data'), REC = path.join(WORK, 'rec'), FX = path.join(WORK, 'fx');
const lan = Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a.address);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const ok = (c, m) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); if (!c) failures++; };
const until = async (f, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (f()) return true; await sleep(20); } return false; };

const mk = spawnSync('swift', [path.join(__dirname, 'make-fmp4.swift'), FX, '2', '640', '360', '30', 'h264', '0'], { encoding: 'utf8' });
if (mk.status !== 0) { console.error(mk.stderr); process.exit(1); }
const INIT = fs.readFileSync(path.join(FX, 'init.mp4'));
const SEGS = fs.readdirSync(FX).filter(n => n.startsWith('seg-')).sort().map(n => fs.readFileSync(path.join(FX, n)));

// ---------------------------------------------------------------- 偽 iPhone
const phone = { id: 'cli-phone', name: 'テスト', keys: new Map() };
const P = { ws: null, rec: null, n: 0, refuse: false, preview: [], records: [], torch: false, camera: 'back-wide', pending: 0, zoom: { factor: 1, min: 0.5, max: 5, stops: [0.5, 1], pinchMin: 0.5, pinchMax: 5, moving: false } };
const CAMS = ['back-ultrawide', 'back-wide', 'front'].map(id => ({ id, label: id, detail: '', position: id === 'front' ? 'front' : 'back', hasTorch: id !== 'front', modes: [] }));
const say = m => P.ws && P.ws.readyState === 1 && P.ws.send(JSON.stringify(m));
const status = () => say({ type: 'status', actual: { width: 640, height: 360, frameRate: 30 }, camera: P.camera, torch: P.torch, zoom: P.zoom, recording: P.rec && { recId: P.rec.recId, startedAt: P.rec.at }, pendingBytes: P.pending, transport: 'wifi', thermal: P.refuse ? 'critical' : 'nominal' });
const frame = (kind, h, body) => { const j = Buffer.from(JSON.stringify(h)), b = Buffer.alloc(5); b[0] = kind; b.writeUInt32BE(j.length, 1); return Buffer.concat([b, j, body]); };
function startRec() {
  P.rec = { recId: `20260101-00000${++P.n}`, at: Date.now() };
  P.ws.send(frame(1, { recId: P.rec.recId, part: 1, mime: 'video/mp4', width: 640, height: 360, fps: 30 }, INIT));
  P.ws.send(frame(2, { recId: P.rec.recId, part: 1, seq: 0 }, SEGS[0]));
  status();
}
async function stopRec() {
  const r = P.rec; P.rec = null; P.pending = 12e6; status();
  await sleep(400);
  SEGS.slice(1).forEach((s, i) => P.ws.send(frame(2, { recId: r.recId, part: 1, seq: i + 1 }, s)));
  say({ type: 'rec-end', recId: r.recId, part: 1, lastSeq: SEGS.length - 1, duration: 2 });
  P.pending = 0; status();
}
new WebSocketServer({ port: PORT, host: '127.0.0.1' }).on('connection', ws => fakePhone.accept(ws, phone, sock => {
  sock.on('message', (d, bin) => {
    if (bin) return;
    const m = JSON.parse(d);
    if (m.type === 'channel' && m.name === 'main') { P.ws = sock; say({ type: 'hello', app: 'mado-ios', id: phone.id, device: phone.name, model: 'iPhone12,1', cameras: CAMS, features: ['zoom'] }); status(); }
    if (m.type === 'preview') P.preview.push(m.enabled);
    if (m.type === 'record') { P.records.push(m.action); if (m.action === 'start' && !P.rec && !P.refuse) startRec(); if (m.action === 'stop' && P.rec) stopRec(); }
    if (m.type === 'zoom' && m.to) { P.zoom.factor = m.to; status(); }
    if (m.type === 'config') { if (m.config.deviceId) P.camera = m.config.deviceId; P.torch = !!m.config.torch; status(); }
  });
}));

// ---------------------------------------------------------------- サーバーとコマンド
let srv, log = '';
function startServer() {
  srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, HTTP_PORT: String(HTTP), REC_DIR: REC, DATA_DIR: DATA, MDNS: '0', NATIVE_USB: '0', NATIVE_CAMERA: '', MADO_TEST_PLATFORM: '' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stdout.on('data', d => { log += d; }); srv.stderr.on('data', d => { log += d; });
}
const stopServer = () => new Promise(r => { srv.once('exit', r); srv.kill('SIGINT'); setTimeout(() => srv.kill('SIGINT'), 100); });
const [BIN, PRE] = process.env.MADO_CLI ? [process.env.MADO_CLI, []] : [process.execPath, [path.join(ROOT, 'cli.js')]];
function run(...args) {
  const env = { ...process.env, HTTP_PORT: String(HTTP), DATA_DIR: DATA };
  delete env.MADO_APP_TOKEN;
  const c = spawn(BIN, [...PRE, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const o = { out: '', err: '', child: c };
  c.stdout.on('data', d => { o.out += d; }); c.stderr.on('data', d => { o.err += d; });
  o.done = new Promise(r => c.on('close', code => { o.code = code; r(o); }));
  return o;
}
const mado = (...a) => run(...a).done;
const madoJson = async (...a) => { const r = await mado(...a, '--json'); try { r.json = JSON.parse(r.out); } catch { r.json = null; } r.one = r.out.trim().split('\n').length === 1; return r; };

(async () => {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(DATA, 'app.json'), JSON.stringify({ lang: 'ja' }));
  const keys = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? keys(v, p + k + '.') : [p + k])).sort().join();
  ok(keys(cli.TEXT.ja) === keys(cli.TEXT.en), 'ja と en の文言のキーが同じ');
  ok(cli.parseDuration('90s') === 90 && cli.parseDuration('1h30m') === 5400 && !cli.parseDuration('30') && !cli.parseDuration('0m') && !cli.parseDuration(''), '時間の読み方');

  console.log('\n[1] Mado が開いていない・打ち間違い');
  const [a, b, c, d, e, h, v] = await Promise.all([mado('status'), madoJson('record'), mado('recod'), madoJson('zoom', 'abc'), mado('record', '30'), mado('help'), mado('--version')]);
  ok(a.code === 3 && /mado open/.test(a.err) && !a.out, `status は 3 (${a.err.trim()})`);
  ok(b.code === 3 && b.one && b.json.ok === false && b.json.error === 'not_running', '--json でも 3 と 1 つの JSON');
  ok(c.code === 2 && /mado record ですか/.test(c.err), '打ち間違いは 2 で、近いコマンドを示す');
  ok(d.code === 2 && d.json.error === 'usage' && e.code === 2, '数字・時間の形が違えば 2');
  ok(h.code === 0 && h.out.split('\n').length <= 24 && v.code === 0 && /^\d+\.\d+\.\d+$/.test(v.out.trim()), `help は 1 画面、--version は版だけ (${v.out.trim()})`);

  console.log('\n[2] iPhone なし');
  startServer();
  ok(await until(() => /Mado 起動/.test(log)), 'サーバーが起動');
  const [s1, s2, s3] = await Promise.all([madoJson('status'), mado('record'), mado('stop')]);
  ok(s1.code === 4 && s1.json.connected === false && s2.code === 4 && s3.code === 4, 'status・record・stop は 4');
  const l0 = await mado('list'); ok(l0.code === 0 && /まだありません/.test(l0.out), 'list はつながっていなくても使える');
  await stopServer();
  fs.writeFileSync(path.join(DATA, 'native.json'), JSON.stringify({ target: `127.0.0.1:${PORT}`, known: [fakePhone.savedEntry(phone, { lastIp: '127.0.0.1' })] }));
  startServer();
  if (!await until(() => P.ws)) throw new Error('偽 iPhone がつながらない\n' + log);
  await sleep(300);

  console.log('\n[3] record → status → stop');
  const r1 = await mado('record'); ok(r1.code === 0 && P.rec && /始めました/.test(r1.out), 'record は始めてすぐ終わる');
  const r2 = await madoJson('record'); ok(r2.code === 0 && r2.json.already && P.records.length === 1, '録画中の record は何もしない');
  const st = await madoJson('status'); ok(st.code === 0 && st.one && st.json.recording && st.json.zoom === 1 && st.json.device === 'テスト', 'status --json に録画中・倍率・端末');
  const st2 = await mado('status'); ok(/録画中 00:00:0\d/.test(st2.out) && /1×/.test(st2.out), `status の表示 (${st2.out.trim().replace(/\n/g, ' / ')})`);
  const e1 = await mado('stop'); const f1 = e1.out.trim();
  ok(e1.code === 0 && fs.existsSync(f1) && path.dirname(f1) === REC, `stop はファイルの場所を出す (${path.basename(f1)})`);
  ok(/未送信 12 MB/.test(e1.err), '待つあいだ「未送信 12 MB」を標準エラーに出す');
  const buf = fs.readFileSync(f1); ok(buf.indexOf('moov') < buf.indexOf('mdat') && buf.indexOf('moof') < 0, '出た時点で普通の mp4 に仕上がっている');
  const e2 = await madoJson('stop'); ok(e2.code === 0 && e2.json.already, '録画していないときの stop は 0 で何もしない');

  console.log('\n[4] record 2s');
  let t = Date.now(); const r3 = await madoJson('record', '2s');
  ok(r3.code === 0 && r3.one && r3.json.stoppedBy === 'timer' && fs.existsSync(r3.json.files[0].path) && Date.now() - t >= 2000 && Date.now() - t < 8000, `2 秒で止まり、ファイルが出る (${Date.now() - t} ms)`);

  console.log('\n[5] 途中で止める');
  let p = run('record', '60s', '--json'); await until(() => P.rec); await sleep(500); p.child.kill('SIGINT'); await p.done;
  ok(p.code === 0 && !P.rec && JSON.parse(p.out).stoppedBy === 'signal' && fs.existsSync(JSON.parse(p.out).files[0].path), 'Ctrl+C で止めてから終わる');
  p = run('record', '60s', '--json'); await until(() => P.rec); await sleep(500); p.child.kill('SIGINT'); await sleep(300); p.child.kill('SIGINT'); await p.done;
  ok(p.code === 1 && P.rec && JSON.parse(p.out).error === 'left_recording', 'Ctrl+C を 2 回で、止めずに終わる');
  await mado('stop');
  p = run('record', '60s', '--json'); await until(() => P.rec); await sleep(500); p.child.kill('SIGHUP'); await p.done;
  ok(!P.rec, 'ターミナルを閉じても止まる');
  p = run('record', '60s', '--json'); await until(() => P.rec); await sleep(500);
  const o1 = await mado('stop'); await p.done;
  ok(p.code === 0 && JSON.parse(p.out).stoppedBy === 'other' && JSON.parse(p.out).files[0].path === o1.out.trim(), 'ほかから止められたら待つのをやめて、同じファイルを出す');

  console.log('\n[6] ズーム・カメラ・ライト・list');
  const z = await mado('zoom', '2'); ok(z.code === 0 && P.zoom.factor === 2 && z.out.trim() === '2×', 'zoom 2');
  const z2 = await madoJson('zoom', '9'); ok(z2.code === 1 && z2.json.max === 5 && P.zoom.factor === 2, '範囲の外は 1 で、使える範囲を示す');
  const li = await mado('light', 'on'); ok(li.code === 0 && P.torch, 'light on');
  await mado('light', 'off'); ok(!P.torch, 'light off');
  const ca = await mado('camera', 'front'); ok(ca.code === 0 && P.camera === 'front', 'camera front');
  const lf = await mado('light', 'on'); ok(lf.code === 1 && !P.torch, '前面のライトは 1');
  await mado('camera', 'back'); ok(P.camera === 'back-wide', 'camera back');
  const li2 = await madoJson('list'); ok(li2.json.recordings.length === fs.readdirSync(REC).filter(n => n.endsWith('.mp4')).length && li2.json.recordings.every(r => fs.existsSync(r.path) && r.duration > 1), 'list に場所と長さ');

  console.log('\n[7] 始まらない・つなぎ方');
  P.refuse = true; status(); t = Date.now();
  const no = await mado('record'); ok(no.code === 1 && /高温/.test(no.err) && Date.now() - t >= 9000, '始まらなければ 10 秒待って理由を出す');
  P.refuse = false; status();
  ok(P.preview.length > 0 && !P.preview.includes(true), 'コマンドだけなら iPhone にライブ映像を頼まない');
  if (lan.length) {
    const w = new WebSocket(`ws://${lan[0]}:${HTTP}/ws`); let code = null, got = [];
    w.on('error', () => {}); w.on('close', x => { code = x; }); w.on('message', x => got.push(JSON.parse(x))); w.on('open', () => w.send(JSON.stringify({ type: 'hello', role: 'cli' })));
    ok(await until(() => code === 4003, 4000) && !got.some(m => m.type === 'welcome'), 'ループバック以外からの cli は断る');
  } else console.log('  - LAN のアドレスが無いので「ほかの接続元」は飛ばす');

  await stopServer();
  if (failures) console.log(log.slice(-3000));
  fs.rmSync(WORK, { recursive: true, force: true });
  console.log(failures ? `\n✗ ${failures} 件失敗` : '\n✓ すべて成功');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); if (srv) srv.kill('SIGKILL'); process.exit(1); });
