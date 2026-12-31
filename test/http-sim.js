#!/usr/bin/env node
// server.js の HTTP 周りのテスト (iPhone は使わない)。
//   npm run test:http
// 確認: 同じ PC から IP アドレスで開いたら localhost へ 302、ほかの PC からは 302 しない、
//       PC アプリのとき (?iphone=) の案内ページと Wi-Fi の接続先・focusSeq、&here=1、/api/app/* の合言葉、
//       Wi-Fi で 10 秒つながらないときの理由 (native.error)、/settings・/app/*・/api/reveal・/api/app/rec-dir (保存先の変更と記憶)、
//       設定の画面 (role: settings) はビューアーの数に入らないこと、新しい共有設定 (bitrate / liveBitrate / 720p のライブ映像)、
//       Mac のカメラ (role: vcam) の vcam.active と、ほかの PC からの vcam を断ること。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn } = require('child_process');
const { WebSocket } = require('ws');

const ROOT = path.join(__dirname, '..');
const HTTP_PORT = 18081;
const TOKEN = 'test-token';
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'mado-http-'));

let failures = 0;
function ok(cond, msg) { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures++; }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// この PC の IPv4 (ループバック以外)。2 つあれば「ほかの PC から」をまねできる
const lan = Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a.address);

function get(host, p, { headers = {}, localAddress, method = 'GET', body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port: HTTP_PORT, path: p, method, headers, localAddress }, res => {
      let body = ''; res.setEncoding('utf8');
      res.on('data', d => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location, body }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

let server = null;
function startServer(env) {
  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, NATIVE_USB: '0', MDNS: '0', MADO_DRY_OPEN: '1', REC_DIR: path.join(WORK, 'rec'), DATA_DIR: path.join(WORK, 'data'), HTTP_PORT: String(HTTP_PORT), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.out = '';
  server.stdout.on('data', d => { server.out += d; });
  server.stdout.on('data', d => process.env.VERBOSE && process.stdout.write('[server] ' + d));
  server.stderr.on('data', d => process.env.VERBOSE && process.stdout.write('[server:err] ' + d));
  return waitUp();
}
async function waitUp() {
  for (let i = 0; i < 100; i++) { try { await get('127.0.0.1', '/api/info'); return; } catch { await sleep(50); } }
  throw new Error('サーバーが起動しない');
}
function stopServer() {
  return new Promise(r => { server.once('exit', r); server.kill('SIGINT'); setTimeout(() => server.kill('SIGINT'), 100); });
}

// 空いているポート (接続を拒否される先)
function closedPort() {
  return new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
}

function viewerState(role = 'viewer') {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
    const t = setTimeout(() => { ws.terminate(); reject(new Error('timeout')); }, 3000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', role })));
    ws.on('message', (d, bin) => {
      if (bin) return;
      const m = JSON.parse(d);
      if (m.type === 'server') { clearTimeout(t); ws.close(); resolve(m); }
    });
    ws.on('error', reject);
  });
}

// /ws の握手だけ試す。つながれば 101、断られたら HTTP の番号
function wsCode(headers = {}) {
  return new Promise(resolve => {
    const ws = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`, { headers });
    ws.on('open', () => { ws.terminate(); resolve(101); });
    ws.on('unexpected-response', (q, res) => { resolve(res.statusCode); q.destroy(); });
    ws.on('error', () => {});
  });
}

(async () => {
  console.log('\n[0] 開ける相手 (access.js)');
  {
    const { allow } = require('../access');
    const pc = { remote: '192.168.1.5', local: '192.168.1.5', host: '192.168.1.5:8080', addresses: ['192.168.1.5'], hostname: 'My-Mac.local' };
    const far = { ...pc, remote: '192.168.1.9' };
    ok(allow({ ...pc, remote: '127.0.0.1', local: '127.0.0.1', host: 'localhost:8080' }), 'ループバックは可');
    ok(allow({ ...pc, remote: '::ffff:192.168.1.5' }), 'LAN の IP で開いた同じ PC は可');
    ok(!allow(far), 'ほかの接続元は不可');
    ok(!allow({ ...pc, host: 'example.com:8080' }) && !allow({ ...pc, host: undefined }), '知らない Host・Host なしは不可');
    ok(!allow({ ...pc, host: 'my-mac.local:8080' }) && allow({ ...pc, lan: true, host: 'my-mac.local:8080' }) && allow({ ...pc, lan: true, host: 'my-mac:8080' }), 'PC の名前は設定がオンのときだけ可');
    ok(allow({ ...pc, origin: 'http://192.168.1.5:8080' }), '同じ Origin は可');
    ok(!allow({ ...pc, origin: 'http://192.168.1.5:9000' }) && !allow({ ...pc, origin: 'https://example.com' }) && !allow({ ...pc, origin: 'null' }), 'ポート違い・違う Origin・null は不可');
    ok(allow({ ...far, lan: true }) && !allow({ ...far, lan: true, origin: 'https://example.com' }) && !allow({ ...far, lan: true, host: 'example.com' }), '設定がオンならほかの接続元も可。違う Origin・知らない Host は不可のまま');
  }
  const refused = await closedPort();

  console.log('\n[1] 同じ PC から IP アドレスで開いたら localhost へ (PC アプリでないとき)');
  // 自動でつなぐのは鍵を保存した iPhone だけ (SPEC 4.1)
  fs.mkdirSync(path.join(WORK, 'data'), { recursive: true });
  fs.writeFileSync(path.join(WORK, 'data', 'native.json'), JSON.stringify({ target: '', known: [{ id: 'x', name: 'x', pair: 'x', key: Buffer.alloc(32, 1).toString('base64'), lastUsed: 1, lastIp: '127.0.0.1' }] }));
  await startServer({ NATIVE_CAMERA: `127.0.0.1:${refused}` });
  let r = await get('127.0.0.1', '/viewer?iphone=10.0.0.9', { headers: { Host: '127.0.0.1:' + HTTP_PORT } });
  ok(r.status === 200, `Host が 127.0.0.1 ならそのまま (${r.status})`);
  r = await get('127.0.0.1', '/viewer', { headers: { Host: 'localhost:' + HTTP_PORT } });
  ok(r.status === 200, `Host が localhost ならそのまま (${r.status})`);
  if (lan.length) {
    r = await get(lan[0], '/viewer?iphone=10.0.0.9', { headers: { Host: `${lan[0]}:${HTTP_PORT}` } });
    ok(r.status === 302 && r.location === `http://localhost:${HTTP_PORT}/viewer?iphone=10.0.0.9`, `${lan[0]} で開くと localhost へ 302 (${r.status} ${r.location})`);
    r = await get(lan[0], '/?a=1', { headers: { Host: `${lan[0]}:${HTTP_PORT}` } });
    ok(r.status === 302 && r.location === `http://localhost:${HTTP_PORT}/viewer?a=1`, `/ も localhost の /viewer へ (${r.location})`);
    r = await get('127.0.0.1', '/viewer', { headers: { Host: `${lan[0]}:${HTTP_PORT}` } });
    ok(r.status === 302, `ループバックから来ても Host が IP なら 302 (${r.status})`);
  } else ok(true, '(LAN のアドレスが無いので、IP アドレスで開く確認は省略)');
  if (lan.length >= 2) {
    // 別のアドレスから接続して「ほかの PC から」をまねる
    r = await get(lan[0], '/viewer', { headers: { Host: `${lan[0]}:${HTTP_PORT}` }, localAddress: lan[1] }).catch(e => ({ err: e.message }));
    if (r.err) ok(true, `(別アドレスからの接続ができないので省略: ${r.err})`);
    else ok(r.status === 403, `ほかのアドレス (${lan[1]}) からは開けない (${r.status})`);
  } else ok(true, '(LAN のアドレスが 1 つなので、ほかの PC からの確認は省略)');
  r = await get('127.0.0.1', '/viewer?iphone=10.0.0.9');
  ok(r.status === 200 && !r.body.includes('Mado で開きました'), 'PC アプリでなければ ?iphone= でもビューアーそのもの');
  r = await get('127.0.0.1', '/api/app/status', { headers: { 'X-Mado-Token': 'x' } });
  ok(r.status === 403, `合言葉が無いサーバーでは /api/app/* は使えない (${r.status})`);

  r = await get('127.0.0.1', '/viewer', { headers: { Host: 'example.com', Accept: 'text/html', 'Accept-Language': 'ja' } });
  ok(r.status === 403 && r.body.includes('この PC からだけ開けます'), `知らない Host は 403 と案内 (${r.status})`);
  r = await get('127.0.0.1', '/api/recordings', { headers: { Host: 'example.com' } });
  ok(r.status === 403 && r.body === 'Forbidden', `ページ以外は短い 403 (${r.status})`);
  r = await get('127.0.0.1', '/%');
  ok(r.status === 400, `読めない URL は 400 (${r.status})`);
  {
    const same = `http://127.0.0.1:${HTTP_PORT}`;
    const codes = [await wsCode(), await wsCode({ Origin: same }), await wsCode({ Origin: 'https://example.com' }), await wsCode({ Origin: 'null' }), await wsCode({ Host: 'example.com' })];
    ok(codes.join() === '101,101,403,403,403', `/ws: Origin なし・同じは可、違う・null・知らない Host は 403 (${codes})`);
  }

  console.log('\n[2] Wi-Fi で 10 秒つながらないと理由を出す');
  let st = await viewerState();
  ok(!st.native.error, `すぐには出さない (${st.native.error || 'なし'})`);
  await sleep(12500);
  st = await viewerState();
  ok(st.native.error === 'つながりません: 接続が拒否されました', `理由: ${st.native.error}`);
  await stopServer();

  console.log('\n[3] PC アプリのとき: 共有の URL (?iphone=) は案内ページ + アプリの窓でつなぐ');
  await startServer({ MADO_APP_TOKEN: TOKEN });
  const status = async () => JSON.parse((await get('127.0.0.1', '/api/app/status', { headers: { 'X-Mado-Token': TOKEN } })).body);
  r = await get('127.0.0.1', '/api/app/status');
  ok(r.status === 403, `合言葉なしは 403 (${r.status})`);
  const s0 = await status();
  ok(s0.focusSeq === 0 && s0.recording === false && s0.connected === false, `状態: ${JSON.stringify(s0)}`);
  r = await get('localhost', '/viewer?iphone=10.0.0.9', { headers: { 'Accept-Language': 'ja,en;q=0.8' } });
  ok(r.status === 200 && r.body.includes('Mado サーバーで開きました') && r.body.includes('iPhone (10.0.0.9)') && r.body.includes('lang="ja"'), '案内ページを返す');
  ok(r.body.includes(`http://localhost:${HTTP_PORT}/viewer?iphone=10.0.0.9&amp;here=1`), '「このブラウザーで開く」は &here=1 付き');
  st = await viewerState();
  ok(st.native.target === '10.0.0.9:8765', `Wi-Fi の接続先になった (${st.native.target})`);
  ok((await status()).focusSeq === 1, 'focusSeq が増えた (アプリが窓を前に出す)');
  r = await get('localhost', '/viewer?iphone=<b>x');
  ok(r.status === 200 && !r.body.includes('<b>x') && r.body.includes('&lt;b&gt;x'), 'IP の欄はエスケープする');
  ok((await status()).focusSeq === 1, '形式の正しくない IP では窓を前に出さない');
  {
    const en = await get('localhost', '/viewer?iphone=10.0.0.9', { headers: { 'Accept-Language': 'en-US,en;q=0.9' } });
    ok(en.body.includes('Opened in Mado Server') && en.body.includes('lang="en"'), '案内ページ: ブラウザーが英語なら英語 (言語の設定が自動のとき)');
    const sj = await get('localhost', '/strings.js');
    ok(sj.status === 200 && /^window\.MadoLangSetting = "auto";/.test(sj.body) && sj.body.includes('window.MadoStrings'), '/strings.js の先頭に言語の設定');
  }
  r = await get('localhost', '/viewer?iphone=10.0.0.9&here=1');
  ok(r.status === 200 && !r.body.includes('Mado サーバーで開きました'), '&here=1 ならビューアーそのもの');
  if (lan.length) {
    r = await get(lan[0], '/viewer?iphone=10.0.0.9', { headers: { Host: `${lan[0]}:${HTTP_PORT}` } });
    ok(r.status === 302 && r.location.startsWith(`http://localhost:${HTTP_PORT}/viewer?`), 'IP で開いてもまず localhost へ');
  }

  console.log('\n[4] 設定の画面・表示・保存先の変更');
  r = await get('localhost', '/settings');
  ok(r.status === 200 && r.body.includes('settings.js'), `/settings は設定の画面 (${r.status})`);
  r = await get('localhost', '/app/open-settings');
  ok(r.status === 204, `/app/* はブラウザーでは何もしない (204) (${r.status})`);
  st = await viewerState('settings');
  ok(st.viewers === 0 && typeof st.recDir === 'string' && st.recording === false, `設定の画面はビューアーの数に入らない (viewers ${st.viewers})、recDir と recording が来る`);
  fs.mkdirSync(path.join(WORK, 'rec'), { recursive: true });
  fs.writeFileSync(path.join(WORK, 'rec', 'a.mp4'), 'x');
  const json = { 'Content-Type': 'application/json' };
  r = await get('127.0.0.1', '/api/reveal', { method: 'POST', headers: json, body: JSON.stringify({ name: 'a.mp4' }) });
  ok(r.status === 200 && server.out.includes(`reveal ${path.join(WORK, 'rec', 'a.mp4')}`), `/api/reveal はそのファイルを選んで開く (${r.status})`);
  r = await get('127.0.0.1', '/api/reveal', { method: 'POST', headers: json, body: JSON.stringify({ name: '../data/config.json' }) });
  ok(r.status === 404, `保存先の外は開かない (${r.status})`);
  if (lan.length) {
    r = await get(lan[0], '/api/reveal', { method: 'POST', headers: { ...json, Host: `${lan[0]}:${HTTP_PORT}` }, body: JSON.stringify({ name: 'a.mp4' }) });
    ok(r.status === 403, `/api/reveal は localhost からだけ (${r.status})`);
  }
  const newDir = path.join(WORK, 'rec2');
  r = await get('127.0.0.1', '/api/app/rec-dir', { method: 'POST', headers: json, body: JSON.stringify({ dir: newDir }) });
  ok(r.status === 403, `保存先の変更は合言葉が要る (ブラウザーからは変えられない) (${r.status})`);
  r = await get('127.0.0.1', '/api/app/rec-dir', { method: 'POST', headers: { ...json, 'X-Mado-Token': TOKEN }, body: JSON.stringify({ dir: 'relative/path' }) });
  ok(r.status === 409, `相対パスは断る (${r.status})`);
  r = await get('127.0.0.1', '/api/app/rec-dir', { method: 'POST', headers: { ...json, 'X-Mado-Token': TOKEN }, body: JSON.stringify({ dir: newDir }) });
  ok(r.status === 200 && fs.existsSync(newDir), `合言葉つきなら変わる (${r.status})`);
  st = await viewerState();
  ok(st.recDir === newDir, `ビューアーの recDir も変わる (${st.recDir})`);
  const prefs = JSON.parse(fs.readFileSync(path.join(WORK, 'data', 'app.json'), 'utf8'));
  ok(prefs.recDir === newDir, 'data/app.json に覚える');

  console.log('\n[4b] 言語の設定 (SPEC 9.1)');
  await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', role: 'settings' })));
    let sent = false;
    ws.on('message', (d, bin) => {
      if (bin) return;
      const m = JSON.parse(d);
      if (m.type === 'server' && !sent) { sent = true; ws.send(JSON.stringify({ type: 'setLang', lang: 'en' })); }
      else if (m.type === 'server' && m.lang === 'en') { ws.close(); resolve(); }
    });
    ws.on('error', reject);
    setTimeout(() => reject(new Error('timeout')), 3000);
  });
  ok((await status()).lang === 'en' && (await status()).langSetting === 'en', '/api/app/status の lang が en (メニューを作り直す合図)');
  r = await get('localhost', '/strings.js');
  ok(r.body.startsWith('window.MadoLangSetting = "en";'), '/strings.js の言語の設定も en');
  await sleep(100);
  const prefs2 = JSON.parse(fs.readFileSync(path.join(WORK, 'data', 'app.json'), 'utf8'));
  ok(prefs2.lang === 'en' && prefs2.recDir === newDir, 'data/app.json に lang を覚える (保存先も残る)');
  r = await get('127.0.0.1', '/api/app/rec-dir', { method: 'POST', headers: { ...json, 'X-Mado-Token': TOKEN }, body: JSON.stringify({ dir: 'relative/path' }) });
  ok(r.status === 409 && JSON.parse(r.body).error === 'Invalid folder', `保存先のエラーもアプリの言語で (${r.body})`);

  console.log('\n[4c] ほかの PC からも開く');
  {
    const ws = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
    const states = [];
    ws.on('message', (d, bin) => { if (!bin) { const m = JSON.parse(d); if (m.type === 'server') states.push(m.lan); } });
    await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
    ws.send(JSON.stringify({ type: 'hello', role: 'settings' }));
    await sleep(100);
    ok(states.at(-1) === false, '既定はオフ');
    ws.send(JSON.stringify({ type: 'setLan', on: true }));
    await sleep(200);
    const p3 = JSON.parse(fs.readFileSync(path.join(WORK, 'data', 'app.json'), 'utf8'));
    ok(states.at(-1) === true && p3.lan === true && p3.recDir === newDir, 'オンにすると画面に届き、data/app.json に保存する');
    ok(await wsCode({ Origin: 'https://example.com' }) === 403, 'オンでも違う Origin は 403');
    ok(await wsCode({ Host: os.hostname() + ':' + HTTP_PORT }) === 101, 'オンなら PC の名前でも開ける');
    ws.send(JSON.stringify({ type: 'setLan', on: false }));
    await sleep(200);
    ok(states.at(-1) === false && await wsCode({ Host: os.hostname() + ':' + HTTP_PORT }) === 403, 'オフに戻る');
    ws.close();
  }

  console.log('\n[4d] ガイド線');
  {
    const ws = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
    const seen = [], configs = [];
    ws.on('message', (d, bin) => { if (bin) return; const m = JSON.parse(d); if (m.type === 'server') seen.push(m.guide); if (m.type === 'config') configs.push(m); });
    await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
    ws.send(JSON.stringify({ type: 'hello', role: 'settings' }));
    await sleep(100);
    ok(seen.at(-1) === 'off', '既定はオフ');
    ws.send(JSON.stringify({ type: 'setGuide', guide: 'thirds' }));
    await sleep(200);
    const saved = () => JSON.parse(fs.readFileSync(path.join(WORK, 'data', 'app.json'), 'utf8'));
    ok(seen.at(-1) === 'thirds' && saved().guide === 'thirds' && saved().recDir === newDir, '変えると画面に届き、data/app.json に保存する');
    const n = seen.length;
    for (const guide of ['grid', '', null, 1, ['center'], '__proto__']) ws.send(JSON.stringify({ type: 'setGuide', guide }));
    await sleep(200);
    ok(seen.length === n && saved().guide === 'thirds', 'おかしな値は断る');
    ok(!configs.length, 'iPhone と共有する設定には入らない');
    ws.close();
  }

  console.log('\n[5] 新しい共有設定 (bitrate / liveBitrate / 720p のライブ映像)');
  const cfgAfter = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', role: 'settings' })));
    ws.on('message', (d, bin) => {
      if (bin) return;
      const m = JSON.parse(d);
      if (m.type === 'welcome') ws.send(JSON.stringify({ type: 'setConfig', patch: { bitrate: 50, liveBitrate: 4, webcam: '720p60' } }));
      if (m.type === 'config') { ws.close(); resolve(m.config); }
    });
    ws.on('error', reject);
    setTimeout(() => reject(new Error('timeout')), 3000);
  });
  ok(cfgAfter.bitrate === 50 && cfgAfter.liveBitrate === 4 && cfgAfter.webcam === '720p60', `受け付ける (${JSON.stringify({ b: cfgAfter.bitrate, l: cfgAfter.liveBitrate, w: cfgAfter.webcam })})`);

  console.log('\n[5b] Mac のカメラ (role: vcam) の状態');
  ok((await status()).vcam && (await status()).vcam.active === false, '/api/app/status の vcam.active は false');
  const vcam = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
  await new Promise((res, rej) => { vcam.on('open', res); vcam.on('error', rej); });
  vcam.send(JSON.stringify({ type: 'hello', role: 'vcam' }));
  await sleep(200);
  ok((await status()).vcam.active === true, '同じ PC の vcam がつながると vcam.active が true');
  st = await viewerState('settings');
  ok(st.vcam && st.vcam.active === true && st.viewers === 0, `設定の画面にも vcam.active が届く (viewers ${st.viewers})`);
  if (lan.length) {
    const far = new WebSocket(`ws://${lan[0]}:${HTTP_PORT}/ws`);
    far.on('error', () => {});
    far.on('open', () => far.send(JSON.stringify({ type: 'hello', role: 'vcam' })));
    const code = await Promise.race([new Promise(res => far.on('close', c => res(c))), sleep(3000).then(() => 'timeout')]);
    ok(code === 4003, `ほかのアドレス (${lan[0]}) からの vcam は断る (${code})`);
  }
  vcam.close();
  await sleep(200);
  ok((await status()).vcam.active === false, '切れたら vcam.active は false');

  r = await get('127.0.0.1', '/api/app/shutdown', { method: 'POST', headers: { 'X-Mado-Token': TOKEN } });
  ok(r.status === 200, '/api/app/shutdown で終了を受け付ける');
  const exited = await Promise.race([new Promise(res => server.once('exit', () => res(true))), sleep(3000).then(() => false)]);
  ok(exited, 'サーバーが終了した');

  console.log('\n[6] 次の起動でも覚えた保存先と設定を使う (REC_DIR より優先)');
  await startServer({ MADO_APP_TOKEN: TOKEN, MADO_LAN: '1' });
  st = await viewerState();
  ok(st.lan === true && st.lanEnv === true, 'MADO_LAN=1 ならオン');
  ok(st.recDir === newDir, `保存先: ${st.recDir}`);
  const saved = JSON.parse(fs.readFileSync(path.join(WORK, 'data', 'config.json'), 'utf8'));
  ok(saved.bitrate === 50 && saved.webcam === '720p60', 'config.json に bitrate / webcam 720p60 が残る');
  await stopServer();

  console.log(failures ? `\n失敗 ${failures} 件 (作業フォルダ ${WORK})` : '\nすべて成功');
  if (!failures) fs.rmSync(WORK, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})().catch(e => {
  console.error('\nテスト中断:', e.message);
  if (server) server.kill('SIGKILL');
  process.exit(1);
});
