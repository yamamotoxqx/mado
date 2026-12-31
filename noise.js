'use strict';
/*
 * Noise Protocol Framework (noiseprotocol.org) のうち、Mado で使う 2 つの型だけ (SPEC 4.1)。依存なし (node:crypto)。
 *   Noise_NN_25519_AESGCM_SHA256       ペアリング (初回)
 *   Noise_NNpsk0_25519_AESGCM_SHA256   通常の接続 (psk = 保存した 32 バイトの鍵)
 * iPhone 側は ios/Mado/Net/Noise.swift。公開の試験データ (test/noise-vectors.json) と、互いの通信を npm run test:noise で確かめる。
 */
const crypto = require('crypto');

const EMPTY = Buffer.alloc(0);
const TAG = 16;
const sha256 = (...b) => { const h = crypto.createHash('sha256'); for (const x of b) h.update(x); return h.digest(); };
const hmac = (key, ...b) => { const h = crypto.createHmac('sha256', key); for (const x of b) h.update(x); return h.digest(); };
// Noise の定義の HKDF (RFC 5869 と同じ形で、info は空)
function hkdf(ck, ikm, n) {
  const temp = hmac(ck, ikm);
  const out = [hmac(temp, Buffer.from([1]))];
  for (let i = 2; i <= n; i++) out.push(hmac(temp, out[i - 2], Buffer.from([i])));
  return out;
}

// X25519。生の 32 バイトと KeyObject の行き来は DER の決まった頭を付け外しする
const PRIV = Buffer.from('302e020100300506032b656e04220420', 'hex');
const PUB = Buffer.from('302a300506032b656e032100', 'hex');
function keyPair(raw = crypto.randomBytes(32)) {
  const priv = crypto.createPrivateKey({ key: Buffer.concat([PRIV, raw]), format: 'der', type: 'pkcs8' });
  return { priv, pub: crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(PUB.length) };
}
function dh(priv, pub) {
  const publicKey = crypto.createPublicKey({ key: Buffer.concat([PUB, pub]), format: 'der', type: 'spki' });
  const s = crypto.diffieHellman({ privateKey: priv, publicKey });
  if (s.every(b => b === 0)) throw new Error('noise: 共有の値が 0');
  return s;
}

/** 向きごとの暗号。番号は 0 から 1 ずつ (nonce は 4 バイトの 0 + 8 バイトの大きい桁から) */
class Cipher {
  constructor(key) { this.key = key; this.n = 0; }
  nonce() {
    if (this.n >= Number.MAX_SAFE_INTEGER) throw new Error('noise: 番号を使い切った');
    const iv = Buffer.alloc(12);
    iv.writeBigUInt64BE(BigInt(this.n++), 4);
    return iv;
  }
  /** parts は続けて 1 つの本文として暗号化する (大きな断片を写さないため) */
  encrypt(ad, ...parts) {
    const c = crypto.createCipheriv('aes-256-gcm', this.key, this.nonce());
    if (ad.length) c.setAAD(ad);
    const out = parts.map(p => c.update(p));
    c.final();
    return Buffer.concat([...out, c.getAuthTag()]);
  }
  decrypt(ad, data) {
    if (data.length < TAG) throw new Error('noise: 短すぎる');
    const d = crypto.createDecipheriv('aes-256-gcm', this.key, this.nonce(), { authTagLength: TAG });
    if (ad.length) d.setAAD(ad);
    d.setAuthTag(data.subarray(data.length - TAG));
    const out = d.update(data.subarray(0, data.length - TAG));
    d.final();   // 合わなければ例外
    return out;
  }
}

/** ハンドシェイク (2 通)。initiator: write → read、responder: read → write。終わったら split() */
class Handshake {
  constructor({ initiator, prologue = EMPTY, psk = null, ephemeral }) {
    this.initiator = initiator;
    this.psk = psk;
    if (psk && psk.length !== 32) throw new Error('noise: 鍵の長さ');
    const name = Buffer.from(psk ? 'Noise_NNpsk0_25519_AESGCM_SHA256' : 'Noise_NN_25519_AESGCM_SHA256');
    this.h = Buffer.alloc(32); name.copy(this.h);   // 32 バイト以下なので 0 で埋める
    this.ck = this.h;
    this.cipher = null;
    this.step = 0;
    this.e = keyPair(ephemeral);
    this.mixHash(Buffer.from(prologue));
  }
  mixHash(d) { this.h = sha256(this.h, d); }
  mixKey(ikm) { const [ck, k] = hkdf(this.ck, ikm, 2); this.ck = ck; this.cipher = new Cipher(k); }
  mixPsk() { const [ck, th, k] = hkdf(this.ck, this.psk, 3); this.ck = ck; this.mixHash(th); this.cipher = new Cipher(k); }
  seal(pt) { const c = this.cipher ? this.cipher.encrypt(this.h, pt) : pt; this.mixHash(c); return c; }
  open(c) { const pt = this.cipher ? this.cipher.decrypt(this.h, c) : c; this.mixHash(c); return pt; }
  begin(writing) {
    if (this.step > 1 || writing !== (this.initiator === (this.step === 0))) throw new Error('noise: 順番が違う');
    if (this.step === 0 && this.psk) this.mixPsk();
  }
  publicKey(pub) { this.mixHash(pub); if (this.psk) this.mixKey(pub); }   // psk のある型では公開鍵も鍵に混ぜる
  write(payload = EMPTY) {
    this.begin(true);
    this.publicKey(this.e.pub);
    if (this.step === 1) this.mixKey(dh(this.e.priv, this.re));
    const out = Buffer.concat([this.e.pub, this.seal(payload)]);
    this.step++;
    return out;
  }
  read(msg) {
    this.begin(false);
    if (msg.length < 32 || msg.length > 65535) throw new Error('noise: 長さが違う');
    this.re = Buffer.from(msg.subarray(0, 32));
    this.publicKey(this.re);
    if (this.step === 1) this.mixKey(dh(this.e.priv, this.re));
    const pt = this.open(msg.subarray(32));
    this.step++;
    return pt;
  }
  /** {tx, rx, hash}: 送り用・受け取り用の暗号と、handshake hash */
  split() {
    if (this.step !== 2) throw new Error('noise: まだ終わっていない');
    const [a, b] = hkdf(this.ck, EMPTY, 2).map(k => new Cipher(k));
    return { tx: this.initiator ? a : b, rx: this.initiator ? b : a, hash: this.h };
  }
}

module.exports = { Handshake, Cipher, hmac, EMPTY };
