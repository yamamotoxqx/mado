#!/usr/bin/env node
// ズーム (SPEC 3.1・4・9) のテスト。npm run test:zoom
//  1. サーバー: おかしい値を断る、live を間引く、config.json に書くのは止まったあとだけ、back-auto の読み替え、ズームの無い iPhone
//  2. PC の入力: ヘッドレスの Chrome でビューアーを開き、合成したイベント (ホイール・トラックパッド・タッチ・キー・ボタン) で偽 iPhone に届く命令を見る。
//     Chrome が無ければ 2 は飛ばす (CHROME=<パス> で指定できる)
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { WebSocketServer, WebSocket } = require('ws');
const fakePhone = require('./fake-phone');

const ROOT = path.join(__dirname, '..');
const PORT = 18770, HTTP = 18085, CDP = 18086;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'mado-zoom-'));
const DATA = path.join(WORK, 'data');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const ok = (c, m) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); if (!c) failures++; };
const until = async (f, ms = 5000) => { const t = Date.now(); while (Date.now() - t < ms) { if (f()) return true; await sleep(20); } return false; };

// ---------------------------------------------------------------- 偽 iPhone
const phone = { id: 'zoom-phone', name: 'ズーム', keys: new Map() };
const P = { ws: null, got: [], features: ['zoom'], zoom: { factor: 1, min: 0.5, max: 5, stops: [0.5, 1], pinchMin: 0.5, pinchMax: 5, moving: false }, camera: 'back-wide' };
const CAMS = [['back-ultrawide', '0.5×'], ['back-wide', '1×'], ['front', '自撮り']].map(([id, detail]) => ({ id, label: id, detail, position: id === 'front' ? 'front' : 'back', hasTorch: id !== 'front', modes: [] }));
const say = m => P.ws && P.ws.readyState === 1 && P.ws.send(JSON.stringify(m));
const status = () => say({ type: 'status', actual: { width: 1920, height: 1080, frameRate: 30 }, camera: P.camera, zoom: P.features.includes('zoom') ? P.zoom : undefined, recording: null, pendingBytes: 0, transport: 'wifi', thermal: 'nominal' });
const wss = new WebSocketServer({ port: PORT, host: '127.0.0.1' });
wss.on('connection', ws => fakePhone.accept(ws, phone, sock => {
  sock.on('message', (d, bin) => {
    if (bin) return;
    const m = JSON.parse(d);
    if (m.type === 'channel') {
      if (m.name !== 'main') return;
      P.ws = sock;
      say({ type: 'hello', app: 'mado-ios', id: phone.id, device: phone.name, cameras: CAMS, features: P.features });
      status();
      return;
    }
    if (m.type === 'config') P.config = m.config;
    if (m.type === 'zoom') P.got.push({ ...m, at: Date.now() });
    if (m.type === 'zoom' && m.to) { P.zoom.factor = m.to; status(); }
  });
}));
const take = () => { const g = P.got; P.got = []; return g; };

// ---------------------------------------------------------------- サーバー
let srv = null;
function start() {
  srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, HTTP_PORT: String(HTTP), REC_DIR: path.join(WORK, 'rec'), DATA_DIR: DATA, MDNS: '0', NATIVE_USB: '0', NATIVE_CAMERA: `127.0.0.1:${PORT}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = ''; srv.stdout.on('data', d => { log += d; }); srv.stderr.on('data', d => { log += d; });
  srv.log = () => log;
}
const configFile = () => JSON.parse(fs.readFileSync(path.join(DATA, 'config.json'), 'utf8'));
async function viewer() {
  const v = new WebSocket(`ws://127.0.0.1:${HTTP}/ws`);
  v.all = [];
  v.on('message', (d, bin) => { if (!bin) v.all.push(JSON.parse(d)); });
  await new Promise((r, e) => { v.on('open', r); v.on('error', e); });
  v.send(JSON.stringify({ type: 'hello', role: 'viewer' }));
  await until(() => v.all.some(m => m.type === 'welcome'));
  v.say = m => v.send(JSON.stringify(m));
  return v;
}

async function serverTests() {
  console.log('\n[1] サーバー');
  const v = await viewer();
  ok(configFile && v.all.find(m => m.type === 'welcome').config.nativeDeviceId === 'back-wide', '保存済みの back-auto は back-wide に読み替える');
  ok(P.config.deviceId === 'back-wide' && !('zoom' in P.config), '倍率がまだ分からないあいだは iPhone に送らない');
  ok(v.all.filter(m => m.type === 'server').pop().native.features.includes('zoom'), 'features がビューアーに届く');
  for (const bad of [{ to: 0 }, { to: 21 }, { to: '2' }, { to: null }, {}, { dir: 2 }, { dir: '1' }, { to: -1, live: true }]) v.say({ type: 'zoom', ...bad });
  v.say({ type: 'zoom', to: 2.5 });
  await until(() => P.got.length);
  let g = take();
  ok(g.length === 1 && g[0].to === 2.5 && !g[0].live, `おかしい値は断り、正しい値だけ届く (${g.length} 件)`);
  for (let i = 0; i < 100; i++) { v.say({ type: 'zoom', to: 1 + i / 100, live: true }); await sleep(5); }
  await sleep(120);
  g = take();
  const sec = (g[g.length - 1].at - g[0].at) / 1000;
  ok(g.length > 5 && g.length / sec <= 32 && g[g.length - 1].to === 1.99, `live は 1 秒に 30 回まで (${(g.length / sec).toFixed(0)} 回)、最後の値は届く`);
  say({ type: 'zoom-state', factor: 1.7 }); say({ type: 'zoom-state', factor: 'x' });
  await until(() => v.all.some(m => m.type === 'zoom-state'));
  await sleep(50);
  ok(v.all.filter(m => m.type === 'zoom-state').length === 1, 'zoom-state がビューアーに届く (おかしい値は渡さない)');
  ok(!('zoom' in configFile()) || configFile().zoom === null, '動いている途中の値は config.json に書かない');
  say({ type: 'config', config: { deviceId: 'back-wide', zoom: 1.99 } });
  ok(await until(() => { try { return configFile().zoom === 1.99; } catch { return false; } }), '止まったあとの config で config.json に書く');
  P.config = null; v.say({ type: 'setConfig', patch: { torch: true } });
  await until(() => P.config);
  ok(P.config.zoom === 1.99, '倍率は config.zoom で iPhone に渡る');
  say({ type: 'config', config: { deviceId: 'back-auto' } }); await sleep(80);
  ok(configFile().nativeDeviceId === 'back-wide', '前の版の iPhone の back-auto も back-wide');
  v.say({ type: 'setConfig', patch: { torch: false, zoom: 99 } }); await sleep(80);
  ok(configFile().zoom === 1.99, '範囲の外の config.zoom は断る');
  v.say({ type: 'zoom', dir: 1 }); await until(() => P.got.length); v.terminate();
  await until(() => P.got.length > 1);
  g = take();
  ok(g[0].dir === 1 && g[1] && g[1].dir === 0, '長押しのままビューアーが閉じたら止める');
}

// ---------------------------------------------------------------- PC の入力
async function browserTests() {
  console.log('\n[2] PC の入力 (Chrome)');
  if (!fs.existsSync(CHROME)) return console.log('  - Chrome が無いので飛ばします');
  const ch = spawn(CHROME, ['--headless=new', `--user-data-dir=${path.join(WORK, 'chrome')}`, `--remote-debugging-port=${CDP}`, '--no-first-run', '--window-size=1280,800', `http://localhost:${HTTP}/viewer`], { stdio: 'ignore' });
  try {
    let page = null;
    for (let i = 0; i < 60 && !page; i++) {
      await sleep(150);
      page = await fetch(`http://127.0.0.1:${CDP}/json`).then(r => r.json()).then(l => l.find(t => t.type === 'page' && t.url.includes('/viewer'))).catch(() => null);
    }
    if (!page) return ok(false, 'Chrome につながらない');
    const c = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise(r => c.on('open', r));
    let n = 0; const wait = new Map();
    c.on('message', d => { const m = JSON.parse(d); if (wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } });
    const call = (method, params) => new Promise(r => { wait.set(++n, r); c.send(JSON.stringify({ id: n, method, params })); });
    const js = async e => {
      const r = await call('Runtime.evaluate', { expression: `(async () => { ${e} })()`, awaitPromise: true, returnByValue: true });
      if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
      return r.result.result.value;
    };
    // ページを読み終わるまで待つ (途中で入れた関数は、読み込みで消えるため)
    const loaded = () => js(`return location.pathname === '/viewer' && document.readyState === 'complete' && !!window.MadoZoom`).catch(() => false);
    for (let i = 0; i < 60 && !await loaded(); i++) await sleep(100);
    await js(`
      window.$ = id => document.getElementById(id); window.nap = ms => new Promise(r => setTimeout(r, ms));
      window.wheel = (el, o) => { const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...o }); el.dispatchEvent(e); return e.defaultPrevented; };
      window.ptr = (el, t, o) => el.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: 1, ...o }));
      window.kbd = (t, key, code, o) => { const e = new KeyboardEvent(t, { bubbles: true, cancelable: true, key, code, ...o }); document.body.dispatchEvent(e); return e.defaultPrevented; };`);
    // 前の動きが終わるのを待ち、倍率を決めて、イベントを送り、届いた命令を返す
    const run = async (factor, code, after = 120) => {
      Object.assign(P.zoom, { factor }); status(); await sleep(750); take();
      const value = await js(code);
      await sleep(after);
      const g = take(), last = g.filter(m => m.to).pop();
      return { value, g, to: last && last.to, live: last && !!last.live };
    };
    ok(await js(`for (let i = 0; i < 40 && $('zoomIn').disabled; i++) await nap(50); return !$('zoomIn').disabled && $('lensSeg').classList.contains('hidden')`), 'ズームのボタンが出て、レンズの切り替えは出ない');
    let r = await run(2.4, `const v = $('zoomVal').textContent; ptr($('zoomIn'), 'pointerdown'); await nap(30); ptr($('zoomIn'), 'pointerup'); return v`);
    ok(r.value === '2.4×' && r.to === 2.5 && !r.live && r.g.length === 1, `「${r.value}」で ＋ を短く押すと 2.5 (${r.to})`);
    r = await run(1, `for (let i = 0; i < 3; i++) { ptr($('zoomIn'), 'pointerdown'); ptr($('zoomIn'), 'pointerup'); }`);
    ok(r.to === 2.5 && r.g.length === 3, `続けて 3 回押すと 1.5・2・2.5 (${r.g.map(m => m.to)})`);
    r = await run(1, `ptr($('zoomOut'), 'pointerdown'); await nap(1100); ptr($('zoomOut'), 'pointerup'); await nap(400)`);
    const dirs = r.g.map(m => m.dir);
    ok(dirs[0] === -1 && dirs.filter(d => d === -1).length >= 3 && dirs[dirs.length - 1] === 0 && dirs.filter(d => d === 0).length === 1 && !r.to, `− の長押しは dir:-1 を送り直し、離すと dir:0 (${dirs})`);
    r = await run(1, `ptr($('zoomIn'), 'pointerdown'); await nap(500); window.dispatchEvent(new Event('blur'))`);
    ok(r.g.length === 2 && r.g[1].dir === 0, '窓から離れたら長押しを止める');
    r = await run(3, `$('zoomVal').click()`);
    ok(r.to === 1 && !r.live, '数字を押すと 1× に戻る');
    r = await run(1, `return wheel($('stage'), { deltaY: -100 })`);
    ok(r.value && r.live && r.to > 1.1 && r.to < 1.4, `ホイールの上で拡大 (${r.to})、ページは動かさない`);
    ok(await js(`return !$('zoomTip').classList.contains('hidden') && $('zoomTip').textContent === $('zoomVal').textContent`), '動かしているあいだ映像の上に倍率を出す');
    r = await run(2, `wheel($('stage'), { deltaY: 3, deltaMode: 1 })`);
    ok(r.to < 1.8 && r.to > 1.4, `行単位 (deltaMode 1) のホイールも同じくらい (${r.to})`);
    ok(await js(`await nap(400); return $('zoomTip').classList.contains('hidden') || (await nap(800), $('zoomTip').classList.contains('hidden'))`), '止まって 1 秒で消える');
    r = await run(1, `return wheel($('stage'), { deltaY: -3 })`);
    ok(r.g.length === 0, '動き始めの小さな動きは捨てる');
    r = await run(1, `wheel($('recCard'), { deltaY: -50 }); await nap(50); return wheel($('stage'), { deltaY: -100 })`);
    ok(!r.value && r.g.length === 0, '映像の外で始まったスクロールではズームしない');
    r = await run(1, `for (const d of [20, 40, 60, 80]) { wheel($('stage'), { deltaY: -d }); await nap(16); }
      for (let d = 78; d > 60; d -= 2) { wheel($('stage'), { deltaY: -d }); await nap(16); } await nap(60); const a = $('zoomVal').textContent;
      for (let d = 58; d > 2; d -= 2) { wheel($('stage'), { deltaY: -d }); await nap(16); } return [a, $('zoomVal').textContent]`);
    ok(r.to > 1 && r.value[0] === r.value[1], `惰性 (小さくなり続ける) では動かない (${r.value})`);
    r = await run(1, `let p; for (let i = 0; i < 5; i++) { p = wheel($('stage'), { deltaY: -5, ctrlKey: true }); await nap(10); } return p`);
    ok(r.value && r.live && r.to > 1.2 && r.to < 1.4, `広げる (ctrlKey の付いた wheel) で拡大 (${r.to})`);
    const gest = `const ge = (t, scale, el = $('stage')) => { const e = new Event(t, { bubbles: true, cancelable: true }); e.scale = scale; el.dispatchEvent(e); return e.defaultPrevented; };`;
    r = await run(1, `${gest} ge('gesturestart', 1); ge('gesturechange', 1.5); const p = ge('gesturechange', 2); ge('gestureend', 2); return p`);
    ok(r.value && r.live && r.to === 2, `広げる (gesturechange。Mac アプリと Safari) で 2× (${r.to})`);
    r = await run(1, `${gest} ge('gesturestart', 1, $('recCard')); ge('gesturechange', 2, $('recCard'))`);
    ok(r.g.length === 0, '映像の外で広げてもズームしない');
    r = await run(1, `const t = (id, x, type) => ptr($('stage'), type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: 300 });
      t(11, 300, 'pointerdown'); t(11, 340, 'pointermove'); t(12, 440, 'pointerdown'); t(12, 540, 'pointermove'); t(11, 340, 'pointerup'); t(12, 700, 'pointermove'); t(12, 700, 'pointerup'); return getComputedStyle($('stage')).touchAction`);
    ok(r.to === 2 && r.live, `タッチは 2 本の指の距離 (100→200 で 2×: ${r.to})。1 本指では動かない`);
    r = await run(1, `kbd('keydown', '+', 'Semicolon', { shiftKey: true }); await nap(30); kbd('keyup', ';', 'Semicolon')`);
    ok(r.to === 1.5 && r.g.length === 1, 'キー + で次の段 (Shift を先に離しても)');
    r = await run(1, `kbd('keydown', '-', 'Minus'); for (let i = 0; i < 6; i++) { await nap(100); kbd('keydown', '-', 'Minus', { repeat: true }); } kbd('keyup', '-', 'Minus')`);
    ok(r.g[0].dir === -1 && r.g[r.g.length - 1].dir === 0 && !r.to, 'キー − の押しっぱなしは長押し');
    r = await run(3, `kbd('keydown', '0', 'Digit0')`);
    ok(r.to === 1, 'キー 0 で 1×');
    r = await run(2, `kbd('keydown', '1', 'Digit1')`);
    ok(r.to === 0.5, 'キー 1 で 0.5×');
    r = await run(1, `return [kbd('keydown', '+', 'Equal', { metaKey: true }), kbd('keydown', '-', 'Minus', { ctrlKey: true }), wheel($('recCard'), { deltaY: -5, ctrlKey: true })]`, 500);
    ok(r.value.every(x => !x) && !r.g.length, '⌘・Ctrl の付いたキーと、映像の外の拡大はブラウザーに任せる');
    P.config = null;
    await js(`$('flipBtn').click()`); await until(() => P.config);
    ok(P.config && P.config.deviceId === 'front', '前面⇄背面のボタン');
    // ズームの無い前の版の iPhone
    P.features = []; P.ws.terminate(); P.ws = null;
    await until(() => P.ws, 8000); await sleep(400); take();
    ok(await js(`return $('zoomBox').classList.contains('hidden') && !$('lensSeg').classList.contains('hidden') && $('lensSeg').querySelectorAll('button').length === 3`), 'ズームの無い iPhone にはレンズの切り替えを出す');
    await js(`wheel($('stage'), { deltaY: -100 }); kbd('keydown', '0', 'Digit0')`); await sleep(100);
    ok(!take().length, 'ズームの無い iPhone には命令を送らない');
    c.close();
  } finally { ch.kill(); await sleep(300); }
}

(async () => {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ nativeDeviceId: 'back-auto' }));
  fs.writeFileSync(path.join(DATA, 'native.json'), JSON.stringify({ known: [fakePhone.savedEntry(phone, { lastIp: '127.0.0.1' })] }));
  start();
  try {
    if (!await until(() => P.ws && P.config, 10000)) { ok(false, 'つながらない'); console.log(srv.log()); } else { await serverTests(); await browserTests(); }
  } catch (e) { ok(false, e.stack); }
  srv.kill('SIGKILL'); wss.close();
  for (const c of wss.clients) c.terminate();
  try { fs.rmSync(WORK, { recursive: true, force: true }); } catch { /* Chrome がまだ書いている */ }
  console.log(failures ? `\n${failures} 件失敗` : '\nすべて成功');
  process.exit(failures ? 1 : 0);
})();
