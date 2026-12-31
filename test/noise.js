#!/usr/bin/env node
// Noise の部品のテスト (npm run test:noise)。SPEC 4.1
//  - noise.js と ios/Mado/Net/Noise.swift が、公開の試験データ (test/noise-vectors.json) に全部一致する
//  - Node と Swift が互いに話せる (どちらが始めても)。違う鍵・変えられた中身・順番違い・使い回しは断る
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawn, spawnSync } = require('child_process');
const { Handshake, EMPTY } = require('../noise');

let failures = 0;
function ok(c, m) { console.log(`  ${c ? '✓' : '✗'} ${m}`); if (!c) failures++; }
const hex = s => Buffer.from(s, 'hex');
const { vectors } = JSON.parse(fs.readFileSync(path.join(__dirname, 'noise-vectors.json'), 'utf8'));

// 両方を同じ形で使う
class Js {
  async init(o) { this.hs = new Handshake({ initiator: o.initiator, prologue: hex(o.prologue), psk: o.psk && hex(o.psk), ephemeral: o.e && hex(o.e) }); }
  async write(d) { return this.hs.write(d); }
  async read(d) { return this.hs.read(d); }
  async split() { this.t = this.hs.split(); return this.t.hash; }
  async enc(d) { return this.t.tx.encrypt(EMPTY, d); }
  async dec(d) { return this.t.rx.decrypt(EMPTY, d); }
  end() {}
}
let bin = '';
class Swift {
  constructor() {
    this.p = spawn(bin, { stdio: ['pipe', 'pipe', 'inherit'] });
    this.wait = [];
    readline.createInterface({ input: this.p.stdout }).on('line', l => this.wait.shift()(JSON.parse(l)));
  }
  call(op, o = {}) {
    return new Promise((res, rej) => {
      this.wait.push(r => (r.error ? rej(new Error(r.error)) : res(hex(r.d || ''))));
      this.p.stdin.write(JSON.stringify({ op, ...o }) + '\n');
    });
  }
  init(o) { return this.call('init', o); }
  end() { this.p.stdin.end(); }
}
for (const op of ['write', 'read', 'enc', 'dec']) Swift.prototype[op] = function (d) { return this.call(op, { d: Buffer.from(d).toString('hex') }); };
Swift.prototype.split = function () { return this.call('split'); };

async function vector(v, A, B, label) {
  const a = new A(), b = new B();
  await a.init({ initiator: true, prologue: v.init_prologue, psk: v.init_psks && v.init_psks[0], e: v.init_ephemeral });
  await b.init({ initiator: false, prologue: v.resp_prologue, psk: v.resp_psks && v.resp_psks[0], e: v.resp_ephemeral });
  let bad = 0;
  for (const [i, m] of v.messages.entries()) {
    const [from, to] = i % 2 ? [b, a] : [a, b];
    const c = i < 2 ? await from.write(hex(m.payload)) : await from.enc(hex(m.payload));
    if (c.toString('hex') !== m.ciphertext) bad++;
    const p = i < 2 ? await to.read(c) : await to.dec(c);
    if (p.toString('hex') !== m.payload) bad++;
    if (i === 1) for (const x of [a, b]) if ((await x.split()).toString('hex') !== v.handshake_hash) bad++;
  }
  a.end(); b.end();
  ok(!bad, `${label}: ${v.protocol_name} の ${v.messages.length} 通と hash が一致`);
}
const refuses = async f => { try { await f(); return false; } catch { return true; } };

(async () => {
  for (const v of vectors) await vector(v, Js, Js, 'Node');
  if (process.platform === 'darwin') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mado-noise-'));
    bin = path.join(dir, 'peer');
    const cc = spawnSync('swiftc', ['-o', bin, path.join(__dirname, 'noise-peer.swift'), path.join(__dirname, '../ios/Mado/Net/Noise.swift')], { encoding: 'utf8' });
    if (cc.status !== 0) { ok(false, 'Noise.swift をコンパイルできない: ' + cc.stderr.slice(0, 500)); process.exit(1); }
    for (const v of vectors) await vector(v, Swift, Swift, 'Swift');
  }
  const kinds = bin ? [[Js, Swift], [Swift, Js]] : [[Js, Js]];
  for (const [A, B] of kinds) {
    const label = `${A.name} → ${B.name}`;
    const psk = '11'.repeat(32), prologue = Buffer.from('mado/1|session|x|main').toString('hex');
    const pairUp = async () => {
      const a = new A(), b = new B();
      await a.init({ initiator: true, prologue, psk }); await b.init({ initiator: false, prologue, psk });
      await b.read(await a.write(EMPTY)); await a.read(await b.write(EMPTY));
      return [a, b, await a.split(), await b.split()];
    };
    const [a, b, ha, hb] = await pairUp();
    const big = Buffer.alloc(300000, 7);
    ok(ha.equals(hb) && (await b.dec(await a.enc(big))).equals(big) && (await a.dec(await b.enc(Buffer.from('ok')))).toString() === 'ok', `${label}: 乱数の鍵でつながり、両方向に送れる`);
    const c1 = await a.enc(Buffer.from('1')), c2 = await a.enc(Buffer.from('2'));
    ok(await refuses(() => b.dec(c2)), `${label}: 順番を変えると断る`);
    a.end(); b.end();
    const [a2, b2] = await pairUp();
    const c = await a2.enc(Buffer.from('1'));
    await b2.dec(c);
    ok(await refuses(() => b2.dec(c)), `${label}: 同じものを 2 回送ると断る`);
    a2.end(); b2.end();
    const [a3, b3] = await pairUp();
    const x = Buffer.from(await a3.enc(Buffer.from('abc'))); x[1] ^= 1;
    ok(await refuses(() => b3.dec(x)) && c1.length === 17, `${label}: 1 バイト変えると断る`);
    a3.end(); b3.end();
    for (const [what, o] of [['違う鍵', { prologue, psk: '22'.repeat(32) }], ['違う prologue', { prologue: '00', psk }]]) {
      const p = new A(), q = new B();
      await p.init({ initiator: true, prologue, psk }); await q.init({ initiator: false, ...o });
      ok(await refuses(async () => q.read(await p.write(EMPTY))), `${label}: ${what}は 1 通目で断る`);
      p.end(); q.end();
    }
    const z = new B();
    await z.init({ initiator: false, prologue });
    ok(await refuses(async () => { await z.read(Buffer.alloc(32)); await z.write(EMPTY); }), `${label}: 共有の値が 0 になる公開鍵は断る`);
    z.end();
  }
  console.log(failures ? `\n失敗 ${failures} 件` : '\nすべて成功');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
