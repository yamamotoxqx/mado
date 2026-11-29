'use strict';
/*
 * usbmuxd に直接つなぐ (SPEC 5 「USB」フェーズ 3b)。外部パッケージなし。
 *   - usbmuxd: macOS / Linux は /var/run/usbmuxd (UNIX ソケット)、Windows は 127.0.0.1:27015 (Apple Mobile Device Service)。
 *     環境変数 USBMUXD_SOCKET_ADDRESS ("UNIX:/path" か "host:port") で変えられる (libimobiledevice と同じ)。
 *   - パケット: [16 byte ヘッダー (LE): 全体の長さ, version=1, message=8 (plist), tag][XML plist]
 *   - Listen: 抜き差しの通知 (Attached / Detached) を受け続ける。
 *   - Connect: {DeviceID, PortNumber (ネットワークバイトオーダー)}。Result 0 のあと、その接続がそのまま iPhone の TCP ポートになる。
 *   - lockdown (iPhone の 62078): [4 byte 長さ (BE)][XML plist]。GetValue で DeviceName を読む (セッション・ペアリング不要の基本情報)。
 */
const net = require('net');
const { EventEmitter } = require('events');

const LOCKDOWN_PORT = 62078;
const MUX_VERSION = 1;        // plist
const MUX_MSG_PLIST = 8;
const MUX_RESULT = { 0: 'OK', 1: 'BadCommand', 2: 'BadDevice', 3: 'ConnectionRefused', 6: 'BadVersion' };
const CLIENT = { ClientVersionString: 'mado', ProgName: 'Mado', kLibUSBMuxVersion: 3 };

// ---------------------------------------------------------------- plist (XML)
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const esc = s => String(s).replace(/[&<>"]/g, c => ESC[c]);
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unesc = s => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
  return ENT[e] !== undefined ? ENT[e] : m;
});

function plistValue(v) {
  if (v === true) return '<true/>';
  if (v === false) return '<false/>';
  if (typeof v === 'number') return Number.isInteger(v) ? `<integer>${v}</integer>` : `<real>${v}</real>`;
  if (typeof v === 'string') return `<string>${esc(v)}</string>`;
  if (Buffer.isBuffer(v)) return `<data>${v.toString('base64')}</data>`;
  if (v instanceof Date) return `<date>${v.toISOString().replace(/\.\d+Z$/, 'Z')}</date>`;
  if (Array.isArray(v)) return `<array>${v.map(plistValue).join('')}</array>`;
  if (v && typeof v === 'object') {
    return `<dict>${Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `<key>${esc(k)}</key>${plistValue(x)}`).join('')}</dict>`;
  }
  throw new Error(`plist: 書けない値 ${typeof v}`);
}
function plistEncode(obj) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
    + `<plist version="1.0">${plistValue(obj)}</plist>\n`;
}

function plistDecode(xml) {
  const s = String(xml).replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>/gi, '');
  const toks = [];
  const re = /<(\/?)([A-Za-z]+)[^>]*?(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(s))) toks.push(m[4] !== undefined ? { text: m[4] } : { name: m[2], close: !!m[1], empty: !!m[3] });
  let i = 0;
  const fail = what => { throw new Error(`plist: 読めません (${what})`); };
  const skipWs = () => { while (i < toks.length && toks[i].text !== undefined && !toks[i].text.trim()) i++; };
  const isClose = name => toks[i] && toks[i].close && toks[i].name === name;
  const textUntil = name => { // 開きタグの直後から閉じタグまでの文字
    let t = '';
    while (i < toks.length && !isClose(name)) { if (toks[i].text === undefined) fail(`<${name}> の中に <${toks[i].name}>`); t += toks[i++].text; }
    if (!isClose(name)) fail(`</${name}> が無い`);
    i++;
    return t;
  };
  function value() {
    skipWs();
    const t = toks[i++];
    if (!t || t.text !== undefined || t.close) fail('値の位置');
    switch (t.name) {
      case 'plist': { if (t.empty) return undefined; const v = value(); skipWs(); if (isClose('plist')) i++; return v; }
      case 'dict': {
        const o = {};
        if (t.empty) return o;
        for (;;) {
          skipWs();
          if (isClose('dict')) { i++; return o; }
          const k = toks[i++];
          if (!k || k.name !== 'key' || k.close) fail('<key> が無い');
          const key = k.empty ? '' : unesc(textUntil('key'));
          o[key] = value();
        }
      }
      case 'array': {
        const a = [];
        if (t.empty) return a;
        for (;;) { skipWs(); if (isClose('array')) { i++; return a; } a.push(value()); }
      }
      case 'true': if (!t.empty) textUntil('true'); return true;
      case 'false': if (!t.empty) textUntil('false'); return false;
      case 'string': return t.empty ? '' : unesc(textUntil('string'));
      case 'integer': { const v = t.empty ? '0' : textUntil('integer').trim(); const n = Number(v); return Number.isSafeInteger(n) ? n : BigInt(v); }
      case 'real': return t.empty ? 0 : parseFloat(textUntil('real'));
      case 'data': return Buffer.from(t.empty ? '' : textUntil('data').replace(/\s+/g, ''), 'base64');
      case 'date': return new Date(t.empty ? 0 : textUntil('date').trim());
      default: fail(`<${t.name}>`);
    }
  }
  return value();
}

// ---------------------------------------------------------------- usbmuxd
function muxAddress() {
  const env = process.env.USBMUXD_SOCKET_ADDRESS;
  if (env) {
    if (/^unix:/i.test(env)) return { path: env.slice(5) };
    const m = /^\[?([^\]]+?)\]?:(\d+)$/.exec(env);
    if (m) return { host: m[1], port: +m[2] };
    return { path: env };
  }
  return process.platform === 'win32' ? { host: '127.0.0.1', port: 27015 } : { path: '/var/run/usbmuxd' };
}

function muxPacket(tag, msg) {
  const body = Buffer.from(plistEncode(msg), 'utf8');
  const h = Buffer.alloc(16);
  h.writeUInt32LE(16 + body.length, 0);
  h.writeUInt32LE(MUX_VERSION, 4);
  h.writeUInt32LE(MUX_MSG_PLIST, 8);
  h.writeUInt32LE(tag, 12);
  return Buffer.concat([h, body]);
}

// ソケットから usbmuxd のパケットを読み続ける (Listen・ListDevices 用)
function readMuxPackets(sock, onPacket) {
  let buf = Buffer.alloc(0);
  sock.on('data', d => {
    buf = buf.length ? Buffer.concat([buf, d]) : d;
    while (buf.length >= 16) {
      const len = buf.readUInt32LE(0);
      if (len < 16 || len > 16 << 20) { sock.destroy(new Error(`usbmuxd: 不正なパケット長 ${len}`)); return; }
      if (buf.length < len) return;
      const tag = buf.readUInt32LE(12);
      let msg;
      try { msg = plistDecode(buf.subarray(16, len).toString('utf8')); } catch (e) { sock.destroy(e); return; }
      buf = buf.subarray(len);
      onPacket(msg, tag);
    }
  });
}

function muxError(n) {
  const e = new Error(`usbmuxd: ${MUX_RESULT[n] || 'error ' + n}`);
  e.code = MUX_RESULT[n] || `MUX_${n}`;
  return e;
}

// iPhone (DeviceID) の port に TCP でつなぎ、つながったソケットを返す。
// 返すソケットは一時停止しているので、受け手がリスナーを付けてから resume() する (http は自分で読み始める)
function connect(deviceId, port, { timeout = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(muxAddress());
    let done = false;
    let buf = Buffer.alloc(0);
    const finish = (err) => {
      if (done) return; done = true;
      clearTimeout(timer);
      sock.removeListener('error', finish); sock.removeListener('close', onClose); sock.removeListener('data', onData);
      if (err) { sock.destroy(); reject(err); } else resolve(sock);
    };
    const onClose = () => finish(new Error('usbmuxd: 接続が閉じられました'));
    const onData = d => {
      buf = buf.length ? Buffer.concat([buf, d]) : d;
      if (buf.length < 16) return;
      const len = buf.readUInt32LE(0);
      if (len < 16 || len > 1 << 20) return finish(new Error(`usbmuxd: 不正なパケット長 ${len}`));
      if (buf.length < len) return;
      sock.pause();
      let msg;
      try { msg = plistDecode(buf.subarray(16, len).toString('utf8')); } catch (e) { return finish(e); }
      if (msg.MessageType !== 'Result') return finish(new Error(`usbmuxd: 予期しない応答 ${msg.MessageType}`));
      if (msg.Number !== 0) return finish(muxError(msg.Number));
      const rest = buf.subarray(len);   // ここから先は iPhone からのデータ
      if (rest.length) sock.unshift(rest);
      finish(null);
    };
    const timer = setTimeout(() => finish(Object.assign(new Error('usbmuxd: 時間切れ'), { code: 'ETIMEDOUT' })), timeout);
    sock.on('error', finish); sock.on('close', onClose); sock.on('data', onData);
    sock.on('connect', () => {
      const PortNumber = ((port & 0xff) << 8) | ((port >> 8) & 0xff);   // htons
      sock.write(muxPacket(1, { MessageType: 'Connect', DeviceID: deviceId, PortNumber, ...CLIENT }));
    });
  });
}

// lockdown の値を読む (例 DeviceName)。セッションを張らないので、読めるのは基本情報だけ
async function lockdownValue(deviceId, key, { timeout = 5000 } = {}) {
  const sock = await connect(deviceId, LOCKDOWN_PORT, { timeout });
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const finish = (err, v) => { clearTimeout(timer); sock.removeAllListeners('data'); sock.destroy(); err ? reject(err) : resolve(v); };
    const timer = setTimeout(() => finish(new Error('lockdown: 時間切れ')), timeout);
    sock.on('error', e => finish(e));
    sock.on('close', () => finish(new Error('lockdown: 接続が閉じられました')));
    sock.on('data', d => {
      buf = Buffer.concat([buf, d]);
      if (buf.length < 4) return;
      const len = buf.readUInt32BE(0);
      if (len > 1 << 20) return finish(new Error('lockdown: 不正な長さ'));
      if (buf.length < 4 + len) return;
      let msg;
      try { msg = plistDecode(buf.subarray(4, 4 + len).toString('utf8')); } catch (e) { return finish(e); }
      if (msg.Error) return finish(new Error(`lockdown: ${msg.Error}`));
      finish(null, msg.Value);
    });
    const body = Buffer.from(plistEncode({ Label: 'Mado', Request: 'GetValue', Key: key }), 'utf8');
    const h = Buffer.alloc(4); h.writeUInt32BE(body.length, 0);
    sock.write(Buffer.concat([h, body]));
    sock.resume();
  });
}

// 一度だけ一覧を読む (確認用)
function listDevices({ timeout = 3000 } = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(muxAddress());
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('usbmuxd: 時間切れ')); }, timeout);
    sock.on('error', e => { clearTimeout(timer); reject(e); });
    sock.on('connect', () => sock.write(muxPacket(1, { MessageType: 'ListDevices', ...CLIENT })));
    readMuxPackets(sock, msg => {
      clearTimeout(timer); sock.destroy();
      resolve((msg.DeviceList || []).map(deviceOf));
    });
  });
}

function deviceOf(msg) {
  const p = msg.Properties || {};
  return { id: msg.DeviceID != null ? msg.DeviceID : p.DeviceID, udid: p.SerialNumber || p.UDID || '', type: p.ConnectionType || '' };
}

// 抜き差しを見張る。usbmuxd との接続が切れたら retryMs ごとにつなぎ直す
//   'up'               usbmuxd につながった
//   'down' (err)        つながらない・切れた (その時点の端末はすべて外れたものとみなす)
//   'attached' (dev)   {id, udid, type: 'USB' | 'Network' | ''}
//   'detached' (id)
class DeviceWatcher extends EventEmitter {
  constructor({ retryMs = 3000 } = {}) { super(); this.retryMs = retryMs; this.sock = null; this.timer = null; this.stopped = true; this.up = false; }
  start() { if (!this.stopped) return; this.stopped = false; this._open(); }
  stop() {
    this.stopped = true;
    clearTimeout(this.timer); this.timer = null;
    if (this.sock) { const s = this.sock; this.sock = null; s.removeAllListeners(); s.on('error', () => {}); s.destroy(); }
    this.up = false;
  }
  _open() {
    if (this.stopped) return;
    const sock = net.connect(muxAddress());
    this.sock = sock;
    let lastErr = null;
    sock.on('error', e => { lastErr = e; });
    sock.on('connect', () => sock.write(muxPacket(1, { MessageType: 'Listen', ...CLIENT })));
    readMuxPackets(sock, (msg, tag) => {
      switch (msg.MessageType) {
        case 'Result':
          if (tag !== 1) break;
          if (msg.Number !== 0) { lastErr = muxError(msg.Number); sock.destroy(); break; }
          this.up = true; this.emit('up');
          break;
        case 'Attached': this.emit('attached', deviceOf(msg)); break;
        case 'Detached': this.emit('detached', msg.DeviceID); break;
        default: break;   // Paired など
      }
    });
    sock.on('close', () => {
      if (this.sock !== sock) return;
      this.sock = null;
      this.up = false;
      this.emit('down', lastErr || new Error('usbmuxd: 接続が閉じられました'));
      if (!this.stopped) this.timer = setTimeout(() => this._open(), this.retryMs);
    });
  }
}

module.exports = { connect, lockdownValue, listDevices, DeviceWatcher, muxAddress, plistEncode, plistDecode, LOCKDOWN_PORT };
