# リポジトリを公開する前に確かめること

公開 (GitHub の Public 化) と MIT License での配布の前に、次を確かめる。**履歴の書き換えや公開はまだしない** (これは手順のメモ)。

## 1. 秘密や個人の情報が履歴に入っていないか

今のファイルだけでなく、**Git の履歴全部**を調べる (一度コミットして消したものも履歴に残る)。

- 入っていてはいけないもの: Apple の Team ID (10 文字)・Bundle ID の本物の値、証明書 (`.p12` `.cer`)・鍵、プロビジョニングプロファイル (`.mobileprovision` `.provisionprofile`)、`ios/Local.xcconfig`・`desktop/Local.env`、`data/`・`recordings/`・`cert/` の中身、メールアドレス・本名・端末名 (「○○の iPhone」) などの個人の情報。
- ファイル名で探す:
  ```sh
  git log --all --name-only --pretty=format: | sort -u | grep -Ei 'Local\.(xcconfig|env)$|\.p12$|\.cer$|\.pem$|\.key$|provision|^data/|^recordings/|^cert/'
  ```
- 文字で探す (Team ID は `desktop/Local.env` か `ios/Local.xcconfig` の値に置き換える):
  ```sh
  git log --all -p | grep -n '<Team ID>'
  git log --all -p | grep -nEi 'DEVELOPMENT_TEAM *= *[A-Z0-9]{10}|APPLE_TEAM_ID *= *[A-Z0-9]{10}|BEGIN (RSA |EC )?PRIVATE KEY|@gmail\.com'
  ```
- [gitleaks](https://github.com/gitleaks/gitleaks) で履歴全体を調べる:
  ```sh
  brew install gitleaks
  gitleaks git --redact -v .        # 履歴全体 (古い版は gitleaks detect --source . -v)
  gitleaks dir --redact -v .        # 今のファイルだけ
  ```
- コミットの作者名・メールアドレスも公開される: `git log --all --format='%an <%ae>' | sort -u` で確かめ、出したくなければ GitHub の noreply アドレスにするか、履歴を書き換える (`git filter-repo --mailmap`)。
- 見つかったら: 鍵・証明書は**失効して作り直す** (履歴から消しても、一度出たものは漏れたものとして扱う)。履歴から消すのは `git filter-repo` (`brew install git-filter-repo`)。書き換えたら全ブランチを force push することになるので、公開の直前に 1 回だけ行う。

## 2. 公開するものの中身

- `site/` を含めるか (サイトは別に公開している)。`docs/design/` の画像・`docs/PROMPTS.md` などの作業メモを残すか。
- README に英語があるか。冒頭に英語の説明・インストール (mado.yam.im/download/)・ライセンスの一行がある (2026-12-03)。ほかは日本語。
- `LICENSE` (MIT、Copyright (c) 2026 yamamotoxqx) があり、README の最後にライセンスの一行があること。

## 3. 公開したら

- `public/links.js`・`ios/Mado/Util/Links.swift`・`desktop/src-tauri/src/main.rs` の `mod links` の `repoPublic` / `REPO_PUBLIC` を true にする (設定の足元に GitHub のリンクが出て、「MIT License」が LICENSE へのリンクになる)。`npm run test:strings` で 3 か所が同じか確かめる。
- Releases に Mac 版を置く (`docs/RELEASING.md`)。使い方の「ダウンロードリンクを送る」(`Links.download`) は `https://mado.yam.im/download/` で、そのページの Mac のボタンが Releases の最新の `Mado-mac.dmg` を指す (非公開のあいだはほかの人には 404。`READY.mac` は公開してから true。`site/README.md`)。
