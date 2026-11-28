// カメラページ・ビューアーページ共通
window.CamCommon = (() => {
  const RESOLUTIONS = {
    '720p': { w: 1280, h: 720, label: '720p (1280×720)' },
    '1080p': { w: 1920, h: 1080, label: '1080p (1920×1080)' },
    '4k': { w: 3840, h: 2160, label: '4K (3840×2160)' },
  };
  const FPS = [24, 25, 30, 50, 60];
  const CODECS = { auto: '自動', h264: 'H.264', hevc: 'HEVC (H.265)', vp9: 'VP9' };
  const PREVIEW_HEIGHTS = [240, 360, 480, 540, 720, 1080];
  const PREVIEW_FPS = [5, 10, 15, 20, 24, 30, 60];

  function autoBitrate(resolution, fps) {
    const base = { '720p': 8, '1080p': 16, '4k': 45 }[resolution] || 16;
    return Math.round(base * (fps > 30 ? 1.5 : 1));
  }

  // iOS のカメラ名を日本語に
  function cameraLabel(label, i) {
    if (!label) return `カメラ ${i + 1}`;
    const map = [
      [/front/i, '前面'], [/ultra ?wide/i, '超広角'], [/telephoto/i, '望遠'], [/triple/i, 'トリプル(自動切替)'],
      [/dual wide/i, 'デュアル広角(自動切替)'], [/dual/i, 'デュアル(自動切替)'], [/back|rear/i, '背面 広角'],
    ];
    for (const [re, ja] of map) if (re.test(label)) return `${ja}  — ${label}`;
    return label;
  }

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

  return { RESOLUTIONS, FPS, CODECS, PREVIEW_HEIGHTS, PREVIEW_FPS, autoBitrate, cameraLabel, fmtBytes, fmtDuration, wsUrl, fillSelect };
})();
