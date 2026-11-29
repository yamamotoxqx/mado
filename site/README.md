# site/

Mado の紹介ページ (静的ファイルのみ。ビルド不要・外部の読み込みなし)。

- `mado/index.html` 紹介とプライバシー (`#privacy`)。日本語/英語はブラウザーの言語で決まり、`?lang=en` / `?lang=ja` で固定できる
- `mado/img/` 画像 (`docs/design/` から切り出した webp)
- `index.html` `/mado/` へ転送するだけ (yam.im の直下に置く場合)

公開先の想定: `https://yam.im/mado/` (このフォルダーの中身をサイトの直下に置く)。

## GitHub Pages で出す

コードのリポジトリ (mado) は非公開なので、公開用のリポジトリ `yamamotoxqx.github.io` (公開) に
このフォルダーの中身 (`index.html` `CNAME` `.nojekyll` `mado/`) をそのまま置く。

1. GitHub で公開リポジトリ `yamamotoxqx.github.io` を作り、上のファイルを main に置く
2. Settings > Pages: Source = Deploy from a branch / main / (root)、Custom domain = `yam.im`
3. yam.im の DNS: A レコード `185.199.108.153` `185.199.109.153` `185.199.110.153` `185.199.111.153`
   (必要なら AAAA `2606:50c0:8000::153` 〜 `8003::153`)、`www` は CNAME `yamamotoxqx.github.io`
4. 証明書が出たら「Enforce HTTPS」をオン → `https://yam.im/mado/`
