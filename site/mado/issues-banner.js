// 既知の問題の知らせ (トップとダウンロードページ)。開いている issue があるときだけ出す。
// - ラベル「重大」の付いた issue があれば、ヘッダーの下に赤い警告 (件数・題を 3 件まで・リンク)
// - 重大なものが無ければ、ヘッダーの言語の切り替えの左に小さい ⚠ と件数だけ (既知の問題へのリンク)
// <div id="issuesBanner" data-href="issues/" hidden></div> に入れる。data-href は既知の問題のページへのパス。
// GitHub の公開 API を見る人のブラウザーが読む。結果は 10 分 sessionStorage に置く (issues/issues.js の結果もあれば使う)。
(function () {
  var box = document.getElementById('issuesBanner');
  if (!box) return;
  var REPO = 'yamamotoxqx/mado';
  var KEY = 'mado-open-issues-v2';
  var PAGE_KEY = 'mado-issues-v2';   // issues/issues.js が置くもの
  var MS = 10 * 60 * 1000;
  var SHOW_MAX = 3;                  // 題を出す数
  var CRITICAL = '重大';             // 大きく出すラベル (issues/issues.js と同じ)

  var css = document.createElement('style');
  css.textContent =
    '.issues-banner { display: flex; gap: 14px; align-items: flex-start; background: var(--danger-soft); color: var(--danger); border-radius: var(--r18); padding: 16px 20px; margin: 4px 0 8px; }' +
    '.issues-banner[hidden] { display: none; }' +
    '.issues-banner svg { flex: none; width: 28px; height: 28px; margin-top: 1px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }' +
    '.issues-banner .b { min-width: 0; }' +
    '.issues-banner .h { margin: 0; font-weight: 700; font-size: 17px; line-height: 1.6; }' +
    '.issues-banner ul { margin: 6px 0 0; padding-left: 1.2em; font-size: 15px; line-height: 1.6; }' +
    '.issues-banner li { overflow-wrap: anywhere; }' +
    '.issues-banner a.go { display: inline-block; margin-top: 8px; font-weight: 700; color: var(--danger); text-underline-offset: 3px; }' +
    // 重大でないときの ⚠ は黄色 (Kasane に黄色が無いのでここで決める。ライト/ダーク)
    ':root { --warn: #6f5200; --warn-soft: #fbecb8; --warn-hover: #f6e098; }' +
    '@media (prefers-color-scheme: dark) { :root { --warn: #f2cf6b; --warn-soft: #3a3015; --warn-hover: #4a3d1a; } }' +
    '.issues-pill { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 999px; background: var(--warn-soft); color: var(--warn); font: 700 14px/1.2 var(--font-num), var(--font); text-decoration: none; }' +
    '.issues-pill:hover { background: var(--warn-hover); }' +
    '.issues-pill svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }';
  document.head.appendChild(css);

  function both(ja, en) { return '<span lang="ja">' + ja + '</span><span lang="en">' + en + '</span>'; }

  var ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 2.5 20h19L12 3.5z"/><path d="M12 10v4.5"/><path d="M12 17.4v.1"/></svg>';
  function href() {
    var l = new URLSearchParams(location.search).get('lang');
    return box.dataset.href + (l ? '?lang=' + l : '');
  }
  function isCritical(i) { return (i.labels || []).some(function (l) { return l.name === CRITICAL; }); }

  function show(all) {
    if (!all || !all.length) return;
    var open = all.filter(isCritical);
    if (!open.length) return pill(all.length);
    var n = open.length;
    box.className = 'issues-banner';
    box.setAttribute('role', 'note');
    box.innerHTML =
      ICON +
      '<div class="b"><p class="h">' +
      both('重大な問題が ' + n + ' 件あります。使う前に確かめてください。', n + (n === 1 ? ' serious issue' : ' serious issues') + '. Please check before you use Mado.') +
      '</p><ul></ul><a class="go"></a></div>';
    var ul = box.querySelector('ul');
    open.slice(0, SHOW_MAX).forEach(function (i) {
      var li = document.createElement('li');
      li.textContent = i.title;   // 題は textContent で
      ul.appendChild(li);
    });
    if (n > SHOW_MAX) {
      var more = document.createElement('li');
      more.innerHTML = both('ほか ' + (n - SHOW_MAX) + ' 件', 'and ' + (n - SHOW_MAX) + ' more');
      ul.appendChild(more);
    }
    var a = box.querySelector('a.go');
    a.href = href();
    a.setAttribute('data-keep-lang', box.dataset.href);   // 言語を切り替えたときにページの keepLang() が付け直す
    a.innerHTML = both('既知の問題を見る', 'See known issues') + ' →';
    box.hidden = false;
  }

  // 重大なものが無いとき: ヘッダーに ⚠ と件数だけ
  function pill(n) {
    var nav = document.querySelector('header.top .lang');
    if (!nav) return;
    var a = document.createElement('a');
    a.className = 'issues-pill';
    a.href = href();
    a.setAttribute('data-keep-lang', box.dataset.href);
    a.innerHTML = ICON + '<span>' + n + '</span>';
    var ja = '既知の問題 ' + n + ' 件', en = n + (n === 1 ? ' known issue' : ' known issues');
    a.setAttribute('aria-label', document.documentElement.dataset.l === 'en' ? en : ja);
    a.title = document.documentElement.dataset.l === 'en' ? en : ja;
    nav.parentNode.insertBefore(a, nav);
  }

  function cached(key, pick) {
    try {
      var c = JSON.parse(sessionStorage.getItem(key) || 'null');
      if (c && Date.now() - c.at < MS) return pick(c.data);
    } catch (e) { /* 取り直す */ }
    return null;
  }
  var open = cached(KEY, function (d) { return d; }) || cached(PAGE_KEY, function (d) { return d.open; });
  if (open) { show(open); return; }

  fetch('https://api.github.com/repos/' + REPO + '/issues?state=open&per_page=100&sort=created&direction=desc', { headers: { Accept: 'application/vnd.github+json' } })
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function (list) {
      var o = list.filter(function (i) { return !i.pull_request; }).map(function (i) { return { number: i.number, title: i.title, labels: (i.labels || []).map(function (l) { return { name: l.name }; }) }; });
      try { sessionStorage.setItem(KEY, JSON.stringify({ at: Date.now(), data: o })); } catch (e) { /* 置けなくてもよい */ }
      show(o);
    })
    .catch(function () { /* 読めなければ出さない */ });
})();
