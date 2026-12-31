// サイト (mado.yam.im) のアクセス解析。トップ (index.html)・ダウンロード (download/index.html)・既知の問題 (issues/index.html) から読む。
// アプリ (iPhone・PC) には解析は無い。サイトだけ GA4 で数える。同意のバナーは出さない。
// Do Not Track・Global Privacy Control がオンなら読み込まない。EU・英国・スイスは Consent Mode で Cookie を使わない。
(function () {
  // Google アナリティクス (GA4) の測定 ID。公開される値 (秘密ではない)。このサイト専用のプロパティ
  var GA_ID = 'G-68T9853SWC';
  // EEA (EU 27 か国 + アイスランド・リヒテンシュタイン・ノルウェー) と英国・スイス
  var NO_COOKIE_REGIONS = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'IS', 'LI', 'NO', 'GB', 'CH'];

  // 本番のホストでだけ動かす (localhost・file:・プレビューでは何もしない)
  var live = location.protocol === 'https:' && location.hostname === 'mado.yam.im';
  // ブラウザーの「追跡しないで」の設定
  var browserOff = navigator.doNotTrack === '1' || window.doNotTrack === '1' || navigator.globalPrivacyControl === true;
  var loaded = false;

  function active() { return live && !browserOff; }

  function load() {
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

  // ダウンロードボタン (GitHub Releases の固定の名前と、data-file の付いた Microsoft Store) を押した回数。読み込んでいるときだけ送る
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href*="/releases/latest/download/"], a[data-file]');
    if (!a || !loaded) return;
    var os = a.closest('[data-os]');
    gtag('event', 'mado_download', { file_name: a.dataset.file || a.getAttribute('href').split('/').pop(), os: os ? os.dataset.os : '' });
  });

  if (active()) load();
})();
