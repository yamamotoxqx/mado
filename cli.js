#!/usr/bin/env node
// コマンド mado (SPEC 6.4)。動いている Mado (サーバー) への指示役で、Mado 本体は起動しない。
//   開発中は node cli.js …、アプリでは同梱の mado-server を兼用する (sea-main.js)
// /ws に role:"cli" で入り、画面と同じ record・zoom・setConfig を送る。
//   結果は標準出力、経過とエラーは標準エラー。--json なら標準出力に JSON を 1 つだけ
// 終了コード: 0 成功 / 1 失敗 / 2 打ち間違い / 3 Mado が開いていない / 4 iPhone がつながっていない
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { WebSocket } = require('ws');

const PORT = parseInt(process.env.HTTP_PORT || '8080', 10);
const START_WAIT_MS = 10000;      // 録画が始まるのを待つ
const APPLY_WAIT_MS = 5000;       // ズーム・カメラ・ライトが変わるのを待つ
const STALL_MS = 10 * 60e3;       // 止めたあと、これだけ何も進まなければあきらめる
const GRACE_MS = 1500;            // Ctrl+C のあと、もう一度押すのを待つ
const COMMANDS = ['open', 'status', 'record', 'stop', 'zoom', 'camera', 'light', 'list', 'help'];

const TEXT = {
  ja: {
    help: `使い方: mado <コマンド>

  open               Mado を開く
  status             つながりと録画の状態
  record             録画を始める
  record 30m         30 分録画して止める (90s・10m・1h)
  stop               録画を止めて、ファイルの場所を出す
  zoom 2             2× にする
  camera front|back  前面・背面
  light on|off       ライト
  list               新しい録画 10 本
  help / --version   使い方・バージョン

  --iphone 名前      status・zoom・camera・light の相手
  --json             結果を JSON で出す

例:
  mado record 30m
  mado stop`,
    unknown: '「{c}」というコマンドはありません', suggest: 'mado {c} ですか？', seeHelp: 'mado help で使い方を出します',
    badDuration: '時間は 90s・10m・1h のように書きます', badZoom: '倍率は 0.1〜20 の数字で書きます', badChoice: '{list} のどれかを書きます', extra: '「{c}」は要りません',
    notRunning: 'Mado が開いていません。mado open で開けます', closed: 'Mado が閉じられました', noPhone: 'iPhone がつながっていません',
    noApp: 'Mado アプリが見つかりません', opened: 'Mado を開きました',
    recording: '録画中 {t}', idle: '録画していません', zoomLine: 'ズーム {z}', pending: '未送信 {n}',
    started: '録画を始めました', already: 'もう録画中です {t}', notRecording: '録画していません', startFail: '録画が始まりませんでした', startFailWhy: '録画が始まりませんでした: {why}',
    hot: 'iPhone が高温です', full: 'iPhone の空き容量が足りません',
    stopping: '録画を止めています', finishing: 'ファイルを仕上げています', waitPhone: 'iPhone と切れています。つながるのを待っています', stalled: '残りが届きません。iPhone で Mado を開いてください',
    again: '録画を止めます。もう一度 Ctrl+C で、止めずに終わります', left: '録画は続いています', otherStopped: '録画が止められました', saved: '保存しました ({t})',
    zoomOld: 'この iPhone の Mado はズームに対応していません。更新してください', range: '使えるのは {a}〜{b} です', notApplied: 'iPhone に反映されませんでした',
    camera: { front: '前面', back: '背面' }, noCamera: 'このカメラは使えません', light: { true: 'ライト オン', false: 'ライト オフ' }, noLight: 'このカメラにライトはありません',
    noPhoneNamed: '「{n}」という iPhone はつながっていません', sameName: '「{n}」という iPhone が 2 台以上あります', needName: '--iphone のあとに名前を書きます', noIphoneOpt: '{c} に --iphone は付けられません', offline: 'つながっていません', notAll: '録画が始まらなかった iPhone: {n}',
    none: '録画はまだありません', active: '録画中', error: '失敗しました: {e}',
    err: { 'err.recLocked': '録画中は変更できません' },
  },
  en: {
    help: `Usage: mado <command>

  open               Open Mado
  status             Connection and recording status
  record             Start recording
  record 30m         Record for 30 minutes, then stop (90s, 10m, 1h)
  stop               Stop recording and print the file path
  zoom 2             Zoom to 2×
  camera front|back  Switch camera
  light on|off       Turn the light on or off
  list               10 most recent recordings
  help / --version   Show this help or the version

  --iphone NAME      Pick an iPhone for status, zoom, camera or light
  --json             Print the result as JSON

Examples:
  mado record 30m
  mado stop`,
    unknown: 'Unknown command: {c}', suggest: 'Did you mean mado {c}?', seeHelp: 'Run mado help for usage',
    badDuration: 'Use a time like 90s, 10m or 1h', badZoom: 'Use a number from 0.1 to 20', badChoice: 'Use one of: {list}', extra: 'Unexpected: {c}',
    notRunning: "Mado isn't open. Run mado open", closed: 'Mado was closed', noPhone: 'iPhone is not connected',
    noApp: "Can't find the Mado app", opened: 'Opened Mado',
    recording: 'Recording {t}', idle: 'Not recording', zoomLine: 'Zoom {z}', pending: 'Pending {n}',
    started: 'Recording started', already: 'Already recording {t}', notRecording: 'Not recording', startFail: "Recording didn't start", startFailWhy: "Recording didn't start: {why}",
    hot: 'iPhone is too hot', full: 'iPhone is low on storage',
    stopping: 'Stopping', finishing: 'Finishing the file', waitPhone: 'iPhone is disconnected. Waiting for it to reconnect', stalled: 'The rest is not arriving. Open Mado on your iPhone',
    again: 'Stopping. Press Ctrl+C again to quit without stopping', left: 'Still recording', otherStopped: 'Recording was stopped', saved: 'Saved ({t})',
    zoomOld: "Mado on this iPhone doesn't support zoom. Please update it", range: 'Available range: {a} to {b}', notApplied: "The iPhone didn't apply the change",
    camera: { front: 'Front', back: 'Back' }, noCamera: "This camera isn't available", light: { true: 'Light on', false: 'Light off' }, noLight: 'This camera has no light',
    noPhoneNamed: 'No connected iPhone is named "{n}"', sameName: 'More than one iPhone is named "{n}"', needName: 'Add a name after --iphone', noIphoneOpt: "{c} doesn't take --iphone", offline: 'Not connected', notAll: "iPhones that didn't start: {n}",
    none: 'No recordings yet', active: 'Recording', error: 'Failed: {e}',
    err: { 'err.recLocked': "Can't change while recording" },
  },
};

// ---------------------------------------------------------------- 言語とバージョン
function dataDir() {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  const h = os.homedir();
  if (process.platform === 'darwin') return path.join(h, 'Library', 'Application Support', 'Mado');
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(h, 'AppData', 'Roaming'), 'Mado');
  return path.join(process.env.XDG_DATA_HOME || path.join(h, '.local', 'share'), 'Mado');
}
function osLang() {
  if (process.platform === 'darwin') {
    const r = spawnSync('/usr/bin/defaults', ['read', '-g', 'AppleLanguages'], { encoding: 'utf8' });
    const m = /"?([A-Za-z]{2,3})[-_"\s,]/.exec((r.stdout || '').replace(/^\s*\(/, ''));
    if (m) return m[1];
  }
  if (process.platform === 'win32') return Intl.DateTimeFormat().resolvedOptions().locale;
  return process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || 'en';
}
/** Mado の設定 (app.json の lang)、自動なら OS */
function pickLang() {
  let set = 'auto';
  try { set = JSON.parse(fs.readFileSync(path.join(dataDir(), 'app.json'), 'utf8')).lang || 'auto'; } catch { /* 未設定 */ }
  return (set === 'auto' ? osLang() : set).toLowerCase().startsWith('ja') ? 'ja' : 'en';
}
function version() {
  if (process.env.MADO_CLI_VERSION) return process.env.MADO_CLI_VERSION;   // アプリに入れるときに埋め込む (build-server.mjs)
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'desktop', 'src-tauri', 'tauri.conf.json'), 'utf8')).version; } catch { return ''; }
}

// ---------------------------------------------------------------- 引数
class Fail extends Error { constructor(exit, code, message, extra) { super(message); this.exit = exit; this.code = code; this.extra = extra; } }

/** "1h30m"・"90s" → 秒。読めなければ null */
function parseDuration(s) {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(s);
  const n = m && s ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
  return n > 0 ? n : null;
}
/** 打ち間違いに近いコマンド (1 文字の抜け・違い・入れ替わりが 2 つまで) */
function nearest(word, list = COMMANDS) {
  const dist = (a, b) => {
    let p = [...Array(b.length + 1).keys()];
    for (let i = 1; i <= a.length; i++) {
      const c = [i];
      for (let j = 1; j <= b.length; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      p = c;
    }
    return p[b.length];
  };
  const best = list.map(c => [dist(word.toLowerCase(), c), c]).sort((x, y) => x[0] - y[0])[0];
  return best[0] <= 2 && best[0] < best[1].length ? best[1] : null;
}
const fill = (s, v = {}) => s.replace(/\{(\w+)\}/g, (_, k) => v[k]);

function parse(argv, t) {
  const args = argv.filter(a => a !== '--json');
  const bad = (msg, code = 'usage', extra) => { throw new Fail(2, code, msg, extra); };
  if (args[0] === '--version' || args[0] === '-v') return { cmd: 'version' };
  if (args[0] === '--help' || args[0] === '-h') return { cmd: 'help' };
  let iphone = null;
  const at = args.indexOf('--iphone');
  if (at >= 0) { iphone = args[at + 1]; if (!iphone || iphone.startsWith('--')) bad(t.needName); args.splice(at, 2); }
  const cmd = args[0] || 'open';
  if (!COMMANDS.includes(cmd)) {
    const s = nearest(cmd);
    bad(`${fill(t.unknown, { c: cmd })}\n${s ? fill(t.suggest, { c: s }) : t.seeHelp}`, 'unknown_command', { suggestion: s });
  }
  if (iphone && !['status', 'zoom', 'camera', 'light'].includes(cmd)) bad(fill(t.noIphoneOpt, { c: cmd }));
  const rest = args.slice(1);
  const max = ['record', 'zoom', 'camera', 'light'].includes(cmd) ? 1 : 0;
  if (rest.length > max) bad(fill(t.extra, { c: rest[max] }));
  const v = rest[0];
  if (cmd === 'record' && v !== undefined) { const seconds = parseDuration(v); if (!seconds) bad(t.badDuration); return { cmd, seconds }; }
  if (cmd === 'zoom') { const f = /^\d*\.?\d+[x×]?$/i.test(v || '') ? parseFloat(v) : NaN; if (!(f >= 0.1 && f <= 20)) bad(t.badZoom); return { cmd, factor: f, iphone }; }
  const choices = { camera: ['front', 'back'], light: ['on', 'off'] }[cmd];
  if (choices && !choices.includes(v)) bad(fill(t.badChoice, { list: choices.join(' / ') }));
  return { cmd, value: v, iphone };
}

// ---------------------------------------------------------------- 表示
const zoomLabel = f => `${Math.round(f * 10) / 10}×`;
function clock(sec) {
  const s = Math.max(0, Math.round(sec)), z = n => String(n).padStart(2, '0');
  return `${z(Math.floor(s / 3600))}:${z(Math.floor(s / 60) % 60)}:${z(s % 60)}`;
}
const size = n => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
/** 経過を標準エラーの 1 行に出す。端末でなければ、文が変わったときだけ 1 行ずつ */
const progress = {
  last: '', open: false,
  show(text, key = text) {
    if (process.stderr.isTTY) { process.stderr.write(`\r\x1b[K${text}`); this.open = true; } else if (key !== this.last) process.stderr.write(text + '\n');
    this.last = key;
  },
  end() { if (this.open) process.stderr.write('\r\x1b[K'); this.open = false; },
};

// ---------------------------------------------------------------- Mado とのやりとり
class Mado {
  static async connect(t) {
    const m = new Mado(); m.t = t; m.waiters = new Set(); m.server = null; m.stats = new Map(); m.recFiles = new Map(); m.chosen = null; m.error = null; m.closed = false; m.movedAt = Date.now();
    const ws = m.ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { handshakeTimeout: 3000 });
    await new Promise((res, rej) => { ws.on('open', res); ws.on('error', () => rej(new Fail(3, 'not_running', t.notRunning))); });
    ws.on('error', () => {});
    ws.on('close', () => { m.closed = true; m.wake(); });
    ws.on('message', (d, bin) => { if (!bin) { try { m.take(JSON.parse(d)); } catch { return; } m.wake(); } });
    ws.send(JSON.stringify({ type: 'hello', role: 'cli', multi: true }));
    if (!await m.until(() => m.role && m.server, 3000).catch(() => false) || m.role !== 'cli') { ws.terminate(); throw new Fail(3, 'not_running', t.notRunning); }
    return m;
  }
  take(msg) {
    if (msg.type === 'welcome') { this.role = msg.role; this.config = msg.config; }
    else if (msg.type === 'config') this.config = msg.config;
    else if (msg.type === 'server') this.server = msg;
    else if (msg.type === 'native-status') this.stats.set(msg.phone, msg.status);
    else if (msg.type === 'zoom-state') { const s = this.stats.get(msg.phone); if (s && s.zoom) { s.zoom.factor = msg.factor; s.zoom.moving = true; } }
    else if (msg.type === 'rec-files') { if (JSON.stringify(msg) !== JSON.stringify(this.recFiles.get(msg.phone))) this.movedAt = Date.now(); this.recFiles.set(msg.phone, msg); }
    else if (msg.type === 'error') this.error = msg;
  }
  wake() { for (const w of [...this.waiters]) w(); }
  send(o) { this.ws.send(JSON.stringify(o)); }
  /** cond が真になるまで待つ。時間切れなら false。Mado が閉じたら Fail */
  until(cond, ms = Infinity) {
    return new Promise((res, rej) => {
      let timer = null;
      const done = (f, v) => { this.waiters.delete(check); clearTimeout(timer); f(v); };
      const check = () => { if (cond()) done(res, true); else if (this.closed) done(rej, new Fail(3, 'closed', this.t.closed)); };
      this.waiters.add(check);
      if (ms < Infinity) timer = setTimeout(() => done(res, false), Math.max(0, ms));
      check();
    });
  }
  /** つながっている (または録画が残っている) iPhone の一覧 */
  get all() { return (this.server && this.server.phones) || []; }
  get on() { return this.all.filter(p => p.connected); }
  entry(id) { return this.all.find(p => p.id === id); }
  statusOf(id) { const p = this.entry(id); return (p && p.connected && this.stats.get(id)) || null; }
  recOf(id) { const s = this.statusOf(id); return s && s.recording; }
  /** 相手の 1 台: --iphone で選んだもの、なければ画面で操作している iPhone */
  get native() { return this.entry(this.chosen) || this.on.find(p => p.id === this.server.selected) || this.on[0] || this.all[0] || {}; }
  get phone() { return !!this.native.connected; }
  get status() { return this.statusOf(this.native.id); }
  /** 録画中の iPhone と、その録画 */
  get recs() { return new Map(this.on.filter(p => this.recOf(p.id)).map(p => [p.id, this.recOf(p.id).recId])); }
  startedAt() { return Math.min(...this.on.map(p => this.recOf(p.id)).filter(Boolean).map(r => r.startedAt)); }
  elapsed() { return this.recs.size ? (Date.now() - this.startedAt()) / 1000 : 0; }
  ready() { return this.until(() => this.on.every(p => this.statusOf(p.id)), 3000); }
  choose(name) {
    const hit = this.on.filter(p => p.device === name);
    if (hit.length !== 1) throw new Fail(hit.length ? 1 : 4, hit.length ? 'same_name' : 'no_iphone', fill(hit.length ? this.t.sameName : this.t.noPhoneNamed, { n: name }));
    this.chosen = hit[0].id;
  }
  /** その録画が止まったか (切れているなら、書きかけのファイルが閉じたか) */
  ended(id, recId) {
    const p = this.entry(id);
    if (!p) return true;
    if (!p.connected) return !p.recording && !p.writing;
    const s = this.statusOf(id);
    return !!s && !(s.recording && s.recording.recId === recId);
  }
  async needPhone() {
    if (!this.phone || !await this.until(() => this.status, 3000)) throw new Fail(4, 'no_iphone', this.t.noPhone);
  }
  /** 命令を送り、iPhone の状態に出るまで待つ。サーバーが断ったらその理由 */
  async apply(msg, cond) {
    this.error = null;
    this.chosen = this.native.id;   // 待っているあいだに相手が替わらないように
    this.send({ ...msg, phone: this.chosen });
    const ok = await this.until(() => this.error || !this.phone || (this.status && cond()), APPLY_WAIT_MS);
    if (this.error) throw new Fail(1, 'refused', this.t.err[this.error.key] || this.error.message);
    if (!this.phone) throw new Fail(4, 'no_iphone', this.t.noPhone);
    if (!ok) throw new Fail(1, 'not_applied', this.t.notApplied);
  }
}

// ---------------------------------------------------------------- コマンド
/** 録画 (iPhone の ID → recId) のファイルが全部仕上がるまで待つ。戻り値は [{path, duration, phone}] */
async function waitFiles(m, recs) {
  const t = m.t;
  const mine = id => { const f = m.recFiles.get(id); return f && f.recId === recs.get(id) ? f.files : []; };
  const all = () => [...recs.keys()].flatMap(id => mine(id).map(f => ({ path: f.path, duration: f.duration, phone: id })));
  const one = id => {
    const f = mine(id), s = m.statusOf(id);
    return f.length > 0 && f.every(x => x.done) && m.ended(id, recs.get(id)) && !(s && s.pendingBytes > 0);
  };
  const left = () => [...recs.keys()].filter(id => !one(id));
  const sum = () => { const s = left().map(id => m.statusOf(id)).filter(Boolean); return s.length ? s.reduce((n, x) => n + (x.pendingBytes || 0), 0) : null; };
  const offs = () => left().filter(id => !m.statusOf(id)).join();
  let pend = null;
  while (left().length) {
    const p = sum() === null ? pend : sum(), o = offs();
    if (p !== pend) { pend = p; m.movedAt = Date.now(); }
    if (Date.now() - m.movedAt > STALL_MS) throw new Fail(1, 'stalled', t.stalled, { files: all().map(x => x.path) });
    if (left().some(id => !(m.entry(id) || {}).connected)) progress.show(t.waitPhone);
    else if (p > 0) progress.show(fill(t.pending, { n: size(p) }), 'pending');
    else progress.show(t.finishing);
    await m.until(() => !left().length || offs() !== o || (sum() !== null && sum() !== p), 500);
  }
  progress.end();
  return all();
}
const filesResult = (m, files, extra) => {
  // 長さは 1 台分 (何台もなら、いちばん長いもの)
  const per = {};
  for (const f of files) per[f.phone] = (per[f.phone] || 0) + (f.duration || 0);
  const total = Math.max(0, ...Object.values(per)), many = Object.keys(per).length > 1;
  const out = files.map(f => ({ path: f.path, duration: f.duration, ...(many ? { iphone: (m.entry(f.phone) || {}).device || null } : {}) }));
  return { json: { recording: false, files: out, duration: total || null, ...extra }, text: files.map(f => f.path).join('\n'), note: total };
};

async function record(m, o) {
  const t = m.t;
  await m.needPhone();
  await m.ready();
  if (m.recs.size) return { json: { recording: true, already: true, elapsed: Math.round(m.elapsed()) }, text: fill(t.already, { t: clock(m.elapsed()) }) };
  m.error = null;
  m.send({ type: 'record', action: 'start' });
  await m.until(() => (m.on.length && m.on.every(p => m.recOf(p.id))) || m.error || !m.on.length, START_WAIT_MS);
  const recs = m.recs;
  if (!recs.size) {
    const s = m.status || {};
    if (!m.on.length) throw new Fail(4, 'no_iphone', t.noPhone);
    const why = (m.error && m.error.message) || s.error || (s.thermal === 'critical' || s.thermal === 'serious' ? t.hot : s.freeBytes < 1e9 ? t.full : '');
    throw new Fail(1, 'not_started', why ? fill(t.startFailWhy, { why }) : t.startFail);
  }
  const missed = m.on.filter(p => !recs.has(p.id)).map(p => p.device);
  if (missed.length) process.stderr.write(fill(t.notAll, { n: missed.join(', ') }) + '\n');
  const from = Date.now(), notStarted = missed.length ? { notStarted: missed } : {};
  if (!o.seconds) return { json: { recording: true, already: false, startedAt: m.startedAt(), ...notStarted }, text: t.started };

  // 決めた時間だけ録る。スリープしても、時計の時刻で見る
  const end = from + o.seconds * 1000;
  let sig = 0, wakeSig = () => {};
  const onSig = name => { sig = name === 'SIGINT' ? sig + 1 : Math.max(sig, 1); if (name !== 'SIGINT') hard = true; wakeSig(); m.wake(); };
  let hard = false;
  const names = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const n of names) process.on(n, onSig);
  const leave = () => { progress.end(); throw new Fail(1, 'left_recording', t.left); };
  const stopped = () => [...recs].every(([id, r]) => m.ended(id, r));
  try {
    while (!sig && !stopped() && Date.now() < end) {
      progress.show(`${fill(t.recording, { t: clock((Date.now() - from) / 1000) })} / ${clock(o.seconds)}`, 'rec');
      await m.until(() => sig || stopped(), Math.min(1000, end - Date.now()));
    }
    const other = stopped();
    if (sig && !other && !hard) {
      progress.end(); progress.show(t.again); if (progress.open) { process.stderr.write('\n'); progress.open = false; }
      await new Promise(r => { wakeSig = r; setTimeout(r, GRACE_MS); });
      if (sig > 1) leave();
    }
    if (other) { progress.end(); process.stderr.write(t.otherStopped + '\n'); } else { progress.show(t.stopping); m.send({ type: 'record', action: 'stop' }); }
    const at = sig;
    const files = await Promise.race([waitFiles(m, recs), new Promise(r => { wakeSig = () => { if (sig > at) r(null); }; })]);
    if (!files) leave();
    return filesResult(m, files, { stoppedBy: other ? 'other' : sig ? 'signal' : 'timer', ...notStarted });
  } finally { for (const n of names) process.off(n, onSig); }
}

const RUN = {
  async status(m, o) {
    const t = m.t;
    await m.ready();
    const base = { connected: m.on.length > 0, recording: m.recs.size > 0 || !!m.server.recording };
    if (!m.phone || !m.status) throw new Fail(4, 'no_iphone', t.noPhone, base);
    const about = p => {
      const s = m.statusOf(p.id);
      if (!s) return { json: { connected: false, device: p.device, model: p.model || null, recording: !!(p.recording || p.writing) }, lines: [`${p.device} (${t.offline})`] };
      const lines = [`${p.device} (${p.transport === 'usb' ? 'USB' : 'Wi-Fi'})`], sec = s.recording ? (Date.now() - s.recording.startedAt) / 1000 : 0;
      lines.push(s.recording ? fill(t.recording, { t: clock(sec) }) : t.idle);
      if (s.zoom) lines.push(fill(t.zoomLine, { z: zoomLabel(s.zoom.factor) }));
      if (s.pendingBytes > 0) lines.push(fill(t.pending, { n: size(s.pendingBytes) }));
      return { lines, json: { connected: true, recording: !!s.recording, device: p.device, model: p.model || null, transport: p.transport, elapsed: s.recording ? Math.round(sec) : null,
        startedAt: s.recording ? s.recording.startedAt : null, zoom: s.zoom ? s.zoom.factor : null, camera: s.camera === 'front' ? 'front' : 'back', light: !!s.torch, pendingBytes: s.pendingBytes || 0 } };
    };
    const main = about(m.native), rows = !o.iphone && m.all.length > 1 ? m.all.map(about) : [main];
    return { json: { ...main.json, ...(o.iphone ? {} : base), ...(rows.length > 1 ? { iphones: rows.map(r => r.json) } : {}) }, text: rows.map(r => r.lines.join('\n')).join('\n\n') };
  },
  record,
  async stop(m) {
    const t = m.t;
    await m.ready();
    // 切れていても、書きかけの録画があれば止められる (SPEC 5「切れたまま止める」)
    if (!m.on.length && !m.server.recording) throw new Fail(4, 'no_iphone', t.noPhone);
    if (!m.recs.size && !m.server.recording) return { json: { recording: false, already: true, files: [] }, text: t.notRecording };
    const busy = () => m.all.filter(p => m.recOf(p.id) || p.recording || p.writing);
    if (!await m.until(() => busy().length && busy().every(p => m.recOf(p.id) || m.recFiles.has(p.id)), 3000)) throw new Fail(1, 'not_applied', t.notApplied);
    const recs = new Map(busy().map(p => [p.id, m.recOf(p.id) ? m.recOf(p.id).recId : m.recFiles.get(p.id).recId]));
    progress.show(t.stopping);
    if (m.recs.size || busy().some(p => !p.connected)) m.send({ type: 'record', action: 'stop' });
    return filesResult(m, await waitFiles(m, recs));
  },
  async zoom(m, o) {
    const t = m.t;
    await m.needPhone();
    if (!(m.native.features || []).includes('zoom') || !m.status.zoom) throw new Fail(1, 'unsupported', t.zoomOld);
    const z = m.status.zoom;
    if (o.factor < z.min - 0.001 || o.factor > z.max + 0.001) throw new Fail(1, 'out_of_range', fill(t.range, { a: zoomLabel(z.min), b: zoomLabel(z.max) }), { min: z.min, max: z.max });
    await m.apply({ type: 'zoom', to: o.factor }, () => !m.status.zoom.moving && Math.abs(m.status.zoom.factor - o.factor) < 0.05);
    return { json: { zoom: m.status.zoom.factor }, text: zoomLabel(m.status.zoom.factor) };
  },
  async camera(m, o) {
    await m.needPhone();
    const front = o.value === 'front', is = () => (m.status.camera === 'front') === front;
    const id = front ? 'front' : 'back-wide';
    if (!(m.native.cameras || []).some(c => c.id === id)) throw new Fail(1, 'unsupported', m.t.noCamera);
    if (!is()) await m.apply({ type: 'setConfig', patch: { nativeDeviceId: id } }, is);
    return { json: { camera: o.value }, text: m.t.camera[o.value] };
  },
  async light(m, o) {
    await m.needPhone();
    const on = o.value === 'on';
    const cam = (m.native.cameras || []).find(c => c.id === m.status.camera);
    if (on && cam && !cam.hasTorch) throw new Fail(1, 'unsupported', m.t.noLight);
    if (!!m.status.torch !== on) {
      const hot = ['serious', 'critical'].includes(m.status.thermal);
      if (on && hot) throw new Fail(1, 'too_hot', m.t.hot);
      await m.apply({ type: 'setConfig', patch: { torch: on } }, () => !!m.status.torch === on);
    }
    return { json: { light: on }, text: m.t.light[on] };
  },
  async list(m) {
    const all = await (await fetch(`http://127.0.0.1:${PORT}/api/recordings`)).json();
    const items = all.slice(0, 10).map(r => ({ path: path.join(m.server.recDir, r.name), duration: r.duration, size: r.size, recording: r.active }));
    return { json: { recordings: items }, text: items.length ? items.map(r => `${r.recording ? m.t.active : r.duration ? clock(r.duration) : '--:--:--'}  ${r.path}`).join('\n') : m.t.none };
  },
};

/** Mado のアプリを開く (開いていれば前に出る) */
function openApp(t) {
  const dir = path.dirname(fs.realpathSync(process.execPath));
  let cmd, args = [];
  if (process.platform === 'darwin') { cmd = '/usr/bin/open'; args = ['-b', 'im.yam.mado.desktop']; }
  else if (process.platform === 'win32') cmd = path.join(dir, 'Mado.exe');
  else cmd = process.env.APPIMAGE || path.join(dir, 'mado');
  if (process.platform === 'darwin') { if (spawnSync(cmd, args, { stdio: 'ignore' }).status !== 0) throw new Fail(1, 'app_not_found', t.noApp); }
  else {
    if (!fs.existsSync(cmd)) throw new Fail(1, 'app_not_found', t.noApp);
    spawn(cmd, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
  }
  return { json: { opened: true }, text: t.opened };
}

async function main(argv) {
  const json = argv.includes('--json');
  const t = TEXT[pickLang()];
  // 端末が閉じられたあとに書いても落ちない (止める処理を最後までするため)
  for (const s of [process.stdout, process.stderr]) s.on('error', () => {});
  let m = null, exit = 0, out;
  try {
    const o = parse(argv, t);
    if (o.cmd === 'help') out = { json: { help: t.help }, text: t.help };
    else if (o.cmd === 'version') out = { json: { version: version() }, text: version() };
    else if (o.cmd === 'open') out = openApp(t);
    else {
      m = await Mado.connect(t);
      const lang = m.server.lang;   // 開いている Mado の設定を優先
      if (lang === 'ja' || lang === 'en') m.t = TEXT[lang];
      if (o.iphone) m.choose(o.iphone);
      out = await RUN[o.cmd](m, o);
      if (out.note && !json) process.stderr.write(fill(m.t.saved, { t: clock(out.note) }) + '\n');
    }
    process.stdout.write((json ? JSON.stringify({ ok: true, ...out.json }) : out.text) + '\n');
  } catch (e) {
    progress.end();
    exit = e instanceof Fail ? e.exit : 1;
    const message = e instanceof Fail ? e.message : fill(t.error, { e: e.message });
    if (json) process.stdout.write(JSON.stringify({ ok: false, error: e.code && e instanceof Fail ? e.code : 'failed', message, ...e.extra }) + '\n');
    else process.stderr.write(message + '\n');
  }
  if (m) m.ws.close();
  // 書き終わってから終わる
  await new Promise(r => process.stdout.write('', r));
  process.exit(exit);
}

module.exports = { main, parseDuration, nearest, TEXT };
if (require.main === module) main(process.argv.slice(2));
