# Mac 版を出す (リリースの手順)

Mac 版 (Mado サーバー) は、Developer ID で署名して Apple の公証を通した `.dmg` を、このリポジトリ `yamamotoxqx/mado` の Releases に置く (SPEC 6.2)。
ダウンロードの入り口は `https://mado.yam.im/download/` (`site/mado/download/index.html`)。OS ごとのカードを出すふつうのページで、Mac のボタンが
`https://github.com/yamamotoxqx/mado/releases/latest/download/Mado-mac.dmg` (いちばん新しい Release の `Mado-mac.dmg`) を指す。
ボタンを出すかどうか (`READY`。今は全部 true) などの設定の意味は `site/README.md` の「ダウンロードページ」。
アプリ・サイトのリンクはどれも `/download/` に向けているので、置き場所を変えるときはこのページだけ直せばいい。

## 0. 準備 (証明書など)

- キーチェーンに「Developer ID Application」証明書がある: `security find-identity -v -p codesigning`
- 公証の資格情報を notarytool のキーチェーンプロファイルに入れる (Apple ID とアプリ用パスワードはキーチェーンに入り、ファイルには書かない):
  ```sh
  xcrun notarytool store-credentials mado-notary --apple-id <Apple ID> --team-id <Team ID>
  ```
- `desktop/Local.env` (Git 管理しない) に書く。例と説明は `desktop/Local.env.example`:
  ```sh
  APPLE_RELEASE_IDENTITY="Developer ID Application: …"   # SHA-1 でもよい
  APPLE_NOTARY_PROFILE="mado-notary"
  ```
- Xcode → Settings → Accounts にチームの Apple ID (Account Holder か Admin) が入っている。Mac のカメラの Developer ID のプロファイルは、`npm run release` の中で Xcode が作る。
- `.dmg` の背景と並びは Finder に書かせる (`osascript`)。初回のビルドで「(ターミナルなど、ビルドを動かしているアプリ) が Finder を制御しようとしています」の許可が出るので「許可」。断ったときは システム設定 → プライバシーとセキュリティ → オートメーション で、そのアプリの「Finder」をオンにする。`npm run release` は許可が無いと止まる (無地の `.dmg` を配らないため。開発用の `npm run build` は警告して無地で続ける)。ビルドの前に「Mado」のボリューム (前の `.dmg`) をつないでいたら取り出しておく。

## 1. バージョンを上げる

- Mac: `desktop/src-tauri/tauri.conf.json` の `version` (例 `1.0.0` → `1.0.1`)。
  ビルド番号 (CFBundleVersion) は `npm run release` が git のコミット数で入れる (SPEC 9.2)。`bundle.macOS.bundleVersion` は git が無いときの予備なので、ふつうは触らなくていい。
- iPhone: `ios/project.yml` の `MARKETING_VERSION` (と `CURRENT_PROJECT_VERSION`)。
  1.1.0 と 1.0.x のあいだは Wi-Fi ではつながらない (USB はつながる)。1.1.0 からは、`hello` の `features` で相手にできることを見分けるので、版がずれても使える。**iPhone 側も変えたときは同じ番号にそろえる**、Mac だけ直したときは Mac だけ上げる、を目安にする。
- コミットして main に入れる (ビルド番号がコミット数なので、main に入れてからビルドする)。

## 2. 作る

```sh
cd desktop
npm install
PATH="/opt/homebrew/opt/rustup/bin:$PATH" npm run release
```

- 中でやること: サーバーの単体実行化 → Mac のカメラ (archive → Developer ID で書き出し) → `tauri build` → 署名 (拡張 → sidecar → アプリ、`--timestamp`) → アプリを公証して staple → `.dmg` を作って (Finder で背景と並びを付ける) 署名 → `.dmg` を公証して staple → 確認。公証は 2 回で、それぞれ数分かかる。
- 公証が通らないときは `notarytool log` の `issues` を出して止まる。
- 最後に「配る版の確認」がすべて OK になること (Gatekeeper の判定が `Notarized Developer ID`・staple・署名・各部のタイムスタンプ・`get-task-allow` が無いこと)。
- できるもの (`desktop/src-tauri/target/release/bundle/dmg/`):
  - `Mado_<version>_aarch64.dmg`
  - `Mado-mac.dmg` (同じ中身。ダウンロードの URL が変わらないように名前を固定したもの)
  - `Mado-mac.dmg.sha256`
- Apple シリコン (aarch64) だけ。Intel の Mac 向けは今は作らない (サイトにも「Apple シリコン」と書いている)。

## 3. GitHub の Release に上げる

タグは `v<version>` (例 `v1.0.1`)。

**`/releases/latest/` は、下書き (draft) と pre-release を飛ばして、いちばん新しい正式の Release を指す。**
Mac 版を置いた Release は「pre-release」にしないで公開し、「Set as the latest release」にする。そうしないとダウンロードの入り口から落とせない。

### gh で (おすすめ)

```sh
cd desktop/src-tauri/target/release/bundle/dmg
V=1.0.1
# Windows・Linux の CI がタグで下書きの Release を作っていれば、そこに足す
gh release view v$V -R yamamotoxqx/mado && \
  gh release upload v$V Mado-mac.dmg Mado-mac.dmg.sha256 -R yamamotoxqx/mado
# 無ければ作る
gh release create v$V Mado-mac.dmg Mado-mac.dmg.sha256 -R yamamotoxqx/mado \
  --title "Mado $V" --notes "Mac (Apple シリコン、macOS 12.3 以降) / Apple silicon Mac, macOS 12.3 or later" --draft
# 中身を確かめてから公開する (pre-release を外し、latest にする)
gh release edit v$V -R yamamotoxqx/mado --draft=false --prerelease=false --latest
```

`gh release create` はタグが無ければ main の先頭に作る。別のコミットにするなら `--target <commit>`。

### github.com の画面で

1. https://github.com/yamamotoxqx/mado/releases → CI の下書き (`v<version>`) があれば Edit、無ければ「Draft a new release」でタグ `v<version>` を作る。
2. `Mado-mac.dmg` と `Mado-mac.dmg.sha256` をドラッグして上げる。
3. 「Set as a pre-release」を外し、「Set as the latest release」にして「Publish release」。

## Windows・Linux

- Windows の正式版は Microsoft Store (`Mado - Recorder & Webcam`)。Actions の artifact `mado-windows-msix` (未署名) を Partner Center に出す。版は `<version>.0`。
- 署名なしの `.exe` (`Mado-windows-setup.exe`) は、ストアを使えない人のために Releases に置く。ダウンロードページには出さない。
- Linux はベータ。`Mado-linux.AppImage`・`Mado-linux.deb` を Releases に置く。

## 4. 出したあとに確かめる

- `https://mado.yam.im/download/` の Mac のボタンで `Mado-mac.dmg` のダウンロードが始まる。
- 落とした `.dmg` の SHA-256 が `.sha256` と同じ: `shasum -a 256 ~/Downloads/Mado-mac.dmg`
- 落とした `.dmg` (ダウンロードの印 `com.apple.quarantine` が付いている) を開き、Mado を「アプリケーション」に入れて開くと、警告が出ずに起動する。
  ```sh
  spctl -a -vvv -t open --context context:primary-signature ~/Downloads/Mado-mac.dmg   # source=Notarized Developer ID
  spctl -a -vvv -t exec /Applications/Mado.app                                         # source=Notarized Developer ID
  ```
- 設定 →「この PC」→ Mac のカメラ「入れる」で入り、Photo Booth などで「Mado」が映る (`systemextensionsctl list`)。
- できればこの Mac を登録していない別の Mac で同じことを確かめる (開発プロファイルではなく Developer ID のプロファイルで動くことの確認)。
- iPhone の使い方の「ダウンロードリンクを送る」で送った URL (`https://mado.yam.im/download/`) から落とせる。

## リポジトリを公開したとき (2026-12-05 に済み)

`docs/PUBLISHING.md` の 1・2 を済ませてから公開し、次を行った。`VERSION` だけは Release を出すたびに直す:

- `public/links.js` の `repoPublic`、`ios/Mado/Util/Links.swift` の `repoPublic`、`desktop/src-tauri/src/main.rs` の `mod links` の `REPO_PUBLIC` を `true` にして、`npm run test:strings` で 3 か所が同じか確かめる (PUBLISHING.md の 3)。
- Releases が見えること 。
- サイトの `site/mado/download/index.html` の頭の `READY.mac`・`REPO_PUBLIC`・`VERSION` と、トップ (`site/mado/index.html`) の `REPO_PUBLIC`・`VERSION` を直す (`site/README.md` の表)。
