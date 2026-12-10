// 既知の問題 (issues/index.html)。GitHub の公開 API から issue を読んで並べる。
// 開いた人のブラウザーが直接読む (トークン無し。1 時間に 60 回まで/IP) ので、結果は 10 分 sessionStorage に置く。
// プルリクエストは除く。閉じたものは「直した」(state_reason が completed) だけを出す。
(function () {
  var params = new URLSearchParams(location.search);
  var CACHE_KEY = 'mado-issues-v2';
  var CACHE_MS = 10 * 60 * 1000;
  var API = 'https://api.github.com/repos/' + REPO + '/issues';
  var CRITICAL = '重大';   // 大きく出すラベル (../issues-banner.js と同じ)。対応中の一覧では上に並べる
  var data = null;   // { open: [], fixed: [] }

  // 足元: GitHub・LICENSE・版 (設定は <head>)
  document.querySelectorAll('[data-repo], [data-license]').forEach(function (e) { e.hidden = !REPO_PUBLIC; });
  document.querySelectorAll('[data-license-text]').forEach(function (e) { e.hidden = REPO_PUBLIC; });
  if (VERSION) document.querySelectorAll('[data-version]').forEach(function (e) { e.textContent = 'Mado ' + VERSION; e.hidden = false; });

  function both(ja, en) { return '<span lang="ja">' + ja + '</span><span lang="en">' + en + '</span>'; }
  function date(s) {
    var d = new Date(s);
    return {
      ja: d.toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric' }),
      en: d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
    };
  }

  function item(issue, fixed) {
    var li = document.createElement('li');
    var a = document.createElement('a');
    a.href = issue.html_url;
    var t = document.createElement('div');
    t.className = 't';
    t.textContent = issue.title;   // タイトルは textContent で (HTML として読まない)
    var m = document.createElement('div');
    m.className = 'm';
    var st = document.createElement('span');
    st.className = 'chip ' + (fixed ? 'ok' : 'open');
    st.innerHTML = fixed ? both('直った', 'Fixed') : both('対応中', 'Open');
    m.appendChild(st);
    var num = document.createElement('span');
    num.textContent = '#' + issue.number;
    m.appendChild(num);
    var d = date(fixed ? issue.closed_at : issue.created_at);
    var when = document.createElement('span');
    when.innerHTML = fixed ? both(d.ja + 'に直した', 'Fixed ' + d.en) : both(d.ja + 'に報告', 'Reported ' + d.en);
    m.appendChild(when);
    (issue.labels || []).forEach(function (l) {
      var c = document.createElement('span');
      if (l.name === CRITICAL) {
        c.className = 'chip open';
        c.innerHTML = both('重大', 'Serious');
      } else {
        c.className = 'chip';
        c.textContent = l.name;
      }
      m.appendChild(c);
    });
    a.appendChild(t);
    a.appendChild(m);
    li.appendChild(a);
    return li;
  }

  function render() {
    var open = document.getElementById('open');
    var fixed = document.getElementById('fixed');
    open.textContent = '';
    fixed.textContent = '';
    data.open.forEach(function (i) { open.appendChild(item(i, false)); });
    data.fixed.forEach(function (i) { fixed.appendChild(item(i, true)); });
    var c = document.getElementById('openCount');
    c.textContent = String(data.open.length);
    c.hidden = false;
    var os = document.getElementById('openState');
    os.hidden = data.open.length > 0;
    os.innerHTML = both('いまわかっている問題はありません。', 'No known issues right now.');
    var fs = document.getElementById('fixedState');
    fs.hidden = data.fixed.length > 0;
    fs.innerHTML = both('まだありません。', 'Nothing yet.');
  }

  function failed() {
    var msg = both('読み込めませんでした。', 'Couldn’t load the list.') + ' <a href="https://github.com/' + REPO + '/issues">' + both('GitHub で見る', 'See on GitHub') + '</a>';
    document.getElementById('openState').innerHTML = msg;
    document.getElementById('fixedState').hidden = true;
  }

  function get(q) {
    return fetch(API + '?' + q, { headers: { Accept: 'application/vnd.github+json' } }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }
  function slim(i) {
    return { number: i.number, title: i.title, html_url: i.html_url, created_at: i.created_at, closed_at: i.closed_at, labels: (i.labels || []).map(function (l) { return { name: l.name }; }) };
  }
  function isIssue(i) { return !i.pull_request; }

  function load() {
    try {
      var c = JSON.parse(sessionStorage.getItem(CACHE_KEY) || 'null');
      if (c && Date.now() - c.at < CACHE_MS) { data = c.data; render(); return; }
    } catch (e) { /* 読めなければ取り直す */ }
    Promise.all([
      get('state=open&per_page=100&sort=created&direction=desc'),
      get('state=closed&per_page=100&sort=updated&direction=desc')
    ]).then(function (res) {
      var fixed = res[1].filter(function (i) { return isIssue(i) && i.state_reason === 'completed'; });
      fixed.sort(function (a, b) { return new Date(b.closed_at) - new Date(a.closed_at); });
      var open = res[0].filter(isIssue).map(slim);
      var crit = function (i) { return i.labels.some(function (l) { return l.name === CRITICAL; }) ? 0 : 1; };
      open.sort(function (a, b) { return crit(a) - crit(b) || b.number - a.number; });
      data = { open: open, fixed: fixed.slice(0, FIXED_MAX).map(slim) };
      try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), data: data })); } catch (e) { /* 置けなくてもよい */ }
      render();
    }).catch(failed);
  }
  load();

  // サイトの中のリンクに ?lang= を引き継ぐ
  function keepLang() {
    var l = params.get('lang');
    document.querySelectorAll('a[data-keep-lang]').forEach(function (a) {
      var parts = a.dataset.keepLang.split('#');
      a.setAttribute('href', parts[0] + (l ? '?lang=' + l : '') + (parts[1] ? '#' + parts[1] : ''));
    });
  }
  keepLang();

  // 言語の切り替えはページを読み直さずに。URL は ?lang= を残す
  document.querySelectorAll('.lang a').forEach(function (a) {
    a.addEventListener('click', function (e) {
      e.preventDefault();
      var l = a.dataset.to;
      document.documentElement.lang = l;
      document.documentElement.dataset.l = l;
      document.title = l === 'en' ? 'Mado known issues' : 'Mado の既知の問題';
      params.set('lang', l);
      history.replaceState(null, '', location.pathname + '?lang=' + l);
      keepLang();
    });
  });
})();
