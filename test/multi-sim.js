#!/usr/bin/env node
// 複数の iPhone の同時接続のテスト (SPEC 14)。偽の iPhone・mDNS・usbmuxd で server.js を動かす。
//   npm run test:multi
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const dgram = require('dgram');
const { spawn } = require('child_process');
const { WebSocketServer, WebSocket } = require('ws');
const mdns = require('../mdns');
const { accept, savedEntry, fakeMux } = require('./fake-phone');

const ROOT = path.join(__dirname, '..');
const HTTP_PORT = 18086;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'mado-multi-'));
const DATA = path.join(WORK, 'data');
const TYPE = '_mado._tcp.local';
let failures = 0;
function ok(c, msg) { console.log(`${c ? '  ✓' : '  ✗'} ${msg}`); if (!c) failures++; }
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 6000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(50); }
  return null;
}
function frame(kind, h, payload = Buffer.from([0, 0, 0, 1])) {
  const hb = Buffer.from(JSON.stringify(h)), head = Buffer.alloc(5);
  head[0] = kind; head.writeUInt32BE(hb.length, 1);
  return Buffer.concat([head, hb, payload]);
}

/** 偽の iPhone。本物と同じく、新しい main が来たら前の main を閉じる */
function iphone(id, name) {
  return new Promise(resolve => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    const p = { wss, id, name, port: 0, keys: new Map(), code: () => '012345', main: null, pv: null, mains: 0, got: [], pending: 0,
      send(o) { if (p.main) p.main.send(JSON.stringify(o)); },
      status(extra) { p.send({ type: 'status', recording: null, pendingBytes: p.pending, camera: 'back-wide', ...extra }); },
      video(pts, key) { if (p.pv) p.pv.send(frame(3, { pts, key, codec: 'avc1.4D401F', width: 1280, height: 720 })); } };
    wss.on('connection', raw => accept(raw, p, ws => {
      ws.on('close', () => { if (p.main === ws) p.main = null; if (p.pv === ws) p.pv = null; });
      ws.on('message', (d, bin) => {
        if (bin) return;
        const m = JSON.parse(d);
        if (m.type === 'channel' && m.name === 'preview') { p.pv = ws; return; }
        if (m.type === 'channel') {
          const old = p.main; p.main = ws; p.mains++;
          if (old) old.close();
          p.send({ type: 'hello', app: 'mado-ios', version: 'test', model: 'iPhone12,1', id, device: name, cameras: [], features: p.old ? ['zoom'] : ['zoom', 'multi'], ...(p.modes ? { cameras: [{ id: 'back-wide', modes: p.modes }] } : {}) });
          p.status();
          return;
        }
        p.got.push(m);
      });
    }));
    wss.on('listening', () => { p.port = wss.address().port; resolve(p); });
  });
}
function responder() {
  return new Promise(resolve => {
    const sock = dgram.createSocket('udp4'), st = { sock, phones: [] };
    sock.on('message', (msg, r) => {
      let q; try { q = mdns.decodePacket(msg); } catch { return; }
      if (q.response) return;
      const recs = st.phones.flatMap(p => { const i = `${p.id}.${TYPE}`, h = `${p.id}.local`; return [
        { name: TYPE, type: mdns.T.PTR, data: i }, { name: i, type: mdns.T.SRV, data: { port: p.port, target: h } },
        { name: i, type: mdns.T.TXT, data: { id: p.id, name: p.name } }, { name: h, type: mdns.T.A, data: '127.0.0.1' }]; });
      if (recs.length) sock.send(mdns.encodeResponse(recs), r.port, r.address);
    });
    sock.bind(0, '127.0.0.1', () => { st.port = sock.address().port; resolve(st); });
  });
}
let server = null;
function startServer(env) {
  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, NATIVE_CAMERA: '', REC_DIR: path.join(WORK, 'rec'), DATA_DIR: DATA, HTTP_PORT: String(HTTP_PORT), MDNS_INTERVAL: '300', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of ['stdout', 'stderr']) server[s].on('data', d => process.env.VERBOSE && process.stdout.write(`[server] ${d}`));
}
function stopServer() {
  return new Promise(r => { if (!server || server.exitCode !== null) return r(); server.once('exit', r); server.kill('SIGINT'); setTimeout(() => server.kill('SIGINT'), 100); });
}
async function client(hello) {
  const c = { s: null, msgs: [], video: [] };
  for (let i = 0; i < 50; i++) {
    const ws = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
    if (await new Promise(r => { ws.on('open', () => r(true)); ws.on('error', () => r(false)); })) { c.ws = ws; break; }
    await sleep(100);
  }
  c.ws.on('message', (d, bin) => {
    if (bin) { const b = Buffer.from(d); c.video.push(JSON.parse(b.subarray(5, 5 + b.readUInt32BE(1)).toString())); return; }
    const m = JSON.parse(d);
    c.msgs.push(m);
    if (m.type === 'server') c.s = m;
  });
  c.send = o => c.ws.send(JSON.stringify(o));
  c.on = () => (c.s ? c.s.phones.filter(p => p.connected).map(p => p.id) : []);
  c.errs = k => c.msgs.filter(m => m.type === 'error' && m.key === k).length;
  c.send({ type: 'hello', ...hello });
  return c;
}

(async () => {
  const [A, B, C, D, E] = await Promise.all([['a', '机の上'], ['b', '正面'], ['c', '手もと'], ['d', '横'], ['e', '5台目']].map(([i, n]) => iphone(`id-${i}`, n)));
  const all = [A, B, C, D, E];
  const net = await responder();
  const mux = await fakeMux(path.join(WORK, 'usbmuxd'), { 1: A.port, 3: C.port, 5: E.port });
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(DATA, 'native.json'), JSON.stringify({ target: '', known: [A, B, D].map(p => savedEntry(p)) }));
  net.phones = [A, B];
  startServer({ MDNS_ADDRESS: `127.0.0.1:${net.port}`, USBMUXD_SOCKET_ADDRESS: `UNIX:${path.join(WORK, 'usbmuxd')}` });
  const v = await client({ role: 'viewer', multi: true });

  console.log('\n[1] 保存した iPhone が 2 台とも自動でつながる');
  ok(await until(() => v.on().length === 2), `2 台 (${v.on()})`);
  ok(v.s.cameraConnected && v.s.phones.every(p => p.device), '名前と、前からある項目も入っている');

  console.log('\n[2] 映像: 番号つきは全部、番号なしは通話・配信に映す 1 台だけ');
  const cam = await client({ role: 'vcam' });
  await until(() => A.pv && B.pv);
  const web = v.s.phones.find(p => p.webcam), W = all.find(p => p.id === web.id), X = W === A ? B : A;
  A.video(1, true); B.video(2, true);
  ok(await until(() => new Set(v.video.map(h => h.phone)).size === 2), '番号つきで 2 台ぶん届く');
  await sleep(150);
  ok(cam.video.length === 1 && cam.video[0].phone === undefined && cam.video[0].pts === (W === A ? 1 : 2), '通話・配信には選んだ 1 台だけ (番号なし)');
  cam.video = []; X.got = [];
  v.send({ type: 'webcam', phone: X.id });
  ok(await until(() => X.got.some(m => m.type === 'keyframe')), '相手を替えると、新しい相手にキーフレームを頼む');
  X.video(10, false); X.video(11, true); W.video(12, true); X.video(13, false);
  await until(() => cam.video.length >= 2); await sleep(150);
  ok(cam.video.map(h => h.pts).join() === '11,13', `新しい相手のキーフレームから (${cam.video.map(h => h.pts)})`);
  cam.video = [];
  net.phones = net.phones.filter(p => p !== X);
  X.wss.removeAllListeners('connection'); X.wss.on('connection', s => s.terminate()); X.main.terminate();
  await until(() => v.on().length === 1);
  W.video(20, true); await sleep(300);
  ok(cam.video.length === 0 && !v.s.phones.find(p => p.id === W.id).webcam, '相手が切れても、ほかの iPhone の映像は混ざらない');

  console.log('\n[3] 命令は番号の iPhone だけに届く');
  W.got = [];
  net.phones.push(D);
  await until(() => v.on().includes('id-d'));
  D.got = [];
  v.send({ type: 'dim', on: true, phone: 'id-d' }); v.send({ type: 'dim', on: true });
  await until(() => D.got.some(m => m.type === 'dim')); await sleep(150);
  ok(D.got.filter(m => m.type === 'dim').length === 1 && !W.got.some(m => m.type === 'dim'), '番号なしの命令は、2 台以上では受けない');

  console.log('\n[4] 同じ iPhone が USB でも見えたら 1 台のまま USB に');
  const wifiMains = A.mains;
  if (W === A) {
    mux.attach(1);
    ok(await until(() => { const p = v.s.phones.find(q => q.id === 'id-a'); return p && p.connected && p.transport === 'usb'; }), 'USB に切り替わる');
    ok(v.s.phones.filter(p => p.id === 'id-a').length === 1 && A.mains === wifiMains + 1, '二重に数えない');
  } else ok(false, 'テストの前提: 通話・配信の最初の相手は A');

  console.log('\n[5] ペアリングで加える。間違えても、つながっている iPhone に影響しない');
  mux.attach(3);
  ok(await until(() => v.on().includes('id-c')), '初めての iPhone も有線なら自動でつながる');
  const B2 = await iphone('id-b2', '正面');
  net.phones.push(B2);
  const f = await until(() => (v.s.native.addable || []).find(d => d.id === 'id-b2'));
  ok(!!f, '加えられる iPhone に出る');
  const mains = [A, C, D].map(p => p.mains).join();
  v.send({ type: 'native-connect', target: f.target });
  await until(() => v.s.native.pairing && v.s.native.pairing.stage === 'code');
  v.send({ type: 'pair-code', code: '999999' });
  ok(await until(() => v.s.native.pairing && v.s.native.pairing.error === 'wrong'), '間違いを知らせる');
  ok(v.on().length === 3 && [A, C, D].map(p => p.mains).join() === mains, '3 台はつながったまま');
  await until(() => v.s.native.pairing && v.s.native.pairing.stage === 'code');
  v.send({ type: 'pair-code', code: '012345' });
  ok(await until(() => v.on().length === 4), `4 台目が加わる (${v.on()})`);

  console.log('\n[6] 5 台目はつながない');
  net.phones.push(E);
  const fe = await until(() => (v.s.native.addable || []).find(d => d.id === 'id-e'));
  v.send({ type: 'native-connect', target: fe && fe.target });
  ok(await until(() => v.errs('err.maxPhones') === 1), '断る');
  mux.attach(5);
  await sleep(2500);
  ok(v.on().length === 4 && !v.s.phones.some(p => p.id === 'id-e') && E.mains <= 1, `有線で挿しても 4 台のまま。つなぎ直しを繰り返さない (${E.mains} 回)`);

  console.log('\n[7] 接続を切る');
  mux.detach(5);
  D.pending = 100; D.status(); await sleep(100);
  v.send({ type: 'native-disconnect', phone: 'id-d' });
  ok(await until(() => v.errs('err.phoneBusy') === 1) && v.on().includes('id-d'), '未送信があるあいだは切れない');
  D.pending = 0; D.status(); await sleep(100);
  v.send({ type: 'native-disconnect', phone: 'id-d' });
  await until(() => !v.on().includes('id-d'));
  await sleep(2500);
  ok(!v.on().includes('id-d') && v.on().length === 3, '自動ではつなぎ直さない');
  const fd = v.s.native.addable.find(d => d.id === 'id-d');
  v.send({ type: 'native-connect', target: fd && fd.target });
  ok(await until(() => v.on().includes('id-d')), '「つなぐ」で、数字なしでつながる');

  console.log('\n[8] 設定: 共通と iPhone ごと');
  {
    await until(() => v.on().length === 4);
    for (const p of [A, C, D, B2]) p.got = [];
    const cfg = p => p.got.filter(m => m.type === 'config');
    const conf = id => v.s.phones.find(p => p.id === id).config;
    v.send({ type: 'setConfig', patch: { fps: 60 } });
    ok(await until(() => [A, C, D, B2].every(p => cfg(p).some(m => m.config.fps === 60 && m.changed.join() === 'fps'))), '共通の設定は全台に、変わった項目つきで届く');
    v.send({ type: 'setConfig', patch: { orientation: 'portrait' }, phone: 'id-c' });
    await until(() => cfg(C).some(m => m.config.orientation === 'portrait')); await sleep(150);
    ok(cfg(C).length === 2 && cfg(A).length === 1, '向きは、その 1 台だけ');
    v.send({ type: 'setConfig', patch: { torch: true } }); await sleep(200);
    ok(![A, C, D, B2].some(p => cfg(p).some(m => m.config.torch)), '番号の無いライトは、2 台以上では受けない');
    // 人が変えた
    A.send({ type: 'config', by: 'user', changed: ['codec'], config: { codec: 'h264', fps: 24, deviceId: 'back-wide' } });
    ok(await until(() => cfg(C).some(m => m.config.codec === 'h264')), 'iPhone で人が変えた共通の項目は、ほかの iPhone にも届く');
    await sleep(150);
    ok(cfg(C).every(m => m.config.fps === 60) && cfg(A).length === 1, '変えていない項目は使わない。本人には送り返さない');
    // 熱で下げた
    const n = cfg(C).length;
    A.send({ type: 'config', by: 'device', config: { resolution: '720p', fps: 30, deviceId: 'back-wide' } });
    A.status({ limitedBy: 'thermal', limited: { resolution: '1080p', fps: 30 } });
    ok(await until(() => { const l = v.s.phones.find(p => p.id === 'id-a').limited; return l && l.by === 'thermal' && l.fps === 30; }), '熱で下げた画質と理由が画面に届く');
    ok(cfg(C).length === n && conf('id-a').fps === 60 && conf('id-a').resolution !== '720p', '共通の設定とほかの iPhone は変わらない');
    // 前の版 (by が無い)
    A.send({ type: 'config', config: { fps: 24, orientation: 'portrait' } });
    v.send({ type: 'zoom', to: 1, phone: 'id-a' });
    await sleep(300);
    const saved = JSON.parse(fs.readFileSync(path.join(DATA, 'config.json'), 'utf8'));
    ok(saved.fps === 60 && saved.phones['id-a'].orientation === 'portrait' && saved.phones['id-d'].orientation === 'landscape', '前の版の iPhone からは、2 台以上なら iPhone ごとの分だけ使う');
    // 切れているあいだに変えた
    A.got = [];
    A.send({ type: 'config', by: 'user', offline: true, changed: ['fps', 'zoom'], config: { fps: 30, zoom: 2 } });
    ok(await until(() => cfg(A).some(m => m.config.fps === 60 && m.config.zoom === 2)), 'つながっていないあいだの変更: 共通は PC の値に戻し、ズームは使う');
    // 使えない画質
    D.modes = ['1080p60', '1080p30', '4k30']; D.got = [];
    D.main.terminate(); D.pv && D.pv.terminate();
    await until(() => cfg(D).length, 8000);
    v.send({ type: 'setConfig', patch: { resolution: '4k' } });
    ok(await until(() => cfg(D).some(m => m.config.resolution === '4k' && m.config.fps === 30)), '4K60 を使えない 1 台だけ 4K30 に');
    ok(await until(() => cfg(C).some(m => m.config.resolution === '4k' && m.config.fps === 60)) && conf('id-d').fps === 60, 'ほかの iPhone と共通の設定は 4K60 のまま');
    ok(C.got.some(m => m.type === 'group' && m.count === 4), '台数が iPhone に届く');
  }

  v.ws.close(); cam.ws.close();
  await stopServer();
  mux.close(); net.sock.close(); for (const p of [...all, B2]) p.wss.close();
  fs.rmSync(WORK, { recursive: true, force: true });
  console.log(failures ? `\n✗ ${failures} 件失敗` : '\n✓ すべて成功');
  process.exit(failures ? 1 : 0);
})().catch(async e => { console.error(e); await stopServer(); process.exit(1); });
