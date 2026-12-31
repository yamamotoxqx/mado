// 外へのリンクとフィードバックのフォーム (SPEC 9.3)。値はここと ios/Mado/Util/Links.swift と
// desktop/src-tauri/src/main.rs の mod links の 3 か所で同じにする (npm run test:strings が確かめる)
//   feedbackForm: Google フォームの「事前入力した URL」の ID (https://docs.google.com/forms/d/e/<ID>/viewform)。空のあいだは「フィードバックを送る」を出さない
//   feedbackEntries: 事前入力の項目の番号 (entry.<番号>)。app = アプリとバージョン、device = 端末、connection = つなぎ方
//   repoPublic: リポジトリを公開するまでは false (GitHub のリンクを出さない)
window.MadoLinks = {
  site: 'https://mado.yam.im/',
  privacy: 'https://mado.yam.im/#privacy',
  github: 'https://github.com/yamamotoxqx/mado',
  license: 'https://github.com/yamamotoxqx/mado/blob/main/LICENSE',
  repoPublic: true,
  // Windows で USB に要る Apple Devices (SPEC 6.1)。アプリからはストアのアプリで、ブラウザーからはストアのページを開く
  appleDevices: 'https://apps.microsoft.com/detail/9np83lwlpz9k',
  appleDevicesStore: 'ms-windows-store://pdp/?ProductId=9NP83LWLPZ9K',
  feedbackForm: '1FAIpQLSfacJphLK4AvlMcn-CHcWUp3RldJkp-HowlFsqtGDKk9zsMWA',
  feedbackEntries: { app: '1235439822', device: '578293657', connection: '912961709' },
};

/** 事前入力した Google フォームの URL。フォームが未設定なら '' (そのときは「フィードバックを送る」を出さない) */
window.MadoLinks.feedbackUrl = function feedbackUrl({ app, device, connection }) {
  const L = window.MadoLinks;
  const e = L.feedbackEntries || {};
  if (!L.feedbackForm || !e.app || !e.device || !e.connection) return '';
  const q = new URLSearchParams({ usp: 'pp_url' });
  q.set(`entry.${e.app}`, app || '');
  q.set(`entry.${e.device}`, device || '');
  q.set(`entry.${e.connection}`, connection || '');
  return `https://docs.google.com/forms/d/e/${encodeURIComponent(L.feedbackForm)}/viewform?${q}`;
};
