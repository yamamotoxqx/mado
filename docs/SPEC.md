# Mado 設計書

最終更新: 2026-11-28（追記メモ 3 つ「アイコン・PC ビューアー」「iPhone の画面と状態」「PC サーバーのアプリ化」を統合）

## 1. 目的

iPhone のカメラを、次の 2 つに同時に使う。

1. **録画**: 最大 4K / 60fps のフル画質を PC に保存する。遅延は気にしない。iPhone には、送り終えたファイルを残さない。
2. **Web カメラ**: 低遅延・中画質の映像を PC 側で表示し、Zoom / Discord / OBS などでカメラとして使う。

- 操作（カメラ切替・解像度・fps・録画開始/停止・ライトなど）は iPhone と PC のどちらからでもできる。
- 接続は Wi-Fi / 有線 LAN / **USB 直結** を選べる。
- PC 側は「Mado」という 1 つのデスクトップアプリ（macOS / Windows / Linux）。動くのは**ローカルだけ**（同じ LAN と USB）。クラウドやアカウントは使わない。

### 既存手段を使わない理由（要件の根拠）
- Mac の連係カメラ: 使うカメラ（超広角など）を選べない、画角が狭くなる、PC 録画と両立しない。
- Safari の Web 版（`public/camera.*`）: 1080p60 などが出ない、USB 直結不可、HTTPS の証明書警告。
- 既存アプリ（Blackmagic Camera / Larix など）: 録画と Web カメラ映像を別画質で同時に送れない、ブラウザから操作できない、または有料。

## 2. 全体構成

```
┌──────────── iPhone アプリ Mado (ios/) ───────────┐
│ AVCaptureSession (カメラ選択・フォーマット固定)      │
│   ├─ 録画系: AVAssetWriter → fMP4 断片 (HEVC/H.264 + AAC)
│   ├─ プレビュー系: VTCompressionSession → H.264 低遅延
│   └─ 制御: 設定の適用・状態の報告
│ NWListener (WebSocket サーバー, TCP 8765, Bonjour _mado._tcp)
└────────────────────────────┬────────────────────┘
          Wi-Fi/LAN: サーバーが iPhone の IP に接続
          USB:       サーバーが usbmuxd 経由で iPhone の 8765 に接続
┌────────────────────────────▼────────────────────┐
│ PC アプリ Mado (Tauri) ─ 同梱の Node サーバー (server.js) │
│  ├─ 録画断片を受信・順番に書き込み・ack
│  ├─ プレビュー映像をビューアーへ中継
│  └─ ビューアーからの操作を iPhone へ転送
└────────────────────────────┬────────────────────┘
        ビューアー (http://localhost:8080/) ─ Tauri の窓の中 / 同じ LAN のブラウザ
          ├─ WebCodecs で H.264 をデコードして表示
          └─ Webカメラ用の画面 (現 /viewer?clean=1) → OBS ブラウザソース → 仮想カメラ
```

**iPhone アプリを常に WebSocket サーバーにする**のが要点。Wi-Fi でも USB でも、サーバーから見た違いは「どこに TCP 接続するか」だけになり、プロトコルが 1 つで済む。

### 名前
- 名前は **Mado**（英字で統一。カタカナ・ひらがな表記は使わない）。「iPhone Cam Relay」「CamRelay」の表記はすべて Mado に置き換える。
- Xcode のターゲット・スキームは `Mado`、プロジェクトは `ios/Mado.xcodeproj`（XcodeGen で生成）。Bonjour は `_mado._tcp`、`hello` の `app` は `"mado-ios"`。
- Bundle ID は `ios/Local.xcconfig` で各自が決める（例 `com.<自分の名前>.mado`）。一度決めたら変えない（無料 Apple ID の制限。12 章）。

## 3. iPhone アプリ (ios/)

- 言語: Swift 5.10+ / SwiftUI。対象: iOS 17 以上（iPhone 11 で動くこと）。
- プロジェクト: XcodeGen（`ios/project.yml`）。`.xcodeproj` は生成物として扱う。
- 使うフレームワーク: AVFoundation, VideoToolbox, Network, SwiftUI, UIKit（共有シートなど）。外部ライブラリなし。
- 無料の Apple ID で入れられる範囲だけを使う（12 章）。

### 3.1 カメラ
- `AVCaptureDevice.DiscoverySession` で、背面の超広角・広角・望遠と前面を列挙する。デュアル/トリプルカメラ（自動切替）も選択肢に出す。**機種で見つかったものだけ**を出す（iPhone 11 なら 超広角・広角・自動切替・前面、Pro なら望遠も）。
- 選んだカメラの `formats` から、要求した解像度と fps を満たすものを `activeFormat` に設定し、`activeVideoMin/MaxFrameDuration` で fps を固定する。満たせない場合は一番近いものにして、実際の値を状態として返す。
- **解像度は 720p / 1080p / 4K、fps は 24 / 30 / 60**。120fps と高画質モードは入れない（2026-11-28 決定）。
- **手ぶれ補正は既定で「オフ」**（画角が狭くなるのを避けるため）。設定で off / standard / cinematic を選べる。
- 向き: `videoRotationAngle` で横固定（既定は横向き、設定で縦も選べる）。
- ライト: `AVCaptureDevice.torchMode` を切り替える。前面カメラ・ライトのない機種では押せない。発熱の状態になったら自動でオフにして知らせる。状態は PC と共有する（4 章 `config.torch`）。
- 画面スリープ防止: `UIApplication.shared.isIdleTimerDisabled = true`。
- 中断（着信・バックグラウンド）は `AVCaptureSession.wasInterruptedNotification` で検知する。復帰したら再開し、録画中なら新しいパートとして続ける。iOS の制約でバックグラウンドでは撮れない。
- 発熱: `ProcessInfo.thermalState` が `.serious` 以上でカード「高温です」と「1080p・30fpsに下げる」「続ける」を出す。`.critical` になったら自動で 1080p・30fps に下げて知らせる。

### 3.2 録画系
- `AVAssetWriter(contentType: .mpeg4Movie)` を使い、`outputFileTypeProfile = .mpeg4AppleHLS`、`preferredOutputSegmentInterval = 1 秒` で、ファイルを書かずにデリゲートで fMP4 断片（初期化セグメント + 各セグメント）を受け取る。
- コーデック: HEVC（既定）/ H.264。ビットレートは自動（4K30 ≒ 45Mbps、4K60 ≒ 70Mbps 目安）または指定。音声は AAC 48kHz。
- 断片は順序番号を付けて送り、**ack を受けるまで保持**する。メモリ上限（既定 256MB）を超えたらアプリの一時フォルダ（`tmp/`）に退避し、ack を受けたら即削除する。
- 設定変更（カメラ・解像度・fps・コーデック）で録画を区切り、`part2…` として続ける（Web 版と同じ挙動）。

### 3.3 接続が切れたときの録画
- **録画は止めない**。まだ PC に届いていない断片は `tmp/` に置き、つながり直したら `seq` 順に送る。PC から ack が来た断片はすぐ消す。
- 「iPhone に録画ファイルを残さない」は「**送り終わったら残らない**」と読む。
- `tmp/` の中身は、アプリの再起動時にも必ず処理する（PC につながれば送る、送る先の録画が無効なら消す）。
- 空き容量が 2 GB を切ったら録画を止め、撮影画面のカードで知らせる。
- Wi-Fi の帯域が録画のビットレートより細いときは、未送信が増え続ける。未送信量は撮影画面と PC に常に出す。

### 3.4 プレビュー系（Web カメラ用）
- `VTCompressionSession` で H.264 をリアルタイムエンコードする（RealTime=true、AllowFrameReordering=false、キーフレーム間隔 1〜2 秒）。
- 解像度・fps・ビットレートは録画と別に設定する（既定 1280×720 / 30fps / 3Mbps）。縮小は `VTPixelTransferSession`。
- キーフレームには SPS/PPS を付けて送る。ビューアーが途中から接続した時は、次のキーフレームを要求できる。
- 送信が詰まったら古いフレームを捨てる（遅延を貯めない）。録画系とは逆の方針。

### 3.5 端末名
- iOS 16 以降、`UIDevice.current.name` では端末名を読めない（`com.apple.developer.device-information.user-assigned-device-name` は Apple の承認が要る）。
  - USB: PC 側が lockdown 経由で `DeviceName` を読んで表示する。
  - Wi-Fi: 設定「この iPhone の名前」（任意）を `hello.device` で送る。未設定なら機種名（例 iPhone 11、`utsname.machine` から変換）。

## 4. プロトコル（iPhone ⇄ サーバー）

WebSocket（iPhone が `ws://<iPhone>:8765/` で待ち受け）。テキストフレームは JSON、バイナリフレームは次の形式。

```
[1 byte: kind][4 bytes: ヘッダー長 N (uint32 BE)][N bytes: ヘッダー JSON][残り: ペイロード]
kind 0x01 = 録画の初期化セグメント   header: {recId, part, mime, width, height, fps}
kind 0x02 = 録画のセグメント         header: {recId, part, seq}
kind 0x03 = プレビュー映像 (H.264 Annex B, 1 アクセスユニット)
                                     header: {pts (µs), key: bool, codec: "avc1.xxxxxx", width, height}
kind 0x04 = プレビュー音声 (任意・後回し)
```

JSON メッセージ:

| 方向 | type | 内容 |
| --- | --- | --- |
| iPhone → サーバー | `hello` | `{app:"mado-ios", version, device, model, cameras:[{id,label,position,hasTorch}]}` |
| iPhone → サーバー | `status` | Web 版の status と同じ形（actual, caps, recording, uploads, error…）+ `transport`, `pendingBytes`, `thermal`, `torch` |
| iPhone → サーバー | `rec-end` | `{recId, part, lastSeq}` |
| iPhone → サーバー | `config` | iPhone 側で設定を変えたとき（下と同じ形）。サーバーが保存し、ほかのビューアーに配る |
| サーバー → iPhone | `config` | 共有設定（`data/config.json`）と同じキー + `stabilization`, `orientation`, `torch` |
| サーバー → iPhone | `record` | `{action:"start"|"stop"}` |
| サーバー → iPhone | `ack` | `{recId, part, seq}` |
| サーバー → iPhone | `keyframe` | プレビューのキーフレーム要求 |

録画の送信と ack（フェーズ 1 で決定）:
- `config` は両方向とも `{type:"config", config:{...}}`。カメラは `config.deviceId` に安定 ID（`back-ultrawide` / `back-wide` / `back-tele` / `back-auto` / `front`）、形式は `config.codec`（`hevc` / `h264`）。
- `status` の主な項目: `actual {width,height,frameRate,stabilization}`, `camera`, `codec`, `recording {recId, startedAt} | null`, `pendingBytes`, `transport:"wifi"`, `thermal`, `torch`, `freeBytes`, `error`。サーバーはビューアーへ `{type:"native-status", status}` として流す（Web 版の `status` とは別）。
- 初期化セグメント（0x01）は seq を持たない。サーバーは書き込み後に `ack {recId, part, init:true}` を返す。
- セグメント（0x02）の `seq` は part ごとに 0 から。サーバーは書き込み後に `ack {recId, part, seq}`。
- `rec-end {recId, part, lastSeq}`（セグメントが 0 個なら `lastSeq:-1`）。サーバーは lastSeq まで書き終えたら確定し `ack {recId, part, end:true}` を返す。iPhone はこの ack を受けるまで rec-end を再送する。
- iPhone は part の全項目が ack されるまで init を保持し、（再）接続のたびに **init → 未 ack のセグメント（seq 順）→ rec-end** の順に送り直す。
- サーバー: 開いている part への init は重複として ack だけ返す。知らない part・確定済みの part に init が来たら（サーバー再起動・長時間の切断後）新しいファイル（確定済みの続きなら名前に `cont`、サーバー再起動後なら `_2` など）を作り、最初に来た seq から受け付ける。`seq < 期待値` は重複として ack だけ返して捨てる。`seq > 期待値` は捨てる（iPhone が順に送り直す）。
- アプリ起動時に tmp から戻した part は、init のヘッダーに `recovered:true` を付ける（落ちる前にメモリにあった分は失われているため）。サーバーはその part に限り seq の飛びを受け入れ、rec-end で確定する。
- サーバーは 4 秒ごとに WebSocket の ping を送り、応答がなければ切断して 2 秒ごとにつなぎ直す。切断中の part は 6 時間届かなければ受信済み分で確定する。
- ビューアー → サーバー: `{type:"native-connect", target:"192.168.x.x[:8765]"}` で接続先を変える（`data/native.json` に保存）。

- **録画の設定は iPhone と PC で 1 つを共有する**。どちらで変えても両方に反映する。録画中は変更不可（UI で無効表示）。
- 再接続した時: iPhone は未 ack の断片を `seq` 順に送り直し、サーバーは重複を捨てる（`/upload` と同じ考え方）。
- サーバー → ビューアー: プレビューは `/ws` の上でバイナリとして中継する（先頭 1 byte で JPEG/H.264 を区別する）。

## 5. サーバー（server.js）

- Node.js。HTTP 8080（ビューアー・API）、HTTPS 8443（Web 版 `camera.html` 用。予備として残す）。
- 「ネイティブカメラ」接続。接続先は 3 通り:
  1. 手動で指定した IP（環境変数 `NATIVE_CAMERA=192.168.x.x:8765`、またはビューアーの入力欄）
  2. Bonjour（`_mado._tcp`）で見つけたもの
  3. USB（usbmuxd 経由）
- 録画断片は既存の `createRecording` / `finalizeRecording` / ffmpeg 再 mux をそのまま使う。保存先は `REC_DIR`（既定は PC アプリの設定で選ぶ。iCloud Drive の中は避けるよう案内する）。
- ビューアーの URL に `?iphone=<IP>` が付いていたら、その IP に接続する（iPhone の「共有」ボタンから開いたとき用）。
- USB:
  - フェーズ 3a: libimobiledevice の `iproxy 8765 8765` を子プロセスで起動し、`ws://127.0.0.1:8765` に接続する。
  - フェーズ 3b: usbmuxd に直接つなぐ（macOS/Linux: `/var/run/usbmuxd`、Windows: `127.0.0.1:27015`。plist プロトコル）。lockdown で `DeviceName` も読む。

## 6. PC アプリ（Tauri）

- **Tauri** のアプリに Node サーバーを同梱する（Node は単体実行ファイルにして Tauri の sidecar として起動）。Electron は重いので使わない。
- アプリの窓の中に、ビューアー（`http://localhost:8080/`）をそのまま表示する。プレビュー・録画操作・設定・ファイル一覧はこの窓で完結する。
- 同じ画面は、同じ LAN のほかの PC のブラウザーからも `http://<このPCのアドレス>:8080/` で開ける。Webカメラ用の画面も URL で OBS に読み込む。
- 窓を閉じてもサーバーは止めない。Mac はメニューバー、Windows・Linux は通知領域（トレイ）にアイコンを残し、「窓を開く」「ブラウザーで開く」「ログイン時に起動」「終了」を出す。録画中に「終了」を選んだら確認を出す。
- ログイン時に自動で起動するか選べる（既定はオフ）。
- タイトルバーは OS 標準のものを使う（自前で描かない）。
- コードは 3 OS 共通。OS ごとに違うのはパッケージする工程だけ。

### 6.1 配布物

| OS | 形式 | USB 直結に要るもの |
| --- | --- | --- |
| Mac (Apple シリコン / Intel) | `.dmg` | なし（usbmuxd は OS に入っている） |
| Windows | `.msi` か `.exe` インストーラー | **Apple Devices アプリ**（Microsoft Store、無料）。無ければアプリ内で案内 |
| Linux | `.AppImage` と `.deb` | `usbmuxd` パッケージ（無ければ案内） |

- Wi-Fi・有線 LAN だけで使うなら、どの OS でも追加のソフトは要らない。
- GitHub Actions で、タグを付けると 3 OS 分をビルドして Releases に置く。最初は Mac（自分の MacBook Pro）向けだけ作って確認し、そのあと Windows・Linux を足す。

### 6.2 署名
- 当面は署名なしで配る。初回だけ OS の警告が出る:
  - Mac: 「開発元を確認できません」→ Finder で右クリック →「開く」、または システム設定 → プライバシーとセキュリティ →「このまま開く」。
  - Windows: SmartScreen「PC が保護されました」→「詳細情報」→「実行」。
  - Linux: 警告なし（AppImage は実行権限を付ける）。
- 警告をなくすには、Mac は有料の Apple Developer Program（公証）、Windows はコード署名証明書が要る。どちらも着手前に相談する。

## 7. デザイン

- デザインシステムは **Kasane**、パレットは **すみ**。ライト/ダークは端末（OS）の設定に従う（切替ボタンは置かない）。枠線・影は使わず、面の色の差で区切る。
- 正はキャンバス「Mado デザイン」(https://claude.ai/artifact/37VF2BQX9eoK8mmSH69ix9)。実装では書き出した `docs/design/*.png` に従う（一覧は `docs/design/README.md`）。
- 文言は短く（名詞句・体言止め中心）。Kasane は見た目のベースで、文言の長さはそれに合わせない。
- 録画ボタンは色だけで状態を伝えない: 停止中は主ボタン「録画開始」、録画中は危険色の「録画停止」+ 停止アイコン（iPhone と PC で同じ文言）。
- 撮影中によく触るもの（カメラ切替・ライト・黒画面・録画・設定）は親指が届く下側にまとめる。

### 7.1 色（すみ）
| | ライト | ダーク |
| --- | --- | --- |
| bg | #eeecea | #171717 |
| surface | #fbfaf8 | #222121 |
| surface-2 | #e4e3e0 | #2a2a29 |
| surface-3 | #d7d5d2 | #343433 |
| ink | #201f1e | #e8e8e7 |
| muted | #646361 | #939290 |
| accent | #2e2e2e | #d7d7d7 |
| on-accent | #ffffff | #171717 |
| ok / ok-soft | #007131 / #d0f0d5 | #7cd591 / #1c3422 |
| danger / danger-soft | #9d3533 / #ffddd9 | #ffa098 / #422522 |
| info / info-soft | #515f6e / #dfe7ef | #b0c0d1 / #292e34 |

角丸: 14 / 18 / 28 / 999px。書体（ビューアー）: 本文 LINE Seed JP、見出し Zen Maru Gothic、数字 Inter。iPhone はシステムフォント（SF / ヒラギノ）でよい。

### 7.2 アプリアイコン
- 形: 正方形の窓わく（角丸）を十字で 4 つに分け、真ん中にレンズ、右上にフラッシュの点。
- 色: 標準 = 背景 #eeecea / 線 #201f1e。ダーク = 背景 #171717 / 線 #e8e8e7。色付き（iOS 18 の Tinted）= 背景 #000 / 線 #a3a3a3。
- 1024×1024 の正方形 PNG（角丸なし、透過なし）を 3 種類。Asset Catalog の AppIcon（Single Size、Any / Dark / Tinted）に入れる。書き出し済み: `docs/design/icon/AppIcon-{light,dark,tinted}.png`（元の SVG も同じ場所）。
- 寸法（viewBox 100）: わく 18.5〜81.5・角丸 10、線 5、レンズ半径 11（中は背景色）、中心と右上 (71.5, 28.5) の点は半径 3.2。

### 7.3 アプリ内のロゴ
- iPhone の接続待ち・起動画面と PC ビューアーのヘッダーで、「Mado」の文字の左にアイコンの形を置く（角丸タイルなし、線は文字色、レンズの中は背景色）。
- 小さく出すので線は 7、点は半径 3.6。`docs/design/icon/logo-mark-*.svg`。

## 8. iPhone アプリの画面

| 画面 | 画像 | いつ出るか |
| --- | --- | --- |
| 起動画面 | `MadoLaunch` / `MadoLaunchDark` | 毎回。背景 bg、中央にロゴ（96pt）と「Mado」。動きなし |
| ようこそ | `MadoWelcome` | 初回のみ。しくみの図（iPhone で撮る → PC の Mado が受け取る → 録画 / Webカメラ）。「はじめる」→ 許可、「PCの準備を見る」→ 使い方 |
| はじめての許可 | `MadoPermission` | 初回。カメラ・マイク・ローカルネットワークの用途を先に見せ、「許可する」で iOS の確認を順に出す |
| カメラが使えない | `MadoDenied` | カメラの許可が拒否されているとき。「設定を開く」で `UIApplication.openSettingsURLString` |
| 接続待ち | `MadoConnect` / `MadoConnectDark` | 許可済みで PC とつながっていないとき |
| 撮影画面 | `MadoCamera` ほか（8.1） | PC とつながったあと |
| 設定 | `MadoSettings` / `MadoSettingsDark` | 撮影画面の歯車から（シート） |
| 黒画面 | `MadoDim` | 撮影画面の月のボタン。真っ黒にして明るさを最低に。録画・送信は続ける。タップで戻る（明るさを元に戻す） |
| 使い方 | `MadoGuide` / `MadoGuideWindows` | 接続待ちの右下「使い方」、設定からも |

- 初回の流れ: 起動画面 → ようこそ → 許可 → 接続待ち。2 回目以降: 起動画面 → 接続待ち（許可が外れていれば「カメラが使えない」）。「ようこそを見た」は UserDefaults に保存。
- 起動画面は Info.plist の `UILaunchScreen` で、背景色（Asset Catalog の色、ライト/ダーク）と画像（ロゴ＋文字を 1 枚にした PDF か PNG、ライト/ダーク）を指定する（iOS の起動画面は静止画のみ）。

### 8.1 撮影画面の状態
- **待機中**（`MadoCameraIdle`）: 「待機中」バッジ、主ボタン「録画開始」。下に「PCに保存します」。
- **録画中**（`MadoCamera`）: 「録画中 00:00:00」バッジ、危険色「録画停止」。下に「未送信 ○ MB」「PC表示 720p」。
- **再接続中**（`MadoCameraLost`）: 「再接続中」バッジと、カード「接続が切れました / 録画は続行中。つながったら残りを送ります。」。下に「未送信 ○ MB」「PC表示なし」。
- **発熱**（`MadoCameraHot`）: カード「高温です」と「1080p・30fpsに下げる」「続ける」（3.1）。
- 上のバッジ: 録画状態、接続方法（USB / Wi-Fi）、解像度・fps。
- 下のカード: カメラ切替（単体レンズと前面だけ。自動切替は設定で選ぶ）、ライト、黒画面、録画ボタン、設定。

### 8.2 接続待ち
- 今のカメラのプレビュー（小）と「切り替え」。
- つなぎ方: USB「挿すだけで開始」、Wi-Fi「PCで <iPhone の IP> を入力」と「共有」ボタン。
- 共有: `UIActivityViewController` で、PC のビューアーをそのまま開ける URL（例 `http://<PCのアドレス>:8080/?iphone=192.168.1.23`）を送る。PC のアドレスがまだ分からないときは iPhone の IP だけを送る。
- 下に「録画はPCに保存。iPhoneには残りません」と「使い方」。

### 8.3 設定
- 使うカメラ（自動切替も含めた全部、0.5× などの説明つき）、録画（解像度・fps・形式 HEVC/H.264・手ぶれ補正）、向き、Webカメラ用の画質、この iPhone の名前、使い方。
- 録画の設定は PC と共有。録画中は変更不可。

### 8.4 使い方
- 上で PC の種類（Mac / Windows / Linux）を選ぶと手順の文言が変わる。初期値は前回選んだもの。
- PC の準備: ① PC に Mado を入れる ② 開く（初回の警告の越え方を OS 別に。6.2）③ iPhone とつなぐ（Windows は Apple Devices、Linux は usbmuxd が要る）。
- 「ダウンロードリンクを送る」: 共有シートで配布ページ（GitHub Releases）の URL を送る。
- Webカメラにする: OBS のブラウザソースに PC の Mado の URL → 仮想カメラ開始。

## 9. PC ビューアー（public/viewer.*）

- 画像: `MadoViewer`（録画中・ライト）、`MadoViewerWaiting`（接続待ち）、`MadoViewerDark`。アプリの窓に入れた姿は `MadoServerApp`。見た目は iPhone と同じすみ。ライト/ダークは `prefers-color-scheme`。
- レイアウト: 左に映像（16:9）とその下の操作バー、右に設定カード。幅が狭いと右のカードは下に回る。
- ヘッダー: ロゴ「Mado」、接続バッジ「<iPhone の名前> · <USB / Wi-Fi>」（例「XXXのiPhone · USB」、3.5）または「iPhone を待っています」、「Webカメラ用の画面を開く」（現 `/viewer?clean=1` 相当）。
- 映像の上: 録画中バッジと解像度・fps。
- 操作バー: カメラ切替（iPhone が報告したレンズだけ）、ライト（iPhone と状態を共有。前面・接続待ちでは押せない）、iPhone の画面を暗くする、表示の回転（表示だけ。録画には影響しない）、全画面、録画ボタン「録画開始」/「録画停止」。
- 映像の下: 「この画面は 720p · 30fps、遅れ 約 80 ms」と「この画面の画質は録画に影響しません。」
- 右のカード:
  1. 録画: 経過時間、ファイル名、PC に届いた量と未送信量のバー、「録画はこのPCに保存され、iPhoneには残りません。」
  2. 録画の設定: 解像度・fps・保存形式・手ぶれ補正。iPhone と共有。録画中は変更不可。
  3. Webカメラ用の映像: 画質（既定 720p・30fps）、OBS に入れる URL とコピー。
  4. 録画したファイル: 一覧（名前・サイズ・日時・長さ、再生・保存）、保存先、「フォルダを開く」。
- 接続待ち: 映像の場所に「iPhone の Mado を開いてください」と USB / Wi-Fi のつなぎ方。Wi-Fi は iPhone に出ている番号を入れて「つなぐ」。操作バーは無効表示。
- WebCodecs の `VideoDecoder` で kind 0x03 をデコードし `<canvas>` に描く。WebCodecs が使えない場合は JPEG 中継にフォールバック。遅延の目安を出す（iPhone の pts とサーバー受信時刻から）。
- Web 版 `camera.html` からのカメラも引き続き表示できる（予備）。

## 10. フェーズと完了条件

| # | 内容 | 完了条件 |
| --- | --- | --- |
| 0 | 準備（名前の統一・git・道具の確認） | Mado に統一され、最初のコミットがある。Xcode / xcodegen / ffmpeg の有無が分かる |
| 1 | iPhone アプリ最小版 + PC で録画を受け取る（Wi-Fi、IP 手入力） | iPhone 11 の超広角で 1080p60 と 4K30 を録画でき、PC に再生できる mp4 ができる。4K60 は試して結果を記録する。送り終えたあと iPhone に録画データが残らない。録画中に接続を切って戻しても欠けない |
| 2 | プレビュー（H.264 + WebCodecs）+ ブラウザからの操作 + 新しい PC ビューアー | 新デザインのビューアーで 720p30 を遅延 300ms 以下で表示できる。カメラ切替・解像度・fps・録画・ライトをブラウザから操作でき、iPhone と設定が共有される |
| 2b | iPhone の残りの画面 | ようこそ・使い方・設定（全項目）・発熱・ライト・共有・端末名がデザインどおりに動く |
| 3a | USB 直結（iproxy） | Wi-Fi をオフにしても USB だけで 1・2 が動く |
| 3b | USB 直結（usbmuxd 直接） | iproxy なしで動く（macOS 必須、Linux/Windows は可能なら）。USB の端末名が出る |
| 4a | Web カメラ化（OBS） | OBS 仮想カメラ経由で Zoom/Discord に映る手順が README と使い方画面にある |
| 5a | PC アプリ化（Tauri、Mac） | `.dmg` を開くだけで入り、起動でサーバーも立ち上がる。窓を閉じてもメニューバーに残る |
| 5b | 3 OS の自動ビルド | タグで Mac / Windows / Linux の配布物が Releases に置かれる |
| 4b | Mac 用の仮想カメラ（CoreMediaIO Camera Extension） | OBS なしで Mac のカメラ一覧に出る（Apple Developer Program が必要な可能性大。着手前に相談） |

## 11. やらないこと（今は）

- App Store での配布、複数台の iPhone の同時接続、インターネット越しの公開（認証なし）、Android 版、120fps・高画質モード。

## 12. 無料の Apple ID での制約

- 実機に入れたアプリは **7 日で起動できなくなる**。入れ直す（ビルドして `devicectl` で入れる）だけで直り、設定は消えない。
- 無料の Apple ID で同時に入れられる自作アプリは 3 つまで。App ID は 7 日に 10 個まで作れるので、Bundle ID は一度決めたら変えない。
- 使えないもの: Push 通知、iCloud、App Groups、Network Extension、承認が要るエンタイトルメント（端末名など）など。Mado の機能（カメラ・マイク・ローカルネットワーク・Bonjour・WebSocket）はどれも無料で使える。
- 初回だけ: iPhone の「設定 → プライバシーとセキュリティ → デベロッパモード」をオン、Xcode に Apple ID でサインインして Team を選ぶ、iPhone の「設定 → 一般 → VPN とデバイス管理」で開発元を信頼する。
- 有料の Apple Developer Program が必要になるのは、7 日ごとの入れ直しをやめたいとき、Mac 用仮想カメラ（4b）、PC アプリの公証（6.2）。どれも着手前に相談する。
