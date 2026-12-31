'use strict';
// ズームの操作 (SPEC 9)。マウス・トラックパッド・タッチ・キーボードは、どれも by (倍率を掛ける)・step (次の段へ)・drive (動かし続ける・止める) を呼ぶ
window.MadoZoom = ({ send, stage, els, enabled }) => {
  const C = window.CamCommon;
  const HOLD_MS = 400;          // これより長く押したら長押し
  const REPEAT_MS = 300;        // 長押しのあいだ送り直す間隔 (iPhone は 1 秒届かなければ止まる)
  const LIVE_MS = 34;           // すぐ合わせる命令は 1 秒に 30 回まで
  const OWN_MS = 700;           // 自分で動かしているあいだは、iPhone から届く途中の値で計算しない
  const GAP_MS = 200;           // これだけあいたら次の動き
  const WHEEL_K = 0.002, PINCH_K = 0.01;
  const WHEEL_START = 8;        // 動き始めの小さな動きは捨てる (px)

  const Z = { factor: 1, min: 1, max: 5, pinchMin: 1, pinchMax: 5, stops: [1] };
  let target = 1, ownAt = 0, dir = 0, repeat = null, liveAt = 0, liveTimer = null, tipTimer = null;

  // ---- 状態
  const own = () => dir === 0 && Date.now() - ownAt < OWN_MS;
  const now = () => (own() ? target : Z.factor);
  function show() { els.value.textContent = C.zoomLabel(now()); if (els.tip) els.tip.textContent = els.value.textContent; }
  function tip() {
    show();
    els.tip.classList.remove('hidden');
    clearTimeout(tipTimer);
    tipTimer = setTimeout(() => els.tip.classList.add('hidden'), 1000);
  }
  function setState(z) { Object.assign(Z, z); show(); }
  function aim(f) { target = f; ownAt = Date.now(); }

  // ---- 3 つの操作
  function by(ratio) {
    if (!enabled()) return;
    if (dir) drive(0);
    aim(Math.min(Math.max(now() * ratio, Z.pinchMin), Z.pinchMax));
    tip();
    if (!liveTimer) liveTimer = setTimeout(() => { liveTimer = null; liveAt = Date.now(); send({ type: 'zoom', to: round(target), live: true }); }, Math.max(0, liveAt + LIVE_MS - Date.now()));
  }
  function to(f) {
    if (!enabled()) return;
    clearTimeout(liveTimer); liveTimer = null;
    aim(f);
    show();
    send({ type: 'zoom', to: round(f) });
  }
  const step = up => to(C.zoomNext(now(), up, Z.min, Z.max));
  function drive(d) {
    if (d === dir) return;
    clearInterval(repeat); repeat = null;
    clearTimeout(liveTimer); liveTimer = null;
    dir = d; ownAt = 0;
    send({ type: 'zoom', dir: d });
    if (d) repeat = setInterval(() => (enabled() ? send({ type: 'zoom', dir: d }) : drive(0)), REPEAT_MS);
  }
  const round = v => Math.round(v * 100) / 100;

  // ---- 押す・長押し (＋− のボタンとキーで同じ)
  let press = null;
  function down(id, up, fromKey) {
    if (press || !enabled()) return;
    press = { id, up, fromKey, held: false, timer: setTimeout(() => { press.held = true; drive(up ? 1 : -1); }, HOLD_MS) };
  }
  function release(id, cancel) {
    if (!press || (id !== undefined && press.id !== id)) return;
    const p = press; press = null;
    clearTimeout(p.timer);
    if (p.held) drive(0); else if (!cancel) { step(p.up); if (p.fromKey) tip(); }
  }
  for (const [b, up] of [[els.out, false], [els.in, true]]) {
    b.addEventListener('pointerdown', e => {
      if (e.button) return;
      try { b.setPointerCapture(e.pointerId); } catch { /* 合成したイベント */ }
      down('p' + e.pointerId, up);
    });
    b.addEventListener('pointerup', e => release('p' + e.pointerId));
    b.addEventListener('pointercancel', e => release('p' + e.pointerId, true));
    b.addEventListener('lostpointercapture', e => release('p' + e.pointerId, true));
    b.addEventListener('contextmenu', e => e.preventDefault());
    b.addEventListener('click', e => { if (e.detail === 0) step(up); });   // Enter・スペース・読み上げ
  }
  els.value.addEventListener('click', () => to(1));
  // 離したことが分からないとき (窓が隠れた・ほかの窓に移った)
  const letGo = () => { release(undefined, true); if (dir) drive(0); };
  window.addEventListener('blur', letGo);
  window.addEventListener('pagehide', letGo);
  document.addEventListener('visibilitychange', () => { if (document.hidden) letGo(); });

  /** キー。使ったら true (repeat のときも、ページに渡さないように true) */
  function key(e) {
    const up = e.key === '+' || e.key === '=';
    if (up || e.key === '-') { if (!e.repeat) down('k' + (e.code || e.key), up, true); return true; }
    if (e.key === '0' && !e.shiftKey) { if (!e.repeat) { to(1); tip(); } return true; }
    return false;
  }
  document.addEventListener('keyup', e => release('k' + (e.code || e.key)));

  // ---- ホイール・トラックパッドの 2 本指のスワイプ・ctrlKey の付いた wheel (広げる・縮める)
  const W = { at: 0, inside: false, sum: 0, last: 0, falls: 0 };
  document.addEventListener('wheel', e => {
    const t = Date.now(), over = stage.contains(e.target);
    if (t - W.at > GAP_MS) Object.assign(W, { inside: over, sum: 0, last: 0, falls: 0 });
    W.at = t;
    if (!W.inside || !over || !enabled()) return;   // 映像の外で始まったスクロールはズームにしない
    e.preventDefault();
    const d = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
    if (!d) return;
    if (e.ctrlKey) return by(Math.exp(-clamp(d, 20) * PINCH_K));
    // 指を離したあとの惰性: 小さくなり続けるあいだは動かさない
    const a = Math.abs(d), turned = d * W.last < 0;
    if (turned || a > Math.abs(W.last) * 1.3 + 1) W.falls = 0; else if (a < Math.abs(W.last)) W.falls++;
    W.last = d;
    if (W.falls >= 4) return;
    if (turned) W.sum = 0;
    if (Math.abs(W.sum) < WHEEL_START) { W.sum += d; if (Math.abs(W.sum) < WHEEL_START) return; }
    by(Math.exp(-clamp(d, 120) * WHEEL_K));
  }, { passive: false });
  const clamp = (v, m) => Math.min(Math.max(v, -m), m);

  // ---- トラックパッドを広げる・縮める (Mac アプリと Safari)
  let gesture = 0;
  document.addEventListener('gesturestart', e => {
    gesture = stage.contains(e.target) && enabled() ? 1 : 0;
    if (gesture) e.preventDefault();
  }, { passive: false });
  document.addEventListener('gesturechange', e => {
    if (!gesture) return;
    e.preventDefault();
    if (e.scale > 0) { by(e.scale / gesture); gesture = e.scale; }
  }, { passive: false });
  document.addEventListener('gestureend', e => { if (gesture) e.preventDefault(); gesture = 0; }, { passive: false });

  // ---- タッチ画面の 2 本指
  const touches = new Map();
  let spread = 0;
  const distance = () => { const [a, b] = [...touches.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  stage.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch') return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    spread = touches.size === 2 ? distance() : 0;
  });
  document.addEventListener('pointermove', e => {
    if (!touches.has(e.pointerId)) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size !== 2 || !spread) return;
    const d = distance();
    if (d > 10) { by(d / spread); spread = d; }
  });
  for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, e => { if (touches.delete(e.pointerId)) spread = touches.size === 2 ? distance() : 0; });

  return { setState, key, to, tip, stop: letGo, state: Z };
};
