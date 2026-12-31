'use strict';
// Mado ビューアー (SPEC 9)。iPhone アプリのプレビュー (H.264) を WebCodecs で表示し、録画・画質を操作する。
// ?clean=1 は Webカメラ (OBS) 用のライブ映像だけの画面。?app=1 は PC アプリの窓の中 (「設定」を別の窓で開く)。
(() => {
const C = window.CamCommon;
const T = window.MadoT;
const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const CLEAN = params.has('clean');
const IN_APP = params.get('app') === '1';
if (CLEAN) document.body.classList.add('clean');
T.apply();
// 「表示」はファイルマネージャーの名前で (英語のとき。Mac は Finder、Windows は Explorer)
$('revealBtn').textContent = T(/Mac/.test(navigator.platform) ? 'rec.revealMac' : /Win/.test(navigator.platform) ? 'rec.revealWin' : 'rec.reveal');
const HAS_WEBCODECS = typeof window.VideoDecoder === 'function' && typeof window.EncodedVideoChunk === 'function';
const LOST_HELP_MS = 30000;   // 切れてからこの時間つながらなければ、ぼかした映像の上に接続待ちの案内を出す

// OBS 用の画面は、不透明・非同期描画にして表示までの遅れを減らす (対応していないブラウザーでは無視される)
const CTX = CLEAN ? { alpha: false, desynchronized: true } : undefined;

// iPhone 1 台ごと: 映像の復号・canvas・状態・設定 (SPEC 14)。CAMS の '' は、番号の無い映像 (?clean=1) か、まだ 1 台もつながっていないとき
const CAMS = new Map();
let cur;                // 操作する iPhone
let V, pv;              // cur の復号の状態と canvas
function makeCam(id, canvas) {
  const cv = canvas || document.createElement('canvas');
  cv.className = 'media';
  return { id, cv, ctx: cv.getContext('2d', CTX), brief: null, V: { dec: null, codec: '', w: 0, h: 0, needKey: true, pending: new Map(), frames: 0, fps: 0, lat: null, lastAt: 0, err: '', parts: {} },
    config: null, native: null, nativeRec: null, rot: 0, everLive: false, frameSinceConn: false, wasConnected: false, lostAt: 0, lastNative: null, lastNativeErr: null, tile: null };
}
function camOf(id) {
  id = id || '';
  if (!CAMS.has(id)) {
    // 最初の iPhone は、今の画面をそのまま使う
    if (CAMS.size === 1 && cur.id === '') { CAMS.delete(''); cur.id = id; CAMS.set(id, cur); } else CAMS.set(id, makeCam(id));
  }
  return CAMS.get(id);
}
function useCam(c) { cur = c; V = c.V; pv = c.cv; }
useCam(makeCam('', $('pv')));
CAMS.set('', cur);
const multi = () => (S.server.phones || []).length > 1;
const isOn = c => (c.brief ? c.brief.connected : !!(S.server.native && S.server.native.connected)) && !!S.ws && S.ws.readyState === 1;
const isRec = c => !!((c.native || {}).recording || (!isOn(c) && c.brief && c.brief.writing));

const S = {
  ws: null, ready: false, server: {},
  offset: 0, offsetRtt: Infinity, info: {}, iphoneParamSent: false, files: [],
};

// 今の画面の項目は、操作する iPhone のもの (切断したときに最後のフレームをぼかして残すための状態も。SPEC 9)
for (const k of ['config', 'native', 'nativeRec', 'rot', 'everLive', 'frameSinceConn', 'wasConnected', 'lostAt', 'lastNative']) {
  Object.defineProperty(S, k, { get: () => cur[k], set: v => { cur[k] = v; } });
}

// 1 台に送る命令には、操作する iPhone の番号を付ける
const TO_CAM = ['zoom', 'dim', 'keyframe', 'setConfig'];
function send(obj) {
  if (!S.ws || S.ws.readyState !== 1) return;
  S.ws.send(JSON.stringify(cur.id && !obj.phone && TO_CAM.includes(obj.type) ? { ...obj, phone: cur.id } : obj));
}
function setConfig(patch) {
  if ('nativeDeviceId' in patch) lensChange(patch.nativeDeviceId !== ((S.native || {}).camera || (S.config || {}).nativeDeviceId));
  send({ type: 'setConfig', patch });
}
// 映像が一瞬止まる形式 (4K60 など) で、レンズが替わる操作をしたとき
function lensChange(on) { if (on && S.native && (S.native.actual || {}).seamless === false) toast(T('bar.switching')); }
const rearLens = f => lensList().filter(c => c.id !== 'front' && parseFloat(c.detail) <= f + 0.001).length;
let toastTimer = null;
function toast(msg, kind) {
  const t = $('toast'); t.textContent = msg; t.className = 'toast' + (kind ? ' ' + kind : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), 4000);
}
C.setBlocked(why => toast(why));

// iPhone アプリがつながっていれば 'native'、なければ null
function source() {
  return S.server.native && S.server.native.connected ? 'native' : null;
}
function nativeRecording() { return !!(S.native && S.native.recording); }
// 切断中: 一度映像が出たあとに iPhone と切れている
function isLost() { return S.everLive && !source(); }
// ぼかして残す: 切断中か、つながり直して最初の映像がまだ届いていない
function isBlurred() { return S.everLive && (!source() || !S.frameSinceConn); }

// つながった・切れたの変わり目
function syncConnection() {
  for (const c of CAMS.values()) {
    const now = isOn(c);
    if (now === c.wasConnected) continue;
    c.wasConnected = now;
    c.frameSinceConn = false;
    if (!now) { c.lostAt = Date.now(); if (c.native) c.lastNative = c.native; c.native = null; if (zoom && c === cur) zoom.stop(); }
  }
}

// サーバーの phones に合わせて iPhone を増やす・減らす。操作する 1 台を S.server.native に重ねる
function syncCams(m) {
  if (!m.phones || !m.phones.length) return;
  for (const p of m.phones) { const c = camOf(p.id); c.brief = p; c.config = p.config || c.config; }
  for (const [id, c] of [...CAMS]) {
    if (m.phones.some(p => p.id === id)) continue;
    if (c === cur) { const next = CAMS.get((m.phones.find(p => p.connected) || m.phones[0]).id); if (zoom) zoom.stop(); useCam(next); }
    resetDecoder(c); c.cv.remove(); if (c.tile) c.tile.remove();
    CAMS.delete(id);
  }
  const want = params.get('cam');
  if (want && CAMS.has(want) && !S.camParamUsed) { S.camParamUsed = true; useCam(CAMS.get(want)); }
  overlayNative();
}
function overlayNative() {
  const b = cur.brief;
  if (!b || !S.server.native) return;
  S.server = { ...S.server, recording: b.recording || b.writing,
    native: { ...S.server.native, connected: b.connected, device: b.device, model: b.model, version: b.version, build: b.build, cameras: b.cameras, features: b.features, transport: b.transport } };
}
/** 操作する iPhone を選ぶ */
function selectCam(c) {
  if (!c || c === cur) return;
  if (zoom) zoom.stop();
  closeCamMenu();
  useCam(c);
  overlayNative();
  if (zoom && c.native && c.native.zoom) zoom.setState(c.native.zoom);
  sendView();
  layoutKey = '';
  for (const b of document.querySelectorAll('.seg')) b._placed = false;
  render();
}

// ------------------------------------------------------------------ 接続
function connect() {
  const ws = new WebSocket(C.wsUrl('/ws'));
  S.ws = ws; ws.binaryType = 'arraybuffer';
  ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', role: 'viewer', ...(CLEAN ? {} : { multi: true }) }));
  ws.onmessage = e => {
    if (typeof e.data !== 'string') return onBinary(e.data);
    handle(JSON.parse(e.data));
  };
  ws.onclose = () => {
    S.ready = false; S.sentView = null; for (const c of CAMS.values()) resetDecoder(c);
    // サーバーと切れたあいだも iPhone とは切れているものとして出す
    if (S.server.native) S.server = { ...S.server, native: { ...S.server.native, connected: false } };
    syncConnection();
    setTimeout(connect, 1500);
    render();
  };
}

function handle(m) {
  switch (m.type) {
    case 'welcome':
      S.ready = true; S.config = m.config;
      if (!CLEAN) { loadRecordings(); ping(); }   // OBS 用の画面では使わない
      break;
    case 'config': camOf(m.phone || cur.id).config = m.config; break;
    case 'server': {
      S.server = m;
      syncCams(m);
      if (!CLEAN) T.watch(m.lang);   // 言語の設定が変わったら読み込み直す (OBS 用の画面は文字が無いのでそのまま)
      syncConnection();
      sendView();
      // ?iphone=<IP> で開かれたら、その iPhone につなぐ (iPhone の「共有」から開いたとき。SPEC 5)
      const want = params.get('iphone');
      if (want && !S.iphoneParamSent) {
        S.iphoneParamSent = true;
        const t = want.includes(':') ? want : `${want}:8765`;
        if (!m.native || m.native.target !== t || !m.native.connected) send({ type: 'native-connect', target: want });
        $('ip').value = want;
      }
      break;
    }
    case 'native-status': {
      const c = m.phone ? camOf(m.phone) : cur;
      if (m.status) c.lastNative = m.status;
      else if (c.native) c.lastNative = c.native;
      c.native = m.status;
      if (m.rec !== undefined) c.nativeRec = m.rec;
      if (m.status && m.status.error && m.status.error !== c.lastNativeErr) toast(T('err.iphone', { err: m.status.error }), 'err');
      c.lastNativeErr = m.status && m.status.error;
      if (zoom && c === cur && m.status && m.status.zoom) zoom.setState(m.status.zoom);
      break;
    }
    case 'zoom-state': if (zoom && (!m.phone || m.phone === cur.id)) zoom.setState({ factor: m.factor }); return;
    case 'recordings-changed': loadRecordings(); break;
    case 'error': toast(T.msg(m.key, m.vars, m.message), 'err'); break;
    case 'pong': onPong(m); break;
  }
  render();
}

// 時計合わせ (遅延の目安に使う: サーバーの時刻 - この PC の時刻)
function ping() { send({ type: 'ping', t: Date.now() }); }
function onPong(m) {
  const now = Date.now();
  const rtt = now - m.t;
  const off = m.st - (m.t + rtt / 2);
  // 往復が短いときの値ほど正確。古い値はゆっくり忘れる
  S.offsetRtt = Math.min(S.offsetRtt * 1.05 + 1, 1e9);
  if (rtt <= S.offsetRtt) { S.offset = off; S.offsetRtt = rtt; }
}
if (!CLEAN) setInterval(ping, 2000);   // 遅延の目安を出すだけなので、OBS 用の画面では動かさない

// ------------------------------------------------------------------ プレビュー (H.264 → WebCodecs)
const td = new TextDecoder();

function onBinary(buf) {
  if (new Uint8Array(buf)[0] === 0x03) onH264(buf);
}
const askKey = c => send({ type: 'keyframe', ...(c.id ? { phone: c.id } : {}) });

function resetDecoder(c) {
  const V = c.V;
  if (V.dec && V.dec.state !== 'closed') { try { V.dec.close(); } catch { /* noop */ } }
  V.dec = null; V.codec = ''; V.needKey = true; V.pending.clear();
}

function setupDecoder(c, h) {
  const V = c.V;
  resetDecoder(c);
  try {
    const dec = new VideoDecoder({
      output: frame => onFrame(c, frame),
      error: e => { V.err = e.message; resetDecoder(c); askKey(c); },
    });
    dec.configure({ codec: h.codec, codedWidth: h.width, codedHeight: h.height, optimizeForLatency: true });
    V.dec = dec; V.codec = h.codec; V.w = h.width; V.h = h.height; V.err = '';
  } catch (e) { V.err = e.message; V.dec = null; }
}

function onH264(buf) {
  const n = new DataView(buf).getUint32(1);
  let h; try { h = JSON.parse(td.decode(new Uint8Array(buf, 5, n))); } catch { return; }
  const c = h.phone ? CAMS.get(h.phone) : cur;
  if (!c) return;
  const V = c.V;
  if (!HAS_WEBCODECS) { V.err = 'webcodecs'; return; }
  const data = new Uint8Array(buf, 5 + n);
  if (h.key && (!V.dec || V.dec.state === 'closed' || V.codec !== h.codec || V.w !== h.width || V.h !== h.height)) setupDecoder(c, h);
  if (!V.dec || V.dec.state !== 'configured') return;
  if (!h.key && V.needKey) return;
  // デコードが追いつかないときは捨てて次のキーフレームを待つ (遅延を貯めない)
  if (V.dec.decodeQueueSize > 2) { V.needKey = true; askKey(c); return; }
  V.needKey = false;
  if (!CLEAN) {   // 遅延の目安の計測 (OBS 用の画面では不要)
    // サーバー→この画面は受け取った時点で測る (デコードの時間を二重に数えないように)
    V.pending.set(h.pts, { recv: performance.now(), transit: Math.max(0, Date.now() + S.offset - (h.st || Date.now())), h });
    if (V.pending.size > 60) V.pending.delete(V.pending.keys().next().value);
  }
  try {
    V.dec.decode(new EncodedVideoChunk({ type: h.key ? 'key' : 'delta', timestamp: h.pts, data }));
  } catch (e) { V.err = e.message; V.needKey = true; askKey(c); }
}

function onFrame(c, frame) {
  const V = c.V, cv = c.cv;
  const p = V.pending.get(frame.timestamp);
  V.pending.delete(frame.timestamp);
  if (cv.width !== frame.displayWidth || cv.height !== frame.displayHeight) {
    cv.width = frame.displayWidth; cv.height = frame.displayHeight; applyRotation(); if (!CLEAN && c === cur) render();
  }
  c.ctx.drawImage(frame, 0, 0);
  if (c.mirror) {   // 大きく出している 1 台は、下の列にも小さく
    const m = c.mirror, w = 480, hh = Math.round(480 * cv.height / cv.width);
    if (m.width !== w || m.height !== hh) { m.width = w; m.height = hh; }
    m.getContext('2d').drawImage(frame, 0, 0, w, hh);
  }
  frame.close();
  V.frames++;
  V.lastAt = performance.now();
  // つながり直して最初のフレームが来たら、ぼかしを外す (CSS で 0.3 秒)
  const first = !c.frameSinceConn || !c.everLive;
  c.everLive = true; c.frameSinceConn = true;
  if (first) render();
  if (p) {
    // 遅れの目安 = iPhone の撮影→送信 (lat) + iPhone→サーバー (net = 往復の半分) + サーバー→この画面 + デコード + 描画 (約 1 フレーム)
    const transit = p.transit;
    const decode = performance.now() - p.recv;
    const total = (p.h.lat || 0) + (p.h.net || 0) + transit + decode + 8;
    V.lat = V.lat === null ? total : V.lat * 0.9 + total * 0.1;
    // 内訳 (遅れの調査用。サーバーのログ MADO_LOG_LATENCY=1 と ?debug=1 のコンソールに出す)
    const parts = { lat: p.h.lat || 0, net: p.h.net || 0, transit, decode };
    for (const [k, v] of Object.entries(parts)) V.parts[k] = V.parts[k] === undefined ? v : V.parts[k] * 0.9 + v * 0.1;
  }
}
// 5 秒ごとに遅れの内訳をサーバーへ (サーバーは MADO_LOG_LATENCY=1 のときだけログに書く)
if (!CLEAN) setInterval(() => {
  if (V.lat === null || !V.lastAt || performance.now() - V.lastAt > 3000) return;
  const r = v => Math.round(v);
  const st = { total: r(V.lat), lat: r(V.parts.lat), net: r(V.parts.net), transit: r(V.parts.transit), decode: r(V.parts.decode),
    fps: V.fps, size: `${pv.width}x${pv.height}`, where: IN_APP ? 'app' : 'browser', clockRtt: r(S.offsetRtt) };
  send({ type: 'stats', latency: st });
  if (params.has('debug')) console.log('[Mado] 遅れの内訳', JSON.stringify(st));
}, 5000);
setInterval(() => { for (const { V } of CAMS.values()) { V.fps = V.frames; V.frames = 0; } }, 1000);

// ------------------------------------------------------------------ 表示
// 同じ録画の前のファイルとのあいだに撮れていない時間があれば「途中で 12 秒抜けています」(1 秒未満は出さない)
function gapText(sec) { return Number.isFinite(sec) && sec >= 1 ? T('rec.gap', { n: Math.round(sec) }) : null; }
function fmtSec(sec) { return C.fmtDuration((sec || 0) * 1000).replace(/^00:/, ''); }

function chip(el, cls, icon, text) {
  el.className = 'chip ' + cls;
  el.innerHTML = icon ? `<svg class="ic"><use href="#i-${icon}"/></svg>` : '';
  const s = document.createElement('span'); s.textContent = text; el.appendChild(s);
}

// OBS 用の画面は映像以外を表示しないので、映像を出すか・ぼかすかだけ決める (文字は出さない)
function renderClean() {
  pv.classList.toggle('hidden', !source() && !S.everLive);
  const sb = standbyNow();
  $('stage').classList.toggle('blur', isBlurred() && !sb);
  if (sb) pv.classList.add('hidden');
  $('standby').classList.toggle('hidden', sb !== 'image');
  $('standbyMark').classList.toggle('hidden', sb !== 'mark');
  // グリーンバックは、OBS の中なら透明にする (後ろの映像がそのまま見える)
  document.documentElement.classList.toggle('sb-green', sb === 'green' && !window.obsstudio);
  document.documentElement.classList.toggle('sb-clear', sb === 'green' && !!window.obsstudio);
}

// iPhone がつながっていないときに映すもの (SPEC 6.5)。null = いつもの画面 (黒・ぼかし)。
// 途中で切れたときは 5 秒ぼかしてから。最初の映像が届いたら戻す。サーバーと切れても最後に受け取った設定のまま
const STANDBY_AFTER_MS = 5000;
const SB = { since: 0, timer: null, rev: null, ready: false };
function standbyNow() {
  const mode = (S.server.standby || {}).mode;
  if (!isBlurred()) SB.since = 0; else if (!SB.since) SB.since = Date.now();
  clearTimeout(SB.timer);
  if (mode === 'image') loadStandby(S.server.standby.rev);
  if (!mode || (S.everLive && !SB.since)) return null;
  const left = SB.since ? SB.since + STANDBY_AFTER_MS - Date.now() : 0;
  if (left > 0) { SB.timer = setTimeout(render, left + 10); return null; }
  return mode === 'image' && !SB.ready ? null : mode;
}
// 画像は先に読んでおく (サーバーと切れたあとでも出せるように)
function loadStandby(rev) {
  if (SB.rev === rev) return;
  SB.rev = rev;
  const src = `/standby.jpg?rev=${rev}`, im = new Image();
  im.onload = () => { if (SB.rev !== rev) return; $('standby').src = src; SB.ready = true; render(); };
  im.onerror = () => { if (SB.rev === rev) SB.rev = null; };
  im.src = src;
}

// ガイド線 (SPEC 9): 映像の幅と高さに対する位置に引く。映像が出ているときだけ
const GUIDE_AT = { center: [1 / 2], thirds: [1 / 3, 2 / 3], golden: [0.382, 0.618] };
function renderGuide(on) {
  const g = $('guide'), at = GUIDE_AT[S.server.guide];
  g.classList.toggle('hidden', !(on && at));
  const key = `${S.server.guide} ${pv.width}x${pv.height}`;
  if (!at || g._key === key) return;
  g._key = key;
  g.setAttribute('viewBox', `0 0 ${pv.width} ${pv.height}`);
  const d = at.map(p => `M${p * pv.width} 0V${pv.height}M0 ${p * pv.height}H${pv.width}`).join('');
  for (const p of g.children) p.setAttribute('d', d);
}

function render() {
  if (CLEAN) return renderClean();
  const src = source();
  const lost = isLost();
  const blurred = isBlurred();
  const n = S.server.native || {};
  // 録画中に切れた: PC に書きかけのファイルがある (サーバーの recording)。「録画を止める」は押せる (届いた分で閉じる。SPEC 9)
  const recLost = !src && !!S.server.recording;
  // 切断中は、切れる前の状態 (録画中・未送信・形式) を出し続ける
  const st = src ? S.native || {} : lost || recLost ? S.lastNative || {} : {};
  const cfg = S.config || {};
  const live = src === 'native' && V.lastAt > 0 && performance.now() - V.lastAt < 3000;
  const lostLong = lost && Date.now() - S.lostAt > LOST_HELP_MS;

  // ヘッダーの接続バッジ (SPEC 9)
  const cc = $('connChip');
  const many = multi(), onCount = [...CAMS.values()].filter(isOn).length;
  cc.disabled = !onCount;
  cc.title = onCount ? T('cam.add') : '';
  if (many && onCount > 1) chip(cc, 'ok', 'check', T('conn.count', { n: onCount }));
  else if (src === 'native') chip(cc, 'ok', 'check', T('conn.via', { name: n.device || 'iPhone', via: n.transport === 'usb' ? 'USB' : 'Wi-Fi' }));
  else if (lost && !lostLong) chip(cc, 'info', '', T('conn.reconnecting'));
  else chip(cc, 'info', 'info', T('conn.waiting'));

  // 映像。切断中は最後のフレームをぼかして残す
  pv.classList.toggle('hidden', !src && !S.everLive);
  $('stage').classList.toggle('live', !!live || S.everLive);
  $('stage').classList.toggle('blur', blurred);
  $('stage').classList.toggle('waiting', !src && !S.everLive);
  $('stage').classList.toggle('lostlong', lostLong && !many);
  $('lostChip').classList.toggle('hidden', !(blurred || (many && !src)) || (lostLong && !many));
  $('lostText').textContent = src ? T('stage.waitingVideo') : T('conn.reconnecting');
  // つながったが映像がまだ来ないあいだも、つなぎ方カードで「つながっています」を見せる (一度映像が出たあとは、ぼかしの上のチップで出す)
  // 大きい枠の 1 台だけ。「並べる」では出さない (全画面はその 1 台が大きく出る)
  renderGuide(!!live && !blurred && !(many && layout() === 'grid' && !$('player').classList.contains('fs')));
  const connWait = src === 'native' && !live && HAS_WEBCODECS && !V.err && !S.everLive;
  $('wait').classList.toggle('hidden', many || !((!src && (!S.everLive || lostLong)) || connWait));
  const msg = $('msg');
  if (src === 'native' && !live && !connWait && !blurred) {
    // http の IP アドレスで開くと安全なコンテキストにならず、WebCodecs が無いのと同じになる
    msg.textContent = !window.isSecureContext ? T('stage.insecure')
      : !HAS_WEBCODECS ? T('stage.noWebcodecs')
      : V.err ? T('stage.decodeError', { err: V.err }) : T('stage.waitingVideo');
    msg.classList.remove('hidden');
  } else msg.classList.add('hidden');

  renderWait(src, n, connWait);

  // 映像の上のバッジ
  const recNow = !!(st.recording && (src === 'native' || recLost));
  // 録画ボタンと録画カードは全台のもの。映像の上の表示は、その iPhone のもの
  const recs = [...CAMS.values()].filter(isRec);
  const anyRec = many ? recs.length > 0 : recNow;
  S.recNow = anyRec; S.recCount = recs.length;
  const startedAt = recNow ? st.recording.startedAt : null;
  const elapsed = startedAt ? C.fmtDuration(Date.now() - startedAt) : '00:00:00';
  const starts = recs.map(c => ((c.native || c.lastNative || {}).recording || {}).startedAt).filter(Boolean);
  const allElapsed = many ? (starts.length ? C.fmtDuration(Date.now() - Math.min(...starts)) : '00:00:00') : elapsed;
  $('recChip').classList.toggle('hidden', !recNow);
  $('recChipText').textContent = T('stage.rec', { t: elapsed });
  // 録画の形式は録画中だけ出す (録画していないあいだはライブ映像のためにカメラが 4K30 のことがある。今の画質は下のライブ映像の表示。SPEC 9)
  const a = st.actual || {};
  $('fmtChip').classList.toggle('hidden', !(recNow && a.width));
  $('fmtChip').textContent = a.width ? `${C.resLabel(a.width, a.height)} · ${Math.round(a.frameRate || 0)}fps` : '';
  $('thermChip').classList.toggle('hidden', !(src === 'native' && (st.thermal === 'serious' || st.thermal === 'critical')));
  const pend = st.pendingBytes || 0;
  $('pendChip').classList.toggle('hidden', !(recNow || pend > 0));
  $('pendChip').textContent = T('stage.pending', { n: C.fmtBytes(pend) });

  // 操作バー。切断中は薄くして押せない (表示の回転と全画面は使える)
  const cams = lensList();
  const curCam = (n.cameras || []).find(c => c.id === (st.camera || cfg.nativeDeviceId));
  // ズームの無い前の版の iPhone には、レンズの切り替えを出す
  const old = src === 'native' && !canZoom();
  $('lensSeg').classList.toggle('hidden', !old);
  $('zoomBox').classList.toggle('hidden', old);
  $('flipBtn').classList.toggle('hidden', old);
  for (const id of ['zoomOut', 'zoomVal', 'zoomIn']) $(id).disabled = src !== 'native';
  $('flipBtn').disabled = src !== 'native' || !cams.some(c => c.id === 'front') || cams.length < 2;
  if (old) C.segment($('lensSeg'), cams.map(c => [c.id, C.camLabel(c)]), st.camera || cfg.nativeDeviceId, id => setConfig({ nativeDeviceId: id }), src !== 'native');
  const hot = src === 'native' && (st.thermal === 'serious' || st.thermal === 'critical');
  const torchOk = src === 'native' && curCam && curCam.hasTorch && !hot;
  $('torchBtn').disabled = !torchOk;
  $('torchBtn').title = hot ? T('bar.torchHot') : curCam && !curCam.hasTorch ? T('bar.torchNone') : T('bar.torch');
  $('torchBtn').classList.toggle('on', !!(torchOk && st.torch));
  $('dimBtn').disabled = src !== 'native';
  $('dimBtn').classList.toggle('on', !!(src === 'native' && st.dimmed));
  $('rotBtn').disabled = !src && !lost;
  $('fsBtn').disabled = !src && !lost && !isImmersive();
  $('fsIcon').setAttribute('href', isImmersive() ? '#i-exitfull' : '#i-full');
  $('fsBtn').title = isImmersive() ? T('bar.exitFull') : T('bar.full');
  const rb = $('recBtn');
  rb.disabled = !(many ? onCount : src) && !anyRec;
  rb.title = rb.disabled ? T('err.notConnected') : T('bar.recTitle');
  rb.classList.toggle('on', anyRec);
  $('recIcon').setAttribute('href', anyRec ? '#i-stop' : '#i-circle');
  $('recLabel').textContent = anyRec ? (recs.length > 1 ? T('bar.recStopN', { n: recs.length }) : T('bar.recStop')) : many && onCount > 1 ? T('bar.recStartN', { n: onCount }) : T('bar.recStart');

  // 映像の下: この画面の画質と遅れ (切断中は出さない)
  let info = '';
  if (src === 'native' && live && pv.width) {
    info = `${C.resLabel(pv.width, pv.height)} · ${V.fps}fps · ${V.lat === null ? '—' : Math.round(V.lat / 10) * 10}ms`;
  }
  $('pvInfo').textContent = info;

  renderCams(many);
  renderRecCard(anyRec, allElapsed, st, many);
  renderQuality(src, cfg, st);
}

// 接続待ちの案内 (USB / Wi-Fi のつなぎ方と、見つかった iPhone)
function renderWait(src, n, connWait) {
  const ip = $('ip');
  const usb = n.usb || {};
  // ペアリング中 (SPEC 4.1): つなぎ方の代わりに 6 桁の入力を出す
  const adding = [...CAMS.values()].some(isOn);
  renderAdd(n, adding);
  const pair = n.pairing && (n.pairing.stage !== 'connecting' || n.pairing.error) ? n.pairing : null;
  $('pairBox').classList.toggle('hidden', !pair);
  $('ways').classList.toggle('hidden', !!pair && !adding);
  if (pair) {
    const inp = $('pairCode');
    const fresh = S.pairStage !== 'code' && pair.stage === 'code';
    S.pairStage = pair.stage;
    $('pairName').textContent = pair.name || 'iPhone';
    $('pairErr').textContent = pair.error === 'wrong' ? T('pair.wrong') : '';
    inp.disabled = pair.stage !== 'code';
    if (fresh) { inp.value = ''; if (!CLEAN) inp.focus(); }
    drawDigits();
  } else S.pairStage = null;
  const viaUsb = !!(n.connected && n.transport === 'usb');
  if (document.activeElement !== ip && !ip.value && n.target && !viaUsb) ip.value = n.target.replace(/:8765$/, '');
  // 10 秒つながらなければ、サーバーが理由を付けてくる (n.error)。再試行は続く
  const nErr = !n.errorKey ? n.error : n.errorKey.full ? T(n.errorKey.key) : T('wifi.fail', { r: T(n.errorKey.key, n.errorKey.vars) });
  // 裏で自動で試しているあいだは出さない。人が「つなぐ」を押したときと、直し方のあるもの (更新・許可) だけ
  if ((n.connected && !adding) || pair) S.asked = false;
  const err = nErr && (S.asked || (n.errorKey && (n.errorKey.full || n.errorKey.key === 'wifi.unreachableMac'))) ? nErr : '';
  $('ipState').textContent = src || viaUsb ? '' : err || (S.asked && n.trying ? T('wait.connecting', { ip: n.trying.replace(/:8765$/, '') }) : '');
  $('ipState').classList.toggle('err', !!err);
  // USB の欄は状態だけ (USB と Wi-Fi は常に両方待ち受けていて、先につながった方を使う。両方なら USB)
  // グレーアウト (.off) は本当に使えないとき (サーバーで USB を切っている) だけ。待機中は通常の濃さ
  const viaWifi = !!(n.connected && n.transport !== 'usb');
  $('waitTitle').textContent = connWait ? T('wait.titleConn') : T('wait.title');
  $('usbWay').classList.toggle('on', viaUsb);
  $('usbWay').classList.toggle('quiet', viaWifi);
  $('usbWay').classList.toggle('off', !!usb.disabled);
  $('usbIc').setAttribute('href', viaUsb ? '#i-check' : '#i-cable');
  // Windows で Apple Devices が無いとき (SPEC 6.1): 行を注意の色にして、ストアのボタンを出す
  const noDriver = !viaUsb && !usb.disabled && usb.missing && usb.helpKey === 'usb.noAppleDevices';
  $('usbWay').classList.toggle('attn', !!noDriver);
  $('usbStore').classList.toggle('hidden', !noDriver);
  $('usbSub').textContent = noDriver ? T('usb.noAppleDevices') : viaUsb ? T('wait.usbOn') : usb.disabled ? T('wait.usbDisabled') : '';
  $('usbHelp').textContent = usb.missing && !usb.disabled && !noDriver ? (usb.helpKey ? T(usb.helpKey) : usb.help || '') : '';
  $('wifiWay').classList.toggle('quiet', viaUsb);
  $('wifiWay').classList.toggle('on', viaWifi);
  $('wifiSub').textContent = viaWifi ? T('wait.wifiOn') : '';

  // mDNS で見つかった iPhone。保存した iPhone はサーバーが自動でつなぐ。それ以外には「つなぐ」を出す
  const found = (n.found || []).filter(d => !d.current);
  const box = $('foundList');
  const key = JSON.stringify(found.map(d => [d.id, d.name, d.target, d.known, n.trying === d.target]));
  if (box._key !== key) {
    box._key = key;
    box.innerHTML = '';
    for (const d of found) {
      const row = document.createElement('div');
      row.className = 'founditem';
      row.innerHTML = '<div class="grow"><b></b></div>';
      row.querySelector('b').textContent = d.name;
      row.title = d.ip;
      if (n.trying === d.target) {
        const s = document.createElement('span'); s.className = 'small muted'; s.textContent = T('wait.connecting', { ip: '' }).replace(/^\s*/, '');
        row.appendChild(s);
      } else {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'btn pill'; b.textContent = T('wait.connect');
        b.onclick = () => { S.asked = true; send({ type: 'native-connect', target: d.target }); };
        row.appendChild(b);
      }
      box.appendChild(row);
    }
  }
  $('foundBox').classList.toggle('hidden', !found.length || viaWifi || viaUsb);
}

C.appleDevicesLink($('usbStore'), IN_APP);
$('ipOpen').onclick = () => { $('ipOpen').classList.add('hidden'); $('ipForm').classList.remove('hidden'); $('ip').focus(); };

// 6 桁の入力。1 つの入力欄に受けて、6 つのマスに 1 桁ずつ見せる (貼り付け・読み上げはふつうの入力欄として動く)
function drawDigits() {
  const v = $('pairCode').value;
  $('digits').querySelectorAll('i').forEach((c, i) => { c.textContent = v[i] || ''; c.classList.toggle('cur', i === Math.min(v.length, 5)); });
}
$('pairCode').oninput = () => {
  const inp = $('pairCode');
  // 全角の数字も受ける
  inp.value = inp.value.normalize('NFKC').replace(/\D/g, '').slice(0, 6);
  drawDigits();
  if (inp.value.length === 6) send({ type: 'pair-code', code: inp.value });
};
// 「482 913」のような貼り付けも受ける (maxlength で切られる前に自分で入れる)
$('pairCode').addEventListener('paste', e => {
  e.preventDefault();
  $('pairCode').value = (e.clipboardData || window.clipboardData).getData('text');
  $('pairCode').oninput();
});
$('pairCode').onkeydown = e => { if (e.key === 'Escape') { e.stopPropagation(); $('pairCancel').click(); } };
$('pairCancel').onclick = () => send({ type: 'pair-cancel' });

// iPhone が報告したレンズと前面 (back-auto は前の版の iPhone の「自動切替」)
function lensList() { return ((S.server.native || {}).cameras || []).filter(c => c.id !== 'back-auto'); }

function canZoom() { return !!source() && (S.server.native.features || []).includes('zoom'); }
function isFront() { return ((S.native && S.native.camera) || (S.config || {}).nativeDeviceId) === 'front'; }
const zoom = CLEAN ? null : window.MadoZoom({
  send: o => { if (o.to && !o.live && S.native && S.native.zoom) lensChange(rearLens(o.to) !== rearLens(S.native.zoom.factor)); send(o); }, stage: $('stage'), enabled: canZoom,
  els: { out: $('zoomOut'), in: $('zoomIn'), value: $('zoomVal'), tip: $('zoomTip') },
});
$('flipBtn').onclick = () => { zoom.stop(); setConfig({ nativeDeviceId: isFront() ? 'back-wide' : 'front' }); };
// キー 1〜4: 機種にあるレンズの倍率、最後が前面
function lensKey(n) {
  const c = lensList()[n - 1];
  if (!c) return;
  if (!canZoom() || c.id === 'front') return setConfig({ nativeDeviceId: c.id });
  // 前面からは、背面に替えてから (前の倍率に戻るので) その倍率へ
  if (isFront()) setConfig({ nativeDeviceId: 'back-wide' });
  const f = parseFloat(c.detail);
  zoom.to(f > 0 ? f : 1); zoom.tip();
}

// 録画カード: 録画中は今書いているファイル、待機中は最後に保存したファイル (SPEC 9)
function renderRecCard(recNow, elapsed, st, many) {
  const local = !!S.info.local;
  $('recTime').textContent = elapsed;
  $('recTime').classList.toggle('idle', !recNow);
  const r = S.nativeRec;
  let file = null, sub = '';
  if (recNow && r) {
    file = r.fileName; sub = [T('rec.writing'), gapText(r.gapSeconds)].filter(Boolean).join(' · ');
  } else if (!recNow) {
    const last = S.files.find(f => !f.active);
    if (last) {
      file = last.name;
      sub = [last.duration ? fmtSec(last.duration) : null, C.fmtBytes(last.size), T('rec.saved'), gapText(last.gapSeconds)].filter(Boolean).join(' · ');
    }
  }
  const rows = recNow ? many : takeFiles().length > 0;
  renderCamRows(rows, recNow);
  $('fileRow').classList.toggle('hidden', !file || rows);
  $('noFile').classList.toggle('hidden', !!file || rows);
  $('fileName').textContent = file || '';
  $('fileName').title = file || '';   // 省略したときに全体を読めるように
  $('fileSub').textContent = sub;
  $('fileRow').dataset.name = file || '';
  // 「表示」「フォルダを開く」は Mado を動かしている PC で開いたときだけ使える
  $('revealBtn').classList.toggle('hidden', !local);
  $('openDir').classList.toggle('hidden', !local);

  const got = r ? r.totalBytes || 0 : 0;
  const pending = st.pendingBytes || 0;
  $('amountBox').classList.toggle('hidden', !recNow || many);
  $('recAmount').textContent = T('rec.amount', { got: C.fmtBytes(got), pending: C.fmtBytes(pending) });
  const total = got + pending;
  $('recMeter').style.width = total > 0 ? `${Math.round(got / total * 100)}%` : '0%';
  // ほかの PC から開いたときは、手元で保存できるように一覧を出す
  $('filesCard').classList.toggle('hidden', local || !S.info.httpPort);
}

function renderQuality(src, cfg, st) {
  if (!S.config) return;
  const many = multi(), on = [...CAMS.values()].filter(isOn);
  const locked = (many ? on.some(isRec) : src === 'native' && nativeRecording()) ? T('q.locked') : false;
  $('qShared').classList.toggle('hidden', !many || on.length < 2);
  $('qShared').textContent = T('q.shared', { n: on.length });
  // どの iPhone でも使えない画質は押せない
  const modes = many ? on.map(c => { const cam = (c.brief.cameras || []).find(x => x.id === (c.config || {}).nativeDeviceId); return (cam && cam.modes) || []; }) : [];
  const none = re => (modes.length && modes.every(m => m.length && !m.some(x => re.test(x))) ? T('q.none') : false);
  const crit = !many && src === 'native' && st.thermal === 'critical' ? T('s.hot') : false;   // 高温 (critical) のあいだは 4K・60fps に上げられない
  C.segment($('resSeg'), [['720p', '720p'], ['1080p', '1080p'], ['4k', '4K', crit || none(/^4k/)]], cfg.resolution, v => setConfig({ resolution: v }), locked);
  C.segment($('fpsSeg'), [[24, '24fps'], [30, '30fps'], [60, '60fps', crit || none(new RegExp(`^${cfg.resolution}60$`))]], cfg.fps, v => setConfig({ fps: v }), locked);
  // ライブ映像 (録画中も変えられる)。選択は選んでいた画質のまま、自動で下げているときは下に「いつ元に戻るか」(SPEC 3.4)
  const wifi = many ? on.length > 0 && on.every(c => c.brief.transport !== 'usb') : src === 'native' && (S.server.native || {}).transport !== 'usb';
  const ls = { wifi, recording: !!locked, hot: src === 'native' && (st.thermal === 'serious' || st.thermal === 'critical') };
  const q = cfg.webcam || '1080p60';
  // 4K30 は有線で録画していないときだけ選べる。1080p60 は Wi-Fi で録画中は選べない
  C.segment($('liveSeg'), [['1080p30', '1080p30'], ['1080p60', '1080p60', wifi && locked ? T('err.wifiRec60') : false], ['4k30', '4K30', wifi ? T('err.wifi4k') : locked ? T('q.liveLocked') : false]], q, v => setConfig({ webcam: v }), false);
  // 設定ウィンドウで 720p にしているときは、3 つとも選ばれていない表示にして「いまは 720p60」
  const other = !['1080p30', '1080p60', '4k30'].includes(q);
  $('liveNow').textContent = C.liveNote(q, ls) || (other ? T('q.liveNow', { q: C.webcamLabel(q) }) : '');
  $('liveNow').classList.toggle('hidden', !$('liveNow').textContent);
  const warn = src === 'native' && !many ? C.modeWarnings(cfg, st, (S.server.native || {}).cameras) : [];
  $('modeWarn').textContent = warn.join(' ');
  $('modeWarn').classList.toggle('hidden', !warn.length);
}
if (!CLEAN) setInterval(render, 500);   // OBS 用の画面は、状態が変わったとき (handle) と映像が戻ったときだけ更新する
window.addEventListener('resize', () => { for (const b of document.querySelectorAll('.seg')) b._placed = false; render(); });

// 表示の回転 (表示だけ。録画には影響しない)
function applyRotation() {
  for (const c of CAMS.values()) {
    const box = c.cv.parentElement;
    const k = box && c.rot % 180 ? Math.min(box.clientHeight / box.clientWidth, box.clientWidth / box.clientHeight) : 1;
    c.cv.style.transform = c.rot ? `rotate(${c.rot}deg) scale(${k})` : '';
    if (c === cur) { $('guide').style.transform = c.cv.style.transform; $('guide').style.setProperty('--k', k); }   // 縮めても線の太さは同じ
    if (c.mirror) c.mirror.style.transform = c.cv.style.transform;
  }
}
window.addEventListener('resize', applyRotation);

// ------------------------------------------------------------------ 全画面 (SPEC 9)
// 映像だけでなく、映像と操作バーを包む #player を全画面にする (そうしないと全画面中に操作できない)。
// ブラウザーの全画面 (F11) でも同じ見た目にするため、.fs は「全画面の要素がある」か「表示モードが fullscreen」のとき付ける。
const player = $('player');
const fsQuery = window.matchMedia ? window.matchMedia('(display-mode: fullscreen)') : null;
function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
function isImmersive() { return !!fsElement() || !!(fsQuery && fsQuery.matches); }
let idleTimer = null;
function wake() {
  if (!player.classList.contains('fs')) return;
  player.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    // 操作バーの上にマウスがある・バーの中にフォーカスがあるあいだは消さない
    if ($('player').querySelector('.bar:hover')) return wake();
    player.classList.add('idle');
  }, 3000);
}
function syncImmersive() {
  const on = isImmersive();
  player.classList.toggle('fs', on);
  if (on) wake(); else { clearTimeout(idleTimer); player.classList.remove('idle'); }
  setTimeout(applyRotation, 50);
  render();
}
document.addEventListener('fullscreenchange', syncImmersive);
document.addEventListener('webkitfullscreenchange', syncImmersive);
if (fsQuery) (fsQuery.addEventListener ? fsQuery.addEventListener('change', syncImmersive) : fsQuery.addListener(syncImmersive));
for (const ev of ['mousemove', 'mousedown', 'touchstart', 'keydown']) player.addEventListener(ev, wake, { passive: true });
function toggleFullscreen() {
  if (fsElement()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  else if (player.requestFullscreen || player.webkitRequestFullscreen) {
    Promise.resolve((player.requestFullscreen || player.webkitRequestFullscreen).call(player)).catch(() => {});
  }
}

// ------------------------------------------------------------------ 録画の停止 (誤操作防止の確認)
let confirmTimer = null;
function askStop() {
  $('stopText').textContent = S.recCount > 1 ? T('confirm.stopN', { n: S.recCount }) : T('confirm.stop');
  $('stopConfirm').classList.remove('hidden');
  $('stopYes').focus();
  clearTimeout(confirmTimer);
  confirmTimer = setTimeout(closeConfirm, 5000);
  wake();
}
function closeConfirm() { clearTimeout(confirmTimer); $('stopConfirm').classList.add('hidden'); }
function doStop() { closeConfirm(); send({ type: 'record', action: 'stop' }); }
$('stopYes').onclick = doStop;
$('stopNo').onclick = closeConfirm;

// ------------------------------------------------------------------ 設定 (SPEC 9)
// PC アプリの窓では、リンク /app/open-settings をアプリが横取りして別の小さな窓で開く。
// ブラウザーでは別の窓にせず、この画面の上に重ねて出す (中身は同じ /settings。閉じるボタンか Esc で閉じる)
function sheetOpen() { return !$('sheet').classList.contains('hidden'); }
function openSettings() {
  const f = $('sheetFrame');
  if (!f.src) f.src = '/settings?overlay=1';
  $('sheet').classList.remove('hidden');
  try { f.contentWindow.focus(); } catch { /* noop */ }
}
function closeSettings() { $('sheet').classList.add('hidden'); }
$('settingsBtn').addEventListener('click', e => {
  if (IN_APP) return;   // アプリが横取りする
  e.preventDefault();
  openSettings();
});
$('sheet').addEventListener('click', e => { if (e.target === $('sheet')) closeSettings(); });
window.addEventListener('message', e => {
  if (e.origin === location.origin && e.data && e.data.type === 'mado-close-settings') closeSettings();
});

// ------------------------------------------------------------------ キーボード
// R = 録画開始/停止 (停止は確認。もう一度 R か Enter で止める)、F = 全画面の切替、L = ライト、＋ と − = ズーム (押しっぱなしで動き続ける)、0 = 1×、1〜4 = レンズの倍率と前面、Esc = 確認・設定を閉じる (全画面の解除はブラウザー)。
// 入力欄・選択欄にフォーカスがあるとき、Ctrl/⌘/Alt つきのときは何もしない。
function typing(el) {
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
}
document.addEventListener('keydown', e => {
  if (CLEAN || e.ctrlKey || e.metaKey || e.altKey) return;
  if (canZoom() && !sheetOpen() && !addOpen() && !typing(e.target) && !typing(document.activeElement) && zoom.key(e)) return e.preventDefault();
  if (e.repeat) return;
  const confirming = !$('stopConfirm').classList.contains('hidden');
  if (e.key === 'Escape') {
    if (addOpen()) { closeAdd(); e.preventDefault(); } else if (!$('camMenu').classList.contains('hidden')) { closeCamMenu(); $('camName').focus(); e.preventDefault(); }
    else if (confirming) { closeConfirm(); e.preventDefault(); } else if (sheetOpen()) { closeSettings(); e.preventDefault(); }
    return;
  }
  if (sheetOpen() || addOpen()) return;
  if (typing(e.target) || typing(document.activeElement)) return;
  const src = source();
  const k = e.key.toLowerCase();
  if (confirming && (k === 'r' || e.key === 'Enter')) { e.preventDefault(); doStop(); return; }
  // 2 台以上: Shift+1〜4 = iPhone を選ぶ、G = 並べ方、W = 通話・配信に映す (Shift+1 の文字は配列で違うので code で見る)
  if (multi()) {
    const d = e.shiftKey && /^Digit([1-4])$/.exec(e.code);
    if (d) { e.preventDefault(); selectCam(camList()[+d[1] - 1]); return; }
    if (e.code === 'KeyG') { e.preventDefault(); setLayout(layout() === 'grid' ? 'focus' : 'grid'); return; }
    if (e.code === 'KeyW') { e.preventDefault(); if (!$('webcamBtn').disabled) $('webcamBtn').click(); return; }
  }
  if (k === 'f') { if (src || isLost()) { e.preventDefault(); toggleFullscreen(); } }
  else if (k === 'r') {
    if (!src && !S.recNow && $('recBtn').disabled) return;   // 切れていても録画中なら止められる
    e.preventDefault();
    if (S.recNow) askStop(); else send({ type: 'record', action: 'start' });
  } else if (k === 'l') {
    if (src === 'native' && !$('torchBtn').disabled) { e.preventDefault(); $('torchBtn').click(); }
  } else if (/^[1-4]$/.test(e.key) && !e.shiftKey) {
    if (src === 'native') { e.preventDefault(); lensKey(Number(e.key)); }
  }
});

// ------------------------------------------------------------------ 録画したファイル
async function loadRecordings() {
  try {
    S.files = await (await fetch('/api/recordings')).json();
    renderFiles();
    render();
  } catch { /* noop */ }
}
// ほかの PC から開いたときの一覧 (名前・サイズ・日時と「保存」)
function renderFiles() {
  const box = $('files');
  box.innerHTML = '';
  if (!S.files.length) { box.innerHTML = `<p class="note">${T('rec.none')}</p>`; return; }
  for (const r of S.files.slice(0, 30)) {
    const d = document.createElement('div');
    d.className = 'item';
    const url = '/recordings/' + r.name.split('/').map(encodeURIComponent).join('/');
    const when = new Date(r.mtime);
    const meta = [C.fmtBytes(r.size), when.toLocaleString(T.lang, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })];
    if (r.active) meta.push(T('rec.writing'));
    const g = gapText(r.gapSeconds);
    if (g) meta.push(g);
    d.innerHTML = '<div class="grow"><div class="name"></div><div class="meta"></div></div><a class="btn pill"></a>';
    d.querySelector('.name').textContent = r.name;
    d.querySelector('.name').title = r.name;
    d.querySelector('.meta').textContent = meta.join(' · ');
    const dl = d.querySelector('a');
    dl.textContent = T('rec.download');
    dl.href = url + '?download=1';
    box.appendChild(d);
  }
}
setInterval(() => { if (!CLEAN && (S.recNow || S.files.some(f => f.active))) loadRecordings(); }, 5000);

// ------------------------------------------------------------------ 操作
$('recBtn').onclick = () => {
  if (S.recNow && S.recCount > 1) return askStop();
  send({ type: 'record', action: S.recNow ? 'stop' : 'start' });
};
$('torchBtn').onclick = () => setConfig({ torch: !(S.native && S.native.torch) });
$('dimBtn').onclick = () => send({ type: 'dim', on: !(S.native && S.native.dimmed) });
$('rotBtn').onclick = () => { S.rot = (S.rot + 90) % 360; applyRotation(); };
$('fsBtn').onclick = toggleFullscreen;
$('ipForm').onsubmit = e => {
  e.preventDefault();
  const v = $('ip').value.trim();
  if (v) { S.asked = true; send({ type: 'native-connect', target: v }); }
};
$('openDir').onclick = async () => {
  // 2 台以上で録画したものは、その 1 回のフォルダ
  const name = S.recNow && S.nativeRec ? S.nativeRec.fileName : $('fileRow').dataset.name;
  const r = await fetch('/api/open-folder', { method: 'POST', body: JSON.stringify(name && name.includes('/') ? { name } : {}) }).catch(() => null);
  if (!r || !r.ok) toast(T('rec.onlyHere'));
};
async function reveal(name) {
  if (!name) return;
  const r = await fetch('/api/reveal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) }).catch(() => null);
  if (!r || !r.ok) toast(T('rec.revealFail'), 'err');
}
$('revealBtn').onclick = () => reveal($('fileRow').dataset.name);
// 表示が止まったまま (キーフレームを取りこぼした) ならもう一度頼む
setInterval(() => { for (const c of CAMS.values()) if (isOn(c) && c.V.needKey) askKey(c); }, 2000);

if (!CLEAN) {
  fetch('/api/info').then(r => r.json()).then(info => { S.info = info; render(); }).catch(() => {});
}

// ------------------------------------------------------------------ 複数の iPhone (SPEC 14.6)
const camList = () => (S.server.phones || []).map(p => CAMS.get(p.id)).filter(Boolean);
const layout = () => (localStorage.getItem('mado.layout') === 'grid' ? 'grid' : 'focus');
function setLayout(v) { localStorage.setItem('mado.layout', v); layoutKey = ''; sendView(); render(); setTimeout(applyRotation, 50); }
// 大きく出している iPhone を伝える (ほかは小さい映像で届く)
function sendView() {
  if (CLEAN) return;
  const big = multi() && layout() === 'grid' ? null : cur.id || null;
  const key = `${big} ${cur.id}`;
  if (S.sentView === key || !S.ready) return;
  S.sentView = key;
  send({ type: 'view', big, phone: cur.id });
}
const camVia = c => (c.brief.transport === 'usb' ? 'USB' : 'Wi-Fi');
let layoutKey = '';
function makeTile(c) {
  const t = c.tile = document.createElement('button');
  t.type = 'button'; t.className = 'tile';
  t.innerHTML = '<span class="chip danger hidden"><svg class="ic"><use href="#i-rec"/></svg><span></span></span><span class="chip fmt hidden"></span><span class="lostchip"><i class="spin" aria-hidden="true"></i><span></span></span><span class="camtag name"></span><span class="camtag web"><svg class="ic"><use href="#i-webcam"/></svg><span></span></span>';
  t.querySelector('.lostchip span').textContent = T('conn.reconnecting');
  t.querySelector('.web span').textContent = T('cam.webcam');
  t.onclick = () => selectCam(c);
}
function renderCams(many) {
  const list = camList(), grid = many && layout() === 'grid', box = $('cams');
  box.classList.toggle('many', many); box.classList.toggle('grid', grid);
  // canvas を、選んでいる 1 台は大きい枠へ、ほかは小さい枠へ移す
  const key = JSON.stringify([many, grid, cur.id, list.map(c => c.id)]);
  if (key !== layoutKey) {
    layoutKey = key;
    if (cur.cv.parentElement !== $('stage')) $('stage').prepend(cur.cv);
    for (const c of list) {
      const mine = c === cur;
      if (c.mirror) { c.mirror.remove(); c.mirror = null; }
      if (!many || (mine && grid)) { if (c.tile) { c.tile.remove(); c.tile = null; } continue; }
      if (!c.tile) makeTile(c);
      if (mine) {
        c.mirror = document.createElement('canvas'); c.mirror.className = 'media';
        if (c.cv.width && c.everLive) { c.mirror.width = 480; c.mirror.height = Math.round(480 * c.cv.height / c.cv.width); c.mirror.getContext('2d').drawImage(c.cv, 0, 0, c.mirror.width, c.mirror.height); }
        c.tile.prepend(c.mirror);
      } else if (c.cv.parentElement !== c.tile) c.tile.prepend(c.cv);
      c.tile.classList.toggle('sel', mine); c.tile.setAttribute('aria-pressed', mine);
      if (c.tile.parentElement !== box) box.insertBefore(c.tile, $('addTile'));
    }
    list.forEach((c, i) => { if (c.tile) c.tile.style.order = i; if (c === cur) $('stage').style.order = grid ? i : -1; });
    setTimeout(applyRotation, 0);
  }
  for (const c of list) {
    if (!c.tile) continue;
    const on = isOn(c), t = c.tile, q = s => t.querySelector(s), st = c.native || c.lastNative || {}, a = st.actual || {}, rec = isRec(c);
    if (c !== cur) c.cv.classList.toggle('hidden', !c.everLive);
    t.classList.toggle('blur', !on || !c.frameSinceConn);
    q('.lostchip').classList.toggle('hidden', on);
    q('.chip').classList.toggle('hidden', !rec);
    q('.chip span').textContent = grid && rec && st.recording ? T('stage.rec', { t: C.fmtDuration(Date.now() - st.recording.startedAt) }) : T('cam.rec');
    q('.fmt').classList.toggle('hidden', !(grid && rec && a.width));
    q('.fmt').textContent = a.width ? `${C.resLabel(a.width, a.height)} · ${Math.round(a.frameRate || 0)}fps` : '';
    q('.name').textContent = `${c.brief.device} · ${camVia(c)}`;
    q('.web').classList.toggle('hidden', !c.brief.webcam);
    t.setAttribute('aria-label', [c.brief.device, on ? camVia(c) : T('conn.reconnecting'), isRec(c) && T('cam.rec'), c.brief.webcam && T('cam.webcam')].filter(Boolean).join(' · '));
  }
  const b = cur.brief || {}, max = S.server.maxPhones || 4;
  $('stageName').classList.toggle('hidden', !many);
  $('stageName').textContent = many ? `${b.device} · ${camVia(cur)}` : '';
  $('stageWeb').classList.toggle('hidden', !grid || !b.webcam);   // 「1台を大きく」では下の列に出る
  box.style.setProperty('--n', list.length >= max ? 4 : 3);
  $('addTile').classList.toggle('hidden', !many || list.length >= max);
  $('layoutSeg').classList.toggle('hidden', !many);
  if (many) C.segment($('layoutSeg'), [['focus', T('cam.focus')], ['grid', T('cam.grid')]], layout(), setLayout, false);
  $('camMenuBox').classList.toggle('hidden', !many);
  $('camNameText').textContent = b.device || '';
  $('cmOff').disabled = $('cmIdentify').disabled = !isOn(cur);
  if (b.busy) $('cmOff').disabled = true;
  $('cmOff').title = b.busy ? T('err.phoneBusy') : '';
  if (!many) closeCamMenu();
  // 通話・配信に映す。1 台だけでも、その 1 台が映っていなければ出す
  const w = $('webcamBtn');
  w.classList.toggle('hidden', !(many || (cur.brief && cur.brief.connected && !b.webcam)));
  w.classList.toggle('on', !!b.webcam);
  w.disabled = !!b.webcam || !isOn(cur);
  $('webcamText').textContent = b.webcam ? T('cam.webcamOn') : T('cam.webcamSet');
}

// 録画カード: iPhone ごとに 1 行
/** 最後の録画が 2 台以上のものなら、同じフォルダのファイル */
function takeFiles() {
  const last = S.files.find(f => !f.active);
  if (!last || !last.name.includes('/')) return [];
  const dir = last.name.split('/')[0] + '/';
  return S.files.filter(f => f.name.startsWith(dir)).sort((a, b) => (a.name < b.name ? -1 : 1));
}
function renderCamRows(show, recNow) {
  const box = $('camRows');
  box.classList.toggle('hidden', !show);
  if (!show) return;
  // 止めたあとは、最後の 1 回のフォルダのファイル
  const rows = !recNow ? takeFiles().map(f => ({ id: f.name, name: f.name.split('/')[1], sub: [f.duration ? fmtSec(f.duration) : null, C.fmtBytes(f.size), T('rec.saved'), gapText(f.gapSeconds)].filter(Boolean).join(' · '), lim: '', file: f.name })) : camList().map(c => {
    const st = c.native || c.lastNative || {}, r = c.nativeRec, on = isOn(c), rec = isRec(c), lim = c.brief.limited;
    const sub = rec && !on ? [T('conn.reconnecting').replace('…', ''), T('cam.recOnPhone')]
      : rec ? [r ? C.fmtBytes(r.totalBytes) : null, st.pendingBytes > 5e6 ? T('stage.pending', { n: C.fmtBytes(st.pendingBytes) }) : T('rec.writing'), r && gapText(r.gapSeconds)]
      : [on ? camVia(c) : T('conn.reconnecting'), st.pendingBytes > 0 ? T('stage.pending', { n: C.fmtBytes(st.pendingBytes) }) : null];
    return { id: c.id, name: c.brief.device, sub: sub.filter(Boolean).join(' · '), lim: lim ? T('cam.limited', { q: `${C.RES_LABEL[lim.resolution] || lim.resolution} · ${lim.fps}fps` }) : '', join: on && !rec, file: rec && r ? r.fileName : null };
  });
  const local = !!S.info.local;
  const key = JSON.stringify([local, rows.map(r => [r.id, r.join, r.file])]);
  if (box._key !== key) {
    box._key = key; box.innerHTML = '';
    for (const r of rows) {
      const d = document.createElement('div');
      d.className = 'filerow'; d.innerHTML = '<div class="grow"><b></b><span></span><span class="lim"></span></div>';
      if (r.join || (r.file && local)) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'btn pill'; b.textContent = r.join ? T('cam.join') : $('revealBtn').textContent;
        b.onclick = r.join ? () => send({ type: 'record', action: 'start', phone: r.id }) : () => reveal(r.file);
        d.appendChild(b);
      }
      box.appendChild(d);
    }
  }
  rows.forEach((r, i) => {
    const [name, sub, lim] = box.children[i].querySelectorAll('b, span');
    name.textContent = name.title = r.name; sub.textContent = r.sub; lim.textContent = r.lim; lim.classList.toggle('hidden', !r.lim);
  });
}

// iPhone を追加
function addOpen() { return !$('addSheet').classList.contains('hidden'); }
function openAdd() { if (!$('connChip').disabled) { $('addSheet').classList.remove('hidden'); render(); $('addClose').focus(); } }
function closeAdd() {
  $('addSheet').classList.add('hidden');
  if ((S.server.native || {}).pairing) send({ type: 'pair-cancel' });
}
function renderAdd(n, adding) {
  // 数字の入力欄は、1 台でもつながっていれば「iPhone を追加」の中に出す
  const home = adding ? $('addPair') : $('wait');
  if ($('pairBox').parentElement !== home) home.prepend($('pairBox'));
  if (!adding && addOpen()) $('addSheet').classList.add('hidden');
  const full = camList().filter(isOn).length >= (S.server.maxPhones || 4);
  const list = n.pairing ? [] : n.addable || [], box = $('addList');
  const key = JSON.stringify([list, full, !!n.pairing]);
  if (box._key !== key) {
    box._key = key; box.innerHTML = '';
    for (const d of list) {
      const row = document.createElement('div');
      row.className = 'founditem';
      row.innerHTML = '<div class="grow"><b></b><span class="small muted"></span></div><button class="btn pill" type="button"></button>';
      row.querySelector('b').textContent = d.name;
      row.querySelector('span').textContent = d.via === 'usb' ? 'USB' : 'Wi-Fi';
      const b = row.querySelector('button');
      b.textContent = T('wait.connect'); b.disabled = full;
      b.onclick = () => { S.asked = true; send({ type: 'native-connect', ...(d.via === 'usb' ? { usb: d.usb } : { target: d.target }) }); };
      box.appendChild(row);
    }
    if (!list.length && !n.pairing && !full) { const p = document.createElement('p'); p.className = 'note'; p.textContent = T('cam.addNone'); box.appendChild(p); }
  }
  const e = n.addError;
  $('addErr').textContent = full ? T('err.maxPhones') : e ? (e.full ? T(e.key) : T('wifi.fail', { r: T(e.key, e.vars) })) : '';
}
$('connChip').onclick = openAdd;
$('addTile').onclick = openAdd;
$('addClose').onclick = closeAdd;
$('addSheet').addEventListener('click', e => { if (e.target === $('addSheet')) closeAdd(); });

// 名前のメニュー
function closeCamMenu() { $('camMenu').classList.add('hidden'); $('cmForm').classList.add('hidden'); $('cmRename').classList.remove('hidden'); $('camName').setAttribute('aria-expanded', 'false'); }
$('camName').onclick = () => {
  if (!$('camMenu').classList.contains('hidden')) return closeCamMenu();
  $('camMenu').classList.remove('hidden'); $('camName').setAttribute('aria-expanded', 'true');
};
document.addEventListener('pointerdown', e => { if (!$('camMenuBox').contains(e.target)) closeCamMenu(); });
$('cmRename').onclick = () => { $('cmRename').classList.add('hidden'); $('cmForm').classList.remove('hidden'); $('cmInput').value = (cur.brief || {}).device || ''; $('cmInput').focus(); $('cmInput').select(); };
$('cmForm').onsubmit = e => { e.preventDefault(); send({ type: 'set-name', phone: cur.id, name: $('cmInput').value }); closeCamMenu(); };
$('cmIdentify').onclick = () => { send({ type: 'identify', phone: cur.id }); closeCamMenu(); };
$('cmOff').onclick = () => { send({ type: 'native-disconnect', phone: cur.id }); closeCamMenu(); };
$('webcamBtn').onclick = () => send({ type: 'webcam', phone: cur.id });

connect();
render();
})();
