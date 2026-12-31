// テストで使う偽の iPhone の受け口 (SPEC 4.1 の iPhone 側を JS で書いたもの) と、偽の usbmuxd
'use strict';
const net = require('net');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { Handshake, EMPTY } = require('../noise');
const { PairCheck, sessionPrologue, PAIR_PROLOGUE, IPHONE } = require('../secure');
const { plistEncode, plistDecode } = require('../usbmux');

/** 暗号化した接続を、ふつうの ws と同じ使い方にする */
class PhoneSock extends EventEmitter {
  constructor(ws, t) {
    super();
    this.ws = ws; this.tx = t.tx; this.rx = t.rx; this.hash = t.hash;
    ws.on('close', () => this.emit('close'));
  }
  get readyState() { return this.ws.readyState; }
  send(d) { this.ws.send(typeof d === 'string' ? this.tx.encrypt(EMPTY, Buffer.from([0]), Buffer.from(d)) : this.tx.encrypt(EMPTY, Buffer.from([1]), d)); }
  receive(data, bin) {
    if (!bin) return this.ws.terminate();
    let p; try { p = this.rx.decrypt(EMPTY, data); } catch { return this.ws.terminate(); }
    this.emit('message', p.subarray(1), p[0] === 1);
  }
  terminate() { this.ws.terminate(); }
  close() { this.ws.close(); }
}

/**
 * WebSocketServer に来た接続を受ける。有線 (平文) は ws のまま、Wi-Fi は PhoneSock にして onConnection(sock) に渡す。
 * phone: {id, name, keys: Map(pair → Buffer), code: () => '6 桁' (無ければペアリングを断る)}
 */
function accept(ws, phone, onConnection) {
  ws.once('message', (d, bin) => {
    const m = JSON.parse(d);
    if (m.type !== 'secure') { onConnection(ws); ws.emit('message', d, bin); return; }
    const refuse = error => { ws.send(JSON.stringify({ type: 'secure', v: 1, error })); ws.close(); };
    const key = m.mode === 'session' ? phone.keys.get(m.pair) : null;
    if (m.mode === 'session' && !key) return refuse('pair-required');
    if (m.mode === 'pair' && !phone.code) return refuse('busy');
    const hs = new Handshake({ initiator: false, psk: key, prologue: Buffer.from(key ? sessionPrologue(m.pair, m.channel) : PAIR_PROLOGUE) });
    try { hs.read(Buffer.from(m.m, 'base64')); } catch { return refuse('pair-required'); }
    ws.send(JSON.stringify({ type: 'secure', v: 1, m: hs.write().toString('base64') }));
    const sock = new PhoneSock(ws, hs.split());
    if (key) onConnection(sock); else pairing(sock, phone);
    ws.on('message', (x, b) => sock.receive(x, b));
  });
}

function pairing(sock, phone) {
  const say = m => sock.send(JSON.stringify(m));
  let check, offered;
  sock.on('message', d => {
    const m = JSON.parse(d);
    if (m.type === 'pair-start') {
      check = new PairCheck(IPHONE, phone.code(), sock.hash);
      return say({ type: 'pair-code-shown', iphone: { id: phone.id, name: phone.name } });
    }
    if (m.type === 'pair-c') { if (!check.takeCommit(m)) return sock.terminate(); return say(check.commitMessage()); }
    if (m.type === 'pair-n') {
      if (!check.takeNonce(m)) return sock.terminate();
      say(check.nonceMessage());
      check.advance();
      if (check.done) { offered = { pair: crypto.randomUUID(), key: crypto.randomBytes(32) }; say({ type: 'pair-key', pair: offered.pair, key: offered.key.toString('base64'), iphone: { id: phone.id, name: phone.name } }); }
      return;
    }
    if (m.type === 'pair-ok' && offered && m.pair === offered.pair) { phone.keys.set(offered.pair, offered.key); sock.close(); }
  });
}

/** data/native.json に入れておく、鍵のある iPhone の項目 */
function savedEntry(phone, extra) {
  const pair = crypto.randomUUID(), key = crypto.randomBytes(32);
  phone.keys.set(pair, key);
  return { id: phone.id, name: phone.name, pair, key: key.toString('base64'), lastUsed: Date.now(), ...extra };
}

/** 偽の usbmuxd。attach() で挿し、detach() で抜く。Connect 8765 は 127.0.0.1:port へのトンネル。
 * port を {DeviceID: port} にすると何台も扱える (attach(id)・detach(id)) */
function fakeMux(sockPath, port) {
  const listeners = new Set(), tunnels = new Set();
  const ports = typeof port === 'object' ? port : { 7: port };
  const attached = new Set();
  const packet = (tag, msg) => {
    const body = Buffer.from(plistEncode(msg)), h = Buffer.alloc(16);
    h.writeUInt32LE(16 + body.length, 0); h.writeUInt32LE(1, 4); h.writeUInt32LE(8, 8); h.writeUInt32LE(tag, 12);
    return Buffer.concat([h, body]);
  };
  const ATTACHED = id => ({ MessageType: 'Attached', DeviceID: id, Properties: { ConnectionType: 'USB', DeviceID: id, SerialNumber: id === 7 ? 'FAKE-UDID' : `FAKE-UDID-${id}` } });
  const server = net.createServer(sock => {
    sock.on('error', () => {}); sock.on('close', () => listeners.delete(sock));
    let buf = Buffer.alloc(0);
    const onData = d => {
      buf = Buffer.concat([buf, d]);
      if (buf.length < 16 || buf.length < buf.readUInt32LE(0)) return;
      const len = buf.readUInt32LE(0), tag = buf.readUInt32LE(12), msg = plistDecode(buf.subarray(16, len).toString());
      buf = buf.subarray(len);
      if (msg.MessageType === 'Listen') {
        sock.write(packet(tag, { MessageType: 'Result', Number: 0 }));
        listeners.add(sock);
        for (const id of attached) sock.write(packet(0, ATTACHED(id)));
      } else if (msg.MessageType === 'Connect') {
        const p = ((msg.PortNumber & 0xff) << 8) | (msg.PortNumber >> 8);
        if (!attached.has(msg.DeviceID) || p !== 8765) return sock.write(packet(tag, { MessageType: 'Result', Number: 3 }));
        sock.removeListener('data', onData);
        sock.write(packet(tag, { MessageType: 'Result', Number: 0 }));
        const up = net.connect(ports[msg.DeviceID], '127.0.0.1');
        up.device = msg.DeviceID;
        tunnels.add(up);
        up.on('error', () => sock.destroy()); up.on('close', () => { tunnels.delete(up); sock.destroy(); });
        sock.on('close', () => up.destroy());
        if (buf.length) up.write(buf);
        sock.pipe(up); up.pipe(sock);
      }
    };
    sock.on('data', onData);
  });
  return new Promise(r => server.listen(sockPath, () => r({
    attach(id = 7) { attached.add(id); for (const l of listeners) l.write(packet(0, ATTACHED(id))); },
    detach(id = 7) { attached.delete(id); for (const l of listeners) l.write(packet(0, { MessageType: 'Detached', DeviceID: id })); for (const t of tunnels) if (t.device === id) t.destroy(); },
    close() { server.close(); for (const l of listeners) l.destroy(); for (const t of tunnels) t.destroy(); },
  })));
}

module.exports = { accept, savedEntry, fakeMux };
