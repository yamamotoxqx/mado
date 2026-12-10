# site/

Mado の紹介ページ (静的ファイルのみ。ビルド不要。フォントはアプリと同じく Google Fonts)。

- `mado/index.html` 紹介とプライバシー (`#privacy`)。日本語/英語はブラウザーの言語で決まり、`?lang=en` / `?lang=ja` で固定できる
- `mado/download/index.html` ダウンロード (`https://mado.yam.im/download/`)。下の「ダウンロードページ」
- `mado/img/` 画像 (`docs/design/` から切り出した webp)
- `mado/img/og.png` 共有のカード (1200×630、300KB 以下)。Playwright で書き出した PNG だけを置く (スクリプトは `site/` に入れない)。文字は端から 60px 以上内側
- `mado/sitemap.xml` / `mado/robots.txt` 検索エンジン向け。ページを足したら sitemap にも足す

## ダウンロードページ

- ふつうのページ (DMG へすぐ飛ばさない)。見ている PC の OS を見分けて、そのカードを上に大きく、残りを「ほかの OS」に小さく出す。上のタブで手で切り替えられる (URL は `?os=mac|windows|linux`。`?lang=` と一緒に使える)
- 見分け方: `?os=` > `navigator.userAgentData.platform` > UA。iPhone・iPad・Android は「PC で開いてください」を出して全部並べる。見分けられないとき・JS が無いときは Mac → Windows → Linux で全部
- ボタンの行き先は `https://github.com/yamamotoxqx/mado/releases/latest/download/` の固定の名前 (`Mado-mac.dmg`・`Mado-windows-setup.exe`・`Mado-linux.AppImage`・`Mado-linux.deb`)。Windows・Linux の固定の名前は `.github/workflows/desktop.yml` の `release` ジョブが作る。`/releases/latest/` は下書きと pre-release を飛ばすので、どの OS も正式の Release に入っていないと落とせない
- アクセス解析は入れない (トップのページだけ)

### 出すかどうかの設定 (ページの頭の 1 か所)

`download/index.html` の `<head>` のスクリプトの頭にある。`REPO_PUBLIC` と `VERSION` はトップ (`index.html`) にもあるので、両方を同じ値にする。

| 名前 | 意味 | いつ変える |
| --- | --- | --- |
| `READY` (`{ mac, windows, linux }`) | false のあいだはボタンを「準備中」(押せない) にする | その OS のファイルが入った正式の Release を出し、**リポジトリを公開してから** true (非公開のあいだは Releases がほかの人には 404) |
| `REPO_PUBLIC` | true で足元に GitHub (ソース) のリンク、MIT License を LICENSE へのリンクに。ダウンロードページに「ほかの版 (リリースの一覧)」 | リポジトリを Public にしたとき |
| `VERSION` | 例 `'1.0.0'`。足元とダウンロードページに版を出す。空なら出さない | Release を出したとき |

JS が無いときは `READY` が効かず、ボタンは押せる (ふつうのリンク) まま出る。

公開したら `mado/llms.txt` のリンクに GitHub (`https://github.com/yamamotoxqx/mado`) も足す。

## 足元 (トップとダウンロードページ)

アプリの設定 (この PC) の足元と同じ並び・同じ文言 (`public/strings.js` の `about.*`)。Mado / 一行の説明 / 版 (`VERSION`) / ダウンロード · プライバシー · フィードバック · GitHub (`REPO_PUBLIC` のときだけ) / MIT License / Built with care by …。フィードバックは `public/links.js` と同じ Google フォームで、事前入力は「アプリ」の欄に `Web サイト` だけ。

## 検索 (Search Console)

- `index.html` の `<meta name="google-site-verification">` は Search Console の所有権確認。**確認後も消さない** (消すと所有権が外れる)。JS で出さず、静的な HTML に書く
- 日本語と英語は同じ URL (`?lang=en`) なので `hreflang` は付けない。`canonical` は `https://mado.yam.im/`
- 構造化データ (JSON-LD の `SoftwareApplication`) は、アプリを公開してから足す

## アクセス解析 (サイトだけ。アプリには無い)

- 方針: アプリ (iPhone・PC) とサーバーは何も集めない。サイトだけ、個人を特定しない形で数える (2026-12-10 に同意バナー方式から変更)
- Google アナリティクス (GA4、測定 ID `G-68T9853SWC`。このサイト専用のプロパティ)。コードは `analytics.js` (トップとダウンロードページの両方から読む)
- 同意のバナーは出さず、開いたときから数える。止まるのは: プライバシーの「計測をやめる」(`localStorage` の `mado-analytics` が `denied`)、Do Not Track、Global Privacy Control
- EU・英国・スイスは Consent Mode の地域別の既定値で `analytics_storage: denied` (Cookie を使わない)。広告向け (`ad_*`) は全地域で denied。Google シグナル・広告のパーソナライズはオフ
- ダウンロードボタンのクリックはイベント `mado_download` (`file_name`・`os`)。App Store などへのリンクは GA の拡張計測 (outbound click) に任せる
- 動くのは `https://mado.yam.im` だけ (localhost・file:・ほかのホストでは何もしない)
- 電気通信事業法の外部送信規律の公表はトップの `#external` (GA と Google Fonts)。外部に送るものを足したら、この表も直す

公開先: `https://mado.yam.im/` (`site/mado/` の中身をサイトの直下に出す)。

## GitHub Pages で出す

`.github/workflows/pages.yml` が main の `site/mado/` を Pages に出す (リポジトリは非公開でも公開でも可。非公開のときは GitHub Pro が要り、ソースは非公開のままページだけ公開される)。

1. Settings > Pages: Source = **GitHub Actions**、Custom domain = `mado.yam.im`
2. yam.im の DNS: `mado` の CNAME を `yamamotoxqx.github.io` に
3. 証明書が出たら「Enforce HTTPS」をオン
