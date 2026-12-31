#!/usr/bin/env node
// ペアリングと Wi-Fi の暗号化のテスト (npm run test:pairing)。SPEC 4.1
// iPhone 側は本物の CameraServer.swift を Mac で動かし (camera-server-peer.swift)、::1 からの接続を Wi-Fi、
// 127.0.0.1 からの接続を有線に見立てる (LAN のアドレスはファイアウォールに止められるため)。間に中継を置いて、切る・書き換える・使い回す・間に入る相手をまねる。
'use strict';
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { spawn, spawnSync } = require('child_process');
const { WebSocketServer, WebSocket } = require('ws');
const { Handshake, EMPTY } = require('../noise');
const { SecureSocket, Pairing, sessionPrologue, PAIR_PROLOGUE } = require('../secure');
const fakePhone = require('./fake-phone');

const ROOT = path.join(__dirname, '..');
const PHONE_PORT = 18767, PROXY_PORT = 18768, FAKE_PORT = 18769, HTTP_PORT = 18084;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'mado-pair-'));
const DATA = path.join(WORK, 'data'), REC = path.join(WORK, 'rec'), MUX = path.join(WORK, 'mux');
const WIFI = '::1', H = `[${WIFI}]`;
if (process.platform !== 'darwin') { console.log('Mac で実行してください (Swift が要る)'); process.exit(1); }

let failures = 0;
function ok(c, m) { console.log(`  ${c ? '✓' : '✗'} ${m}`); if (!c) failures++; }
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(f, ms = 8000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await f(); if (v) return v; await sleep(30); } return null; }

// ---------------------------------------------------------------- 本物の iPhone 側 (Swift)
const BIN = path.join(WORK, 'phone');
const cc = spawnSync('swiftc', ['-o', BIN, path.join(__dirname, 'camera-server-peer.swift'), ...['Net/CameraServer', 'Net/Noise', 'Net/Pairing', 'Recording/Outbox', 'Recording/RecSettings', 'Camera/PreviewEncoder'].map(f => path.join(ROOT, `ios/Mado/${f}.swift`))], { encoding: 'utf8' });
if (cc.status !== 0) { console.error(cc.stderr.slice(0, 3000)); process.exit(1); }
const events = [];
let swift;
function startPhone() {
  const tmp = path.join(WORK, 'phone-tmp'); fs.mkdirSync(tmp, { recursive: true });
  swift = spawn(BIN, [String(PHONE_PORT), tmp], { stdio: ['pipe', 'pipe', 'inherit'] });
  readline.createInterface({ input: swift.stdout }).on('line', l => { let e; try { e = JSON.parse(l); } catch { return; } events.push(e); });
}
const phone = o => swift.stdin.write(JSON.stringify(o) + '\n');
const last = ev => [...events].reverse().find(e => e.ev === ev);
const connects = () => events.filter(e => e.ev === 'connected' && e.on).length;
const code = () => { const e = last('pairing'); return e && e.code; };

// ---------------------------------------------------------------- 中継 (PC → 中継 → iPhone)。TCP のまま流し、切る・1 バイト変える・記録する
const proxy = { socks: new Set(), flip: false, captured: [] };
const proxyServer = net.createServer(a => {
  const b = net.connect(PHONE_PORT, WIFI);
  proxy.socks.add(a);
  const cap = { up: [] }; proxy.captured.push(cap);
  a.on('data', d => { cap.up.push(Buffer.from(d)); b.write(d); });
  b.on('data', d => { if (proxy.flip && d.length > 20) { proxy.flip = false; d = Buffer.from(d); d[d.length - 1] ^= 1; } a.write(d); });
  for (const [x, y] of [[a, b], [b, a]]) { x.on('error', () => {}); x.on('close', () => { proxy.socks.delete(a); y.destroy(); }); }
});
const cut = () => { for (const s of proxy.socks) s.destroy(); };

// ---------------------------------------------------------------- PC
let server, log = '';
const seen = [];     // ビューアーに届いた全部
let viewer, state;
async function startServer(env = {}, data = DATA) {
  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, MDNS: '0', NATIVE_USB: '0', NATIVE_CAMERA: '', REC_DIR: REC, DATA_DIR: data, HTTP_PORT: String(HTTP_PORT), ...env } });
  for (const s of [server.stdout, server.stderr]) s.on('data', d => { log += d; if (process.env.VERBOSE) process.stdout.write('[server] ' + d); });
  state = null;
  await until(() => new Promise(r => {
    const w = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
    w.on('error', () => r(false));
    w.on('open', () => { viewer = w; w.send(JSON.stringify({ type: 'hello', role: 'viewer' })); r(true); });
    w.on('message', (d, bin) => { if (bin) { frames++; return; } seen.push(String(d)); const m = JSON.parse(d); if (m.type === 'server') state = m.native; });
  }));
  await until(() => state);
}
let frames = 0;
const stopServer = () => new Promise(r => { server.once('exit', r); server.kill('SIGINT'); setTimeout(() => server.kill('SIGINT'), 100); });
const say = o => viewer.send(JSON.stringify(o));
const saved = (data = DATA) => JSON.parse(fs.readFileSync(path.join(data, 'native.json'), 'utf8'));
const codes = [];
const wrongOf = c => (c[5] === '0' ? c.slice(0, 5) + '1' : c.slice(0, 5) + '0');

// ---------------------------------------------------------------- 直接つなぐ相手 (::1 = Wi-Fi から)
function raw(first, { wait = 1200 } = {}) {
  return new Promise(res => {
    const ws = new WebSocket(`ws://${H}:${PHONE_PORT}/`), got = [];
    const done = closed => { res({ got, closed }); ws.terminate(); };
    ws.on('open', () => ws.send(first));
    ws.on('message', (d, bin) => got.push(bin ? d : JSON.parse(d)));
    ws.on('error', () => {}); ws.on('close', () => done(true));
    setTimeout(() => done(false), wait);
  });
}
const sessionFirst = (k, channel = 'main', key = Buffer.from(k.key, 'base64')) => {
  const hs = new Handshake({ initiator: true, psk: key, prologue: Buffer.from(sessionPrologue(k.pair, channel)) });
  return JSON.stringify({ type: 'secure', v: 1, mode: 'session', pair: k.pair, channel, m: hs.write().toString('base64') });
};
/** ペアリングする別の PC */
function otherPC(id, name, enter = c => c) {
  return new Promise(res => {
    const before = events.length;
    const p = new Pairing(new WebSocket(`ws://${H}:${PHONE_PORT}/`), { id, name });
    p.on('shown', async () => { const e = await until(() => events.slice(before).find(x => x.ev === 'pairing' && x.code)); p.enter(enter(e.code)); });
    p.on('done', v => res({ ok: true, pair: v.pair, key: v.key.toString('base64') }));
    p.on('fail', reason => res({ ok: false, reason }));
  });
}
function openSession(k, channel, id) {
  return new Promise(res => {
    const s = new SecureSocket(new WebSocket(`ws://${H}:${PHONE_PORT}/`), { mode: 'session', pair: k.pair, key: Buffer.from(k.key, 'base64'), channel });
    s.got = []; s.closed = false;
    s.on('open', () => { if (id) s.send(JSON.stringify({ type: 'channel', name: channel, pc: { id, name: id }, pair: k.pair })); res(s); });
    s.on('message', (d, bin) => s.got.push(bin ? d : JSON.parse(d)));
    s.on('error', e => { s.err = e.mado; res(s); }); s.on('close', () => { s.closed = true; });
  });
}

(async () => {
  startPhone();
  await new Promise(r => proxyServer.listen(PROXY_PORT, WIFI, r));
  // 録画の断片 (本物の fMP4)
  const FX = path.join(WORK, 'fx');
  const mk = spawnSync('swift', [path.join(__dirname, 'make-fmp4.swift'), FX, '6', '640', '360', '30', 'hevc', '0'], { encoding: 'utf8' });
  if (mk.status !== 0) throw new Error(mk.stderr);
  const segs = fs.readdirSync(FX).filter(n => n.startsWith('seg-')).sort().map(n => path.join(FX, n));
  const whole = Buffer.concat([path.join(FX, 'init.mp4'), ...segs].map(f => fs.readFileSync(f)));
  // iPhone 側が待ち受けを始めるまで待つ
  await until(() => new Promise(r => { const c = net.connect(PHONE_PORT, WIFI, () => { c.destroy(); r(true); }); c.on('error', () => r(false)); }), 20000);
  const target = `${H}:${PROXY_PORT}`;

  console.log('\n[1] Wi-Fi の初回: 6 桁');
  // つながる前に、PC は形式を、iPhone は解像度と fps を変えてある
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ codec: 'h264', resolution: '1080p', fps: 30 }));
  phone({ op: 'edit', m: { resolution: '4k', fps: 24 } });
  await startServer({ REMUX: 'off' });
  say({ type: 'native-connect', target });
  await sleep(600);
  ok(!code() && !(state.pairing) && state.errorKey && state.errorKey.key === 'wifi.busy', '接続待ちの画面でなければ、数字を出さずに断る');
  phone({ op: 'allow', on: true });
  await sleep(100);
  say({ type: 'native-connect', target });
  ok(!!await until(() => code() && state.pairing && state.pairing.stage === 'code'), 'iPhone に 6 桁が出て、PC は入力待ちになる');
  ok(/^\d{6}$/.test(code()) && last('pairing').pc && state.pairing.name === 'Swift iPhone', `iPhone には PC の名前、PC には iPhone の名前が出る (${last('pairing').pc} / ${state.pairing.name})`);
  const c1 = code(); codes.push(c1);
  say({ type: 'pair-code', code: wrongOf(c1) });
  ok(!!await until(() => state.pairing && state.pairing.stage === 'code' && state.pairing.error === 'wrong' && code() && code() !== c1), '違う 6 桁は失敗し、新しい数字になる');
  ok(!saved().known.some(k => k.key) && !last('stored'), '失敗では何も保存しない');
  codes.push(code());
  say({ type: 'pair-cancel' });
  ok(!!await until(() => !code() && !state.pairing), 'PC で取り消すと iPhone の数字も消える');
  say({ type: 'native-connect', target });
  await until(() => code() && state.pairing && state.pairing.stage === 'code');
  codes.push(code());
  phone({ op: 'cancel' });
  ok(!!await until(() => !code() && !state.pairing), 'iPhone で取り消すと PC の入力も消える');
  say({ type: 'native-connect', target });
  await until(() => code() && state.pairing && state.pairing.stage === 'code');
  codes.push(code());
  say({ type: 'pair-code', code: code() });
  ok(!!await until(() => state.connected && state.transport === 'wifi' && last('preview') && last('preview').on), '正しい 6 桁で、main と preview がつながる');
  const mine = saved().known.find(k => k.key);
  ok(mine && mine.id === 'swift-iphone' && state.saved.length === 1 && last('saved').list.length === 1 && last('saved').connected === saved().pcId, '両方に保存される');
  ok((fs.statSync(path.join(DATA, 'native.json')).mode & 0o777) === 0o600, 'native.json は自分だけが読める (0600)');

  const cfg = () => { const m = [...seen].reverse().map(x => JSON.parse(x)).find(x => x.config); return m ? m.config : {}; };
  ok(!!await until(() => cfg().resolution === '4k' && cfg().fps === 24) && cfg().codec === 'h264', `つながる前に iPhone で変えた設定が残り、ほかは PC の値 (${cfg().resolution} ${cfg().fps}fps ${cfg().codec})`);

  console.log('\n[1b] 暗号化した接続の上のズーム');
  const zooms = () => events.filter(e => e.ev === 'message' && e.type === 'zoom').map(e => e.m);
  say({ type: 'zoom', to: 2.4 }); say({ type: 'zoom', dir: 1 }); say({ type: 'zoom', dir: 0 });
  ok(!!await until(() => zooms().length === 3) && zooms()[0].to === 2.4 && zooms()[1].dir === 1 && zooms()[2].dir === 0, 'PC のズームの命令が iPhone に届く');
  phone({ op: 'json', m: { type: 'zoom-state', factor: 2.4 } });
  ok(!!await until(() => seen.some(x => { const m = JSON.parse(x); return m.type === 'zoom-state' && m.factor === 2.4; })), 'iPhone の倍率がビューアーに届く');

  console.log('\n[2] 暗号化した録画とライブ映像');
  phone({ op: 'frame', pts: 1000 });
  await sleep(200);
  phone({ op: 'frame', pts: 2000 });
  ok(!!await until(() => frames > 0), 'ライブ映像がビューアーに届く');
  phone({ op: 'recording', on: true });
  phone({ op: 'begin', recId: 'R1', file: path.join(FX, 'init.mp4') });
  phone({ op: 'seg', recId: 'R1', seq: 0, file: segs[0] });
  await sleep(300);
  const n1 = connects();
  cut();
  phone({ op: 'seg', recId: 'R1', seq: 1, file: segs[1] });
  phone({ op: 'seg', recId: 'R1', seq: 2, file: segs[2] });
  ok(!!await until(() => connects() > n1 && state.connected), '切れても、数字なしでつなぎ直す');
  await sleep(300);
  const n2 = connects();
  proxy.flip = true;   // iPhone → PC の次のかたまりを 1 バイト変える
  phone({ op: 'seg', recId: 'R1', seq: 3, file: segs[3] });
  ok(!!await until(() => connects() > n2 && state.connected), '1 バイト変わると閉じ、つなぎ直して送り直す');
  for (let i = 4; i < segs.length; i++) phone({ op: 'seg', recId: 'R1', seq: i, file: segs[i] });
  phone({ op: 'end', recId: 'R1', seq: segs.length - 1 });
  phone({ op: 'recording', on: false });
  await until(async () => { phone({ op: 'pending' }); await sleep(100); return last('pending') && last('pending').bytes === 0; });
  await sleep(500);
  const files = fs.readdirSync(REC).filter(f => f.endsWith('.mp4'));
  // init はサーバーが撮影情報を書き足すので、そのあとの断片を比べる
  const body = Buffer.concat(segs.map(f => fs.readFileSync(f))), got = files.length ? fs.readFileSync(path.join(REC, files[0])) : EMPTY;
  ok(files.length === 1 && got.length === whole.length && got.subarray(-body.length).equals(body), `録画は 1 本で、送った断片と 1 バイトも違わない (${files.length} 本・${whole.length} B)`);
  const wire = Buffer.concat(proxy.captured.flatMap(c => c.up)).toString('latin1');
  ok(!wire.includes('"config"') && !wire.includes('preview-ack') && !wire.includes(mine.key), '通信に設定・ack・鍵が平文で出ない');

  console.log('\n[3] 鍵の無い相手・使い回し (今の接続は切れない)');
  const steady = connects();
  let r = await raw(JSON.stringify({ type: 'channel', name: 'main', version: '1.0.2' }));
  ok(r.closed && !r.got.length && !!last('oldPC'), '平文の channel には何も返さず閉じ、「PC を更新」を出す');
  r = await raw(JSON.stringify({ type: 'channel', name: 'preview' }));
  ok(r.closed && !r.got.length, '平文の preview も同じ');
  r = await raw(sessionFirst({ pair: crypto.randomUUID(), key: mine.key }));
  ok(r.closed && r.got.length === 1 && r.got[0].error === 'pair-required' && Object.keys(r.got[0]).length === 3, '知らない鍵の ID: pair-required だけ');
  r = await raw(sessionFirst(mine, 'main', crypto.randomBytes(32)));
  ok(r.closed && r.got.length === 1 && r.got[0].error === 'pair-required', '鍵が違う: pair-required だけ');
  r = await raw(JSON.stringify({ type: 'secure', v: 2, mode: 'session', m: '' }));
  ok(r.closed && r.got.length === 1 && r.got[0].error === 'version', '知らない版: version だけ');
  const replay = sessionFirst(mine);
  r = await raw(replay, { wait: 6500 });
  ok(r.closed && r.got.length === 1 && r.got[0].m && !r.got[0].error, '正しい 1 通目だけを使い回しても、返るのはハンドシェイクの返事だけで、5 秒で閉じる');
  const z0 = zooms().length;
  r = await raw(JSON.stringify({ type: 'zoom', to: 5 }));
  ok(r.closed && !r.got.length, '鍵の無い PC のズームの命令には何も返さず閉じる');
  r = await new Promise(res => {   // ペアリングを始めただけの (6 桁を確かめていない) 暗号化した接続から
    const w = new WebSocket(`ws://${H}:${PHONE_PORT}/`), hs = new Handshake({ initiator: true, prologue: Buffer.from(PAIR_PROLOGUE) });
    w.on('open', () => w.send(JSON.stringify({ type: 'secure', v: 1, mode: 'pair', m: hs.write().toString('base64') })));
    w.on('message', (d, bin) => {
      if (bin) return;
      const m = JSON.parse(d);
      if (!m.m) return;
      hs.read(Buffer.from(m.m, 'base64'));
      w.send(hs.split().tx.encrypt(EMPTY, Buffer.from([0]), Buffer.from(JSON.stringify({ type: 'zoom', to: 5 }))));
    });
    w.on('error', () => {}); w.on('close', () => res('closed')); setTimeout(() => { res('open'); w.terminate(); }, 1500);
  });
  ok(zooms().length === z0, '6 桁を確かめる前のズームの命令も受けない');
  const idle = await Promise.all([1, 2, 3, 4].map(() => new Promise(res => { const w = new WebSocket(`ws://${H}:${PHONE_PORT}/`); w.on('open', () => res(w)); w.on('error', () => res(w)); })));
  const fifth = await new Promise(res => { const w = new WebSocket(`ws://${H}:${PHONE_PORT}/`); w.on('open', () => res(false)); w.on('error', () => res(true)); setTimeout(() => res(true), 1500); });
  ok(fifth, '確かめ終わらない接続は 4 本まで');
  for (const w of idle) w.terminate();
  ok(connects() === steady && state.connected, 'ここまで、今の接続は 1 度も切れていない');

  console.log('\n[4] 順番・使い回し・ほかの PC');
  viewer.close(); await stopServer();
  await until(() => last('connected') && !last('connected').on);
  const pcId = saved().pcId;
  let s = await openSession(mine, 'main', pcId);
  await until(() => s.got.some(m => m.type === 'hello'));
  ok(s.got.some(m => m.type === 'hello'), '鍵のある PC には hello が届く');
  const dup = s.tx.encrypt(EMPTY, Buffer.from([0]), Buffer.from('{"type":"keyframe"}'));
  s.ws.send(dup); s.ws.send(dup);
  ok(!!await until(() => s.closed, 2000), '同じものを 2 回送ると閉じる');
  s = await openSession(mine, 'main', pcId);
  const x1 = s.tx.encrypt(EMPTY, Buffer.from([0]), Buffer.from('{"type":"keyframe"}')), x2 = s.tx.encrypt(EMPTY, Buffer.from([0]), Buffer.from('{"type":"dim"}'));
  s.ws.send(x2); s.ws.send(x1);
  ok(!!await until(() => s.closed, 2000), '順番を変えると閉じる');
  s = await openSession(mine, 'main', pcId);
  s.ws.send('{"type":"keyframe"}');
  ok(!!await until(() => s.closed, 2000), '途中で平文に戻すと閉じる');
  await sleep(200);
  const B = await otherPC('pc-b', 'PC B');
  ok(B.ok, '2 台目の PC もペアリングできる');
  const main = await openSession(mine, 'main', pcId);
  await until(() => main.got.length);
  let b = await openSession(B, 'main', 'pc-b');
  ok(b.err === 'busy' && !main.closed, '今の PC がつながっているあいだ、ほかの PC は Wi-Fi で割り込めない');
  b = await openSession(B, 'preview', 'pc-b');
  ok(!!await until(() => b.closed, 2000) && !main.closed, 'ほかの PC の鍵ではライブ映像も受けられない');
  const wired = () => new Promise(res => { const w = new WebSocket(`ws://127.0.0.1:${PHONE_PORT}/`); w.got = []; w.on('message', d => w.got.push(JSON.parse(d))); w.on('open', () => { w.send(JSON.stringify({ type: 'channel', name: 'main', pc: { id: 'pc-c', name: 'PC C' }, pair: null })); setTimeout(() => res(w), 500); }); w.on('close', () => { w.gone = true; }); });
  phone({ op: 'recording', on: true });
  await sleep(200);
  let w = await wired();
  ok(w.got.length === 1 && w.got[0].error === 'busy' && !main.closed, '録画中は、有線のほかの PC も断る');
  phone({ op: 'recording', on: false });
  await sleep(200);
  w = await wired();
  const pk = w.got.find(m => m.type === 'pair-key');
  ok(main.closed && w.got.some(m => m.type === 'hello') && pk, '待機中なら、有線は割り込めて鍵が渡る');
  ok(!last('saved').list.some(p => p.pcId === 'pc-c'), 'pair-ok が来るまで iPhone は保存しない');
  w.send(JSON.stringify({ type: 'pair-ok', pair: pk.pair }));
  ok(!!await until(() => last('saved').list.some(p => p.pcId === 'pc-c')) && last('newPC').name === 'PC C', 'pair-ok で保存し「PC C を保存しました」を出す');
  w.terminate();
  await sleep(200);
  phone({ op: 'forget', pcId: 'pc-b' });
  await sleep(200);
  b = await openSession(B, 'main', 'pc-b');
  ok(b.err === 'pair-required', 'iPhone で「削除」した PC はつながらない');

  console.log('\n[5] 有線 → 抜いて Wi-Fi (新しい PC。偽の usbmuxd)');
  const mux = await fakePhone.fakeMux(MUX, PHONE_PORT);
  const DATA2 = path.join(WORK, 'data2');
  await startServer({ NATIVE_USB: '', USBMUXD_SOCKET_ADDRESS: `UNIX:${MUX}` }, DATA2);
  const nNew = events.filter(e => e.ev === 'newPC').length;
  mux.attach();
  ok(!!await until(() => state.connected && state.transport === 'usb' && state.saved.length === 1), '有線でつなぐと、数字なしで鍵が渡る');
  ok(!!await until(() => events.filter(e => e.ev === 'newPC').length === nNew + 1), 'iPhone に「保存しました」が 1 回出る');
  const pair1 = saved(DATA2).known[0].pair;
  mux.detach();
  await until(() => !state.connected);
  mux.attach();
  await until(() => state.connected);
  await sleep(400);
  ok(saved(DATA2).known[0].pair === pair1 && events.filter(e => e.ev === 'newPC').length === nNew + 1, '挿し直しても鍵はそのままで、もう出ない');
  say({ type: 'native-connect', target });   // Wi-Fi の接続先 (ふだんは mDNS で見つかる)
  viewer.close(); await stopServer();
  const j2 = saved(DATA2); j2.known[0].lastIp = H; fs.writeFileSync(path.join(DATA2, 'native.json'), JSON.stringify(j2));
  await startServer({ NATIVE_USB: '', USBMUXD_SOCKET_ADDRESS: `UNIX:${MUX}` }, DATA2);
  await until(() => state.connected && state.transport === 'usb');
  mux.detach();
  ok(!!await until(() => state.connected && state.transport === 'wifi'), '抜くと、数字なしで Wi-Fi に切り替わる');
  say({ type: 'native-forget', id: 'swift-iphone' });
  ok(!!await until(() => !state.connected && !state.saved.length), 'PC で「削除」すると切れて、一覧から消える');
  await sleep(2500);
  ok(!state.connected && !state.pairing && !code(), '削除したあと、自動でつながず、数字も出ない');
  viewer.close(); await stopServer(); mux.close();

  console.log('\n[6] 間に入る相手・まねる相手');
  {
    // 両側と別々にハンドシェイクして、中身を流す中継
    const mitm = new WebSocketServer({ port: FAKE_PORT, host: WIFI });
    mitm.on('connection', a => {
      let ta, tb; const q = [];
      const up = new WebSocket(`ws://${H}:${PHONE_PORT}/`), hs = new Handshake({ initiator: true, prologue: Buffer.from(PAIR_PROLOGUE) });
      up.on('open', () => up.send(JSON.stringify({ type: 'secure', v: 1, mode: 'pair', m: hs.write().toString('base64') })));
      const fwd = d => up.send(tb.tx.encrypt(EMPTY, ta.rx.decrypt(EMPTY, d)));
      up.on('message', (d, bin) => {
        if (!tb) { const m = JSON.parse(d); if (!m.m) return a.terminate(); hs.read(Buffer.from(m.m, 'base64')); tb = hs.split(); q.splice(0).forEach(fwd); return; }
        if (bin) a.send(ta.tx.encrypt(EMPTY, tb.rx.decrypt(EMPTY, d)));
      });
      a.on('message', (d, bin) => {
        if (!bin) { const h = new Handshake({ initiator: false, prologue: Buffer.from(PAIR_PROLOGUE) }); h.read(Buffer.from(JSON.parse(d).m, 'base64')); a.send(JSON.stringify({ type: 'secure', v: 1, m: h.write().toString('base64') })); ta = h.split(); return; }
        if (tb) fwd(d); else q.push(d);
      });
      for (const [x, y] of [[a, up], [up, a]]) { x.on('close', () => y.terminate()); x.on('error', () => {}); }
    });
    const D3 = path.join(WORK, 'data3');
    await startServer({}, D3);
    const stored = events.filter(e => e.ev === 'stored').length;
    say({ type: 'native-connect', target: `${H}:${FAKE_PORT}` });
    await until(() => code() && state.pairing && state.pairing.stage === 'code');
    const c = code(); codes.push(c);
    say({ type: 'pair-code', code: c });
    ok(!!await until(() => state.pairing && state.pairing.error === 'wrong'), '間に入った相手がいると、数字が正しくても失敗する');
    ok(!saved(D3).known.length && events.filter(e => e.ev === 'stored').length === stored, 'どちらにも何も保存されない');
    say({ type: 'pair-cancel' });
    await sleep(200);
    for (const x of mitm.clients) x.terminate();
    await new Promise(r2 => mitm.close(r2));

    // PC の pair-c・pair-n をそのまま送り返す iPhone
    let mode = 'mirror', hits = 0;
    const fake = new WebSocketServer({ port: FAKE_PORT, host: WIFI });
    fake.on('connection', a => {
      hits++;
      let t;
      a.on('message', (d, bin) => {
        if (!bin) {
          if (mode === 'old') return a.send(JSON.stringify({ type: 'hello', app: 'mado-ios', version: '1.0.2', model: 'iPhone12,1', cameras: [] }));
          const h = new Handshake({ initiator: false, prologue: Buffer.from(PAIR_PROLOGUE) }); h.read(Buffer.from(JSON.parse(d).m, 'base64')); a.send(JSON.stringify({ type: 'secure', v: 1, m: h.write().toString('base64') })); t = h.split(); return;
        }
        const m = JSON.parse(t.rx.decrypt(EMPTY, d).subarray(1));
        const back = m.type === 'pair-start' ? { type: 'pair-code-shown', iphone: { id: 'x', name: 'x' } } : m;
        a.send(t.tx.encrypt(EMPTY, Buffer.from([0]), Buffer.from(JSON.stringify(back))));
      });
    });
    say({ type: 'native-connect', target: `${H}:${FAKE_PORT}` });
    await until(() => state.pairing && state.pairing.stage === 'code');
    say({ type: 'pair-code', code: '123456' });
    ok(!!await until(() => state.pairing && state.pairing.error === 'wrong') && !saved(D3).known.length, 'こちらの pair-c をそのまま返す相手は失敗する');
    say({ type: 'pair-cancel' });
    await sleep(200);
    mode = 'old';
    say({ type: 'native-connect', target: `${H}:${FAKE_PORT}` });
    ok(!!await until(() => state.errorKey && state.errorKey.key === 'wifi.updateIphone'), '前の版の iPhone には「更新してください」を出す');
    const h0 = hits;
    await sleep(2500);
    ok(hits === h0 && !state.connected, '平文では続けず、自動で試し直しもしない');
    viewer.close(); await stopServer();
    for (const x of fake.clients) x.terminate();
    fake.close();
  }

  console.log('\n[7] 5 回間違えると 60 秒受け付けない');
  {
    // 直前の間違い ([6] の 1 回) も続きに数える
    let tries = 0, res;
    do { res = await otherPC('pc-x', 'PC X', wrongOf); tries++; } while (res.reason === 'wrong' && tries < 8);
    ok(res.reason === 'wait' && tries <= 6, `${tries} 回目は数字を出さずに断る`);
    ok(!code(), '断っているあいだ数字は出ない');
  }

  ok(![...codes, mine.key].some(x => log.includes(x) || seen.some(m => m.includes(x))), 'ログにもビューアーへのメッセージにも、鍵と数字が出ない');

  swift.stdin.end(); proxyServer.close(); cut();
  fs.rmSync(WORK, { recursive: true, force: true });
  console.log(failures ? `\n失敗 ${failures} 件` : '\nすべて成功');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); try { console.error(JSON.stringify(state), events.slice(-5), log.slice(-600)); swift.kill(); server.kill('SIGKILL'); } catch { /* noop */ } process.exit(1); });
