#!/usr/bin/env node
// usbmuxd の代わりをする偽デーモン (UNIX ソケット) と偽 iPhone で、server.js の USB 経路 (フェーズ 3b) を確かめるテスト。
//   npm run test:usbmux
// 確認: plist の読み書き、Listen → Attached で USB の iPhone を検出 (Network の端末は無視)、
//       lockdown の GetValue で DeviceName を読み接続バッジ用の native.device に出す、
//       Connect (PortNumber はネットワークバイトオーダー) で 8765 に main / preview の 2 本をつなぐ、
//       Detached で切断を検知、usbmuxd が無いときの案内 (usb.missing / help)、usbmuxd が戻ったら再びつながる。
'use strict';
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { WebSocketServer, WebSocket } = require('ws');
const { plistEncode, plistDecode } = require('../usbmux');

const ROOT = path.join(__dirname, '..');
const PHONE_PORT = 18766;
const HTTP_PORT = 18083;
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'mado-usbmux-'));
const SOCK = path.join(WORK, 'usbmuxd');
const DEVICE_NAME = 'テストの iPhone & <1>';

let failures = 0;
function ok(cond, msg) { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures++; }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------------------------------------------------------------- plist
console.log('[0] plist');
{
  const v = { s: 'a&b<c>"d" é', i: 8765, neg: -3, r: 1.25, t: true, f: false, e: '', a: [1, 'x', { k: [] }], d: Buffer.from('mado') };
  const back = plistDecode(plistEncode(v));
  ok(JSON.stringify({ ...back, d: back.d.toString() }) === JSON.stringify({ ...v, d: 'mado' }), '書いて読むと同じ値に戻る');
  const apple = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>DeviceList</key>
	<array>
		<dict>
			<key>DeviceID</key>
			<integer>3</integer>
			<key>Properties</key>
			<dict>
				<key>ConnectionType</key>
				<string>USB</string>
				<key>Empty</key>
				<string/>
				<key>Name</key>
				<string>A&#x27;s &amp; B&apos;s</string>
			</dict>
		</dict>
	</array>
</dict>
</plist>`;
  const p = plistDecode(apple);
  ok(p.DeviceList[0].DeviceID === 3 && p.DeviceList[0].Properties.Empty === '' && p.DeviceList[0].Properties.Name === "A's & B's", '改行・タブ入り・空要素・文字参照の plist を読める');
}

// ---------------------------------------------------------------- 偽 iPhone (Mado の WebSocket サーバー)
const wss = new WebSocketServer({ port: PHONE_PORT, host: '127.0.0.1' });
let phone = null, pv = null;
wss.on('connection', ws => {
  ws.once('message', d => {
    const m = JSON.parse(d);
    if (m.type === 'channel' && m.name === 'preview') { pv = ws; return; }
    phone = ws;
    ws.send(JSON.stringify({ type: 'hello', app: 'mado-ios', version: 'test', model: 'iPhone12,1', cameras: [] }));
    ws.send(JSON.stringify({ type: 'status', recording: null, transport: 'usb' }));
  });
});

// ---------------------------------------------------------------- 偽 usbmuxd
let mux = null;
const muxConns = new Set();     // usbmuxd に来た接続 (Listen や Connect 後のトンネル)
const listeners = new Set();
const connectLog = [];
function packet(tag, msg) {
  const body = Buffer.from(plistEncode(msg));
  const h = Buffer.alloc(16);
  h.writeUInt32LE(16 + body.length, 0); h.writeUInt32LE(1, 4); h.writeUInt32LE(8, 8); h.writeUInt32LE(tag, 12);
  return Buffer.concat([h, body]);
}
const attachedMsg = (id, type, udid) => ({ MessageType: 'Attached', DeviceID: id, Properties: { ConnectionType: type, DeviceID: id, SerialNumber: udid, ProductID: 0x12a8 } });

function lockdown(sock) {
  let buf = Buffer.alloc(0);
  sock.on('data', d => {
    buf = Buffer.concat([buf, d]);
    if (buf.length < 4 || buf.length < 4 + buf.readUInt32BE(0)) return;
    const req = plistDecode(buf.subarray(4, 4 + buf.readUInt32BE(0)).toString());
    buf = Buffer.alloc(0);
    const res = req.Request === 'GetValue' && req.Key === 'DeviceName'
      ? { Key: 'DeviceName', Request: 'GetValue', Value: DEVICE_NAME }
      : { Request: req.Request, Error: 'MissingValue' };
    const body = Buffer.from(plistEncode(res));
    const h = Buffer.alloc(4); h.writeUInt32BE(body.length, 0);
    sock.write(Buffer.concat([h, body]));
  });
}

function startMux() {
  try { fs.unlinkSync(SOCK); } catch { /* なし */ }
  mux = net.createServer(sock => {
    muxConns.add(sock);
    sock.on('close', () => { muxConns.delete(sock); listeners.delete(sock); });
    sock.on('error', () => {});
    let buf = Buffer.alloc(0);
    const onData = d => {
      buf = Buffer.concat([buf, d]);
      if (buf.length < 16 || buf.length < buf.readUInt32LE(0)) return;
      const len = buf.readUInt32LE(0), tag = buf.readUInt32LE(12);
      const msg = plistDecode(buf.subarray(16, len).toString());
      buf = buf.subarray(len);
      if (msg.MessageType === 'Listen') {
        sock.write(packet(tag, { MessageType: 'Result', Number: 0 }));
        listeners.add(sock);
        sock.write(packet(0, attachedMsg(9, 'Network', 'NET-UDID')));   // Wi-Fi 同期の端末 (使わないはず)
        sock.write(packet(0, attachedMsg(7, 'USB', 'FAKE-UDID')));
      } else if (msg.MessageType === 'Connect') {
        const port = ((msg.PortNumber & 0xff) << 8) | (msg.PortNumber >> 8);   // ntohs
        connectLog.push({ id: msg.DeviceID, port });
        if (msg.DeviceID !== 7 || (port !== 62078 && port !== 8765)) { sock.write(packet(tag, { MessageType: 'Result', Number: msg.DeviceID !== 7 ? 2 : 3 })); return; }
        sock.removeListener('data', onData);
        sock.write(packet(tag, { MessageType: 'Result', Number: 0 }));
        if (port === 62078) return lockdown(sock);
        const up = net.connect(PHONE_PORT, '127.0.0.1');
        up.on('error', () => sock.destroy()); up.on('close', () => sock.destroy());
        sock.on('close', () => up.destroy());
        if (buf.length) up.write(buf);
        sock.pipe(up); up.pipe(sock);
      }
    };
    sock.on('data', onData);
  });
  return new Promise(r => mux.listen(SOCK, r));
}
function stopMux() {
  return new Promise(r => { mux.close(r); for (const s of muxConns) s.destroy(); });
}
function detach(id) { for (const l of listeners) l.write(packet(0, { MessageType: 'Detached', DeviceID: id })); }

// ---------------------------------------------------------------- サーバーとビューアー
let server = null;
function startServer(extra = {}) {
  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, MDNS: '0', NATIVE_CAMERA: '', NATIVE_USB: '', USBMUXD_SOCKET_ADDRESS: `UNIX:${SOCK}`, REC_DIR: path.join(WORK, 'rec'), DATA_DIR: path.join(WORK, 'data'), HTTP_PORT: String(HTTP_PORT), ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', d => process.env.VERBOSE && process.stdout.write('[server] ' + d));
  server.stderr.on('data', d => process.env.VERBOSE && process.stdout.write('[server:err] ' + d));
}
let last = null;
async function viewer() {
  for (let i = 0; i < 50; i++) {
    const v = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
    const okOpen = await new Promise(r => { v.on('open', () => r(true)); v.on('error', () => r(false)); });
    if (okOpen) {
      v.on('message', (d, bin) => { if (!bin) { const m = JSON.parse(d); if (m.type === 'server') last = m.native; } });
      v.send(JSON.stringify({ type: 'hello', role: 'viewer' }));
      return v;
    }
    await sleep(100);
  }
  throw new Error('ビューアーがつながらない');
}
async function until(pred, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (last && pred(last)) return true; await sleep(50); }
  return false;
}

(async () => {
  await startMux();
  startServer();
  const v = await viewer();

  console.log('\n[1] 検出・端末名・接続');
  ok(await until(n => n.usb && n.usb.ready && n.usb.device === DEVICE_NAME), `USB の iPhone を検出し lockdown の端末名を読んだ (usb.device=${last && last.usb && last.usb.device})`);
  ok(await until(n => n.connected && n.transport === 'usb'), 'usbmuxd 経由で iPhone の 8765 に接続した (transport=usb)');
  ok(last.device === DEVICE_NAME, `接続バッジ用の native.device は lockdown の名前 (${last.device})`);
  await sleep(500);
  phone.send(JSON.stringify({ type: 'hello', app: 'mado-ios', version: 'test', device: 'アプリの名前', model: 'iPhone12,1', cameras: [] }));
  ok(await until(n => n.device === 'アプリの名前'), `アプリで名前を付けるとバッジはアプリの名前になる (${last.device})`);
  ok(!!pv && pv.readyState === WebSocket.OPEN, 'preview の 2 本目も usbmuxd 経由でつながった');
  ok(connectLog.some(c => c.port === 62078) && connectLog.filter(c => c.port === 8765).length >= 2, `Connect のポートが正しい (${[...new Set(connectLog.map(c => c.port))].join(', ')})`);
  ok(!connectLog.some(c => c.id === 9), 'Network (Wi-Fi 同期) の端末にはつながない');

  console.log('\n[2] 抜く (Detached)');
  const prev = phone;
  detach(7);
  for (const s of muxConns) if (!listeners.has(s)) s.destroy();   // 本物と同じく、抜いたらトンネルも切れる
  ok(await until(n => !n.connected && !n.usb.device), '切断され、USB の端末も消えた');
  ok(prev.readyState !== WebSocket.OPEN, 'iPhone 側の接続も閉じた');

  console.log('\n[3] usbmuxd が無い');
  await stopMux();
  try { fs.unlinkSync(SOCK); } catch { /* なし */ }
  ok(await until(n => n.usb.missing && !n.usb.ready && !!n.usb.help, 8000), `usb.missing と案内が出る (${last.usb.help})`);

  console.log('\n[4] usbmuxd が戻る (再起動不要)');
  await startMux();
  ok(await until(n => n.connected && n.transport === 'usb' && !n.usb.missing, 10000), 'usbmuxd が戻ると再検出して USB でつながる');

  v.close();
  const stopServer = () => new Promise(r => { server.once('exit', r); server.kill('SIGINT'); setTimeout(() => server.kill('SIGINT'), 100); });
  await stopServer();

  console.log('\n[5] Windows で Apple Devices が無い → 入れると再起動なしでつながる');
  await stopMux();
  try { fs.unlinkSync(SOCK); } catch { /* なし */ }
  last = null;
  startServer({ MADO_TEST_PLATFORM: 'win32' });
  const w = await viewer();
  ok(await until(n => n.usb.missing && n.usb.helpKey === 'usb.noAppleDevices', 8000), `画面が案内を選べる (helpKey=${last && last.usb.helpKey})`);
  await startMux();
  ok(await until(n => n.connected && n.transport === 'usb' && !n.usb.missing && !n.usb.helpKey, 10000), '入ると案内が消えて USB でつながる');
  w.close();
  await stopServer();
  await stopMux(); wss.close();
  fs.rmSync(WORK, { recursive: true, force: true });
  console.log(failures ? `\n✗ ${failures} 件失敗` : '\n✓ すべて成功');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); if (server) server.kill('SIGKILL'); process.exit(1); });
