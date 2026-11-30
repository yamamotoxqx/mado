'use strict';
// Mado ビューアー (SPEC 9)。iPhone アプリのプレビュー (H.264) を WebCodecs で表示し、録画・設定を操作する。
// ?clean=1 は Webカメラ (OBS) 用のライブ映像だけの画面。
(() => {
const C = window.CamCommon;
const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const CLEAN = params.has('clean');
if (CLEAN) document.body.classList.add('clean');
const HAS_WEBCODECS = typeof window.VideoDecoder === 'function' && typeof window.EncodedVideoChunk === 'function';

const pv = $('pv');
// OBS 用の画面は、不透明・非同期描画にして表示までの遅れを減らす (対応していないブラウザーでは無視される)
const pvCtx = pv.getContext('2d', CLEAN ? { alpha: false, desynchronized: true } : undefined);

const S = {
  ws: null, ready: false, config: null, server: {}, native: null, nativeRec: null,
  offset: 0, offsetRtt: Infinity, info: {}, rot: 0, iphoneParamSent: false, files: [],
};

function send(obj) { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(obj)); }
function setConfig(patch) { send({ type: 'setConfig', patch }); }
let toastTimer = null;
function toast(msg, kind) {
  const t = $('toast'); t.textContent = msg; t.className = 'toast' + (kind ? ' ' + kind : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), 5000);
}

// iPhone アプリがつながっていれば 'native'、なければ null
function source() {
  return S.server.native && S.server.native.connected ? 'native' : null;
}
function nativeRecording() { return !!(S.native && S.native.recording); }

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
      $('recDir').textContent = m.recDir || '—';
      // ?iphone=<IP> で開かれたら、その iPhone につなぐ (iPhone の「共有」から開いたとき。SPEC 5)
      const want = params.get('iphone');
      if (want && !S.iphoneParamSent) {
        S.iphoneParamSent = true;
        const t = want.includes(':') ? want : `${want}:8765`;
        if (!m.native || m.native.target !== t) send({ type: 'native-connect', target: want });
        $('ip').value = want;
      }
      break;
    }
    case 'native-status':
      S.native = m.status;
      if (m.rec !== undefined) S.nativeRec = m.rec;
      if (m.status && m.status.error && m.status.error !== S.lastNativeErr) toast('iPhone: ' + m.status.error, 'err');
      S.lastNativeErr = m.status && m.status.error;
      break;
    case 'recordings-changed': loadRecordings(); break;
    case 'error': toast(m.message, 'err'); break;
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
    V.pending.set(h.pts, { recv: performance.now(), h });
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
    pv.width = frame.displayWidth; pv.height = frame.displayHeight; applyRotation();
  }
  pvCtx.drawImage(frame, 0, 0);
  frame.close();
  V.frames++;
  V.lastAt = performance.now();
  if (p) {
    // 遅れの目安 = iPhone の撮影→送信 (lat) + iPhone→サーバー (net = 往復の半分) + サーバー→この画面 + デコード + 描画 (約 1 フレーム)
    const transit = Math.max(0, Date.now() + S.offset - (p.h.st || Date.now()));
    const decode = performance.now() - p.recv;
    const total = (p.h.lat || 0) + (p.h.net || 0) + transit + decode + 8;
    V.lat = V.lat === null ? total : V.lat * 0.9 + total * 0.1;
  }
}
setInterval(() => { V.fps = V.frames; V.frames = 0; }, 1000);

// ------------------------------------------------------------------ 表示
const RES_LABEL = { '720p': '720p', '1080p': '1080p', '4k': '4K' };
function resLabel(w, h) { const s = Math.min(w, h); return s >= 2160 ? '4K' : s ? `${s}p` : '—'; }
function fmtSec(sec) { return C.fmtDuration((sec || 0) * 1000).replace(/^00:/, ''); }

function chip(el, cls, icon, text) {
  el.className = 'chip ' + cls;
  el.innerHTML = icon ? `<svg class="ic"><use href="#i-${icon}"/></svg>` : '';
  const s = document.createElement('span'); s.textContent = text; el.appendChild(s);
}

// セグメント。選択中の丸 (.thumb) は作り直さず、選択が変わると横にすべる
function segment(box, items, value, onPick, disabled) {
  const key = JSON.stringify([items, disabled]);
  if (box._key !== key) {
    box._key = key;
    for (const b of box.querySelectorAll('button')) b.remove();
    if (!box._thumb) { box._thumb = document.createElement('i'); box._thumb.className = 'thumb'; box.prepend(box._thumb); }
    for (const [v, label, dis] of items) {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = label; b.dataset.v = String(v);
      b.disabled = !!(disabled || dis);
      b.onclick = () => onPick(v);
      box.appendChild(b);
    }
  }
  const t = box._thumb;
  let on = null;
  for (const b of box.querySelectorAll('button')) {
    const sel = b.dataset.v === String(value);
    b.classList.toggle('on', sel);
    if (sel) on = b;
  }
  if (!on || !box.offsetWidth) { if (t) t.style.opacity = 0; return; }
  const first = !t._placed;
  t.style.transition = first ? 'none' : '';
  t.style.opacity = 1;
  t.style.left = on.offsetLeft + 'px';
  t.style.width = on.offsetWidth + 'px';
  t._placed = true;
}

// OBS 用の画面は映像以外を表示しないので、映像を出すかどうかだけ決める (DOM の組み立てや計算を省く)
function renderClean() {
  pv.classList.toggle('hidden', !source());
}

function render() {
  if (CLEAN) return renderClean();
  const src = source();
  const n = S.server.native || {};
  const st = S.native || {};
  const cfg = S.config || {};
  const live = src === 'native' && V.lastAt > 0 && performance.now() - V.lastAt < 3000;

  // ヘッダーの接続バッジ (SPEC 9)
  const cc = $('connChip');
  if (src === 'native') chip(cc, 'ok', 'check', `${n.device || 'iPhone'} · ${n.transport === 'usb' ? 'USB' : 'Wi-Fi'}`);
  else chip(cc, 'info', 'info', 'iPhone を待っています');

  // 映像
  pv.classList.toggle('hidden', src !== 'native');
  $('stage').classList.toggle('live', !!live);
  $('stage').classList.toggle('waiting', !src);
  // つながったが映像がまだ来ないあいだも、つなぎ方カードで「つながっています」を見せる
  const connWait = src === 'native' && !live && HAS_WEBCODECS && !V.err;
  $('wait').classList.toggle('hidden', !!src && !connWait);
  const msg = $('msg');
  if (src === 'native' && !live && !connWait) {
    // http の IP アドレスで開くと安全なコンテキストにならず、WebCodecs が無いのと同じになる
    msg.textContent = !window.isSecureContext ? 'この開き方では映像を出せません。Mado を動かしている PC で開いてください (http://localhost:8080/)。'
      : !HAS_WEBCODECS ? 'このブラウザでは映像を表示できません（WebCodecs 非対応）。Chrome・Edge・Safari の新しい版で開いてください。'
      : V.err ? `映像を表示できません: ${V.err}` : '映像を待っています…';
    msg.classList.remove('hidden');
  } else msg.classList.add('hidden');

  // 接続待ちの入力欄
  const ip = $('ip');
  const usb = n.usb || {};
  const viaUsb = !!(n.connected && n.transport === 'usb');
  if (document.activeElement !== ip && !ip.value && n.target && !viaUsb) ip.value = n.target.replace(/:8765$/, '');
  // 10 秒つながらなければ、サーバーが理由を付けてくる (n.error)。再試行は続く
  $('ipState').textContent = !src && n.target && !viaUsb ? n.error || `${n.target.replace(/:8765$/, '')} につないでいます…` : '';
  $('ipState').classList.toggle('err', !src && !!n.error && !viaUsb);
  // USB の欄は状態だけ (USB と Wi-Fi は常に両方待ち受けていて、先につながった方を使う。両方なら USB)
  // グレーアウト (.off) は本当に使えないとき (サーバーで USB を切っている) だけ。待機中は通常の濃さ
  const viaWifi = !!(n.connected && n.transport !== 'usb');
  $('waitTitle').textContent = connWait ? '映像を待っています' : 'iPhone の Mado を開いてください';
  $('waitSub').textContent = connWait ? 'iPhone から届くと、ここに映像が出ます。' : '開くと、ここに映像が出ます。';
  $('usbWay').classList.toggle('on', viaUsb);
  $('usbWay').classList.toggle('quiet', viaWifi);
  $('usbWay').classList.toggle('off', !!usb.disabled);
  $('usbIc').setAttribute('href', viaUsb ? '#i-check' : '#i-cable');
  $('usbSub').textContent = viaUsb ? 'USB でつながっています' : usb.disabled ? 'このPCでは USB を使わない設定です' : usb.missing ? 'USB でつなぐには、準備が必要です' : 'ケーブルを挿すと始まります';
  $('usbHelp').textContent = usb.missing && !usb.disabled ? usb.help || '' : '';
  $('wifiWay').classList.toggle('quiet', viaUsb);
  $('wifiWay').classList.toggle('on', viaWifi);
  $('wifiSub').textContent = viaWifi ? 'Wi-Fi でつながっています' : 'iPhone に出ている番号を入れます。';

  // 映像の上のバッジ
  const recNow = src === 'native' && nativeRecording();
  const startedAt = src === 'native' && st.recording ? st.recording.startedAt : null;
  const elapsed = startedAt ? C.fmtDuration(Date.now() - startedAt) : '00:00:00';
  $('recChip').classList.toggle('hidden', !recNow);
  $('recChipText').textContent = `録画中 ${elapsed}`;
  const a = src === 'native' ? st.actual || {} : {};
  $('fmtChip').classList.toggle('hidden', !a.width);
  $('fmtChip').textContent = a.width ? `${resLabel(a.width, a.height)} · ${Math.round(a.frameRate || 0)}fps` : '';
  $('thermChip').classList.toggle('hidden', !(src === 'native' && (st.thermal === 'serious' || st.thermal === 'critical')));
  const pend = pendingBytes(src);
  $('pendChip').classList.toggle('hidden', !(recNow || pend > 0));
  $('pendChip').textContent = `未送信 ${C.fmtBytes(pend)}`;

  // 操作バー
  const cams = lensList();
  const curCam = (n.cameras || []).find(c => c.id === (st.camera || cfg.nativeDeviceId));
  segment($('lensSeg'), (src === 'native' ? cams : [{ id: 'back-ultrawide', label: '超広角' }, { id: 'back-wide', label: '広角' }, { id: 'front', label: '前面' }])
    .map(c => [c.id, c.label]), st.camera || cfg.nativeDeviceId, id => setConfig({ nativeDeviceId: id }), src !== 'native');
  const hot = src === 'native' && (st.thermal === 'serious' || st.thermal === 'critical');
  const torchOk = src === 'native' && curCam && curCam.hasTorch && !hot;
  $('torchBtn').disabled = !torchOk;
  $('torchBtn').title = hot ? '高温のためライトは使えません' : 'ライト (L)';
  $('torchBtn').classList.toggle('on', !!(torchOk && st.torch));
  $('dimBtn').disabled = src !== 'native';
  $('dimBtn').classList.toggle('on', !!(src === 'native' && st.dimmed));
  $('rotBtn').disabled = !src;
  $('fsBtn').disabled = !src && !isImmersive();
  $('fsIcon').setAttribute('href', isImmersive() ? '#i-exitfull' : '#i-full');
  $('fsBtn').title = isImmersive() ? '全画面を解除 (F・Esc)' : '全画面 (F)';
  const rb = $('recBtn');
  rb.disabled = !src;
  rb.classList.toggle('on', recNow);
  $('recIcon').setAttribute('href', recNow ? '#i-stop' : '#i-circle');
  $('recLabel').textContent = recNow ? '録画停止' : '録画開始';

  // 映像の下: この画面の画質と遅れ
  let info = '';
  if (src === 'native' && live && pv.width) {
    info = `${resLabel(pv.width, pv.height)}・${V.fps}fps・${V.lat === null ? '—' : Math.round(V.lat / 10) * 10}ms`;
  }
  $('pvInfo').textContent = info;

  renderRecCard(src, elapsed);
  renderSettings(src, cfg, st, curCam);
}

// iPhone に残っている未送信の量
function pendingBytes(src) {
  return src === 'native' ? (S.native && S.native.pendingBytes) || 0 : 0;
}
// 操作バーに出すレンズ (iPhone が報告した単体レンズと前面。自動切替は iPhone の設定で選ぶ)
function lensList() { return ((S.server.native || {}).cameras || []).filter(c => c.id !== 'back-auto'); }

function renderRecCard(src, elapsed) {
  $('recTime').textContent = elapsed;
  let file = '—', got = 0, pending = 0, known = false;
  const r = S.nativeRec;
  if (r) { file = r.fileName; got = r.totalBytes || 0; known = true; }
  pending = (S.native && S.native.pendingBytes) || 0;
  $('recFile').textContent = file;
  $('recAmount').textContent = known || pending ? `${C.fmtBytes(got)} · 未送信 ${C.fmtBytes(pending)}` : '—';
  const total = got + pending;
  $('recMeter').style.width = total > 0 ? `${Math.round(got / total * 100)}%` : '0%';
}

function renderSettings(src, cfg, st, curCam) {
  if (!S.config) return;
  const locked = src === 'native' && nativeRecording();
  const crit = src === 'native' && st.thermal === 'critical';   // 高温 (critical) のあいだは 4K・60fps に上げられない
  segment($('resSeg'), [['720p', '720p'], ['1080p', '1080p'], ['4k', '4K', crit]], cfg.resolution, v => setConfig({ resolution: v }), locked);
  segment($('fpsSeg'), [[24, '24fps'], [30, '30fps'], [60, '60fps', crit]], cfg.fps, v => setConfig({ fps: v }), locked);

  const codecs = [['hevc', 'HEVC（容量が小さい）'], ['h264', 'H.264（互換性が高い）']];
  const cs = $('codecSel');
  if (!cs.options.length) C.fillSelect(cs, codecs, cfg.codec);
  if (document.activeElement !== cs) cs.value = codecs.some(c => c[0] === cfg.codec) ? cfg.codec : codecs[0][0];
  cs.disabled = locked;

  const sw = $('stabSw');
  sw.setAttribute('aria-checked', String(cfg.stabilization && cfg.stabilization !== 'off'));
  sw.disabled = locked;

  // 要求と実際の違い・このカメラで使えない組み合わせ
  const warn = [];
  if (src === 'native') {
    const want = `${cfg.resolution}${cfg.fps}`;
    const label = `${RES_LABEL[cfg.resolution] || cfg.resolution} · ${cfg.fps}fps`;
    if (curCam && Array.isArray(curCam.modes) && curCam.modes.length && !curCam.modes.includes(want)) warn.push(`${curCam.label}では ${label} は使えません。`);
    const a = st.actual || {};
    const wantShort = { '720p': 720, '1080p': 1080, '4k': 2160 }[cfg.resolution];
    if (a.width && (Math.min(a.width, a.height) !== wantShort || Math.round(a.frameRate || 0) !== cfg.fps)) {
      warn.push(`実際は ${resLabel(a.width, a.height)} · ${Math.round(a.frameRate || 0)}fps で撮っています。`);
    }
    if (a.seamless === false && curCam && curCam.position === 'back') warn.push('この形式では、背面レンズの切り替えで映像が一瞬止まります（ファイルは同じまま続きます）。');
  }
  $('modeWarn').textContent = warn.join(' ');
  $('modeWarn').classList.toggle('hidden', !warn.length);

  // ライブ映像の画質 (録画中も変えられる)。iPhone の設定と同じ
  // 録画中は 4K30 を選べない (エンコーダーの負荷が急に上がって録画が乱れないように)
  segment($('liveSeg'), [['1080p30', '1080p30'], ['1080p60', '1080p60'], ['4k30', '4K30', locked]], cfg.webcam || '1080p60', v => setConfig({ webcam: v }), false);
}
if (!CLEAN) setInterval(render, 500);   // OBS 用の画面は、状態が変わったとき (handle) だけ更新する
window.addEventListener('resize', () => { for (const b of document.querySelectorAll('.seg')) b._placed = false; render(); });

// 表示の回転 (表示だけ。録画には影響しない)
function applyRotation() {
  const stage = $('stage');
  const k = S.rot % 180 ? Math.min(stage.clientHeight / stage.clientWidth, stage.clientWidth / stage.clientHeight) : 1;
  const t = S.rot ? `rotate(${S.rot}deg) scale(${k})` : '';
  pv.style.transform = t;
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

// ------------------------------------------------------------------ キーボード
// R = 録画開始/停止 (停止は確認。もう一度 R か Enter で止める)、F = 全画面の切替、L = ライト、1〜4 = カメラ切替、Esc = 確認を閉じる (全画面の解除はブラウザー)。
// 入力欄・選択欄にフォーカスがあるとき、Ctrl/⌘/Alt つきのときは何もしない。
function typing(el) {
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
}
document.addEventListener('keydown', e => {
  if (CLEAN || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  const confirming = !$('stopConfirm').classList.contains('hidden');
  if (e.key === 'Escape') { if (confirming) { closeConfirm(); e.preventDefault(); } return; }
  if (typing(e.target) || typing(document.activeElement)) return;
  const src = source();
  const k = e.key.toLowerCase();
  if (confirming && (k === 'r' || e.key === 'Enter')) { e.preventDefault(); doStop(); return; }
  if (k === 'f') { if (src) { e.preventDefault(); toggleFullscreen(); } }
  else if (k === 'r') {
    if (!src) return;
    e.preventDefault();
    if (nativeRecording()) askStop(); else send({ type: 'record', action: 'start' });
  } else if (k === 'l') {
    const cur = (S.server.native || {}).cameras || [];
    const cam = cur.find(c => c.id === ((S.native && S.native.camera) || (S.config && S.config.nativeDeviceId)));
    const hotNow = S.native && (S.native.thermal === 'serious' || S.native.thermal === 'critical');
    if (src === 'native' && cam && cam.hasTorch && !hotNow) { e.preventDefault(); $('torchBtn').click(); }
  } else if (/^[1-4]$/.test(e.key)) {
    const c = lensList()[Number(e.key) - 1];
    if (src === 'native' && c) { e.preventDefault(); setConfig({ nativeDeviceId: c.id }); }
  }
});

// ------------------------------------------------------------------ 録画したファイル
async function loadRecordings() {
  try {
    S.files = await (await fetch('/api/recordings')).json();
    renderFiles();
  } catch { /* noop */ }
}
function renderFiles() {
  const box = $('files');
  box.innerHTML = '';
  if (!S.files.length) { box.innerHTML = '<p class="note">まだありません。</p>'; return; }
  for (const r of S.files.slice(0, 30)) {
    const d = document.createElement('div');
    d.className = 'item';
    const url = '/recordings/' + encodeURIComponent(r.name);
    const when = new Date(r.mtime);
    const meta = [C.fmtBytes(r.size), when.toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })];
    if (r.duration) meta.push(fmtSec(r.duration));
    if (r.active) meta.push('書き込み中');
    d.innerHTML = '<div class="name"></div><div class="meta"></div><div class="acts"><a target="_blank" rel="noopener">再生</a><a>保存</a></div>';
    d.querySelector('.name').textContent = r.name;
    d.querySelector('.meta').textContent = meta.join(' · ');
    const [play, dl] = d.querySelectorAll('a');
    play.href = url; dl.href = url + '?download=1';
    if (r.json) {
      const j = document.createElement('a');
      j.textContent = '撮影の記録 (json)';
      j.href = '/recordings/' + encodeURIComponent(r.json) + '?download=1';
      d.querySelector('.acts').appendChild(j);
    }
    box.appendChild(d);
  }
}
setInterval(() => { if (nativeRecording() || S.files.some(f => f.active)) loadRecordings(); }, 5000);

// ------------------------------------------------------------------ 操作
$('recBtn').onclick = () => {
  send({ type: 'record', action: nativeRecording() ? 'stop' : 'start' });
};
$('torchBtn').onclick = () => setConfig({ torch: !(S.native && S.native.torch) });
$('dimBtn').onclick = () => send({ type: 'dim', on: !(S.native && S.native.dimmed) });
$('rotBtn').onclick = () => { S.rot = (S.rot + 90) % 360; applyRotation(); };
$('fsBtn').onclick = toggleFullscreen;
$('codecSel').onchange = e => setConfig({ codec: e.target.value });
$('stabSw').onclick = () => setConfig({ stabilization: S.config && S.config.stabilization !== 'off' ? 'off' : 'standard' });
$('ipForm').onsubmit = e => {
  e.preventDefault();
  const v = $('ip').value.trim();
  if (v) send({ type: 'native-connect', target: v });
};
$('copyBtn').onclick = async () => {
  const u = $('obsUrl');
  try { await navigator.clipboard.writeText(u.value); toast('コピーしました', 'ok'); }
  catch {
    u.select();
    let done = false;
    try { done = document.execCommand('copy'); } catch { /* noop */ }
    if (done) toast('コピーしました', 'ok'); else toast('コピーできませんでした。URL を選んでコピーしてください', 'err');
  }
};
$('openDir').onclick = async () => {
  const r = await fetch('/api/open-folder', { method: 'POST' }).catch(() => null);
  if (!r || !r.ok) toast('フォルダはこの PC で開いたときだけ開けます');
};
// 表示が止まったまま (キーフレームを取りこぼした) ならもう一度頼む
setInterval(() => { if (source() === 'native' && V.needKey) send({ type: 'keyframe' }); }, 2000);

fetch('/api/info').then(r => r.json()).then(info => {
  S.info = info;
  const base = info.local && info.httpPort ? `http://localhost:${info.httpPort}` : location.origin;
  $('obsUrl').value = `${base}/viewer?clean=1`;
  $('openDir').classList.toggle('hidden', !info.local);
}).catch(() => {});

connect();
render();
})();
