// サイト (mado.yam.im) のアクセス解析。トップ (index.html) とダウンロードページ (download/index.html) から読む。
// 方針: アプリ (iPhone・PC) は何も集めない。サイトだけ、個人を特定しない形で GA4 で数える。同意のバナーは出さない
// (外部送信の公表はトップの #external)。止めるのはプライバシーの節の「計測をやめる」・Do Not Track・Global Privacy Control。
// EU・英国・スイスは Consent Mode で analytics_storage を denied にして Cookie を使わない。
(function () {
  // Google アナリティクス (GA4) の測定 ID。公開される値 (秘密ではない)。このサイト専用のプロパティ
  var GA_ID = 'G-68T9853SWC';
  // 「計測をやめる」の記録。'denied' のときだけ止める (以前の同意バナーの値もそのまま使う)
  var KEY = 'mado-analytics';
  // EEA (EU 27 か国 + アイスランド・リヒテンシュタイン・ノルウェー) と英国・スイス
  var NO_COOKIE_REGIONS = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'IS', 'LI', 'NO', 'GB', 'CH'];

  var TEXT = {
    ja: { on: 'このブラウザーでは計測しています。', off: 'このブラウザーでは計測を止めています。', browser: 'ブラウザーの設定により計測していません。', stop: '計測をやめる', resume: '計測を再開する' },
    en: { on: 'Analytics is on in this browser.', off: 'Analytics is off in this browser.', browser: 'Analytics is off because of your browser settings.', stop: 'Stop analytics', resume: 'Resume analytics' }
  };

  // 本番のホストでだけ動かす (localhost・file:・プレビューでは何もしない)
  var live = location.protocol === 'https:' && location.hostname === 'mado.yam.im';
  // ブラウザーの「追跡しないで」の設定
  var browserOff = navigator.doNotTrack === '1' || window.doNotTrack === '1' || navigator.globalPrivacyControl === true;
  var loaded = false;

  function saved() {
    try { return localStorage.getItem(KEY); } catch (e) { return null; }
  }
  function save(v) {
    try { if (v) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); } catch (e) { /* 保存できなければ、この回だけ */ }
  }
  function active() { return live && !browserOff && saved() !== 'denied'; }

  function load() {
    window['ga-disable-' + GA_ID] = false;
    if (loaded) return;
    loaded = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    // 広告向けは全地域で切る。EU・英国・スイスは解析の Cookie も使わない (地域を指定した方が優先される)
    gtag('consent', 'default', { analytics_storage: 'denied', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', region: NO_COOKIE_REGIONS });
    gtag('consent', 'default', { analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
    gtag('js', new Date());
    gtag('config', GA_ID, { allow_google_signals: false, allow_ad_personalization_signals: false });
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(GA_ID);
    document.head.appendChild(s);
  }

  // 計測をやめたとき: 以後の送信を止め、GA の Cookie (_ga, _ga_*) を消す
  function stop() {
    window['ga-disable-' + GA_ID] = true;
    document.cookie.split(';').forEach(function (c) {
      var name = c.split('=')[0].trim();
      if (!/^_ga(_|$)/.test(name)) return;
      var parts = location.hostname.split('.');
      for (var i = 0; i < parts.length - 1; i++) {
        var d = parts.slice(i).join('.');
        document.cookie = name + '=; Max-Age=0; path=/; domain=' + d;
        document.cookie = name + '=; Max-Age=0; path=/; domain=.' + d;
      }
      document.cookie = name + '=; Max-Age=0; path=/';
    });
  }

  // プライバシーの節の表示とボタン (トップだけにある)。言語ごとの節の中にそれぞれ 1 組
  function render() {
    document.querySelectorAll('[data-analytics]').forEach(function (box) {
      var t = TEXT[box.closest('[lang]').getAttribute('lang') === 'en' ? 'en' : 'ja'];
      var status = box.querySelector('[data-analytics-status]');
      var toggle = box.querySelector('[data-analytics-toggle]');
      if (!live) { box.hidden = true; return; }
      box.hidden = false;
      if (browserOff) {
        status.textContent = t.browser;
        toggle.hidden = true;
        return;
      }
      var on = saved() !== 'denied';
      status.textContent = on ? t.on : t.off;
      toggle.textContent = on ? t.stop : t.resume;
      toggle.hidden = false;
    });
  }
  document.querySelectorAll('[data-analytics-toggle]').forEach(function (a) {
    a.addEventListener('click', function (e) {
      e.preventDefault();
      if (saved() === 'denied') { save(null); load(); } else { save('denied'); stop(); }
      render();
    });
  });

  // ダウンロードボタン (GitHub Releases の固定の名前) を押した回数。読み込んでいるときだけ送る
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href*="/releases/latest/download/"]');
    if (!a || !loaded || window['ga-disable-' + GA_ID]) return;
    var os = a.closest('[data-os]');
    gtag('event', 'mado_download', { file_name: a.getAttribute('href').split('/').pop(), os: os ? os.dataset.os : '' });
  });

  if (active()) load();
  render();
})();
