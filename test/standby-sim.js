#!/usr/bin/env node
// iPhone がつながっていないときの画面 (SPEC 6.5) のテスト。npm run test:standby
//  1. サーバー: 設定が残る・画像の受け口が断るもの・vcam と画面に届く
//  2. OBS 用の画面 (?clean=1): ヘッドレスの Chrome で、3 つの画面・切断 (2 秒 / 5 秒)・OBS の中での透明・設定の画面で画像を選ぶ
//  3. Mac のカメラ: 拡張の Engine を Mac で動かし、同じことと、サーバーがいないときに覚えた画面を出すこと
// 2 は Chrome (CHROME=<パス>)、3 は swiftc、2 と 3 は偽の映像を作る ffmpeg が無ければ飛ばす
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const { WebSocketServer, WebSocket } = require('ws');
const fakePhone = require('./fake-phone');

const ROOT = path.join(__dirname, '..');
// 引数 server / browser / camera でその部分だけ (同時に動かせるようにポートを分ける)
const only = process.argv[2];
const K = { browser: 10, camera: 20, server: 30 }[only] || 0;
const PORT = 18771 + K, HTTP = 18087 + K, CDP = 18088 + K;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'mado-standby-'));
const DATA = path.join(WORK, 'data');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const ok = (c, m) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); if (!c) failures++; };
const until = async (f, ms = 5000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await sleep(25); } return false; };
const near = (a, b, d = 30) => !!a && a.every((v, i) => Math.abs(v - b[i]) <= d);
const RED = [230, 30, 30], BLUE = [38, 50, 75], GREEN = [0, 255, 0], INK = [0x17, 0x17, 0x17];
const show = p => JSON.stringify(p && (p.mid || p));

const ffmpeg = args => spawnSync('ffmpeg', ['-v', 'error', ...args], { maxBuffer: 1 << 26 });
const HAS_FFMPEG = ffmpeg(['-version']).status === 0;
const hex = c => '0x' + c.map(v => v.toString(16).padStart(2, '0')).join('');
const picture = (c, fmt) => ffmpeg(['-f', 'lavfi', '-i', `color=${hex(c)}:s=1920x1080`, '-frames:v', '1', '-f', 'image2pipe', '-c:v', fmt, '-']).stdout;

// ---------------------------------------------------------------- 偽 iPhone (赤い映像を送り続ける)
const phone = { id: 'standby-phone', name: '待機', keys: new Map() };
const P = { up: true, socks: new Set(), preview: null, au: null };
const frame = (kind, h, d) => { const j = Buffer.from(JSON.stringify(h)); const b = Buffer.alloc(5); b[0] = kind; b.writeUInt32BE(j.length, 1); return Buffer.concat([b, j, d]); };
const wss = new WebSocketServer({ port: PORT, host: '127.0.0.1' });
wss.on('connection', ws => {
  if (!P.up) return ws.terminate();
  P.socks.add(ws); ws.on('close', () => P.socks.delete(ws));
  fakePhone.accept(ws, phone, sock => sock.on('message', (d, bin) => {
    if (bin) return;
    const m = JSON.parse(d);
    if (m.type === 'channel' && m.name === 'main') sock.send(JSON.stringify({ type: 'hello', app: 'mado-ios', id: phone.id, device: phone.name, cameras: [], features: ['zoom'] }));
    if (m.type === 'channel' && m.name === 'preview') P.preview = sock;
  }));
});
let pts = 0;
const pump = setInterval(() => {
  if (P.up && P.au && P.preview && P.preview.readyState === 1) P.preview.send(frame(3, { pts: pts += 100000, key: true, codec: 'avc1.42C01F', width: 1280, height: 720, lat: 1, net: 1 }, P.au));
}, 100);
const unplug = () => { P.up = false; for (const s of P.socks) s.terminate(); };
const plug = () => { P.up = true; };

// ---------------------------------------------------------------- サーバー
let srv = null;
async function start() {
  srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, HTTP_PORT: String(HTTP), REC_DIR: path.join(WORK, 'rec'), DATA_DIR: DATA, MDNS: '0', NATIVE_USB: '0', NATIVE_CAMERA: `127.0.0.1:${PORT}`, MADO_LAN: '1' },
    stdio: 'ignore',
  });
  await until(() => fetch(`http://127.0.0.1:${HTTP}/api/info`).then(() => true, () => false), 8000);
}
const stop = () => new Promise(r => { srv.once('exit', r); srv.kill('SIGKILL'); });
async function client(role, host = '127.0.0.1') {
  const v = new WebSocket(`ws://${host}:${HTTP}/ws`);
  v.all = []; v.bins = [];
  v.on('message', (d, bin) => (bin ? v.bins.push(Buffer.from(d)) : v.all.push(JSON.parse(d))));
  await new Promise((r, e) => { v.on('open', r); v.on('error', e); });
  v.say = m => v.send(JSON.stringify(m));
  v.last = t => v.all.filter(m => m.type === t).pop();
  v.say({ type: 'hello', role });
  await until(() => v.last('server'));
  return v;
}
const mode = v => v.last('server').standby.mode;
function post(body, { host = '127.0.0.1', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host, port: HTTP, path: '/api/standby-image', method: 'POST', headers: { 'Content-Length': body.length, ...headers } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    r.on('error', reject); r.end(body);
  });
}
const prefs = () => JSON.parse(fs.readFileSync(path.join(DATA, 'app.json'), 'utf8')).standby;

async function serverTests(blue) {
  console.log('\n[1] サーバー');
  let s = await client('settings');
  const cam = await client('vcam');
  ok(mode(s) === 'mark' && cam.last('standby').mode === 'mark' && !cam.bins.some(b => b[0] === 5), 'はじめはマーク');
  s.say({ type: 'setStandby', mode: 'image' }); s.say({ type: 'setStandby', mode: 'pink' }); await sleep(150);
  ok(mode(s) === 'mark', '画像がまだ無いとき・知らない種類には変わらない');
  ok(await post(Buffer.from('\x89PNG....')) === 415, 'JPEG でないものを断る');
  ok(await post(Buffer.concat([blue, Buffer.alloc(4 * 1024 * 1024)])) === 413, '4MB を超えるものを断る');
  ok(await post(blue, { headers: { Origin: 'http://example.com' } }) === 403, 'ほかのページからを断る');
  const lan = Object.values(os.networkInterfaces()).flat().find(a => a && a.family === 'IPv4' && !a.internal);
  if (lan) {
    ok(await post(blue, { host: lan.address }) === 403, 'ほかの端末からの画像を断る');
    const far = await client('settings', lan.address);
    far.say({ type: 'setStandby', mode: 'green' }); await sleep(150);
    ok(mode(s) === 'mark', 'ほかの端末からは変えられない');
    far.close();
  }
  ok(!fs.existsSync(path.join(DATA, 'standby.jpg')) && mode(s) === 'mark', '断ったものは残らない');
  ok(await post(blue) === 200 && await until(() => mode(s) === 'image'), '画像を送ると「画像」になる');
  await until(() => cam.bins.some(b => b[0] === 5));
  const b = cam.bins.find(x => x[0] === 5), n = b.readUInt32BE(1);
  ok(b.subarray(5 + n).equals(blue) && JSON.parse(b.subarray(5, 5 + n)).rev === cam.last('standby').rev, 'vcam に画像が届く (0x05)');
  s.say({ type: 'setStandby', mode: 'green' });
  ok(await until(() => cam.last('standby').mode === 'green'), 'vcam に緑が届く');
  s.say({ type: 'setStandby', mode: 'image' }); await until(() => mode(s) === 'image' && prefs().mode === 'image');
  s.close(); cam.close(); await stop(); await start();
  s = await client('settings'); const cam2 = await client('vcam');
  ok(mode(s) === 'image' && await until(() => cam2.bins.some(x => x[0] === 5)), '開き直しても残り、vcam にはつないだときに届く');
  fs.renameSync(path.join(DATA, 'standby.jpg'), path.join(DATA, 'x.jpg')); s.close();
  s = await client('settings');
  ok(mode(s) === 'mark', '画像のファイルが無くなったらマーク');
  fs.renameSync(path.join(DATA, 'x.jpg'), path.join(DATA, 'standby.jpg'));
  s.say({ type: 'setStandby', mode: 'mark' }); await until(() => prefs().mode === 'mark');
  s.close(); cam2.close();
}

// ---------------------------------------------------------------- 2・3 で同じ流れを見る。look() → 真ん中の色
const MARK = [0x5C, 0x5B, 0x59];   // マークの真ん中の点
const isMark = x => near(x.mid, MARK, 12) && near(x.corner, INK, 4);
async function flow(name, look, set) {
  const is = (c, ms = 3000) => until(async () => near((await look()).mid, c), ms);
  unplug(); await sleep(300);
  await set('green'); ok(await is(GREEN), `${name}: 緑`);
  await set('image'); ok(await is(BLUE), `${name}: 画像`);
  await set('mark'); ok(await until(async () => isMark(await look())), `${name}: マーク (${JSON.stringify(await look())})`);
  await set('image'); plug();
  ok(await is(RED, 15000), `${name}: つながって映像が届いたら映像 (${show(await look())})`);
  unplug(); await sleep(2000);
  const at2 = (await look()).mid;
  plug();
  ok(near(at2, RED.map(v => v * 0.78)) && await is(RED, 2900), `${name}: 2 秒の切断ではぼかすだけ (${show(at2)})`);
  await sleep(500); unplug(); await sleep(4000);
  const at4 = (await look()).mid; await sleep(1800);
  const at6 = (await look()).mid;
  ok(near(at4, RED.map(v => v * 0.78)) && near(at6, BLUE), `${name}: 5 秒で画像に変わる (4 秒 ${show(at4)} → 6 秒 ${show(at6)})`);
  plug(); ok(await is(RED, 15000), `${name}: つながったら映像に戻る`);
  await set('mark'); await sleep(200); unplug(); await sleep(4000);
  const m4 = (await look()).mid; await sleep(1800);
  const m6 = await look();
  ok(near(m4, RED.map(v => v * 0.78)) && isMark(m6), `${name}: マークのときも、5 秒でマークに変わる (4 秒 ${show(m4)} → 6 秒 ${JSON.stringify(m6)})`);
  plug(); ok(await is(RED, 15000), `${name}: マークからも映像に戻る`);
  await sleep(300); await stop(); await sleep(2000);
  const e2 = (await look()).mid; await sleep(4500);
  ok(near(e2, RED.map(v => v * 0.78)) && isMark(await look()), `${name}: Mado を終了したら、5 秒ぼかしてからマーク (${show(e2)})`);
  unplug(); await start(); S = await client('settings');
}
let S = null;
const set = async m => { S.say({ type: 'setStandby', mode: m }); await until(() => mode(S) === m); };

async function browserTests(png) {
  console.log('\n[2] OBS 用の画面 (Chrome)');
  if (!fs.existsSync(CHROME)) return console.log('  - Chrome が無いので飛ばします');
  const ch = spawn(CHROME, ['--headless=new', `--user-data-dir=${path.join(WORK, 'chrome')}`, `--remote-debugging-port=${CDP}`, '--no-first-run', '--window-size=640,360', '--blink-settings=preferredColorScheme=0', 'about:blank'], { stdio: 'ignore' });
  const open = async (url, before) => {
    let t = null;
    await until(async () => { t = await fetch(`http://127.0.0.1:${CDP}/json/new?about:blank`, { method: 'PUT' }).then(r => r.json()).catch(() => null); return t; }, 10000);
    const c = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise(r => c.on('open', r));
    let n = 0; const wait = new Map();
    c.on('message', d => { const m = JSON.parse(d); if (wait.has(m.id)) { wait.get(m.id)(m.result || m); wait.delete(m.id); } });
    const call = (method, params = {}) => new Promise(r => { wait.set(++n, r); c.send(JSON.stringify({ id: n, method, params })); });
    await call('Page.enable'); await call('DOM.enable');
    if (before) await call('Page.addScriptToEvaluateOnNewDocument', { source: before });
    await call('Page.navigate', { url: `http://localhost:${HTTP}${url}` });
    await sleep(700);
    const js = async e => (await call('Runtime.evaluate', { expression: `(async () => { ${e} })()`, awaitPromise: true, returnByValue: true })).result.value;
    // スクリーンショットの真ん中の RGBA
    const look = async () => {
      const shot = await call('Page.captureScreenshot', { format: 'png' });
      const raw = spawnSync('ffmpeg', ['-v', 'error', '-i', '-', '-vf', 'crop=2:2', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { input: Buffer.from(shot.data, 'base64') }).stdout;
      const corner = spawnSync('ffmpeg', ['-v', 'error', '-i', '-', '-vf', 'crop=2:2:0:0', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { input: Buffer.from(shot.data, 'base64') }).stdout;
      return { mid: [...raw.subarray(0, 3)], a: raw[3], corner: [...corner.subarray(0, 3)] };
    };
    return { call, js, look, close: () => c.close() };
  };
  try {
    unplug(); await until(() => !S.last('server').cameraConnected);
    const p = await open('/viewer?clean=1');
    await p.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await flow('?clean=1', p.look, set);
    unplug(); await set('green');
    const obs = await open('/viewer?clean=1', 'window.obsstudio = {}');
    await obs.call('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    await obs.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    const o = await obs.look();
    ok(o.a === 0, `OBS の中のグリーンバックは透明 (アルファ ${o.a})`);
    await set('image');
    ok(await until(async () => { const x = await obs.look(); return x.a === 255 && near(x.mid, BLUE); }), 'OBS の中でも画像は画像');
    await set('mark');
    ok(await until(async () => { const x = await obs.look(); return x.a === 255 && near(x.corner, INK, 4); }), 'OBS の中でもマークの地は透けない');
    await set('image');
    const v = await open('/viewer');
    ok(await v.js(`return ['standby', 'standbyMark'].every(id => document.getElementById(id).classList.contains('hidden'))`), '操作画面は変わらない');
    // サーバーと切れても、最後の設定の画面を出す
    await stop(); await sleep(6000);
    ok(near((await p.look()).mid, BLUE), 'サーバーと切れても画像のまま');
    await start(); S = await client('settings');
    // 設定の画面で画像を選ぶ
    await set('mark');
    const st = await open('/settings');
    const pick = async file => { const { root } = await st.call('DOM.getDocument'); const { nodeId } = await st.call('DOM.querySelector', { nodeId: root.nodeId, selector: '#standbyFile' }); await st.call('DOM.setFileInputFiles', { nodeId, files: [file] }); };
    const rev = () => S.last('server').standby.rev;
    let r0 = rev();
    fs.writeFileSync(path.join(WORK, 'bad.png'), 'これは画像ではありません');
    await pick(path.join(WORK, 'bad.png'));
    ok(await until(() => st.js(`return !document.getElementById('toast').classList.contains('hidden')`)) && rev() === r0, '読めない画像は「この画像は使えません」');
    fs.writeFileSync(path.join(WORK, 'ok.png'), png);
    await pick(path.join(WORK, 'ok.png'));
    ok(await until(() => mode(S) === 'image' && rev() > r0), 'PNG を選ぶと画像になる');
    const j = Buffer.from(await fetch(`http://127.0.0.1:${HTTP}/standby.jpg`).then(r => r.arrayBuffer()));
    const probe = spawnSync('ffmpeg', ['-hide_banner', '-i', '-'], { input: j }).stderr.toString();
    ok(j[0] === 0xFF && j[1] === 0xD8 && /1920x1080/.test(probe), '1920×1080 の JPEG になっている');
    for (const x of [p, obs, v, st]) x.close();
  } finally { ch.kill(); await sleep(300); }
}

async function cameraTests() {
  console.log('\n[3] Mac のカメラ (拡張の Engine)');
  const X = path.join(ROOT, 'desktop/camera-extension/Extension'), bin = path.join(WORK, 'vcam-peer');
  const src = fs.readdirSync(X).filter(f => f.endsWith('.swift') && f !== 'main.swift').map(f => path.join(X, f));
  const cc = process.platform === 'darwin' ? spawnSync('swiftc', ['-parse-as-library', '-o', bin, ...src, path.join(__dirname, 'vcam-peer.swift')]) : { status: 1, stderr: '' };
  if (cc.error || process.platform !== 'darwin') return console.log('  - swiftc が無いので飛ばします');
  if (cc.status) return ok(false, `コンパイルできない\n${cc.stderr}`);
  const dir = path.join(WORK, 'container');
  const run = () => {
    const p = spawn(bin, [String(HTTP), dir], { stdio: ['ignore', 'pipe', 'ignore'] });
    p.now = null; let buf = '';
    p.stdout.on('data', d => { buf += d; const l = buf.split('\n'); buf = l.pop(); for (const x of l) if (x) p.now = JSON.parse(x); });
    return p;
  };
  unplug(); await until(() => !S.last('server').cameraConnected);   // 先に映像が届くと、ぼかしから始まる
  let cam = run();
  const look = async () => cam.now || { mid: null };
  await until(() => cam.now);
  ok(near(cam.now.corner, INK, 3), `はじめはマーク (地の色 ${show(cam.now.corner)})`);
  await flow('Mac のカメラ', look, set);
  await set('green'); await until(() => near(cam.now.mid, GREEN));
  await set('image'); plug(); await until(() => near(cam.now.mid, RED), 15000); await sleep(300);
  await stop(); await sleep(2000);
  const at2 = cam.now.mid; await sleep(4500);
  ok(near(at2, RED.map(v => v * 0.78)) && near(cam.now.mid, BLUE), `Mado を終了したら、5 秒ぼかしてから画像 (${show(at2)} → ${show(cam.now)})`);
  cam.kill(); cam = run(); await until(() => cam.now); await sleep(500);
  ok(near(cam.now.mid, BLUE), 'Mado を起動していないときも画像');
  cam.kill(); fs.writeFileSync(path.join(dir, 'standby.jpg'), 'こわれた'); cam = run(); await until(() => cam.now); await sleep(300);
  ok(near(cam.now.corner, INK, 3), '画像が壊れていたらマーク');
  cam.kill(); fs.writeFileSync(path.join(dir, 'standby.json'), '{'); cam = run(); await until(() => cam.now);
  ok(near(cam.now.corner, INK, 3), '設定が壊れていたらマーク');
  cam.kill();
}

(async () => {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(DATA, 'native.json'), JSON.stringify({ known: [fakePhone.savedEntry(phone, { lastIp: '127.0.0.1' })] }));
  const blue = HAS_FFMPEG ? picture(BLUE, 'mjpeg') : Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(100)]);
  if (HAS_FFMPEG) P.au = ffmpeg(['-f', 'lavfi', '-i', `color=${hex(RED)}:s=1280x720`, '-frames:v', '1', '-c:v', 'libx264', '-profile:v', 'baseline', '-level', '3.1', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-f', 'h264', '-']).stdout;
  try {
    await start();
    if (!only || only === 'server') await serverTests(blue); else await post(blue);
    S = await client('settings');
    if (!HAS_FFMPEG) console.log('\n  - ffmpeg が無いので、映像を使う確認は飛ばします');
    else {
      if (!only || only === 'browser') await browserTests(picture(BLUE, 'png'));
      if (!only || only === 'camera') { await set('mark'); await cameraTests(); }
    }
  } catch (e) { ok(false, e.stack); }
  clearInterval(pump);
  srv.kill('SIGKILL'); wss.close();
  for (const c of wss.clients) c.terminate();
  try { fs.rmSync(WORK, { recursive: true, force: true }); } catch { /* Chrome がまだ書いている */ }
  console.log(failures ? `\n${failures} 件失敗` : '\nすべて成功');
  process.exit(failures ? 1 : 0);
})();
