#!/usr/bin/env node
// server.js の HTTP 周りのテスト (iPhone は使わない)。
//   npm run test:http
// 確認: 同じ PC から IP アドレスで開いたら localhost へ 302、ほかの PC からは 302 しない、
//       PC アプリのとき (?iphone=) の案内ページと Wi-Fi の接続先・focusSeq、&here=1、/api/app/* の合言葉、
//       Wi-Fi で 10 秒つながらないときの理由 (native.error)。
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

function get(host, p, { headers = {}, localAddress, method = 'GET' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port: HTTP_PORT, path: p, method, headers, localAddress }, res => {
      let body = ''; res.setEncoding('utf8');
      res.on('data', d => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

let server = null;
function startServer(env) {
  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, NATIVE_USB: '0', REC_DIR: path.join(WORK, 'rec'), DATA_DIR: path.join(WORK, 'data'), HTTP_PORT: String(HTTP_PORT), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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

function viewerState() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
    const t = setTimeout(() => { ws.terminate(); reject(new Error('timeout')); }, 3000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', role: 'viewer' })));
    ws.on('message', (d, bin) => {
      if (bin) return;
      const m = JSON.parse(d);
      if (m.type === 'server') { clearTimeout(t); ws.close(); resolve(m); }
    });
    ws.on('error', reject);
  });
}

(async () => {
  const refused = await closedPort();

  console.log('\n[1] 同じ PC から IP アドレスで開いたら localhost へ (PC アプリでないとき)');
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
    else ok(r.status === 200, `ほかのアドレス (${lan[1]}) からなら 302 しない (${r.status})`);
  } else ok(true, '(LAN のアドレスが 1 つなので、ほかの PC からの確認は省略)');
  r = await get('127.0.0.1', '/viewer?iphone=10.0.0.9');
  ok(r.status === 200 && !r.body.includes('Mado で開きました'), 'PC アプリでなければ ?iphone= でもビューアーそのもの');
  r = await get('127.0.0.1', '/api/app/status', { headers: { 'X-Mado-Token': 'x' } });
  ok(r.status === 403, `合言葉が無いサーバーでは /api/app/* は使えない (${r.status})`);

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
  r = await get('localhost', '/viewer?iphone=10.0.0.9');
  ok(r.status === 200 && r.body.includes('Mado で開きました') && r.body.includes('iPhone (10.0.0.9)'), '案内ページを返す');
  ok(r.body.includes(`http://localhost:${HTTP_PORT}/viewer?iphone=10.0.0.9&amp;here=1`), '「このブラウザーで開く」は &here=1 付き');
  st = await viewerState();
  ok(st.native.target === '10.0.0.9:8765', `Wi-Fi の接続先になった (${st.native.target})`);
  ok((await status()).focusSeq === 1, 'focusSeq が増えた (アプリが窓を前に出す)');
  r = await get('localhost', '/viewer?iphone=<b>x');
  ok(r.status === 200 && !r.body.includes('<b>x') && r.body.includes('&lt;b&gt;x'), 'IP の欄はエスケープする');
  ok((await status()).focusSeq === 1, '形式の正しくない IP では窓を前に出さない');
  r = await get('localhost', '/viewer?iphone=10.0.0.9&here=1');
  ok(r.status === 200 && !r.body.includes('Mado で開きました'), '&here=1 ならビューアーそのもの');
  if (lan.length) {
    r = await get(lan[0], '/viewer?iphone=10.0.0.9', { headers: { Host: `${lan[0]}:${HTTP_PORT}` } });
    ok(r.status === 302 && r.location.startsWith(`http://localhost:${HTTP_PORT}/viewer?`), 'IP で開いてもまず localhost へ');
  }
  r = await get('127.0.0.1', '/api/app/shutdown', { method: 'POST', headers: { 'X-Mado-Token': TOKEN } });
  ok(r.status === 200, '/api/app/shutdown で終了を受け付ける');
  const exited = await Promise.race([new Promise(res => server.once('exit', () => res(true))), sleep(3000).then(() => false)]);
  ok(exited, 'サーバーが終了した');

  console.log(failures ? `\n失敗 ${failures} 件 (作業フォルダ ${WORK})` : '\nすべて成功');
  if (!failures) fs.rmSync(WORK, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
})().catch(e => {
  console.error('\nテスト中断:', e.message);
  if (server) server.kill('SIGKILL');
  process.exit(1);
});
