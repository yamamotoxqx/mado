// ビューアーと設定の画面で使う小さな関数
window.CamCommon = (() => {
  const T = window.MadoT;
  function fmtBytes(n) {
    if (!n) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return `${n.toFixed(i >= 2 ? 1 : 0)} ${u[i]}`;
  }
  function fmtDuration(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const z = n => String(n).padStart(2, '0');
    return `${z(Math.floor(s / 3600))}:${z(Math.floor(s / 60) % 60)}:${z(s % 60)}`;
  }
  function wsUrl(p) { return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${p}`; }
  function fillSelect(sel, entries, value) {
    const cur = value !== undefined ? String(value) : sel.value;
    sel.innerHTML = '';
    for (const [v, label, disabled] of entries) {
      const o = document.createElement('option');
      o.value = v; o.textContent = label; if (disabled) o.disabled = true;
      sel.appendChild(o);
    }
    if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
  }

  // セグメント。items: [[値, 文字, 押せない]]。選択中の丸 (.thumb) は作り直さず、選択が変わると横にすべる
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

  // カメラの名前はこの画面の言語で (iPhone が送る label は iPhone の言語のため)。知らない ID なら iPhone の label
  function camLabel(c) { return T.msg('cam.' + c.id, null, c.label || c.id); }

  function resLabel(w, h) { const s = Math.min(w, h); return s >= 2160 ? '4K' : s ? `${s}p` : '—'; }
  const RES_LABEL = { '720p': '720p', '1080p': '1080p', '4k': '4K' };
  function webcamLabel(q) { return String(q || '').replace(/^4k/, '4K'); }

  // 録画の自動ビットレートの目安 (Mbps)。iPhone の RecSettings.autoBitrate と同じ式 (SPEC 3.2)
  function autoRecMbps(cfg) {
    const base = { '720p': 10, '1080p': 20, '4k': 45 }[cfg.resolution] || 20;
    return Math.round(base * (cfg.fps > 30 ? 1.55 : 1) * (cfg.codec === 'h264' ? 1.4 : 1));
  }
  // ライブ映像の自動ビットレート (Mbps)。iPhone の PreviewQuality.bitrate と同じ (SPEC 3.4)
  const LIVE_AUTO = { '720p30': 3, '720p60': 4, '1080p30': 6, '1080p60': 10, '4k30': 20 };
  function autoLiveMbps(q) { return LIVE_AUTO[q] || 10; }
  // ライブ映像の画質の規則 (SPEC 3.4。iPhone の PreviewQuality.allowed / live と同じ)。s = {wifi, recording, hot}
  //   4K30 は有線で録画していないときだけ。1080p60 は Wi-Fi で録画中は使えない。高温 (serious 以上) は 1080p30 まで
  function liveAllowed(q, s) {
    if (q === '4k30') return !s.wifi && !s.recording && !s.hot;
    if (q === '1080p60') return !(s.wifi && s.recording) && !s.hot;
    return true;
  }
  // 実際に流す画質と、下げているときの注意書きの種類 (wired / recEnd / wiredIdle / cool)。使えなければ 1080p30 (fps はなるべく保つ)
  function liveState(q, s) {
    if (liveAllowed(q, s)) return { quality: q, note: null };
    if (liveAllowed(q, { ...s, hot: false })) return { quality: '1080p30', note: 'cool' };
    if (q === '4k30' && s.wifi) return { quality: '1080p30', note: s.recording ? 'wiredIdle' : 'wired' };
    return { quality: '1080p30', note: 'recEnd' };
  }
  const LIVE_NOTE_KEY = { wired: 'live.backWired', recEnd: 'live.backRecEnd', wiredIdle: 'live.backWiredIdle', cool: 'live.backCool' };
  // 注意書き (いつ元に戻るか)。q は選んでいた画質
  function liveNote(q, s) { const st = liveState(q, s); return st.note ? T(LIVE_NOTE_KEY[st.note], { q: webcamLabel(q) }) : ''; }

  // 要求した録画の形式と実際の違い・このカメラで使えない組み合わせ (SPEC 9)
  function modeWarnings(cfg, st, cams) {
    const warn = [];
    if (!cfg || !st) return warn;
    const curCam = (cams || []).find(c => c.id === (st.camera || cfg.nativeDeviceId));
    const want = `${cfg.resolution}${cfg.fps}`;
    const label = `${RES_LABEL[cfg.resolution] || cfg.resolution} · ${cfg.fps}fps`;
    if (curCam && Array.isArray(curCam.modes) && curCam.modes.length && !curCam.modes.includes(want)) warn.push(T('warn.unsupported', { cam: camLabel(curCam), mode: label }));
    const a = st.actual || {};
    const wantShort = { '720p': 720, '1080p': 1080, '4k': 2160 }[cfg.resolution];
    // 録画していないあいだにライブ映像が 4K30 なら、iPhone はカメラを 4K30 で動かす (SPEC 3.4)。録画の設定との違いではないので出さない
    const liveRaised = !st.recording && cfg.webcam === '4k30' && cfg.resolution !== '4k'
      && Math.min(a.width || 0, a.height || 0) === 2160 && Math.round(a.frameRate || 0) === 30;
    if (a.width && !liveRaised && (Math.min(a.width, a.height) !== wantShort || Math.round(a.frameRate || 0) !== cfg.fps)) {
      warn.push(T('warn.actual', { mode: `${resLabel(a.width, a.height)} · ${Math.round(a.frameRate || 0)}fps` }));
    }
    if (a.seamless === false && curCam && curCam.position === 'back') warn.push(T('warn.seamless'));
    return warn;
  }

  async function copyText(input, toast) {
    try { await navigator.clipboard.writeText(input.value); toast(T('s.copied'), 'ok'); }
    catch {
      input.select();
      let done = false;
      try { done = document.execCommand('copy'); } catch { /* noop */ }
      if (done) toast(T('s.copied'), 'ok'); else toast(T('s.copyFail'), 'err');
    }
  }

  return { camLabel, fmtBytes, fmtDuration, wsUrl, fillSelect, segment, resLabel, RES_LABEL, webcamLabel, autoRecMbps, autoLiveMbps, liveAllowed, liveState, liveNote, modeWarnings, copyText };
})();
