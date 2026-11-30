// ビューアーで使う小さな関数
window.CamCommon = (() => {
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

  return { fmtBytes, fmtDuration, wsUrl, fillSelect };
})();
