'use strict';
(() => {
const C = window.CamCommon;
const $ = id => document.getElementById(id);
const video = $('local');

const S = {
  ws: null, wsReady: false, replaced: false, myId: null,
  config: null, iceServers: [],
  started: false, stream: null, devices: [], actual: {}, caps: {},
  viewers: new Set(), peers: new Map(),
  recorder: null, recSession: null, segment: 0, uploads: [],
  wakeLock: null, applyChain: Promise.resolve(), lastError: '',
};

// ------------------------------------------------------------------ util
function toast(msg, ms = 2500) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}
function showError(e) {
  const msg = typeof e === 'string' ? e : `${e.name || 'Error'}: ${e.message || e}`;
  S.lastError = msg;
  console.error(msg);
  const box = $('sheetErr'); box.textContent = msg; box.classList.remove('hidden');
  toast(msg, 5000);
  send({ type: 'log', message: msg });
  sendStatus();
}
function send(obj) { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(obj)); }
function setConfig(patch) {
  if (!S.wsReady) return toast('サーバーに未接続です');
  send({ type: 'setConfig', patch });
}
function randomId() { return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10); }

// ------------------------------------------------------------------ サーバー接続
function connect() {
  const ws = new WebSocket(C.wsUrl('/ws'));
  S.ws = ws;
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', role: 'camera' }));
  ws.onmessage = e => { if (typeof e.data === 'string') handle(JSON.parse(e.data)); };
  ws.onclose = () => {
    S.wsReady = false; updateConn();
    closeAllPeers();
    if (!S.replaced) setTimeout(connect, 1500);
  };
}

function handle(msg) {
  switch (msg.type) {
    case 'welcome': {
      S.myId = msg.id; S.iceServers = msg.iceServers || []; S.wsReady = true;
      const prev = S.config; S.config = msg.config;
      updateConn(); renderControls();
      if (S.started && prev) {
        const changed = {};
        for (const k of Object.keys(S.config)) if (prev[k] !== S.config[k]) changed[k] = S.config[k];
        if (Object.keys(changed).length) queueApply(changed);
      }
      sendStatus();
      break;
    }
    case 'config':
      S.config = msg.config; renderControls();
      if (S.started) queueApply(msg.changed || {});
      break;
    case 'viewers':
      S.viewers = new Set(msg.ids); $('viewerPill').textContent = `視聴 ${S.viewers.size}`;
      reconcilePeers();
      break;
    case 'viewer-left':
      S.viewers.delete(msg.id); closePeer(msg.id); $('viewerPill').textContent = `視聴 ${S.viewers.size}`;
      break;
    case 'signal': onSignal(msg.from, msg.data); break;
    case 'refreshPreview': if (S.viewers.has(msg.viewerId)) createPeer(msg.viewerId); break;
    case 'record':
      if (msg.action === 'start') startRecording().catch(showError);
      else stopRecording().catch(showError);
      break;
    case 'replaced':
      S.replaced = true;
      stopEverything();
      document.body.innerHTML = '<div class="start-screen"><h2>別の端末がカメラとして接続しました</h2><p class="muted">このページでの送信は停止しました。</p><button onclick="location.reload()">このiPhoneで再開</button></div>';
      break;
  }
}

function updateConn() {
  $('connDot').className = 'dot ' + (S.wsReady ? 'ok' : 'bad');
  $('connText').textContent = S.wsReady ? 'サーバー接続中' : '再接続中…';
}

// ------------------------------------------------------------------ カメラ取得
function constraints(cfg, useDevice) {
  const r = C.RESOLUTIONS[cfg.resolution] || C.RESOLUTIONS['1080p'];
  const v = { width: { ideal: r.w }, height: { ideal: r.h }, frameRate: { ideal: cfg.fps } };
  const known = cfg.deviceId && S.devices.some(d => d.deviceId === cfg.deviceId);
  if (useDevice && cfg.deviceId && (known || !S.devices.length)) v.deviceId = { exact: cfg.deviceId };
  else v.facingMode = { ideal: cfg.facing || 'environment' };
  const a = cfg.audio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false } : false;
  return { video: v, audio: a };
}

function stopStream() {
  if (S.stream) for (const t of S.stream.getTracks()) { t.onended = null; t.stop(); }
  S.stream = null;
}

async function openStream() {
  stopStream(); // iPhone は同時に複数カメラを開けないので先に止める
  await new Promise(r => setTimeout(r, 150));
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints(S.config, true));
  } catch (e) {
    if (e.name === 'OverconstrainedError' || e.name === 'NotFoundError' || e.name === 'NotReadableError') {
      stream = await navigator.mediaDevices.getUserMedia(constraints(S.config, false));
    } else throw e;
  }
  S.stream = stream;
  video.srcObject = stream;
  video.play().catch(() => {});

  const vt = stream.getVideoTracks()[0];
  vt.onended = () => onTrackEnded();
  await tryBoostFps(vt);
  S.actual = vt.getSettings ? vt.getSettings() : {};
  S.caps = vt.getCapabilities ? vt.getCapabilities() : {};
  try {
    S.devices = (await navigator.mediaDevices.enumerateDevices())
      .filter(d => d.kind === 'videoinput').map(d => ({ deviceId: d.deviceId, label: d.label }));
  } catch { /* noop */ }
  // 要求と実際のずれを確認するため、少し待ってから再取得
  setTimeout(() => { if (S.stream === stream) { S.actual = vt.getSettings(); renderInfo(); sendStatus(); } }, 800);

  renderControls(); renderInfo();
  updatePeersTracks();
  restartJpegLoop();
  sendStatus();
}

// Safari は frameRate を ideal で頼むだけだと 30fps のフォーマットを選びがちなので、
// 足りないときは applyConstraints で min / exact を付けて取り直す
async function tryBoostFps(vt) {
  if (!vt.applyConstraints || !vt.getSettings) return;
  const want = S.config.fps;
  const got = () => Math.round(vt.getSettings().frameRate || 0);
  if (got() >= want - 1) return;
  const caps = vt.getCapabilities ? vt.getCapabilities() : {};
  if (caps.frameRate && caps.frameRate.max && caps.frameRate.max < want - 1) return;
  const r = C.RESOLUTIONS[S.config.resolution] || C.RESOLUTIONS['1080p'];
  const size = { width: { ideal: r.w }, height: { ideal: r.h } };
  const attempts = [
    { ...size, frameRate: { min: want - 1, ideal: want } },
    { ...size, frameRate: { exact: want } },
  ];
  for (const c of attempts) {
    try {
      await vt.applyConstraints(c);
      if (got() >= want - 1) return;
    } catch (e) { send({ type: 'log', message: `fps ${want} 取得失敗: ${e.name} ${e.message || ''}` }); }
  }
  try { await vt.applyConstraints(size); } catch { /* 元に戻す */ }
}

let endedTimer = null;
function onTrackEnded() {
  // 着信・アプリ切替などで iOS がカメラを止めた
  clearTimeout(endedTimer);
  endedTimer = setTimeout(async () => {
    if (!S.started || document.visibilityState !== 'visible') return;
    toast('カメラが停止したため再開します');
    const wasRec = !!S.recorder;
    try {
      if (wasRec) await stopRecording({ continuing: true });
      await openStream();
      if (wasRec) await startRecording({ continuing: true });
    } catch (e) { showError(e); }
  }, 500);
}

function queueApply(changed) {
  S.applyChain = S.applyChain.then(() => applyChanges(changed)).catch(showError);
}

async function applyChanges(changed) {
  const keys = Object.keys(changed);
  if (!keys.length) return;
  const needCapture = keys.some(k => ['deviceId', 'facing', 'resolution', 'fps', 'audio'].includes(k));
  const needSegment = S.recorder && (needCapture || keys.some(k => ['codec', 'recBitrate'].includes(k)));
  if (needSegment) await stopRecording({ continuing: true });
  if (needCapture) await openStream();
  if (needSegment) await startRecording({ continuing: true });
  if (keys.some(k => ['previewHeight', 'previewBitrate', 'previewFps'].includes(k))) tuneAllPeers();
  if (keys.includes('previewMode')) reconcilePeers();
  if (keys.some(k => ['previewMode', 'previewFps', 'previewHeight', 'jpegQuality'].includes(k))) restartJpegLoop();
  $('sheetErr').classList.add('hidden'); S.lastError = '';
  sendStatus();
}

// ------------------------------------------------------------------ WebRTC (低遅延プレビュー)
function previewEncoding() {
  const cfg = S.config;
  const w = S.actual.width || 1920, h = S.actual.height || 1080;
  const shortSide = Math.min(w, h);
  return {
    scaleResolutionDownBy: Math.max(1, shortSide / cfg.previewHeight),
    maxBitrate: Math.round(cfg.previewBitrate * 1e6),
    maxFramerate: cfg.previewFps,
  };
}

function closePeer(id) {
  const pc = S.peers.get(id);
  if (pc) { pc.onconnectionstatechange = null; pc.close(); S.peers.delete(id); }
}
function closeAllPeers() { for (const id of [...S.peers.keys()]) closePeer(id); }

function reconcilePeers() {
  if (!S.stream || !S.config || S.config.previewMode !== 'webrtc' || !S.wsReady) { closeAllPeers(); return; }
  for (const id of S.viewers) if (!S.peers.has(id)) createPeer(id);
  for (const id of [...S.peers.keys()]) if (!S.viewers.has(id)) closePeer(id);
}

async function createPeer(viewerId) {
  closePeer(viewerId);
  if (!S.stream || S.config.previewMode !== 'webrtc') return;
  const pc = new RTCPeerConnection({ iceServers: S.iceServers });
  pc._pending = [];
  S.peers.set(viewerId, pc);
  for (const t of S.stream.getTracks()) {
    const init = { direction: 'sendonly', streams: [S.stream] };
    if (t.kind === 'video') init.sendEncodings = [previewEncoding()];
    pc.addTransceiver(t, init);
  }
  pc.onicecandidate = e => { if (e.candidate) send({ type: 'signal', to: viewerId, data: { candidate: e.candidate.toJSON() } }); };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') tunePeer(pc);
    if (pc.connectionState === 'failed') {
      closePeer(viewerId);
      setTimeout(() => { if (S.viewers.has(viewerId) && !S.peers.has(viewerId)) createPeer(viewerId); }, 2000);
    }
    sendStatus();
  };
  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    send({ type: 'signal', to: viewerId, data: { sdp: pc.localDescription.toJSON ? pc.localDescription.toJSON() : pc.localDescription } });
  } catch (e) { showError(e); }
}

async function onSignal(from, data) {
  const pc = S.peers.get(from);
  if (!pc) return;
  try {
    if (data.sdp) {
      await pc.setRemoteDescription(data.sdp);
      for (const c of pc._pending) await pc.addIceCandidate(c).catch(() => {});
      pc._pending = [];
      tunePeer(pc);
    } else if (data.candidate) {
      if (pc.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => {});
      else pc._pending.push(data.candidate);
    }
  } catch (e) { showError(e); }
}

function tunePeer(pc) {
  // getParameters/setParameters が並行するとエラーになるので直列化
  pc._tune = (pc._tune || Promise.resolve()).then(() => tunePeerNow(pc));
  return pc._tune;
}
async function tunePeerNow(pc) {
  if (pc.signalingState === 'closed') return;
  for (const sender of pc.getSenders()) {
    if (!sender.track || sender.track.kind !== 'video') continue;
    try {
      const p = sender.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      Object.assign(p.encodings[0], previewEncoding());
      await sender.setParameters(p);
    } catch (e) { console.warn('setParameters', e); }
  }
}
function tuneAllPeers() { for (const pc of S.peers.values()) tunePeer(pc); }

function updatePeersTracks() {
  // 同じ種類のトラック構成なら replaceTrack で途切れずに差し替え、変わったら作り直す
  const tracks = S.stream.getTracks();
  for (const [id, pc] of S.peers) {
    const senders = pc.getSenders().filter(s => s.track);
    const oldKinds = senders.map(s => s.track.kind).sort().join();
    const newKinds = tracks.map(t => t.kind).sort().join();
    if (oldKinds !== newKinds) { createPeer(id); continue; }
    for (const s of senders) {
      const t = tracks.find(t => t.kind === s.track.kind);
      s.replaceTrack(t).catch(() => createPeer(id));
    }
    tunePeer(pc);
  }
  reconcilePeers();
}

// ------------------------------------------------------------------ JPEG プレビュー (フォールバック)
const canvas = document.createElement('canvas');
const ctx = canvas.getContext('2d');
let jpegTimer = null, jpegBusy = false;
function restartJpegLoop() { clearTimeout(jpegTimer); jpegLoop(); }
function jpegLoop() {
  if (!S.stream || !S.config || S.config.previewMode !== 'jpeg') return;
  const t0 = performance.now();
  const ws = S.ws;
  if (S.viewers.size && ws && ws.readyState === 1 && ws.bufferedAmount < 512 * 1024 && !jpegBusy && video.videoWidth) {
    const vw = video.videoWidth, vh = video.videoHeight;
    const scale = Math.min(1, S.config.previewHeight / Math.min(vw, vh));
    canvas.width = Math.round(vw * scale); canvas.height = Math.round(vh * scale);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    jpegBusy = true;
    canvas.toBlob(b => { jpegBusy = false; if (b && ws.readyState === 1) ws.send(b); }, 'image/jpeg', S.config.jpegQuality);
  }
  jpegTimer = setTimeout(jpegLoop, Math.max(0, 1000 / S.config.previewFps - (performance.now() - t0)));
}

// ------------------------------------------------------------------ 録画 (MediaRecorder → サーバー)
const MIME_CANDIDATES = {
  h264: ['video/mp4;codecs=avc1.640033,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs=avc1', 'video/mp4'],
  hevc: ['video/mp4;codecs=hvc1.1.6.L153.B0,mp4a.40.2', 'video/mp4;codecs=hvc1,mp4a.40.2', 'video/mp4;codecs=hvc1', 'video/mp4;codecs=hev1'],
  vp9: ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp9'],
};
function supported(m) { try { return window.MediaRecorder && MediaRecorder.isTypeSupported(m); } catch { return false; } }
function codecSupport() {
  const out = {};
  for (const [k, list] of Object.entries(MIME_CANDIDATES)) out[k] = list.some(supported);
  return out;
}
function pickMime(codec, hasAudio) {
  const order = codec === 'auto' ? [...MIME_CANDIDATES.h264, ...MIME_CANDIDATES.vp9, 'video/webm'] : (MIME_CANDIDATES[codec] || []);
  const list = hasAudio ? order : order.map(m => m.replace(/,(mp4a[^,]*|opus)$/, ''));
  return [...new Set(list)].find(supported) || '';
}

class Upload {
  constructor(recId, meta) {
    Object.assign(this, { recId, meta, queue: [], nextSeq: 0, sendPtr: 0, ended: false, endSent: false, done: false,
      ready: false, fileName: '', bytesTotal: 0, bytesAcked: 0, retry: 0, ws: null, startedAt: Date.now() });
    this.timer = setInterval(() => this.flush(), 250);
    this.connect();
  }
  get pendingBytes() { return this.bytesTotal - this.bytesAcked; }
  connect() {
    if (this.done) return;
    const ws = new WebSocket(C.wsUrl('/upload'));
    this.ws = ws; this.ready = false;
    ws.onopen = () => { this.retry = 0; ws.send(JSON.stringify({ type: 'start', recId: this.recId, meta: this.meta })); };
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.type === 'ready') {
        this.fileName = m.fileName;
        this.dropUntil(m.nextSeq - 1);
        this.sendPtr = m.nextSeq; this.endSent = false; this.ready = true; this.flush();
      } else if (m.type === 'ack') {
        this.dropUntil(m.seq);
      } else if (m.type === 'done') {
        this.done = true; this.fileName = m.fileName; this.queue = []; this.bytesAcked = this.bytesTotal;
        clearInterval(this.timer); ws.close(); sendStatus();
        toast(`保存完了: ${m.fileName}`);
        setTimeout(() => { S.uploads = S.uploads.filter(u => u !== this); }, 30000);
      }
    };
    ws.onclose = () => {
      this.ready = false;
      if (!this.done) setTimeout(() => this.connect(), Math.min(10000, 500 * 2 ** this.retry++));
    };
  }
  dropUntil(seq) {
    while (this.queue.length && this.queue[0].seq <= seq) this.bytesAcked += this.queue.shift().blob.size;
  }
  push(blob) {
    this.queue.push({ seq: this.nextSeq++, blob });
    this.bytesTotal += blob.size;
    this.flush();
  }
  finish() { this.ended = true; this.flush(); }
  flush() {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1 || !this.ready || this.done) return;
    while (this.sendPtr < this.nextSeq && ws.bufferedAmount < 8 * 1024 * 1024) {
      const item = this.queue[this.sendPtr - (this.queue.length ? this.queue[0].seq : this.sendPtr)];
      if (!item || item.seq !== this.sendPtr) break;
      const hdr = new ArrayBuffer(4); new DataView(hdr).setUint32(0, item.seq);
      ws.send(new Blob([hdr, item.blob]));
      this.sendPtr++;
    }
    if (this.ended && !this.endSent && this.sendPtr === this.nextSeq) {
      ws.send(JSON.stringify({ type: 'end', lastSeq: this.nextSeq - 1 }));
      this.endSent = true;
    }
  }
}

async function startRecording({ continuing = false } = {}) {
  if (S.recorder) return;
  if (!S.stream) throw new Error('カメラが開始されていません');
  if (!window.MediaRecorder) throw new Error('このブラウザは MediaRecorder に対応していません');
  if (!continuing || !S.recSession) { S.recSession = { startedAt: Date.now() }; S.segment = 0; }
  S.segment++;
  const cfg = S.config;
  const hasAudio = S.stream.getAudioTracks().length > 0;
  const mimeType = pickMime(cfg.codec, hasAudio);
  if (cfg.codec !== 'auto' && !mimeType) toast(`${C.CODECS[cfg.codec]} は非対応のため自動選択します`);
  const bitrate = (cfg.recBitrate || C.autoBitrate(cfg.resolution, cfg.fps)) * 1e6;
  const opts = { videoBitsPerSecond: bitrate };
  if (hasAudio) opts.audioBitsPerSecond = 192000;
  const finalMime = mimeType || pickMime('auto', hasAudio);
  if (finalMime) opts.mimeType = finalMime;
  const rec = new MediaRecorder(S.stream, opts);
  const realMime = rec.mimeType || finalMime || 'video/mp4';
  const meta = {
    mimeType: realMime, ext: /webm/.test(realMime) ? 'webm' : 'mp4',
    width: S.actual.width, height: S.actual.height, fps: S.actual.frameRate, segment: S.segment,
    startedAt: S.segment === 1 ? S.recSession.startedAt : Date.now(), bitrate,
  };
  const up = new Upload(randomId(), meta);
  S.uploads.push(up);
  rec._upload = up; rec._startedAt = Date.now(); rec._bitrate = bitrate;
  rec.ondataavailable = e => { if (e.data && e.data.size) up.push(e.data); };
  rec.onerror = e => showError(e.error || new Error('MediaRecorder エラー'));
  rec._stopped = new Promise(res => { rec.onstop = () => { up.finish(); res(); }; });
  rec.start(1000); // 1 秒ごとにチャンク化して送信
  S.recorder = rec;
  renderRec(); sendStatus();
}

async function stopRecording({ continuing = false } = {}) {
  const rec = S.recorder;
  if (!rec) return;
  S.recorder = null;
  if (rec.state !== 'inactive') { try { rec.requestData(); } catch { /* noop */ } rec.stop(); }
  await Promise.race([rec._stopped, new Promise(r => setTimeout(r, 3000))]);
  if (!continuing) S.recSession = null;
  renderRec(); sendStatus();
}

function stopEverything() {
  if (S.recorder) stopRecording().catch(() => {});
  closeAllPeers(); clearTimeout(jpegTimer); stopStream();
}

// ------------------------------------------------------------------ 状態送信
function sendStatus() {
  if (!S.wsReady) return;
  const rec = S.recorder;
  const status = {
    started: S.started,
    devices: S.devices,
    deviceId: S.actual.deviceId || '',
    actual: { width: S.actual.width, height: S.actual.height, frameRate: S.actual.frameRate },
    caps: {
      width: S.caps.width && S.caps.width.max, height: S.caps.height && S.caps.height.max,
      frameRate: S.caps.frameRate && S.caps.frameRate.max,
    },
    audio: !!(S.stream && S.stream.getAudioTracks().length),
    codecs: codecSupport(),
    recording: rec ? {
      sessionStartedAt: S.recSession && S.recSession.startedAt, segmentStartedAt: rec._startedAt,
      segment: S.segment, mimeType: rec.mimeType, bitrate: rec._bitrate,
    } : null,
    uploads: S.uploads.map(u => ({
      fileName: u.fileName, pending: u.pendingBytes, total: u.bytesTotal, done: u.done,
      connected: !!(u.ws && u.ws.readyState === 1), ended: u.ended,
    })),
    peers: [...S.peers.values()].map(p => p.connectionState),
    wakeLock: !!S.wakeLock,
    error: S.lastError,
    ua: navigator.userAgent,
  };
  send({ type: 'status', status });
}
setInterval(() => { sendStatus(); renderRec(); }, 1000);

// ------------------------------------------------------------------ UI
function renderControls() {
  if (!S.config) return;
  const cfg = S.config;
  C.fillSelect($('deviceSel'), [['', '自動 (背面)'], ...S.devices.map((d, i) => [d.deviceId, C.cameraLabel(d.label, i)])], cfg.deviceId);
  C.fillSelect($('resSel'), Object.entries(C.RESOLUTIONS).map(([k, v]) => [k, v.label]), cfg.resolution);
  C.fillSelect($('fpsSel'), C.FPS.map(f => [f, `${f} fps`]), cfg.fps);
  const cs = codecSupport();
  C.fillSelect($('codecSel'), Object.entries(C.CODECS).map(([k, v]) => [k, k === 'auto' || cs[k] ? v : `${v} (非対応)`, k !== 'auto' && !cs[k]]), cfg.codec);
  if (document.activeElement !== $('brInput')) $('brInput').value = cfg.recBitrate;
  $('brInput').placeholder = `自動: ${C.autoBitrate(cfg.resolution, cfg.fps)}`;
  $('audioChk').checked = cfg.audio;
}

function renderInfo() {
  const a = S.actual;
  $('resPill').textContent = a.width ? `${a.width}×${a.height} ${Math.round(a.frameRate || 0)}fps` : '—';
  const want = C.RESOLUTIONS[S.config.resolution];
  const warn = $('actualWarn');
  if (a.width && want && (Math.max(a.width, a.height) < want.w || Math.round(a.frameRate || 0) < S.config.fps - 1)) {
    warn.textContent = `要求: ${want.w}×${want.h} ${S.config.fps}fps → 実際: ${a.width}×${a.height} ${Math.round(a.frameRate || 0)}fps (このカメラ/ブラウザでは要求どおりにならない組み合わせです)`;
    warn.classList.remove('hidden');
  } else warn.classList.add('hidden');
  const c = S.caps;
  $('capsInfo').textContent = c.width && c.height
    ? `このカメラの上限: ${c.width.max}×${c.height.max}` + (c.frameRate && c.frameRate.max ? ` / 最大 ${Math.round(c.frameRate.max)}fps` : '')
    : '';
}

function renderRec() {
  const on = !!S.recorder;
  $('recBtn').classList.toggle('on', on);
  $('recPill').classList.toggle('hidden', !on);
  if (on && S.recSession) $('recTime').textContent = C.fmtDuration(Date.now() - S.recSession.startedAt) + (S.segment > 1 ? ` (part${S.segment})` : '');
  const pending = S.uploads.reduce((n, u) => n + (u.done ? 0 : u.pendingBytes), 0);
  const active = S.uploads.filter(u => !u.done).length;
  const up = $('upPill');
  if (active) {
    up.classList.remove('hidden');
    up.textContent = pending > 2e6 ? `未送信 ${C.fmtBytes(pending)}` : '送信中';
    up.style.color = pending > 300e6 ? 'var(--rec)' : pending > 50e6 ? 'var(--warn)' : '';
  } else up.classList.add('hidden');
}

$('deviceSel').onchange = e => {
  const d = S.devices.find(d => d.deviceId === e.target.value);
  setConfig({ deviceId: e.target.value, facing: d && /front/i.test(d.label) ? 'user' : 'environment' });
};
$('resSel').onchange = e => setConfig({ resolution: e.target.value });
$('fpsSel').onchange = e => setConfig({ fps: Number(e.target.value) });
$('codecSel').onchange = e => setConfig({ codec: e.target.value });
$('brInput').onchange = e => setConfig({ recBitrate: Math.max(0, Math.min(200, Number(e.target.value) || 0)) });
$('audioChk').onchange = e => setConfig({ audio: e.target.checked });
$('settingsBtn').onclick = () => $('sheet').classList.add('open');
$('closeSheet').onclick = () => $('sheet').classList.remove('open');
$('darkBtn').onclick = () => $('blackout').classList.remove('hidden');
$('blackout').onclick = () => $('blackout').classList.add('hidden');
$('recBtn').onclick = () => (S.recorder ? stopRecording() : startRecording()).catch(showError);
$('flipBtn').onclick = () => {
  // 背面系 → 前面 → … の順に切替
  if (!S.devices.length) return setConfig({ facing: S.config.facing === 'user' ? 'environment' : 'user', deviceId: '' });
  const cur = S.actual.deviceId || S.config.deviceId;
  const i = S.devices.findIndex(d => d.deviceId === cur);
  const next = S.devices[(i + 1) % S.devices.length];
  toast(C.cameraLabel(next.label, 0).split('  —')[0]);
  setConfig({ deviceId: next.deviceId, facing: /front/i.test(next.label) ? 'user' : 'environment' });
};

// ------------------------------------------------------------------ 画面スリープ防止
async function keepAwake() {
  try {
    if ('wakeLock' in navigator) {
      S.wakeLock = await navigator.wakeLock.request('screen');
      S.wakeLock.addEventListener('release', () => { S.wakeLock = null; });
    }
  } catch { S.wakeLock = null; }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !S.started) return;
  keepAwake();
  const vt = S.stream && S.stream.getVideoTracks()[0];
  if (!vt || vt.readyState === 'ended') onTrackEnded();
});
window.addEventListener('beforeunload', e => {
  if (S.recorder || S.uploads.some(u => !u.done)) { e.preventDefault(); e.returnValue = ''; }
});

// ------------------------------------------------------------------ 開始
$('startBtn').onclick = async () => {
  const err = $('startErr'); err.classList.add('hidden');
  if (!window.isSecureContext || !navigator.mediaDevices) {
    err.textContent = 'カメラを使うには HTTPS で開く必要があります (https://…:8443/camera)。';
    err.classList.remove('hidden'); return;
  }
  if (!S.config) { err.textContent = 'サーバーに接続できていません。少し待ってから再度タップしてください。'; err.classList.remove('hidden'); return; }
  try {
    $('startBtn').disabled = true;
    await keepAwake();
    await openStream();
    S.started = true;
    $('startScreen').classList.add('hidden');
    reconcilePeers();
    sendStatus();
  } catch (e) {
    err.textContent = `カメラを開始できませんでした: ${e.name} ${e.message}`;
    err.classList.remove('hidden');
  } finally { $('startBtn').disabled = false; }
};

connect();
})();
