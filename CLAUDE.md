# CLAUDE.md — Mado

Mado は、iPhone のカメラを「PC への高画質録画」と「PC の Web カメラ」の両方に使うための自作システム。iPhone のアプリを「Mado クライアント」、PC のアプリ (サーバーを含む) を「Mado サーバー」と呼ぶ (使う人から見た役割。通信では iPhone 側が待ち受ける。SPEC 2 章「名前」)。
詳しい設計は `docs/SPEC.md`、段階ごとの作業指示は `docs/PROMPTS.md`。作業前に必ず SPEC.md の該当フェーズと関係する章を読むこと。

## 構成

```
server.js            Node.js サーバー (HTTP 8080)。録画受信・iPhone アプリへの接続・ビューアー配信
cli.js               コマンド mado (/ws に role:"cli" で入る。SPEC 6.4)。sea-main.js はアプリに入れる mado-server の入り口 (サーバーとコマンドを兼ねる)
usbmux.js            usbmuxd に直接つなぐ (plist プロトコル)。USB の iPhone の 8765 への TCP と lockdown の端末名
access.js            画面・録画・/ws を開いてよい相手の判定 (既定はこの PC からだけ。SPEC 5)
noise.js             暗号の型 (Noise の NN・NNpsk0。node:crypto だけ。iPhone 側は ios/Mado/Net/Noise.swift。SPEC 4.1)
secure.js            Wi-Fi の iPhone との暗号化した接続とペアリング (SPEC 4.1)
mdns.js              mDNS (dgram だけ) で同じネットワークの iPhone (_mado._tcp) を見つける
fmp4.js              fMP4 の小さな box の読み書き (断片の tfdt を 0 起点に書き換える) と、普通の mp4 への仕上げ (finalize。ffmpeg を使わない。issue #19)
tools/fix-recording.js  保存済みの録画を直す (先頭が 0 秒でない・fMP4 のままのファイルを普通の mp4 に。SPEC 3.2)
public/              ブラウザ側
  viewer.html/js     PC のビューアー兼操作画面。?clean=1 は Webカメラ (OBS) 用、?app=1 は PC アプリ (Mado の画面)
  settings.html/js/css  設定 (/settings)。PC アプリでは設定ウィンドウ、ブラウザーではメイン画面に重ねる
  zoom.js            ズームの操作 (マウス・トラックパッド・タッチ・キー。SPEC 9)
  strings.js         画面の文言 (ja と en。キーは同じにする。SPEC 9.1)
  viewer.css         ビューアーの見た目 (Kasane すみ)
  common.js          ビューアーと設定の小さな共通関数 (セグメント・ビットレートの目安など)
  links.js           サイト・プライバシー・GitHub・フィードバックのフォームの値 (iOS の Links.swift・main.rs の mod links と同じ値。SPEC 9.3)
ios/                 iPhone アプリ Mado (Swift / SwiftUI)。XcodeGen の project.yml で管理
desktop/             PC アプリ (Tauri)。src-tauri/ (Rust。sysext/ は Mac のカメラを入れる・外す Swift)、scripts/build-server.mjs (サーバーの単体実行化)、ui/ (起動中の画面)
  camera-extension/  Mac のカメラ「Mado」(CoreMediaIO Camera Extension、Swift)。XcodeGen の project.yml。SPEC 6.3
  msix/              Windows のストア版 (MSIX) のマニフェストのひな形とアイコン。包むのは scripts/pack-msix.ps1。SPEC 6.1
  dmg/               .dmg の背景 (background.png・@2x。ライトだけ) と作り直す用の元 background-source.html。SPEC 6.2
docs/SPEC.md         設計書 (仕様の正)
docs/strings-en.md   英語の訳の一覧 (node tools/strings-en.js で作り直す)
docs/PUBLISHING.md   リポジトリを公開する前に確かめること
docs/RELEASING.md    Mac 版を出す手順 (バージョン・npm run release・GitHub の Release)
site/mado/           紹介ページ (mado.yam.im)。download/ はダウンロードページ (OS ごと。Releases の最新の固定の名前を指す。site/README.md)
LICENSE              MIT License
docs/PROMPTS.md      フェーズごとの指示文
docs/design/         UI デザインの書き出し画像 (claude.ai のキャンバスから)。一覧は docs/design/README.md
recordings/ data/ cert/  実行時に生成。Git 管理しない
```

## コマンド

- サーバー起動: `npm install && npm start` (保存先変更: `REC_DIR=~/Movies/Mado npm start`)
- ほかの PC からも開けるようにして起動: `MADO_LAN=1 npm start` (既定はこの PC からだけ)
- ネイティブカメラに接続して起動: `NATIVE_CAMERA=192.168.x.x:8765 npm start`
- iOS シミュレーターの Mado クライアントも「見つかった iPhone」に出して起動 (開発・スクリーンショット用): `MADO_SHOW_SIMULATOR=1 npm start`
- サーバーのネイティブ受信テスト: `npm run test:native` (偽 iPhone で ack・重複・再接続・普通の mp4 への仕上げ (co64・撮影情報・B フレームのある 30/60fps の音ずれ・AVFoundation で全フレームにシークできる)・プレビュー中継・設定共有・fix-recording を確認。swift と、確かめる用の ffmpeg/ffprobe が要る)
- サーバーの USB 経路テスト: `npm run test:usbmux` (偽 usbmuxd で検出・端末名・接続・抜き差し・usbmuxd が無いときの案内を確認)
- サーバーの HTTP テスト: `npm run test:http` (localhost への 302・同じ PC の判定・共有の URL の案内ページ・/api/app/*・Wi-Fi のエラー表示・/settings・/api/reveal・保存先の変更と記憶・新しい共有設定)
- 暗号の部品のテスト: `npm run test:noise` (公開の試験データ・Node と Swift の通信)
- ペアリングのテスト: `npm run test:pairing` (本物の CameraServer.swift を Mac で動かす。6 桁・暗号化した録画・使い回し・間に入る相手・有線で鍵を渡す)
- ズームのテスト: `npm run test:zoom` (命令の中継・PC の操作をヘッドレスの Chrome で確認。Chrome が無ければ操作は飛ばす)
- iPhone がつながっていないときの画面のテスト: `npm run test:standby` (設定の保存・画像の受け口・`?clean=1` をヘッドレスの Chrome で・Mac のカメラの Engine を Mac で動かす。`-- server` / `browser` / `camera` で分けて同時に動かせる)
- 複数の iPhone のテスト: `npm run test:multi` (偽の iPhone 5 台・mDNS・usbmuxd。自動でつなぐ・USB と Wi-Fi の同じ iPhone を 1 台に・5 台目を断る・接続を切る・通話・配信の 1 台・設定の共通と iPhone ごと・全台の録画とフォルダ・`mado`。`-- connect` / `-- record` で分けて動かせる)
- コマンドのテスト: `npm run test:cli` (`MADO_CLI=<実行ファイル>` でアプリに入れる mado-server も同じに確かめられる)
- 文言のテスト: `npm run test:strings` (strings.js の ja と en のキーが同じ・HTML と JS の使うキーが辞書にある・iPhone の String Catalog に英語の訳が全部ある)
- Wi-Fi の iPhone を見つけるテスト: `npm run test:mdns` (偽の mDNS 応答で、見つける・覚えている端末への自動接続・鍵の無い端末は自動でつながない・消える)
- USB の端末確認 (libimobiledevice があれば): `idevice_id -l` / `ideviceinfo -s -k DeviceName`
- 4K60 などのフォーマット調査 (DEBUG ビルド): `xcrun devicectl device process launch --device <ID> --console --terminate-existing <BundleID> -- -madoDumpFormats`
- 先頭が 0 秒でない・fMP4 のままの以前の録画を直す: `node tools/fix-recording.js <file.mp4>...` (普通の mp4 に仕上げる。ffmpeg 不要。`REMUX=off` で時刻だけ直す)
- 構文チェック: `node --check server.js && node --check usbmux.js && node --check mdns.js && node --check access.js && node --check noise.js && node --check secure.js && node --check fmp4.js && node --check cli.js && node --check sea-main.js && for f in public/*.js; do node --check "$f"; done`
- iOS プロジェクト生成: `cd ios && xcodegen generate`
- iPhone の英語の画面を見る (DEBUG・シミュレーター): `xcrun simctl launch <SIM> <BundleID> -AppleLanguages "(en)" -madoScreen settings` (welcome / permission / denied / connect / connect-settings / pairing / guide / camera / quality / recording / settings / group / group-rec / group-settings / identify。`-madoScrollBottom` で設定の一番下。`-guideLines thirds`・`-showLevel 1 -madoTilt 4` (94・flat4 も) でガイド線と水平)
- バージョン: Mac は `desktop/src-tauri/tauri.conf.json` の `version` と `bundle.macOS.bundleVersion`、iPhone は `ios/project.yml` の `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION` (SPEC 9.2)
- iOS ビルド: `xcodebuild -project ios/Mado.xcodeproj -scheme Mado -destination 'generic/platform=iOS' -allowProvisioningUpdates build`
- PC アプリのビルド (Mac、開発用): `cd desktop && npm install && PATH="/opt/homebrew/opt/rustup/bin:$PATH" npm run build` → `desktop/src-tauri/target/release/bundle/dmg/`。サーバーだけ作り直すなら `npm run build:server`。署名は `desktop/Local.env` の証明書 (無ければ ad-hoc。SPEC 6.2)
- PC アプリの配る版 (Mac、Developer ID + 公証 + staple): `cd desktop && PATH="/opt/homebrew/opt/rustup/bin:$PATH" npm run release` → 同じ場所に `Mado-mac.dmg` と `.sha256`。`desktop/Local.env` の `APPLE_RELEASE_IDENTITY` と `APPLE_NOTARY_PROFILE` が要る。出し方は `docs/RELEASING.md` (SPEC 6.2)
- Windows のストア版 (MSIX): CI の Windows のジョブで作る (`desktop/scripts/pack-msix.ps1`。artifact `mado-windows-msix`。SPEC 6.1)
- Mac のカメラ (拡張) だけビルド: `cd desktop && node scripts/build-camera.mjs` (XcodeGen → `xcodebuild -allowProvisioningUpdates`。`npm run build` の中でも作って Mado.app に入れる。チーム ID と証明書が無ければ作らない。SPEC 6.3)
- Mac のカメラのログ: `log stream --predicate 'subsystem == "im.yam.mado.desktop.camera"'` / 状態: `systemextensionsctl list`
- 実機インストール: `xcrun devicectl list devices` → `xcrun devicectl device install app --device <ID> <path>.app`

## ルール

- 返事・報告・コミットメッセージは日本語で書く。
- 名前は Mado (英字で統一)。「iPhone Cam Relay」「CamRelay」は使わない。
- UI の文言は日本語と英語 (SPEC 9.1)。どちらも短く。`docs/design/` の画像の文言に合わせる。ビューアー・設定の文言は `public/strings.js` (ja と en を両方足す)、Mac アプリのメニューなどは main.rs の `i18n` の表、iPhone は `ios/Mado/Localizable.xcstrings` (日本語の文字がキー。`Text("…")` 以外は `String(localized:)`。足したら英語の訳も足す)。訳の一覧は `docs/strings-en.md`。コード中のコメント・ログは日本語でよい。
- iPhone に録画ファイルを残さない設計を守る (送信待ちの一時バッファのみ。ack を受けたら即削除。アプリ再起動時も tmp を処理する)。
- 録画データは必ず順序番号付きで送り、サーバーの ack を受けるまで iPhone 側で保持する (再送できること)。接続が切れても録画は止めない。
- プロトコルを変えたら `docs/SPEC.md` の「4. プロトコル」も同じコミットで更新する。
- 依存パッケージは最小限。サーバーは `ws` 以外を足す前に理由を書いて許可を取る。iOS は Apple 標準フレームワークのみ (AVFoundation / VideoToolbox / Network / SwiftUI / UIKit / CoreMotion)。
- 署名は有料の Apple Developer Program のチームで行う (SPEC 12 章。実機のアプリは約 1 年有効で、7 日ごとの入れ直しは不要)。System Extension と App Groups は Mac アプリ (Mac のカメラ、4b) で使用中。公証は済み (6.2。配る版は `npm run release`)。それ以外の Capabilities・エンタイトルメント (Push、iCloud、Network Extension など) の追加は、着手前に止めて相談する。
- 署名 (Team ID・Bundle ID) や証明書・鍵・プロビジョニングプロファイルはコミットしない。`ios/Local.xcconfig` / `desktop/Local.env` (gitignore 済み) に置き、例を `ios/Local.xcconfig.example` / `desktop/Local.env.example` に置く。
- 動作確認できない部分 (実機・USB・Wi-Fi の実測) は「未確認」と明記して報告する。推測で「動く」と書かない。
- フェーズの完了条件 (SPEC 10 章) を満たしたら、そこで止めて報告する。勝手に次のフェーズへ進まない。
