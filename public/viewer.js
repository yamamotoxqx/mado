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

const pv = $('pv');
// OBS 用の画面は、不透明・非同期描画にして表示までの遅れを減らす (対応していないブラウザーでは無視される)
const pvCtx = pv.getContext('2d', CLEAN ? { alpha: false, desynchronized: true } : undefined);

const S = {
  ws: null, ready: false, config: null, server: {}, native: null, nativeRec: null,
  offset: 0, offsetRtt: Infinity, info: {}, rot: 0, iphoneParamSent: false, files: [],
  // 切断したときに最後のフレームをぼかして残すための状態 (SPEC 9)
  everLive: false,      // このページで一度でも映像が出た
  frameSinceConn: false, // 今の接続になってから映像が届いた
  wasConnected: false,
  lostAt: 0,            // iPhone と切れた時刻
  lastNative: null,     // 切れる前の iPhone の状態 (録画中の経過時間・未送信を出し続ける)
};

function send(obj) { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(obj)); }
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
  const now = !!source();
  if (now === S.wasConnected) return;
  S.wasConnected = now;
  S.frameSinceConn = false;
  if (!now) { S.lostAt = Date.now(); if (zoom) zoom.stop(); }
}

// ------------------------------------------------------------------ 接続
function connect() {
  const ws = new WebSocket(C.wsUrl('/ws'));
  S.ws = ws; ws.binaryType = 'arraybuffer';
  ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', role: 'viewer' }));
  ws.onmessage = e => {
    if (typeof e.data !== 'string') return onBinary(e.data);
    handle(JSON.parse(e.data));
  };
  ws.onclose = () => {
    S.ready = false; resetDecoder();
    // サーバーと切れたあいだも iPhone とは切れているものとして出す
    if (S.server.native) S.server = { ...S.server, native: { ...S.server.native, connected: false } };
    if (S.native) S.lastNative = S.native;
    S.native = null;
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
    case 'config': S.config = m.config; break;
    case 'server': {
      S.server = m;
      if (!CLEAN) T.watch(m.lang);   // 言語の設定が変わったら読み込み直す (OBS 用の画面は文字が無いのでそのまま)
      syncConnection();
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
    case 'native-status':
      if (m.status) S.lastNative = m.status;
      else if (S.native) S.lastNative = S.native;
      S.native = m.status;
      if (m.rec !== undefined) S.nativeRec = m.rec;
      if (m.status && m.status.error && m.status.error !== S.lastNativeErr) toast(T('err.iphone', { err: m.status.error }), 'err');
      S.lastNativeErr = m.status && m.status.error;
      if (zoom && m.status && m.status.zoom) zoom.setState(m.status.zoom);
      break;
    case 'zoom-state': if (zoom) zoom.setState({ factor: m.factor }); return;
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
const V = { dec: null, codec: '', w: 0, h: 0, needKey: true, pending: new Map(), frames: 0, fps: 0, lat: null, lastAt: 0, err: '' };
const td = new TextDecoder();

function onBinary(buf) {
  if (new Uint8Array(buf)[0] === 0x03) onH264(buf);
}

function resetDecoder() {
  if (V.dec && V.dec.state !== 'closed') { try { V.dec.close(); } catch { /* noop */ } }
  V.dec = null; V.codec = ''; V.needKey = true; V.pending.clear();
}

function setupDecoder(h) {
  resetDecoder();
  try {
    const dec = new VideoDecoder({
      output: onFrame,
      error: e => { V.err = e.message; resetDecoder(); send({ type: 'keyframe' }); },
    });
    dec.configure({ codec: h.codec, codedWidth: h.width, codedHeight: h.height, optimizeForLatency: true });
    V.dec = dec; V.codec = h.codec; V.w = h.width; V.h = h.height; V.err = '';
  } catch (e) { V.err = e.message; V.dec = null; }
}

function onH264(buf) {
  if (!HAS_WEBCODECS) { V.err = 'webcodecs'; return; }
  const n = new DataView(buf).getUint32(1);
  let h; try { h = JSON.parse(td.decode(new Uint8Array(buf, 5, n))); } catch { return; }
  const data = new Uint8Array(buf, 5 + n);
  if (h.key && (!V.dec || V.dec.state === 'closed' || V.codec !== h.codec || V.w !== h.width || V.h !== h.height)) setupDecoder(h);
  if (!V.dec || V.dec.state !== 'configured') return;
  if (!h.key && V.needKey) return;
  // デコードが追いつかないときは捨てて次のキーフレームを待つ (遅延を貯めない)
  if (V.dec.decodeQueueSize > 2) { V.needKey = true; send({ type: 'keyframe' }); return; }
  V.needKey = false;
  if (!CLEAN) {   // 遅延の目安の計測 (OBS 用の画面では不要)
    // サーバー→この画面は受け取った時点で測る (デコードの時間を二重に数えないように)
    V.pending.set(h.pts, { recv: performance.now(), transit: Math.max(0, Date.now() + S.offset - (h.st || Date.now())), h });
    if (V.pending.size > 60) V.pending.delete(V.pending.keys().next().value);
  }
  try {
    V.dec.decode(new EncodedVideoChunk({ type: h.key ? 'key' : 'delta', timestamp: h.pts, data }));
  } catch (e) { V.err = e.message; V.needKey = true; send({ type: 'keyframe' }); }
}

function onFrame(frame) {
  const p = V.pending.get(frame.timestamp);
  V.pending.delete(frame.timestamp);
  if (pv.width !== frame.displayWidth || pv.height !== frame.displayHeight) {
    pv.width = frame.displayWidth; pv.height = frame.displayHeight; applyRotation(); if (!CLEAN) render();
  }
  pvCtx.drawImage(frame, 0, 0);
  frame.close();
  V.frames++;
  V.lastAt = performance.now();
  // つながり直して最初のフレームが来たら、ぼかしを外す (CSS で 0.3 秒)
  const first = !S.frameSinceConn || !S.everLive;
  S.everLive = true; S.frameSinceConn = true;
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
V.parts = {};
// 5 秒ごとに遅れの内訳をサーバーへ (サーバーは MADO_LOG_LATENCY=1 のときだけログに書く)
if (!CLEAN) setInterval(() => {
  if (V.lat === null || !V.lastAt || performance.now() - V.lastAt > 3000) return;
  const r = v => Math.round(v);
  const st = { total: r(V.lat), lat: r(V.parts.lat), net: r(V.parts.net), transit: r(V.parts.transit), decode: r(V.parts.decode),
    fps: V.fps, size: `${pv.width}x${pv.height}`, where: IN_APP ? 'app' : 'browser', clockRtt: r(S.offsetRtt) };
  send({ type: 'stats', latency: st });
  if (params.has('debug')) console.log('[Mado] 遅れの内訳', JSON.stringify(st));
}, 5000);
setInterval(() => { V.fps = V.frames; V.frames = 0; }, 1000);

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
  if (src === 'native') chip(cc, 'ok', 'check', T('conn.via', { name: n.device || 'iPhone', via: n.transport === 'usb' ? 'USB' : 'Wi-Fi' }));
  else if (lost && !lostLong) chip(cc, 'info', '', T('conn.reconnecting'));
  else chip(cc, 'info', 'info', T('conn.waiting'));

  // 映像。切断中は最後のフレームをぼかして残す
  pv.classList.toggle('hidden', !src && !S.everLive);
  $('stage').classList.toggle('live', !!live || S.everLive);
  $('stage').classList.toggle('blur', blurred);
  $('stage').classList.toggle('waiting', !src && !S.everLive);
  $('stage').classList.toggle('lostlong', lostLong);
  $('lostChip').classList.toggle('hidden', !blurred || lostLong);
  $('lostText').textContent = src ? T('stage.waitingVideo') : T('conn.reconnecting');
  // つながったが映像がまだ来ないあいだも、つなぎ方カードで「つながっています」を見せる (一度映像が出たあとは、ぼかしの上のチップで出す)
  renderGuide(!!live && !blurred);
  const connWait = src === 'native' && !live && HAS_WEBCODECS && !V.err && !S.everLive;
  $('wait').classList.toggle('hidden', !((!src && (!S.everLive || lostLong)) || connWait));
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
  S.recNow = recNow;
  const startedAt = recNow ? st.recording.startedAt : null;
  const elapsed = startedAt ? C.fmtDuration(Date.now() - startedAt) : '00:00:00';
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
  rb.disabled = !src && !recNow;
  rb.title = rb.disabled ? T('err.notConnected') : T('bar.recTitle');
  rb.classList.toggle('on', recNow);
  $('recIcon').setAttribute('href', recNow ? '#i-stop' : '#i-circle');
  $('recLabel').textContent = recNow ? T('bar.recStop') : T('bar.recStart');

  // 映像の下: この画面の画質と遅れ (切断中は出さない)
  let info = '';
  if (src === 'native' && live && pv.width) {
    info = `${C.resLabel(pv.width, pv.height)} · ${V.fps}fps · ${V.lat === null ? '—' : Math.round(V.lat / 10) * 10}ms`;
  }
  $('pvInfo').textContent = info;

  renderRecCard(recNow, elapsed, st);
  renderQuality(src, cfg, st);
}

// 接続待ちの案内 (USB / Wi-Fi のつなぎ方と、見つかった iPhone)
function renderWait(src, n, connWait) {
  const ip = $('ip');
  const usb = n.usb || {};
  // ペアリング中 (SPEC 4.1): つなぎ方の代わりに 6 桁の入力を出す
  const pair = !n.connected && n.pairing && (n.pairing.stage !== 'connecting' || n.pairing.error) ? n.pairing : null;
  $('pairBox').classList.toggle('hidden', !pair);
  $('ways').classList.toggle('hidden', !!pair);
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
  if (n.connected || pair) S.asked = false;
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
function renderRecCard(recNow, elapsed, st) {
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
  $('fileRow').classList.toggle('hidden', !file);
  $('noFile').classList.toggle('hidden', !!file);
  $('fileName').textContent = file || '';
  $('fileName').title = file || '';   // 省略したときに全体を読めるように
  $('fileSub').textContent = sub;
  $('fileRow').dataset.name = file || '';
  // 「表示」「フォルダを開く」は Mado を動かしている PC で開いたときだけ使える
  $('revealBtn').classList.toggle('hidden', !local);
  $('openDir').classList.toggle('hidden', !local);

  const got = r ? r.totalBytes || 0 : 0;
  const pending = st.pendingBytes || 0;
  $('amountBox').classList.toggle('hidden', !recNow);
  $('recAmount').textContent = T('rec.amount', { got: C.fmtBytes(got), pending: C.fmtBytes(pending) });
  const total = got + pending;
  $('recMeter').style.width = total > 0 ? `${Math.round(got / total * 100)}%` : '0%';
  // ほかの PC から開いたときは、手元で保存できるように一覧を出す
  $('filesCard').classList.toggle('hidden', local || !S.info.httpPort);
}

function renderQuality(src, cfg, st) {
  if (!S.config) return;
  const locked = src === 'native' && nativeRecording() ? T('q.locked') : false;
  const crit = src === 'native' && st.thermal === 'critical' ? T('s.hot') : false;   // 高温 (critical) のあいだは 4K・60fps に上げられない
  C.segment($('resSeg'), [['720p', '720p'], ['1080p', '1080p'], ['4k', '4K', crit]], cfg.resolution, v => setConfig({ resolution: v }), locked);
  C.segment($('fpsSeg'), [[24, '24fps'], [30, '30fps'], [60, '60fps', crit]], cfg.fps, v => setConfig({ fps: v }), locked);
  // ライブ映像 (録画中も変えられる)。選択は選んでいた画質のまま、自動で下げているときは下に「いつ元に戻るか」(SPEC 3.4)
  const wifi = src === 'native' && (S.server.native || {}).transport !== 'usb';
  const ls = { wifi, recording: !!locked, hot: src === 'native' && (st.thermal === 'serious' || st.thermal === 'critical') };
  const q = cfg.webcam || '1080p60';
  // 4K30 は有線で録画していないときだけ選べる。1080p60 は Wi-Fi で録画中は選べない
  C.segment($('liveSeg'), [['1080p30', '1080p30'], ['1080p60', '1080p60', wifi && locked ? T('err.wifiRec60') : false], ['4k30', '4K30', wifi ? T('err.wifi4k') : locked ? T('q.liveLocked') : false]], q, v => setConfig({ webcam: v }), false);
  // 設定ウィンドウで 720p にしているときは、3 つとも選ばれていない表示にして「いまは 720p60」
  const other = !['1080p30', '1080p60', '4k30'].includes(q);
  $('liveNow').textContent = C.liveNote(q, ls) || (other ? T('q.liveNow', { q: C.webcamLabel(q) }) : '');
  $('liveNow').classList.toggle('hidden', !$('liveNow').textContent);
  const warn = src === 'native' ? C.modeWarnings(cfg, st, (S.server.native || {}).cameras) : [];
  $('modeWarn').textContent = warn.join(' ');
  $('modeWarn').classList.toggle('hidden', !warn.length);
}
if (!CLEAN) setInterval(render, 500);   // OBS 用の画面は、状態が変わったとき (handle) と映像が戻ったときだけ更新する
window.addEventListener('resize', () => { for (const b of document.querySelectorAll('.seg')) b._placed = false; render(); });

// 表示の回転 (表示だけ。録画には影響しない)
function applyRotation() {
  const stage = $('stage');
  const k = S.rot % 180 ? Math.min(stage.clientHeight / stage.clientWidth, stage.clientWidth / stage.clientHeight) : 1;
  const t = S.rot ? `rotate(${S.rot}deg) scale(${k})` : '';
  pv.style.transform = t;
  $('guide').style.transform = t;
  $('guide').style.setProperty('--k', k);   // 縮めても線の太さは同じ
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
  if (canZoom() && !sheetOpen() && !typing(e.target) && !typing(document.activeElement) && zoom.key(e)) return e.preventDefault();
  if (e.repeat) return;
  const confirming = !$('stopConfirm').classList.contains('hidden');
  if (e.key === 'Escape') {
    if (confirming) { closeConfirm(); e.preventDefault(); } else if (sheetOpen()) { closeSettings(); e.preventDefault(); }
    return;
  }
  if (sheetOpen()) return;
  if (typing(e.target) || typing(document.activeElement)) return;
  const src = source();
  const k = e.key.toLowerCase();
  if (confirming && (k === 'r' || e.key === 'Enter')) { e.preventDefault(); doStop(); return; }
  if (k === 'f') { if (src || isLost()) { e.preventDefault(); toggleFullscreen(); } }
  else if (k === 'r') {
    if (!src && !S.recNow) return;   // 切れていても録画中なら止められる
    e.preventDefault();
    if (S.recNow) askStop(); else send({ type: 'record', action: 'start' });
  } else if (k === 'l') {
    if (src === 'native' && !$('torchBtn').disabled) { e.preventDefault(); $('torchBtn').click(); }
  } else if (/^[1-4]$/.test(e.key)) {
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
    const url = '/recordings/' + encodeURIComponent(r.name);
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
  const r = await fetch('/api/open-folder', { method: 'POST' }).catch(() => null);
  if (!r || !r.ok) toast(T('rec.onlyHere'));
};
$('revealBtn').onclick = async () => {
  const name = $('fileRow').dataset.name;
  if (!name) return;
  const r = await fetch('/api/reveal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) }).catch(() => null);
  if (!r || !r.ok) toast(T('rec.revealFail'), 'err');
};
// 表示が止まったまま (キーフレームを取りこぼした) ならもう一度頼む
setInterval(() => { if (source() === 'native' && V.needKey) send({ type: 'keyframe' }); }, 2000);

if (!CLEAN) {
  fetch('/api/info').then(r => r.json()).then(info => { S.info = info; render(); }).catch(() => {});
}

connect();
render();
})();
