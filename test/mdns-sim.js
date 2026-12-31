#!/usr/bin/env node
// Wi-Fi の iPhone を mDNS で見つける仕組みのテスト (SPEC 5)。iPhone もマルチキャストも使わない。
//   npm run test:mdns
// 偽の mDNS 応答 (このプロセスの UDP) と偽の iPhone (WebSocket) を立て、サーバーの問い合わせ先を MDNS_ADDRESS で向ける。
// 確認: 見つける / 初めての iPhone は自動でつながない / 「つなぐ」と 6 桁でつながり鍵を保存する /
//       保存した iPhone は見つけたら自動でつなぐ / 応答が来なくなったら一覧から消える / mDNS の形の読み書き
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const dgram = require('dgram');
const { spawn } = require('child_process');
const { WebSocketServer, WebSocket } = require('ws');
const mdns = require('../mdns');
const fakePhone = require('./fake-phone');

const ROOT = path.join(__dirname, '..');
const HTTP_PORT = 18082;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'mado-mdns-'));
const DATA = path.join(WORK, 'data');
const TYPE = '_mado._tcp.local';

let failures = 0;
function ok(cond, msg) { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures++; }
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(100); }
  return null;
}

// ---- 偽の iPhone (WebSocket サーバー)。main につながったら hello を送る
function fakeIphone(id) {
  return new Promise(resolve => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    const st = { wss, port: 0, mainConnects: 0, main: null, connects: 0, id, name: id, keys: new Map(), code: () => '012345' };
    wss.on('connection', raw => { st.connects++; fakePhone.accept(raw, st, ws => {
      ws.on('message', d => {
        let m; try { m = JSON.parse(d); } catch { return; }
        if (m.type === 'channel' && m.name === 'main') {
          st.mainConnects++; st.main = ws;
          ws.send(JSON.stringify({ type: 'hello', app: 'mado-ios', version: 'test', model: 'iPhone12,1', id, cameras: [] }));
          ws.send(JSON.stringify({ type: 'status', recording: null, pendingBytes: 0, transport: 'wifi' }));
        }
      });
    }); });
    wss.on('listening', () => { st.port = wss.address().port; resolve(st); });
  });
}

// ---- 偽の mDNS 応答。devices: [{instance, id, name, port}]。answer=false で黙る
function fakeResponder() {
  return new Promise(resolve => {
    const sock = dgram.createSocket('udp4');
    const st = { sock, port: 0, devices: [], answer: true, queries: 0 };
    sock.on('message', (msg, r) => {
      let q; try { q = mdns.decodePacket(msg); } catch { return; }
      if (q.response) return;
      st.queries++;
      if (!st.answer || !q.questions.some(x => x.name.toLowerCase() === TYPE)) return;
      const recs = [];
      for (const d of st.devices) {
        const inst = `${d.instance}.${TYPE}`, host = `${d.instance}.local`;
        recs.push({ name: TYPE, type: mdns.T.PTR, data: inst },
          { name: inst, type: mdns.T.SRV, data: { port: d.port, target: host } },
          { name: inst, type: mdns.T.TXT, data: { id: d.id, name: d.name, ...(d.sim ? { sim: '1' } : {}) } },
          { name: host, type: mdns.T.A, data: '127.0.0.1' });
      }
      if (recs.length) sock.send(mdns.encodeResponse(recs), r.port, r.address);
    });
    sock.bind(0, '127.0.0.1', () => { st.port = sock.address().port; resolve(st); });
  });
}

let server = null;
function startServer(mdnsPort, extraEnv = {}) {
  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, MADO_SHOW_SIMULATOR: '', ...extraEnv, NATIVE_USB: '0', NATIVE_CAMERA: '', REC_DIR: path.join(WORK, 'rec'), DATA_DIR: DATA, HTTP_PORT: String(HTTP_PORT),
      MDNS_ADDRESS: `127.0.0.1:${mdnsPort}`, MDNS_INTERVAL: '300' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', d => process.env.VERBOSE && process.stdout.write('[server] ' + d));
  server.stderr.on('data', d => process.env.VERBOSE && process.stdout.write('[server:err] ' + d));
}
function stopServer() {
  return new Promise(r => { if (!server || server.exitCode !== null) return r(); server.once('exit', r); server.kill('SIGINT'); setTimeout(() => server.kill('SIGINT'), 100); });
}

// ビューアーとしてつなぎ、server メッセージの最新を持ち続ける
function viewer() {
  const v = { last: null, ws: null };
  const go = () => {
    const ws = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
    v.ws = ws;
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', role: 'settings' })));
    ws.on('message', (d, bin) => { if (bin) return; const m = JSON.parse(d); if (m.type === 'server') v.last = m; });
    ws.on('error', () => {});
    ws.on('close', () => { if (!v.closed) setTimeout(go, 200); });
  };
  go();
  v.close = () => { v.closed = true; try { v.ws.close(); } catch { /* noop */ } };
  return v;
}

(async () => {
  console.log('\n[0] mDNS の形の読み書き');
  {
    const q = mdns.decodePacket(mdns.encodeQuery([[TYPE, mdns.T.PTR]]));
    ok(!q.response && q.questions[0].name === TYPE && q.questions[0].type === mdns.T.PTR, '問い合わせを作って読める');
    const r = mdns.decodePacket(mdns.encodeResponse([
      { name: TYPE, type: mdns.T.PTR, data: `x.${TYPE}` },
      { name: `x.${TYPE}`, type: mdns.T.TXT, data: { id: 'abc', name: '書斎の iPhone' } },
    ]));
    ok(r.response && r.records[0].data === `x.${TYPE}` && r.records[1].data.id === 'abc' && r.records[1].data.name === '書斎の iPhone', '応答 (PTR・TXT・日本語の名前) を読める');
  }

  const A = await fakeIphone('id-aaaa');
  const resp = await fakeResponder();
  resp.devices = [{ instance: 'iPhone-A', id: 'id-aaaa', name: '書斎の iPhone', port: A.port }];

  console.log('\n[1] 初めての iPhone: 見つけるが、自動ではつながない');
  startServer(resp.port);
  const v = viewer();
  const found = await until(() => v.last && v.last.native.found.length && v.last.native.found[0]);
  ok(!!found, `見つかった一覧に出る (${found && `${found.name} ${found.ip}:${found.port}`})`);
  ok(found && found.id === 'id-aaaa' && found.name === '書斎の iPhone' && found.known === false, 'ID・名前が TXT から読め、known: false');
  await sleep(1500);
  ok(A.connects === 0 && !v.last.native.connected, '初めての iPhone には自動でつながない');

  console.log('\n[2] 「つなぐ」(native-connect) → 6 桁でつながり、鍵を保存する');
  v.ws.send(JSON.stringify({ type: 'native-connect', target: found.target }));
  ok(!!await until(() => v.last.native.pairing && v.last.native.pairing.stage === 'code'), '数字の入力待ちになる');
  v.ws.send(JSON.stringify({ type: 'pair-code', code: '012345' }));
  ok(!!await until(() => v.last && v.last.native.connected), 'つながる');
  const saved = await until(() => { try { const j = JSON.parse(fs.readFileSync(path.join(DATA, 'native.json'), 'utf8')); return (j.known || []).find(k => k.id === 'id-aaaa' && k.key); } catch { return null; } });
  ok(!!saved, `data/native.json に保存する (${saved && saved.name})`);
  ok(!!await until(() => v.last && v.last.native.found[0] && v.last.native.found[0].known), '一覧で known: true になる');
  v.close();
  await stopServer();

  console.log('\n[3] 保存した iPhone は、見つけたら自動でつなぐ (接続先の IP が空でも)');
  const j = JSON.parse(fs.readFileSync(path.join(DATA, 'native.json'), 'utf8'));
  j.target = ''; fs.writeFileSync(path.join(DATA, 'native.json'), JSON.stringify(j));
  const before = A.mainConnects;
  startServer(resp.port);
  const v2 = viewer();
  ok(!!await until(() => v2.last && v2.last.native.connected, 5000), '自動でつながる');
  ok(A.mainConnects > before, `偽の iPhone に main が来た (${A.mainConnects - before} 回)`);
  ok(v2.last && v2.last.native.target === `127.0.0.1:${A.port}`, `Wi-Fi の接続先がその IP になる (${v2.last && v2.last.native.target})`);

  console.log('\n[4] 初めての iPhone がもう 1 台いても、そちらには自動でつながない');
  const B = await fakeIphone('id-bbbb');
  resp.devices.push({ instance: 'iPhone-B', id: 'id-bbbb', name: 'ほかの人の iPhone', port: B.port });
  const fb = await until(() => v2.last && v2.last.native.found.find(d => d.id === 'id-bbbb'));
  ok(!!fb && fb.known === false, '2 台目も一覧に出る (known: false)');
  // 保存した方を切ってもう一度: B ではなく A につなぎ直す
  A.main.terminate();
  await sleep(1500);
  ok(B.connects === 0, '切れたあとも、初めての iPhone にはつながない');
  ok(!!await until(() => v2.last && v2.last.native.connected, 5000), '保存した iPhone につなぎ直す');

  console.log('\n[5] 応答が来なくなったら一覧から消える');
  resp.answer = false;
  const gone = await until(() => v2.last && v2.last.native.found.length === 0, 5000);
  ok(!!gone, '一覧から消える (約 1 秒: 問い合わせ 0.3 秒ごと × 3 回)');
  v2.close();
  await stopServer();

  console.log('\n[6] iOS シミュレーター (TXT に sim=1) は出さない。MADO_SHOW_SIMULATOR=1 なら出す');
  {
    const S = await fakeIphone('id-sim');
    resp.answer = true;
    resp.devices = [{ instance: 'iPhone-A', id: 'id-aaaa', name: '書斎の iPhone', port: A.port },
      { instance: 'iPhone-Sim', id: 'id-sim', name: 'iPhone (シミュレーター)', port: S.port, sim: true }];
    startServer(resp.port);
    const v3 = viewer();
    ok(!!await until(() => v3.last && v3.last.native.found.some(d => d.id === 'id-aaaa'), 5000), '実機は一覧に出る');
    await sleep(1000);
    ok(v3.last && !v3.last.native.found.some(d => d.id === 'id-sim'), 'sim=1 は一覧に出ない');
    v3.close();
    await stopServer();
    startServer(resp.port, { MADO_SHOW_SIMULATOR: '1' });
    const v4 = viewer();
    ok(!!await until(() => v4.last && v4.last.native.found.some(d => d.id === 'id-sim'), 5000), 'MADO_SHOW_SIMULATOR=1 なら sim=1 も出る');
    v4.close();
    await stopServer();
    S.wss.close();
  }

  A.wss.close(); B.wss.close(); resp.sock.close();
  fs.rmSync(WORK, { recursive: true, force: true });
  console.log(failures ? `\n✗ ${failures} 件失敗` : '\n✓ すべて通りました');
  process.exit(failures ? 1 : 0);
})().catch(async e => {
  console.error(e);
  await stopServer();
  process.exit(1);
});
