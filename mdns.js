'use strict';
/*
 * 同じネットワークの iPhone の Mado を mDNS (Bonjour) で見つける (SPEC 5)。Node 標準の dgram だけで書く (依存なし)。
 *
 *  - 数秒ごとに 224.0.0.251:5353 へ PTR _mado._tcp.local を問い合わせる (SRV / TXT / A も一緒に聞く)
 *  - 問い合わせは使い捨てのポートから送る。mDNS の決まりで、5353 以外から来た問い合わせには
 *    相手が直接 (ユニキャストで) 答えるので、5353 を他のアプリ (macOS の mDNSResponder など) と取り合わずに済む
 *  - 5353 にも (共有で) 入って、iPhone が自分から流す告知・さよなら (TTL 0) も聞く。入れなくても問い合わせだけで動く
 *  - TXT の id (インストールごとの ID) と name (表示名) を読む。応答が来なくなったら一覧から消す
 *
 * テスト用: address / port を変えると、マルチキャストの代わりにその宛先 (例 127.0.0.1:15353) へ問い合わせる
 */
const dgram = require('dgram');
const os = require('os');
const { EventEmitter } = require('events');

const T = { A: 1, PTR: 12, TXT: 16, SRV: 33, ANY: 255 };

// ---------------------------------------------------------------- DNS の形
function encodeName(name) {
  const parts = String(name).replace(/\.$/, '').split('.');
  const bufs = [];
  for (const p of parts) {
    const b = Buffer.from(p, 'utf8');
    bufs.push(Buffer.from([b.length]), b);
  }
  bufs.push(Buffer.from([0]));
  return Buffer.concat(bufs);
}

function encodeQuery(questions, id = 0) {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(id, 0);
  head.writeUInt16BE(questions.length, 4);
  const qs = questions.map(([name, type]) => {
    const t = Buffer.alloc(4);
    t.writeUInt16BE(type, 0);
    t.writeUInt16BE(1, 2);   // IN
    return Buffer.concat([encodeName(name), t]);
  });
  return Buffer.concat([head, ...qs]);
}

// 名前 (圧縮あり) を読む。[name, 次の位置]
function readName(buf, off) {
  const labels = [];
  let jumped = false, next = off, guard = 0;
  while (guard++ < 128) {
    if (off >= buf.length) throw new Error('名前が途中で切れています');
    const len = buf[off];
    if (len === 0) { if (!jumped) next = off + 1; break; }
    if ((len & 0xc0) === 0xc0) {
      if (off + 1 >= buf.length) throw new Error('圧縮の位置が切れています');
      const ptr = ((len & 0x3f) << 8) | buf[off + 1];
      if (!jumped) next = off + 2;
      jumped = true; off = ptr;
      continue;
    }
    labels.push(buf.toString('utf8', off + 1, off + 1 + len));
    off += 1 + len;
  }
  return [labels.join('.'), next];
}

// 応答をレコードの配列にする: {name, type, ttl, data}
function decodePacket(buf) {
  if (buf.length < 12) throw new Error('短すぎます');
  const flags = buf.readUInt16BE(2);
  const qd = buf.readUInt16BE(4), an = buf.readUInt16BE(6), ns = buf.readUInt16BE(8), ar = buf.readUInt16BE(10);
  let off = 12;
  const questions = [];
  for (let i = 0; i < qd; i++) {
    const [name, o] = readName(buf, off);
    questions.push({ name, type: buf.readUInt16BE(o) });
    off = o + 4;
  }
  const records = [];
  for (let i = 0; i < an + ns + ar; i++) {
    const [name, o] = readName(buf, off);
    const type = buf.readUInt16BE(o);
    const ttl = buf.readUInt32BE(o + 4);
    const len = buf.readUInt16BE(o + 8);
    const start = o + 10, end = start + len;
    if (end > buf.length) throw new Error('レコードが途中で切れています');
    let data = null;
    if (type === T.PTR) data = readName(buf, start)[0];
    else if (type === T.SRV) data = { port: buf.readUInt16BE(start + 4), target: readName(buf, start + 6)[0] };
    else if (type === T.A && len === 4) data = [...buf.subarray(start, end)].join('.');
    else if (type === T.TXT) {
      data = {};
      let p = start;
      while (p < end) {
        const l = buf[p];
        const s = buf.toString('utf8', p + 1, Math.min(end, p + 1 + l));
        const eq = s.indexOf('=');
        if (s) data[(eq < 0 ? s : s.slice(0, eq)).toLowerCase()] = eq < 0 ? true : s.slice(eq + 1);
        p += 1 + l;
      }
    }
    records.push({ name, type, ttl, data });
    off = end;
  }
  return { response: !!(flags & 0x8000), questions, records };
}

// 応答を作る (テストの偽 iPhone 用)。records: [{name, type, ttl, data}]
function encodeResponse(records, id = 0) {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(id, 0);
  head.writeUInt16BE(0x8400, 2);
  head.writeUInt16BE(records.length, 6);
  const out = [head];
  for (const r of records) {
    let rdata;
    if (r.type === T.PTR) rdata = encodeName(r.data);
    else if (r.type === T.SRV) { const h = Buffer.alloc(6); h.writeUInt16BE(r.data.port, 4); rdata = Buffer.concat([h, encodeName(r.data.target)]); }
    else if (r.type === T.A) rdata = Buffer.from(r.data.split('.').map(Number));
    else if (r.type === T.TXT) {
      rdata = Buffer.concat(Object.entries(r.data).map(([k, v]) => { const b = Buffer.from(`${k}=${v}`, 'utf8'); return Buffer.concat([Buffer.from([b.length]), b]); }));
    } else continue;
    const meta = Buffer.alloc(10);
    meta.writeUInt16BE(r.type, 0);
    meta.writeUInt16BE(1, 2);
    meta.writeUInt32BE(r.ttl === undefined ? 120 : r.ttl, 4);
    meta.writeUInt16BE(rdata.length, 8);
    out.push(encodeName(r.name), meta, rdata);
  }
  return Buffer.concat(out);
}

// ---------------------------------------------------------------- 探す側
const lower = s => String(s || '').toLowerCase();

class Browser extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.type = lower(opts.type || '_mado._tcp.local');
    this.address = opts.address || '224.0.0.251';
    this.port = opts.port || 5353;
    this.multicast = this.address === '224.0.0.251';
    this.interval = opts.interval || 3000;
    this.expire = opts.expire || 10000;
    // iOS シミュレーターの Mado クライアント (TXT に sim=1) を一覧に出すか。開発・スクリーンショット用 (MADO_SHOW_SIMULATOR=1)
    this.showSimulator = !!opts.showSimulator;
    this.instances = new Map();   // インスタンス名 (小文字) -> {name, srv, txt, seen, from}
    this.hosts = new Map();       // ホスト名 (小文字) -> Map(ip -> {first, seen})
    this.sock = null;
    this.listener = null;
    this.timer = null;
    this.lastKey = '';
    this.lastError = null;
  }

  start() {
    if (this.sock) return;
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.sock = s;
    s.on('message', (m, r) => this.onMessage(m, r));
    s.on('error', e => { this.lastError = e; this.emit('error', e); });
    s.bind(0, () => {
      if (this.multicast) { try { s.setMulticastTTL(255); s.setMulticastLoopback(true); } catch { /* noop */ } }
      this.query();
    });
    // 告知・さよならを聞く (共有で 5353 に入る。入れなくても問い合わせへの返事だけで動く)
    if (this.multicast) {
      const l = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.listener = l;
      l.on('message', (m, r) => this.onMessage(m, r));
      l.on('error', () => { try { l.close(); } catch { /* noop */ } if (this.listener === l) this.listener = null; });
      l.bind(5353, () => {
        for (const ip of ifaceAddrs()) { try { l.addMembership('224.0.0.251', ip); } catch { /* noop */ } }
      });
    }
    this.timer = setInterval(() => { this.query(); this.sweep(); }, this.interval);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer); this.timer = null;
    for (const s of [this.sock, this.listener]) { if (s) { s.removeAllListeners(); s.on('error', () => {}); try { s.close(); } catch { /* noop */ } } }
    this.sock = null; this.listener = null;
  }

  // PTR と、知っているインスタンスの SRV / TXT、ホストの A を聞く
  query() {
    if (!this.sock) return;
    const qs = [[this.type, T.PTR]];
    for (const inst of this.instances.values()) {
      qs.push([inst.name, T.SRV], [inst.name, T.TXT]);
      if (inst.srv) qs.push([inst.srv.target, T.A]);
    }
    const pkt = encodeQuery(qs.slice(0, 30));
    if (!this.multicast) return this.sock.send(pkt, this.port, this.address, () => {});
    // マルチキャストは出口ごとに送る (Wi-Fi と有線の両方があるときなど)
    const addrs = ifaceAddrs();
    if (!addrs.length) return this.sock.send(pkt, this.port, this.address, () => {});
    for (const ip of addrs) {
      try { this.sock.setMulticastInterface(ip); } catch { continue; }
      this.sock.send(pkt, this.port, this.address, e => { if (e) this.lastError = e; });
    }
  }

  onMessage(msg, rinfo) {
    let p;
    try { p = decodePacket(msg); } catch { return; }
    if (!p.response) return;
    const now = Date.now();
    let touched = false;
    const instOf = n => {
      const k = lower(n);
      let i = this.instances.get(k);
      if (!i) { i = { name: n, srv: null, txt: null, seen: now, from: null }; this.instances.set(k, i); }
      return i;
    };
    // さよなら (TTL 0) は消す。それ以外は見えた時刻を更新
    for (const r of p.records) {
      if (r.type === T.PTR && lower(r.name) === this.type && r.data) {
        if (r.ttl === 0) { this.instances.delete(lower(r.data)); touched = true; continue; }
        const i = instOf(r.data); i.seen = now; i.from = rinfo.address; touched = true;
      }
    }
    for (const r of p.records) {
      const k = lower(r.name);
      if ((r.type === T.SRV || r.type === T.TXT) && k.endsWith('.' + this.type)) {
        if (r.ttl === 0) { this.instances.delete(k); touched = true; continue; }
        const i = instOf(r.name);
        if (r.type === T.SRV) i.srv = r.data; else i.txt = r.data;
        i.seen = now; i.from = rinfo.address; touched = true;
      } else if (r.type === T.A && r.data) {
        let h = this.hosts.get(k);
        if (!h) { h = new Map(); this.hosts.set(k, h); }
        if (r.ttl === 0) h.delete(r.data);
        else { const a = h.get(r.data); if (a) a.seen = now; else h.set(r.data, { first: now, seen: now }); }
        touched = true;
      }
    }
    if (touched) this.changed();
  }

  // 応答が来なくなったものを消す
  sweep() {
    const now = Date.now();
    for (const [k, i] of this.instances) if (now - i.seen > this.expire) this.instances.delete(k);
    for (const [k, h] of this.hosts) {
      for (const [ip, a] of h) if (now - a.seen > this.expire) h.delete(ip);
      if (!h.size) this.hosts.delete(k);
    }
    this.changed();
  }

  // 見つかっている iPhone: [{id, name, ip, port}] (id と IP が分かったものだけ。シミュレーター (sim=1) は showSimulator のときだけ)
  devices() {
    const out = [];
    for (const i of this.instances.values()) {
      if (!i.srv || !i.txt || typeof i.txt.id !== 'string' || !i.txt.id) continue;
      if (i.txt.sim === '1' && !this.showSimulator) continue; // シミュレーターは出さない (IP を手で入れればつなげる)
      const ip = this.pickIp(this.hosts.get(lower(i.srv.target)), i.from);
      if (!ip) continue;
      const fallback = i.name.slice(0, -(this.type.length + 1)) || 'iPhone';
      out.push({ id: i.txt.id.slice(0, 80), name: String(i.txt.name || fallback).slice(0, 60), ip, port: i.srv.port || 8765 });
    }
    out.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    return out;
  }

  // 普通のアドレスを使う。リンクローカル (169.254) は、ほかのアドレスが来ないまましばらくたったときだけ
  pickIp(h, from) {
    const now = Date.now();
    const list = h ? [...h.entries()] : [];
    const normal = list.find(([ip]) => !/^169\.254\./.test(ip));
    if (normal) return normal[0];
    const ll = list.find(([, a]) => now - a.first > this.interval * 1.5);
    if (ll) return ll[0];
    return list.length ? null : (from && !/^169\.254\./.test(from) ? from : null);
  }

  changed() {
    const list = this.devices();
    const key = JSON.stringify(list);
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.emit('change', list);
  }
}

function ifaceAddrs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (!a.internal && (a.family === 'IPv4' || a.family === 4)) out.push(a.address);
  }
  return out;
}

module.exports = { Browser, encodeQuery, encodeResponse, decodePacket, T };
