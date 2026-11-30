# site/

Mado の紹介ページ (静的ファイルのみ。ビルド不要。フォントはアプリと同じく Google Fonts)。

- `mado/index.html` 紹介とプライバシー (`#privacy`)。日本語/英語はブラウザーの言語で決まり、`?lang=en` / `?lang=ja` で固定できる
- `mado/img/` 画像 (`docs/design/` から切り出した webp)
- `index.html` `/mado/` へ転送するだけ (yam.im の直下に置く場合)

公開先の想定: `https://yam.im/mado/` (このフォルダーの中身をサイトの直下に置く)。

## GitHub Pages で出す

`.github/workflows/pages.yml` が main の `site/` を Pages に出す (非公開リポジトリのままで可。GitHub Pro)。
ソースは非公開のまま、ページだけ公開される。

1. Settings > Pages: Source = **GitHub Actions**、Custom domain = `yam.im`
2. yam.im の DNS: A レコード `185.199.108.153` `185.199.109.153` `185.199.110.153` `185.199.111.153`
   (必要なら AAAA `2606:50c0:8000::153` 〜 `2606:50c0:8003::153`)、`www` は CNAME `yamamotoxqx.github.io`
3. 証明書が出たら「Enforce HTTPS」をオン → `https://yam.im/mado/` (`https://yam.im/` は `/mado/` に転送)
