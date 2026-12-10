// 既知の問題の警告 (トップとダウンロードページの上)。開いている issue があるときだけ出す。
// <div id="issuesBanner" data-href="issues/" hidden></div> に入れる。data-href は既知の問題のページへのパス。
// GitHub の公開 API を見る人のブラウザーが読む。結果は 10 分 sessionStorage に置く (issues/issues.js の結果もあれば使う)。
(function () {
  var box = document.getElementById('issuesBanner');
  if (!box) return;
  var REPO = 'yamamotoxqx/mado';
  var KEY = 'mado-open-issues-v1';
  var PAGE_KEY = 'mado-issues-v1';   // issues/issues.js が置くもの
  var MS = 10 * 60 * 1000;
  var SHOW_MAX = 3;                  // 題を出す数

  var css = document.createElement('style');
  css.textContent =
    '.issues-banner { display: flex; gap: 14px; align-items: flex-start; background: var(--danger-soft); color: var(--danger); border-radius: var(--r18); padding: 16px 20px; margin: 4px 0 8px; }' +
    '.issues-banner[hidden] { display: none; }' +
    '.issues-banner svg { flex: none; width: 28px; height: 28px; margin-top: 1px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }' +
    '.issues-banner .b { min-width: 0; }' +
    '.issues-banner .h { margin: 0; font-weight: 700; font-size: 17px; line-height: 1.6; }' +
    '.issues-banner ul { margin: 6px 0 0; padding-left: 1.2em; font-size: 15px; line-height: 1.6; }' +
    '.issues-banner li { overflow-wrap: anywhere; }' +
    '.issues-banner a.go { display: inline-block; margin-top: 8px; font-weight: 700; color: var(--danger); text-underline-offset: 3px; }';
  document.head.appendChild(css);

  function both(ja, en) { return '<span lang="ja">' + ja + '</span><span lang="en">' + en + '</span>'; }

  function show(open) {
    if (!open || !open.length) return;
    var n = open.length;
    box.className = 'issues-banner';
    box.setAttribute('role', 'note');
    box.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 2.5 20h19L12 3.5z"/><path d="M12 10v4.5"/><path d="M12 17.4v.1"/></svg>' +
      '<div class="b"><p class="h">' +
      both('既知の問題が ' + n + ' 件あります。使う前に確かめてください。', n + (n === 1 ? ' known issue' : ' known issues') + '. Please check before you use Mado.') +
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
    var l = new URLSearchParams(location.search).get('lang');
    a.href = box.dataset.href + (l ? '?lang=' + l : '');
    a.setAttribute('data-keep-lang', box.dataset.href);   // 言語を切り替えたときにページの keepLang() が付け直す
    a.innerHTML = both('既知の問題を見る', 'See known issues') + ' →';
    box.hidden = false;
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
      var o = list.filter(function (i) { return !i.pull_request; }).map(function (i) { return { number: i.number, title: i.title }; });
      try { sessionStorage.setItem(KEY, JSON.stringify({ at: Date.now(), data: o })); } catch (e) { /* 置けなくてもよい */ }
      show(o);
    })
    .catch(function () { /* 読めなければ出さない */ });
})();
