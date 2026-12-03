# site/

Mado の紹介ページ (静的ファイルのみ。ビルド不要。フォントはアプリと同じく Google Fonts)。

- `mado/index.html` 紹介とプライバシー (`#privacy`)。日本語/英語はブラウザーの言語で決まり、`?lang=en` / `?lang=ja` で固定できる
- `mado/img/` 画像 (`docs/design/` から切り出した webp)

## アクセス解析 (このページだけ)

- Google アナリティクス (GA4、測定 ID `G-68T9853SWC`。このページ専用のプロパティ)。測定 ID は `index.html` 末尾のスクリプトの `GA_ID`
- 同意 (下のバナーの「使ってよい」) するまで何も読み込まない。選択は `localStorage` の `mado-analytics` (`granted` / `denied`)。プライバシーの「アクセス解析の設定を変える」で変えられる
- 動くのは `https://mado.yam.im` だけ (localhost・file:・ほかのホストでは何もしない)。Do Not Track がオンならバナーも出さない
- Google シグナル・広告のパーソナライズはオフ (Consent Mode で広告向けは denied)
- アプリ (iPhone・PC) とサーバーには解析は入れない

公開先: `https://mado.yam.im/` (`site/mado/` の中身をサイトの直下に出す)。

## GitHub Pages で出す

`.github/workflows/pages.yml` が main の `site/mado/` を Pages に出す (非公開リポジトリのままで可。GitHub Pro)。ソースは非公開のまま、ページだけ公開される。

1. Settings > Pages: Source = **GitHub Actions**、Custom domain = `mado.yam.im`
2. yam.im の DNS: `mado` の CNAME を `yamamotoxqx.github.io` に
3. 証明書が出たら「Enforce HTTPS」をオン
