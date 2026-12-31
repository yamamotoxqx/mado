# site/

Mado の紹介ページ (静的ファイルのみ。ビルド不要。フォントはアプリと同じく Google Fonts)。

- `mado/index.html` 紹介とプライバシー (`#privacy`)。日本語/英語はブラウザーの言語で決まり、`?lang=en` / `?lang=ja` で固定できる
- `mado/download/index.html` ダウンロード (`https://mado.yam.im/download/`)。下の「ダウンロードページ」
- `mado/issues/` 既知の問題 (`https://mado.yam.im/issues/`)。下の「既知の問題のページ」
- `mado/img/` 画像 (`docs/design/` から切り出した webp)
- `mado/img/og.png` 共有のカード (1200×630、300KB 以下)。Playwright で書き出した PNG だけを置く (スクリプトは `site/` に入れない)。文字は端から 60px 以上内側
- `mado/sitemap.xml` / `mado/robots.txt` 検索エンジン向け。ページを足したら sitemap にも足す

## ダウンロードページ

- ふつうのページ (DMG へすぐ飛ばさない)。見ている PC の OS を見分けて、そのカードを上に大きく、残りを「ほかの OS」に小さく出す。上のタブで手で切り替えられる (URL は `?os=mac|windows|linux`。`?lang=` と一緒に使える)
- 見分け方: `?os=` > `navigator.userAgentData.platform` > UA。iPhone・iPad・Android は「PC で開いてください」を出して全部並べる。見分けられないとき・JS が無いときは Mac → Windows → Linux で全部
- ボタンの行き先は `https://github.com/yamamotoxqx/mado/releases/latest/download/` の固定の名前 (`Mado-mac.dmg`・`Mado-linux.AppImage`・`Mado-linux.deb`)。Windows は Microsoft Store (`https://apps.microsoft.com/detail/9NVX9RV28CTG`)。Linux の固定の名前は `.github/workflows/desktop.yml` の `release` ジョブが作る。`/releases/latest/` は下書きと pre-release を飛ばすので、Mac・Linux は正式の Release に入っていないと落とせない

### 出すかどうかの設定 (ページの頭の 1 か所)

`download/index.html` の `<head>` のスクリプトの頭にある。`REPO_PUBLIC` と `VERSION` はトップ (`index.html`) にもあるので、両方を同じ値にする。

| 名前 | 意味 | いつ変える |
| --- | --- | --- |
| `READY` (`{ mac, windows, linux }`) | false のあいだはボタンを「準備中」(押せない) にする | その OS のファイルが入った正式の Release を出したとき true (今は全部 true) |
| `REPO_PUBLIC` | true で足元に GitHub (ソース) のリンク、MIT License を LICENSE へのリンクに。ダウンロードページに「ほかの版 (リリースの一覧)」 | リポジトリを Public にしたとき (2026-12-05 に true) |
| `VERSION` | 例 `'1.0.0'`。足元とダウンロードページに版を出す。空なら出さない | Release を出したとき |

JS が無いときは `READY` が効かず、ボタンは押せる (ふつうのリンク) まま出る。

公開したら `mado/llms.txt` のリンクに GitHub (`https://github.com/yamamotoxqx/mado`) も足す。

## 既知の問題のページ

- GitHub の issue を、開いた人のブラウザーが公開 API (`api.github.com/repos/yamamotoxqx/mado/issues`) から直接読んで並べる (`issues/issues.js`)。ビルドも Actions の変更も要らず、issue を立てる・閉じるとすぐ反映される。リポジトリが公開であることが前提
- 「対応中」= 開いている issue 全部。「直ったもの」= 閉じた issue のうち「完了」で閉じたもの (`state_reason: completed`) の新しい 10 件。「Not planned」や重複で閉じたもの・プルリクエストは出さない
- 載せたくない issue は、ここに出る前提で書く (公開リポジトリなのでどのみち誰でも見られる)。ラベルを付けるとチップで出る
- トークンなしの API は 1 時間に 60 回まで (見る人の IP ごと)。結果は 10 分 sessionStorage に置く。読めないときは GitHub の issue へのリンクを出す
- issue は日本語だけ。英語のページでも題はそのまま (「Issues are written in Japanese.」と書いてある)
- トップとダウンロードページの知らせ (`issues-banner.js`。開いている issue が 0 件なら何も出ない・読めないときも出さない)
  - ラベル **`重大`** の付いた開いている issue があれば、ヘッダーのすぐ下に赤い警告 (件数・題を 3 件まで・既知の問題へのリンク)
  - 重大なものが無ければ、ヘッダーの言語の切り替えの左に小さい黄色の ⚠ と件数だけ (既知の問題へのリンク。黄色は Kasane に無いので `issues-banner.js` の中で決めている)
  - 「重大」かどうかは GitHub の issue にラベル `重大` を付ける・外すだけで変わる (既知の問題のページでも赤いチップで出て、対応中の上に並ぶ)

## 足元 (トップ・ダウンロード・既知の問題)

アプリの設定 (この PC) の足元と同じ並び・同じ文言 (`public/strings.js` の `about.*`)。Mado / 一行の説明 / 版 (`VERSION`) / ダウンロード · プライバシー · サポート · 既知の問題 · フィードバック · GitHub (`REPO_PUBLIC` のときだけ) / MIT License / Built with care by …。フィードバックは `public/links.js` と同じ Google フォームで、事前入力は「アプリ」の欄に `Web サイト` だけ。

## 検索 (Search Console)

- `index.html` の `<meta name="google-site-verification">` は Search Console の所有権確認。**確認後も消さない** (消すと所有権が外れる)。JS で出さず、静的な HTML に書く
- 日本語と英語は同じ URL (`?lang=en`) なので `hreflang` は付けない。`canonical` は `https://mado.yam.im/`
- 構造化データ (JSON-LD の `SoftwareApplication`) は、アプリを公開してから足す

## アクセス解析 (サイトだけ。アプリには無い)

- Google アナリティクス (GA4、測定 ID `G-68T9853SWC`。このサイト専用のプロパティ)。コードは `analytics.js` (トップ・ダウンロード・既知の問題のページから読む)
- 同意のバナーは出さず、開いたときから数える (2026-12-10 に変更)。Do Not Track・Global Privacy Control がオンなら読み込まない
- EU・英国・スイスは Consent Mode の地域別の既定値で `analytics_storage: denied` (Cookie を使わない)。広告向け (`ad_*`) は全地域で denied。Google シグナル・広告のパーソナライズはオフ
- ダウンロードボタンのクリックはイベント `mado_download` (`file_name`・`os`)。Microsoft Store のボタンは `data-file="microsoft-store"` の値が `file_name` になる。App Store などへのリンクは GA の拡張計測 (outbound click) に任せる
- 動くのは `https://mado.yam.im` だけ (localhost・file:・ほかのホストでは何もしない)
- 足元に GA を使っていることの一行 (利用規約の開示。消さない)
- プライバシーの節 (`#privacy`) はアプリ (App Store 提出用) のことだけを書く。サイトの解析の説明は載せない (2026-12-10 の決定)

公開先: `https://mado.yam.im/` (`site/mado/` の中身をサイトの直下に出す)。

## GitHub Pages で出す

`.github/workflows/pages.yml` が main の `site/mado/` を Pages に出す 。

1. Settings > Pages: Source = **GitHub Actions**、Custom domain = `mado.yam.im`
2. yam.im の DNS: `mado` の CNAME を `yamamotoxqx.github.io` に
3. 証明書が出たら「Enforce HTTPS」をオン
