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
  // 実際のライブ映像の画質。Wi-Fi のあいだは 720p30 / 720p60 / 1080p30 以外を 1080p30 に下げる (iPhone の PreviewQuality.capped と同じ。SPEC 3.4)
  const WEBCAM_WIFI = ['720p30', '720p60', '1080p30'];
  function liveQuality(q, wifi) { return wifi && !WEBCAM_WIFI.includes(q) ? '1080p30' : q; }

  // 要求した録画の形式と実際の違い・このカメラで使えない組み合わせ (SPEC 9)
  function modeWarnings(cfg, st, cams) {
    const warn = [];
    if (!cfg || !st) return warn;
    const curCam = (cams || []).find(c => c.id === (st.camera || cfg.nativeDeviceId));
    const want = `${cfg.resolution}${cfg.fps}`;
    const label = `${RES_LABEL[cfg.resolution] || cfg.resolution} · ${cfg.fps}fps`;
    if (curCam && Array.isArray(curCam.modes) && curCam.modes.length && !curCam.modes.includes(want)) warn.push(T('warn.unsupported', { cam: curCam.label, mode: label }));
    const a = st.actual || {};
    const wantShort = { '720p': 720, '1080p': 1080, '4k': 2160 }[cfg.resolution];
    if (a.width && (Math.min(a.width, a.height) !== wantShort || Math.round(a.frameRate || 0) !== cfg.fps)) {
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

  return { fmtBytes, fmtDuration, wsUrl, fillSelect, segment, resLabel, RES_LABEL, webcamLabel, autoRecMbps, autoLiveMbps, liveQuality, modeWarnings, copyText };
})();
