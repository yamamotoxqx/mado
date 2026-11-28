'use strict';
(() => {
const C = window.CamCommon;
const $ = id => document.getElementById(id);
const video = $('remote');
const canvas = $('jpeg');
const ctx2d = canvas.getContext('2d');
const params = new URLSearchParams(location.search);
const CLEAN = params.has('clean');
if (CLEAN) { document.body.classList.add('clean'); video.muted = false; }

const S = { ws: null, ready: false, config: null, status: null, server: {}, iceServers: [], pc: null, camId: null, lastStats: null, native: null };

function send(obj) { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(obj)); }
function setConfig(patch) { send({ type: 'setConfig', patch }); }
function showErr(msg) {
  const b = $('errBox'); b.textContent = msg; b.classList.remove('hidden');
  clearTimeout(showErr._t); showErr._t = setTimeout(() => b.classList.add('hidden'), 6000);
}

// ------------------------------------------------------------------ 接続
function connect() {
  const ws = new WebSocket(C.wsUrl('/ws'));
  S.ws = ws; ws.binaryType = 'blob';
  ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', role: 'viewer' }));
  ws.onmessage = e => {
    if (typeof e.data !== 'string') return onJpeg(e.data);
    handle(JSON.parse(e.data));
  };
  ws.onclose = () => {
    S.ready = false; $('srvDot').className = 'dot bad';
    closePc(); setTimeout(connect, 1500);
  };
}

function handle(m) {
  switch (m.type) {
    case 'welcome':
      S.ready = true; S.config = m.config; S.iceServers = m.iceServers || [];
      $('srvDot').className = 'dot ok';
      renderConfig(); loadRecordings();
      break;
    case 'config': S.config = m.config; renderConfig(); break;
    case 'server':
      S.server = m;
      $('viewerCount').textContent = `視聴 ${m.viewers}`;
      $('ffmpegInfo').textContent = m.ffmpeg ? 'ffmpeg ✓' : 'ffmpeg なし';
      $('recDir').textContent = `保存先: ${m.recDir}`;
      renderStatus(); renderNative();
      break;
    case 'native-status': S.native = m.status; renderNative(); break;
    case 'status':
      S.status = m.status;
      if (!m.status) closePc();
      renderStatus(); renderConfig();
      break;
    case 'signal': onSignal(m.from, m.data); break;
    case 'recordings-changed': loadRecordings(); break;
    case 'error': showErr(m.message); break;
  }
}

// ------------------------------------------------------------------ WebRTC 受信
function closePc() { if (S.pc) { S.pc.close(); S.pc = null; } }

async function onSignal(from, data) {
  try {
    if (data.sdp && data.sdp.type === 'offer') {
      closePc();
      S.camId = from;
      const pc = new RTCPeerConnection({ iceServers: S.iceServers });
      S.pc = pc;
      pc.ontrack = e => {
        // 遅延をできるだけ小さく
        try { if ('jitterBufferTarget' in e.receiver) e.receiver.jitterBufferTarget = 0; } catch { /* noop */ }
        try { e.receiver.playoutDelayHint = 0; } catch { /* noop */ }
        if (video.srcObject !== e.streams[0]) { video.srcObject = e.streams[0]; video.play().catch(() => {}); }
      };
      pc.onicecandidate = e => { if (e.candidate) send({ type: 'signal', to: from, data: { candidate: e.candidate.toJSON() } }); };
      pc.onconnectionstatechange = () => renderStatus();
      await pc.setRemoteDescription(data.sdp);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      send({ type: 'signal', to: from, data: { sdp: pc.localDescription.toJSON ? pc.localDescription.toJSON() : pc.localDescription } });
    } else if (data.candidate && S.pc) {
      await S.pc.addIceCandidate(data.candidate).catch(() => {});
    }
  } catch (e) { showErr('WebRTC: ' + e.message); }
}

// 受信統計 (解像度・fps・ビットレート)
setInterval(async () => {
  if (!S.config) return;
  if (S.config.previewMode === 'jpeg') {
    const now = performance.now();
    const dt = (now - (jpegStat.t || now)) / 1000 || 1;
    $('statPill').textContent = `JPEG ${canvas.width}×${canvas.height} ${Math.round(jpegStat.frames / dt)}fps ${(jpegStat.bytes * 8 / dt / 1e6).toFixed(1)}Mbps`;
    jpegStat = { t: now, frames: 0, bytes: 0 };
    return;
  }
  if (!S.pc) { $('statPill').textContent = '—'; return; }
  try {
    const stats = await S.pc.getStats();
    let v = null;
    stats.forEach(r => { if (r.type === 'inbound-rtp' && r.kind === 'video') v = r; });
    if (!v) return;
    const prev = S.lastStats;
    let mbps = 0;
    if (prev && v.timestamp > prev.timestamp) mbps = (v.bytesReceived - prev.bytesReceived) * 8 / ((v.timestamp - prev.timestamp) / 1000) / 1e6;
    S.lastStats = { timestamp: v.timestamp, bytesReceived: v.bytesReceived };
    const delay = v.jitterBufferEmittedCount ? Math.round(v.jitterBufferDelay / v.jitterBufferEmittedCount * 1000) : null;
    $('statPill').textContent = `WebRTC ${v.frameWidth || '?'}×${v.frameHeight || '?'} ${Math.round(v.framesPerSecond || 0)}fps ${mbps.toFixed(1)}Mbps` + (delay !== null ? ` バッファ${delay}ms` : '');
  } catch { /* noop */ }
}, 1000);

// ------------------------------------------------------------------ JPEG 受信
let jpegBusy = false, jpegNext = null, jpegStat = { t: 0, frames: 0, bytes: 0 };
function onJpeg(blob) {
  jpegStat.frames++; jpegStat.bytes += blob.size;
  if (jpegBusy) { jpegNext = blob; return; } // 最新フレームだけ描画
  drawJpeg(blob);
}
async function drawJpeg(blob) {
  jpegBusy = true;
  try {
    const bmp = await createImageBitmap(blob);
    if (canvas.width !== bmp.width || canvas.height !== bmp.height) { canvas.width = bmp.width; canvas.height = bmp.height; }
    ctx2d.drawImage(bmp, 0, 0); bmp.close && bmp.close();
  } catch { /* noop */ }
  jpegBusy = false;
  if (jpegNext) { const b = jpegNext; jpegNext = null; drawJpeg(b); }
}

// ------------------------------------------------------------------ 描画
function renderStatus() {
  const st = S.status;
  const camOn = !!(st && st.started);
  $('camDot').className = 'dot ' + (camOn ? 'ok' : st ? 'warn' : 'bad');
  $('camText').textContent = camOn ? 'カメラ送信中' : st ? 'カメラ待機中 (開始前)' : 'カメラ未接続';
  const mode = S.config ? S.config.previewMode : 'webrtc';
  video.classList.toggle('hidden', mode !== 'webrtc');
  canvas.classList.toggle('hidden', mode !== 'jpeg');
  const hasPicture = camOn && (mode === 'jpeg' ? jpegStat.frames > 0 || canvas.width > 300 : S.pc && S.pc.connectionState === 'connected');
  $('placeholder').classList.toggle('hidden', !!hasPicture);
  if (camOn && !hasPicture && mode === 'webrtc' && S.pc && S.pc.connectionState === 'failed') {
    $('placeholder').innerHTML = 'WebRTC で接続できませんでした。<br><span class="small">同じネットワークか確認するか、「方式」を JPEG 中継に変えてください。</span>';
  } else if (!hasPicture && !camOn && S.server.native && S.server.native.connected) {
    // iPhone アプリ (ネイティブ) の映像表示はフェーズ 2
    $('placeholder').innerHTML = 'iPhone アプリと接続中<br><span class="small">録画は iPhone の「録画開始」で PC に保存されます。この画面での映像表示は準備中です。</span>';
  } else if (!hasPicture) {
    $('placeholder').innerHTML = camOn ? '映像を受信中…' : 'カメラの接続を待っています…<br><span class="small">iPhone で /camera を開き「カメラを開始」をタップしてください</span>';
  }

  const rec = st && st.recording;
  $('recBtn').disabled = !camOn;
  $('recBtn').classList.toggle('on', !!rec);
  $('recLabel').textContent = rec ? '録画停止' : '録画開始';
  $('recBadge').classList.toggle('hidden', !rec);
  if (rec) {
    const t = C.fmtDuration(Date.now() - rec.sessionStartedAt);
    $('recTime').textContent = t; $('recBadgeTime').textContent = t;
    const codec = (rec.mimeType || '').replace(/^video\//, '');
    $('recDetail').textContent = `part${rec.segment} · ${codec} · ${(rec.bitrate / 1e6).toFixed(0)}Mbps · ${st.actual.width}×${st.actual.height}`;
  } else {
    $('recTime').textContent = '00:00:00';
    $('recDetail').textContent = camOn ? `停止中 · カメラ ${st.actual.width || '?'}×${st.actual.height || '?'} ${Math.round(st.actual.frameRate || 0)}fps` : '停止中';
  }
  const ups = (st && st.uploads) || [];
  $('uploads').innerHTML = '';
  for (const u of ups) {
    const d = document.createElement('div');
    const state = u.done ? '✓ 保存完了' : u.pending > 0 ? `送信待ち ${C.fmtBytes(u.pending)}${u.connected ? '' : ' (再接続中)'}` : u.ended ? '確定中…' : '送信中';
    d.textContent = `${u.fileName || '(準備中)'} — ${C.fmtBytes(u.total)} · ${state}`;
    if (u.pending > 300e6) d.style.color = 'var(--rec)';
    $('uploads').appendChild(d);
  }
  if (st && st.error) showErr('カメラ側: ' + st.error);
}
setInterval(renderStatus, 1000);

function renderConfig() {
  const cfg = S.config; if (!cfg) return;
  const st = S.status || {};
  const devices = st.devices || [];
  const devEntries = [['', '自動 (背面)'], ...devices.map((d, i) => [d.deviceId, C.cameraLabel(d.label, i)])];
  if (cfg.deviceId && !devices.some(d => d.deviceId === cfg.deviceId)) devEntries.push([cfg.deviceId, '(前回のカメラ)']);
  C.fillSelect($('deviceSel'), devEntries, cfg.deviceId);
  C.fillSelect($('resSel'), Object.entries(C.RESOLUTIONS).map(([k, v]) => [k, v.label]), cfg.resolution);
  C.fillSelect($('fpsSel'), C.FPS.map(f => [f, `${f} fps`]), cfg.fps);
  const cs = st.codecs || {};
  C.fillSelect($('codecSel'), Object.entries(C.CODECS).map(([k, v]) => [k, k === 'auto' || cs[k] !== false ? v : `${v} (非対応)`, k !== 'auto' && cs[k] === false]), cfg.codec);
  if (document.activeElement !== $('brInput')) $('brInput').value = cfg.recBitrate;
  $('brInput').placeholder = `自動: ${C.autoBitrate(cfg.resolution, cfg.fps)}`;
  $('audioChk').checked = cfg.audio;
  $('modeSel').value = cfg.previewMode;
  C.fillSelect($('phSel'), C.PREVIEW_HEIGHTS.map(h => [h, `${h}p`]), cfg.previewHeight);
  C.fillSelect($('pfSel'), C.PREVIEW_FPS.map(f => [f, `${f} fps`]), cfg.previewFps);
  if (document.activeElement !== $('pbInput')) $('pbInput').value = cfg.previewBitrate;
  if (document.activeElement !== $('jqInput')) $('jqInput').value = cfg.jpegQuality;
  $('pbField').classList.toggle('hidden', cfg.previewMode !== 'webrtc');
  $('jqField').classList.toggle('hidden', cfg.previewMode !== 'jpeg');

  const a = st.actual || {};
  const want = C.RESOLUTIONS[cfg.resolution];
  const warn = $('actualWarn');
  if (st.started && a.width && want && (Math.max(a.width, a.height) < want.w || Math.round(a.frameRate || 0) < cfg.fps - 1)) {
    warn.textContent = `要求 ${want.w}×${want.h} ${cfg.fps}fps → 実際 ${a.width}×${a.height} ${Math.round(a.frameRate || 0)}fps。このカメラ・Safari ではこの組み合わせに対応していません。`;
    warn.classList.remove('hidden');
  } else warn.classList.add('hidden');
  const c = st.caps || {};
  $('capsInfo').textContent = c.width ? `選択中カメラの上限: ${c.width}×${c.height}${c.frameRate ? ` / 最大 ${Math.round(c.frameRate)}fps` : ''}` : '';
}

async function loadRecordings() {
  try {
    const list = await (await fetch('/api/recordings')).json();
    const box = $('recList'); box.innerHTML = '';
    if (!list.length) { box.innerHTML = '<div class="muted">なし</div>'; return; }
    for (const r of list.slice(0, 50)) {
      const d = document.createElement('div');
      const url = '/recordings/' + encodeURIComponent(r.name);
      d.innerHTML = `<div class="name"></div><div class="meta"></div><div><a target="_blank">再生</a><a>ダウンロード</a></div>`;
      d.querySelector('.name').textContent = r.name;
      d.querySelector('.meta').textContent = `${C.fmtBytes(r.size)} · ${new Date(r.mtime).toLocaleString()}${r.active ? ' · 書き込み中' : ''}`;
      const [play, dl] = d.querySelectorAll('a');
      play.href = url; dl.href = url + '?download=1';
      box.appendChild(d);
    }
  } catch { /* noop */ }
}
setInterval(() => { if (S.status && S.status.uploads && S.status.uploads.some(u => !u.done)) loadRecordings(); }, 5000);

// iPhone アプリ (ネイティブカメラ) の状態
function renderNative() {
  const n = S.server.native || {};
  const st = S.native;
  const ip = $('nativeIp');
  if (document.activeElement !== ip && n.target && !ip.value) ip.value = n.target.replace(/:8765$/, '');
  $('nativeDot').className = 'dot ' + (n.connected ? 'ok' : n.target ? 'warn' : 'bad');
  $('nativeText').textContent = n.connected ? `接続中 · ${n.device || 'iPhone'}` : n.target ? `接続待ち (${n.target})` : '未設定';
  if (n.connected && st) {
    const a = st.actual || {};
    const rec = st.recording;
    const parts = [`${a.width || '?'}×${a.height || '?'} ${Math.round(a.frameRate || 0)}fps`, (st.codec || '').toUpperCase()];
    if (rec) parts.unshift(`録画中 ${C.fmtDuration(Date.now() - rec.startedAt)}`);
    parts.push(`未送信 ${C.fmtBytes(st.pendingBytes || 0)}`);
    $('nativeDetail').textContent = parts.filter(Boolean).join(' · ');
  } else $('nativeDetail').textContent = '';
}
setInterval(renderNative, 1000);
$('nativeBtn').onclick = () => send({ type: 'native-connect', target: $('nativeIp').value.trim() });
$('nativeIp').onkeydown = e => { if (e.key === 'Enter') $('nativeBtn').click(); };

// ------------------------------------------------------------------ 操作
$('recBtn').onclick = () => send({ type: 'record', action: S.status && S.status.recording ? 'stop' : 'start' });
$('deviceSel').onchange = e => {
  const d = ((S.status && S.status.devices) || []).find(d => d.deviceId === e.target.value);
  setConfig({ deviceId: e.target.value, facing: d && /front/i.test(d.label) ? 'user' : 'environment' });
};
$('resSel').onchange = e => setConfig({ resolution: e.target.value });
$('fpsSel').onchange = e => setConfig({ fps: Number(e.target.value) });
$('codecSel').onchange = e => setConfig({ codec: e.target.value });
$('brInput').onchange = e => setConfig({ recBitrate: Math.max(0, Math.min(200, Number(e.target.value) || 0)) });
$('audioChk').onchange = e => setConfig({ audio: e.target.checked });
$('modeSel').onchange = e => { closePc(); setConfig({ previewMode: e.target.value }); };
$('phSel').onchange = e => setConfig({ previewHeight: Number(e.target.value) });
$('pfSel').onchange = e => setConfig({ previewFps: Number(e.target.value) });
$('pbInput').onchange = e => setConfig({ previewBitrate: Math.max(0.1, Math.min(20, Number(e.target.value) || 1.5)) });
$('jqInput').onchange = e => setConfig({ jpegQuality: Math.max(0.1, Math.min(1, Number(e.target.value) || 0.6)) });
$('refreshBtn').onclick = () => { closePc(); send({ type: 'refreshPreview' }); };
$('fsBtn').onclick = () => { const el = $('stage'); (document.fullscreenElement ? document.exitFullscreen() : (el.requestFullscreen || el.webkitRequestFullscreen).call(el)); };
function renderMute() { $('muteBtn').textContent = video.muted ? '🔇 ミュート中' : '🔊 音声オン'; }
$('muteBtn').onclick = () => { video.muted = !video.muted; video.play().catch(() => {}); renderMute(); };
renderMute();
fetch('/api/info').then(r => r.json()).then(info => {
  $('obsUrl').textContent = info.httpPort > 0
    ? `http://localhost:${info.httpPort}/viewer?clean=1`
    : `https://localhost:${info.httpsPort}/viewer?clean=1`;
}).catch(() => {});

connect();
})();
