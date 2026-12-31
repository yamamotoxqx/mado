'use strict';
/*
 * Wi-Fi の iPhone との暗号化した接続と、ペアリング (SPEC 4.1)。暗号の型は noise.js。
 *   SecureSocket  WebSocket を包み、同じ使い方 (send・on('message')・ping・terminate) のまま中身を暗号化する。
 *                 ハンドシェイクが済むと 'open'。断られると 'error' (e.mado = 'pair-required' | 'busy' | 'wait' | 'version' | 'old')
 *   PairCheck     両方が同じ 6 桁を知っていることを、数字を送らずに 1 ビットずつ確かめる
 *   Pairing       PC 側のペアリングの進み方。'shown' → enter(code) → 'done' {pair, key, iphone} か 'fail' (理由)
 * 鍵・数字・暗号の中身はログに出さない。
 */
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { WebSocket } = require('ws');
const { Handshake, hmac, EMPTY } = require('./noise');

const VERSION = 1;
const HANDSHAKE_MS = 5000;
const JSON_KIND = Buffer.from([0]), BIN_KIND = Buffer.from([1]);
const sessionPrologue = (pair, channel) => `mado/${VERSION}|session|${pair}|${channel}`;
const PAIR_PROLOGUE = `mado/${VERSION}|pair`;

function fail(reason) { return Object.assign(new Error(`mado: ${reason}`), { mado: reason }); }

class SecureSocket extends EventEmitter {
  /** mode: 'session' {pair, key, channel} か 'pair' */
  constructor(ws, { mode, pair, key, channel }) {
    super();
    this.ws = ws; this.ready = false; this.failed = false; this.isAlive = true;
    let hs;
    ws.on('open', () => {
      hs = new Handshake({ initiator: true, psk: mode === 'session' ? key : null, prologue: Buffer.from(mode === 'session' ? sessionPrologue(pair, channel) : PAIR_PROLOGUE) });
      const m = hs.write().toString('base64');
      ws.send(JSON.stringify(mode === 'session' ? { type: 'secure', v: VERSION, mode, pair, channel, m } : { type: 'secure', v: VERSION, mode, m }));
      this.timer = setTimeout(() => this.abort(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })), HANDSHAKE_MS);
    });
    ws.on('message', (data, isBinary) => {
      if (this.failed) return;
      if (this.ready) return this.receive(data, isBinary);
      let r; try { r = isBinary ? null : JSON.parse(data); } catch { r = null; }
      // 前の版の iPhone は secure を知らず、平文の hello を返す。平文では続けない
      if (!r || r.type !== 'secure') return this.abort(fail('old'));
      if (r.error) return this.abort(fail(['pair-required', 'busy', 'wait', 'version'].includes(r.error) ? r.error : 'version'));
      try { hs.read(Buffer.from(String(r.m || ''), 'base64')); Object.assign(this, hs.split()); } catch { return this.abort(fail('pair-required')); }
      clearTimeout(this.timer);
      this.ready = true;
      this.emit('open');
    });
    ws.on('pong', () => this.emit('pong'));
    ws.on('error', e => { if (!this.failed) this.emit('error', e); });
    ws.on('close', (...a) => { clearTimeout(this.timer); this.emit('close', ...a); });
  }
  receive(data, isBinary) {
    let p;
    try {
      if (!isBinary) throw new Error('平文');
      p = this.rx.decrypt(EMPTY, Buffer.isBuffer(data) ? data : Buffer.concat(data));
      if (!p.length || p[0] > 1) throw new Error('種類');
    } catch { return this.abort(fail('broken')); }
    this.emit('message', p.subarray(1), p[0] === 1);
  }
  abort(e) {
    if (this.failed) return;
    this.failed = true;
    this.emit('error', e);
    this.ws.terminate();
  }
  get readyState() { return this.ws.readyState === WebSocket.OPEN && !this.ready ? WebSocket.CONNECTING : this.ws.readyState; }
  send(data) {
    if (!this.ready || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(typeof data === 'string' ? this.tx.encrypt(EMPTY, JSON_KIND, Buffer.from(data)) : this.tx.encrypt(EMPTY, BIN_KIND, data));
  }
  ping() { this.ws.ping(); }
  close() { this.ws.close(); }
  terminate() { this.ws.terminate(); }
}

// ---------------------------------------------------------------- 6 桁の確かめ
const PC = 1, IPHONE = 2, BITS = 20;
/** 使い捨ての乱数を鍵にして、役・何番目・そのビット・handshake hash を隠して約束する値 */
function commit(nonce, role, i, bit, hash) { return hmac(nonce, Buffer.from('mado-pair-v1'), Buffer.from([role, i, bit]), hash); }

class PairCheck {
  constructor(role, code, hash) { this.role = role; this.code = parseInt(code, 10); this.hash = hash; this.i = 0; this.next(); }
  next() { this.nonce = crypto.randomBytes(32); this.theirs = null; }
  get done() { return this.i >= BITS; }
  bit() { return (this.code >> (BITS - 1 - this.i)) & 1; }
  commitMessage() { return { type: 'pair-c', i: this.i, c: commit(this.nonce, this.role, this.i, this.bit(), this.hash).toString('base64') }; }
  nonceMessage() { return { type: 'pair-n', i: this.i, n: this.nonce.toString('base64') }; }
  /** 相手の約束。順番が違う・二度目なら false */
  takeCommit(m) {
    const c = Buffer.from(String(m.c || ''), 'base64');
    if (this.done || m.i !== this.i || this.theirs || c.length !== 32) return false;
    this.theirs = c;
    return true;
  }
  /** 相手の乱数が、約束した値と自分のビットに合うか */
  takeNonce(m) {
    const n = Buffer.from(String(m.n || ''), 'base64');
    if (this.done || m.i !== this.i || !this.theirs || n.length !== 32) return false;
    return crypto.timingSafeEqual(this.theirs, commit(n, this.role === PC ? IPHONE : PC, this.i, this.bit(), this.hash));
  }
  advance() { this.i++; this.next(); }
}

class Pairing extends EventEmitter {
  constructor(ws, pc) {
    super();
    this.stage = 'connecting';
    this.sock = new SecureSocket(ws, { mode: 'pair' });
    this.sock.on('open', () => this.say({ type: 'pair-start', pc }));
    this.sock.on('message', (d, bin) => { let m; try { m = bin ? null : JSON.parse(d); } catch { m = null; } if (!m || !this.handle(m)) this.end(this.stage === 'checking' ? 'wrong' : 'closed'); });
    this.sock.on('error', e => this.end(e.mado || 'error', e));
    this.sock.on('close', () => (this.key ? this.finish() : this.end(this.stage === 'checking' ? 'wrong' : 'closed')));
  }
  say(m) { this.sock.send(JSON.stringify(m)); }
  /** PC で入れた 6 桁 */
  enter(code) {
    if (this.stage !== 'code' || !/^\d{6}$/.test(code)) return;
    this.stage = 'checking';
    this.check = new PairCheck(PC, code, this.sock.hash);
    this.say(this.check.commitMessage());
  }
  handle(m) {
    const k = this.check;
    if (m.type === 'pair-code-shown' && this.stage === 'connecting') {
      this.stage = 'code';
      this.emit('shown', m.iphone && typeof m.iphone === 'object' ? m.iphone : {});
      return true;
    }
    if (this.stage !== 'checking') return false;
    if (m.type === 'pair-c') {
      if (!k.takeCommit(m)) return false;
      this.say(k.nonceMessage());
      return true;
    }
    if (m.type === 'pair-n') {
      if (!k.takeNonce(m)) return false;
      k.advance();
      if (!k.done) this.say(k.commitMessage());
      return true;
    }
    if (m.type === 'pair-key' && k.done && !this.key) {
      const v = readKey(m);
      if (!v) return false;
      this.key = v;
      this.emit('key', v);   // 先に保存してから pair-ok を返す
      this.say({ type: 'pair-ok', pair: v.pair });
      this.timer = setTimeout(() => this.finish(), 2000);   // ふつうは iPhone が保存して閉じる
      return true;
    }
    return false;
  }
  finish() { if (this.over) return; this.over = true; clearTimeout(this.timer); this.sock.terminate(); this.emit('done', this.key); }
  end(reason, e) { if (this.over || this.key) return; this.over = true; this.sock.terminate(); this.emit('fail', reason, e); }
  cancel() { this.over = true; clearTimeout(this.timer); this.sock.terminate(); }
}

/** pair-key {pair, key, iphone:{id, name}} を確かめて {pair, key (Buffer), id, name} に */
function readKey(m) {
  const key = Buffer.from(String(m.key || ''), 'base64');
  const p = m.iphone || {};
  if (typeof m.pair !== 'string' || !/^[0-9A-Fa-f-]{36}$/.test(m.pair) || key.length !== 32 || typeof p.id !== 'string' || !p.id || p.id.length > 80) return null;
  return { pair: m.pair, key, id: p.id, name: typeof p.name === 'string' ? p.name.slice(0, 60) : '' };
}

module.exports = { SecureSocket, Pairing, PairCheck, readKey, sessionPrologue, PAIR_PROLOGUE, PC, IPHONE };
