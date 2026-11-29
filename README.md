<p align="center">
  <img src="docs/design/icon/AppIcon-light.png" width="120" alt="Mado のアイコン">
</p>

<h1 align="center">Mado</h1>

<p align="center">iPhone のカメラを、PC への高画質録画と PC の Web カメラの両方に使う自作システム</p>

---

## Mado でできること

- **録画**: 最大 4K / 60fps のフル画質を PC に保存する。iPhone には送り終えた録画を残さない。
- **Web カメラ**: 低遅延の映像を PC に表示し、OBS などを通して Zoom / Discord のカメラとして使う。
- **どちらからでも操作**: カメラ切替・解像度・fps・録画開始/停止・ライトを iPhone と PC のブラウザーのどちらからでも操作できる。設定は 1 つを共有する。
- **つなぎ方を選べる**: Wi-Fi・有線 LAN・USB 直結。
- **ローカルだけで動く**: 同じ LAN と USB の中だけ。クラウドやアカウントは使わない。

| iPhone (録画中) | PC ビューアー |
| --- | --- |
| <img src="docs/design/MadoCamera.png" width="260" alt="iPhone の撮影画面"> | <img src="docs/design/MadoViewer.png" width="520" alt="PC ビューアー"> |

画像はデザイン案です (`docs/design/`)。実装はフェーズごとに近づけています。

## しくみ

```
iPhone アプリ Mado (Swift)                     PC の Mado (Node.js サーバー → のちに Tauri アプリ)
  録画系: AVAssetWriter → fMP4 断片  ──録画──▶  順番に書き込み・ack → recordings/*.mp4
  プレビュー系: H.264 低遅延          ──映像──▶  ビューアーへ中継
  WebSocket サーバー (8765, _mado._tcp) ◀─操作──  ビューアー (http://localhost:8080/)
                                                 └ Webカメラ用の画面 → OBS → 仮想カメラ
```

- iPhone アプリが常に WebSocket サーバーになり、PC 側から接続しにいきます。Wi-Fi でも USB でも、違いは「どこに TCP 接続するか」だけです。
- 録画データは順序番号付きで送り、PC から ack が来るまで iPhone が保持します。接続が切れても録画は止めず、つながり直したら残りを送ります。
- 録画とプレビューは別々にエンコードするので、録画は高画質、プレビューは低遅延にできます。

詳しい設計は [docs/SPEC.md](docs/SPEC.md) (仕様の正) を見てください。

## いまの状態

| フェーズ | 内容 | 状態 |
| --- | --- | --- |
| 0 | 準備 (名前の統一・git・道具の確認) | 済み |
| 1 | iPhone アプリ最小版 + PC で録画を受け取る (Wi-Fi、IP 手入力) | 済み (実機で 1080p60 / 4K30 / 4K60 を確認) |
| 2 | プレビュー (H.264 + WebCodecs) + ブラウザーからの操作 + 新しい PC ビューアー | 作業中 |
| 2b | iPhone の残りの画面 (ようこそ・使い方・設定の全項目・発熱・ライト・共有) | これから |
| 3a / 3b | USB 直結 (iproxy → usbmuxd 直接) | 3a 済み / 3b 作業中 |
| 4a | OBS で Web カメラ化 | これから |
| 5a / 5b | PC アプリ化 (Tauri、Mac → 3 OS の自動ビルド) | これから |
| 4b | Mac 用の仮想カメラ (有料の Apple Developer Program が要る見込み) | 未定 |

完了条件は SPEC.md の 10 章、各フェーズで Claude Code に渡す指示文は [docs/PROMPTS.md](docs/PROMPTS.md) にあります。

## 必要なもの

- iPhone (iOS 17 以上。開発は iPhone 11 で確認)
- Mac (iPhone アプリのビルドに Xcode が要る。PC サーバーは macOS / Windows / Linux で動く)
- Node.js 18 以上
- [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`)
- ffmpeg (推奨。録画を確定するときに再 mux する) — `brew install ffmpeg`
- Apple ID (無料で可。下の「無料の Apple ID での注意」を参照)

## セットアップ

### 1. PC のサーバーを起動する

```bash
npm install
npm start
```

保存先を変えるとき:

```bash
REC_DIR=~/Movies/Mado npm start
```

iCloud Drive の中は避けてください (書き込みが詰まることがあります)。

### 2. iPhone アプリを入れる

初回だけ:

1. Xcode → Settings → Accounts に Apple ID を追加する。
2. iPhone の「設定 → プライバシーとセキュリティ → デベロッパモード」をオンにする。
3. `ios/Local.xcconfig` を作り、Team ID と Bundle ID を書く (Git 管理しない)。

```bash
cp ios/Local.xcconfig.example ios/Local.xcconfig   # 中の説明に従って書き換える
```

ビルドしてインストール:

```bash
cd ios && xcodegen generate && cd ..
xcodebuild -project ios/Mado.xcodeproj -scheme Mado -destination 'generic/platform=iOS' -allowProvisioningUpdates build
xcrun devicectl list devices                                   # iPhone の ID を調べる
xcrun devicectl device install app --device <ID> <ビルドされた Mado.app のパス>
```

初めて起動するときは、iPhone の「設定 → 一般 → VPN とデバイス管理」で開発元を信頼します。

### 3. つなぐ

1. iPhone で Mado を開き、カメラ・マイク・ローカルネットワークを許可する。接続待ちの画面に iPhone の IP が出る。
2. PC で接続する。どちらか:
   - 起動時に指定: `NATIVE_CAMERA=192.168.x.x:8765 npm start`
   - ビューアー `http://localhost:8080/viewer` の入力欄に iPhone の IP を入れる
3. iPhone の撮影画面で「録画開始」。録画は PC の `recordings/` に mp4 で届く。

PC と iPhone は同じネットワークにつないでください。macOS のファイアウォールの確認が出たら許可します。

USB でつなぐときは、Mado を開いた iPhone をケーブルで PC につなぐだけです (サーバーが自動でつなぎます。iproxy などの追加の道具は不要)。初めてのときは iPhone に出る「このコンピュータを信頼しますか?」で「信頼」を選んでください。

- macOS: そのまま使えます。
- Windows: Microsoft Store の「Apple Devices」アプリ (または iTunes) を入れてください。
- Linux: `usbmuxd` のパッケージを入れてください (例 `sudo apt install usbmuxd`)。

## 主な URL

| 用途 | URL |
| --- | --- |
| PC ビューアー (確認・操作) | `http://<PC のアドレス>:8080/viewer` |
| Webカメラ用の画面 (OBS のブラウザソース) | `http://localhost:8080/viewer?clean=1` |
| Web 版の送信ページ (予備) | `https://<PC のアドレス>:8443/camera` |

## 設定 (環境変数 / 引数)

| 環境変数 | 引数 | 既定値 | 内容 |
| --- | --- | --- | --- |
| `REC_DIR` | `--rec-dir` | `./recordings` | 録画の保存先 |
| `NATIVE_CAMERA` | | | iPhone の Mado の接続先 (`192.168.x.x:8765`) |
| `NATIVE_USB` | | | `0` で USB を使わない |
| `USBMUXD_SOCKET_ADDRESS` | | OS ごと | usbmuxd の場所 (`UNIX:/path` か `host:port`) |
| `HTTP_PORT` | `--http-port` | 8080 | ビューアー・OBS 用 (0 で無効) |
| `HTTPS_PORT` | `--https-port` | 8443 | Web 版の送信ページ用 |
| `DATA_DIR` | `--data-dir` | `./data` | 設定 (`config.json` / `native.json`) の保存先 |
| `REMUX` | `--remux` | auto | `off` で再 mux しない |
| `FFMPEG_PATH` | | `ffmpeg` | ffmpeg の場所 |
| `TLS_CERT` / `TLS_KEY` | | (自動生成) | Web 版用の自前の証明書 |
| `ICE_SERVERS` | | `[]` | Web 版の WebRTC 用 (LAN 内なら不要) |

## 無料の Apple ID での注意

Mado は有料の Apple Developer Program なしで使える範囲で作っています。

- 実機に入れたアプリは **7 日で起動できなくなります**。ビルドして入れ直せば直り、設定は消えません。
- 無料の Apple ID で同時に入れられる自作アプリは 3 つまで。App ID は 7 日に 10 個までしか作れないので、**Bundle ID は一度決めたら変えない**でください。
- Mado が使う機能 (カメラ・マイク・ローカルネットワーク・Bonjour・WebSocket) はすべて無料で使えます。
- 有料登録が要るのは、7 日ごとの入れ直しをやめたいとき、Mac 用の仮想カメラ (4b)、PC アプリの公証です。

## Web 版 (予備)

iPhone の Safari で `https://<PC のアドレス>:8443/camera` を開くだけでも送信できます (`public/camera.*`)。アプリを入れられないときの予備として残しています。

- 自己署名証明書のため初回は警告が出ます。「詳細を表示 → このWebサイトを閲覧」で進みます。
- 1080p60 などが出ない、USB 直結ができない、Safari を前面に出し続ける必要がある、などの制約があります。

## フォルダ構成

```
server.js      PC のサーバー (録画受信・iPhone への接続・ビューアー配信)
usbmux.js      usbmuxd に直接つなぐ (USB の iPhone への TCP・端末名)
public/        ブラウザー側 (ビューアー、Web 版の送信ページ)
ios/           iPhone アプリ (Swift / SwiftUI、XcodeGen)。詳しくは ios/README.md
desktop/       PC アプリ (Tauri、フェーズ 5a で作る)
docs/SPEC.md   設計書 (仕様の正)
docs/PROMPTS.md フェーズごとの Claude Code への指示文
docs/design/   デザインの書き出し画像 (一覧は docs/design/README.md)
test/          サーバーのテスト (npm run test:native / test:usbmux)
```

## 開発

```bash
npm run test:native   # 偽の iPhone で ack・重複・再接続・mp4 生成を確認 (swift と ffmpeg が要る)
npm run test:usbmux   # 偽の usbmuxd で USB の検出・端末名・接続・抜き差しを確認
node --check server.js && for f in public/*.js; do node --check "$f"; done
```

開発のルールは [CLAUDE.md](CLAUDE.md) にあります。
