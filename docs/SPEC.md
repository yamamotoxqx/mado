# Mado 設計書

最終更新: 2027-01-01（1.1.0 に向けて: 画質のパネルを PC と同じすべるスイッチに・水平は近いときだけ・「マーク」も切れて 5 秒でその画面に・撮影画面と PC の画面にガイド線・iPhone に水平・iPhone の撮影画面から録画の解像度と fps を変えられる・iPhone と PC のペアリングと Wi-Fi の暗号化・PC の画面は既定でこの PC からだけ・つながっていなくても iPhone の設定を開ける。以前: 2026-12-12 1.0.2: ホームから戻るとライブ映像が止まる不具合を直す（エンコーダーの作り直し）・録画していないあいだはライブ映像に合わせてカメラの fps・解像度を上げる（#33）。以前: 2026-12-09 iPhone アプリを App Store で公開（13 章）・サイトに App Store のバッジ。以前: 2026-12-05 App Store 配布の準備（13 章）・録画していないあいだはライブ映像の 4K30 のためにカメラを 4K30 で動かす・ビューアーの形式のバッジは録画中だけ。以前: 2026-12-02 英語対応・呼び名（Mado クライアント / Mado サーバー）・フィードバック・設定の「Mado について」・Mac のカメラの 30 / 60fps。以前: Mac のカメラ「Mado」= Camera Extension（4b）・ビューアーの簡素化・設定ウィンドウ・切断時のぼかし・Wi-Fi の iPhone を mDNS で見つける・ビットレートの共有設定・720p のライブ映像を戻す・ライブ映像を自動で下げる規則と「いつ元に戻るか」の注意書き）

> **呼び名**: iPhone のアプリを「**Mado クライアント**」（英語 Mado Client）、PC のアプリ（サーバーを含む）を「**Mado サーバー**」（Mado Server）と呼ぶ。これは**使う人から見た役割で、通信の向きとは逆**（通信では iPhone 側が WebSocket の待ち受け = 技術的なサーバーで、PC 側がつなぎに行く。4 章のプロトコルとコードの名前 `CameraServer` などはこのまま）。この設計書の「iPhone アプリ」は Mado クライアント、「PC アプリ」「サーバー」は Mado サーバーのこと。

## 1. 目的

iPhone のカメラを、次の 2 つに同時に使う。

1. **録画**: 最大 4K / 60fps のフル画質を PC に保存する。遅延は気にしない。iPhone には、送り終えたファイルを残さない。
2. **Web カメラ**: 低遅延・中画質の映像を PC 側で表示し、Zoom / Discord / OBS などでカメラとして使う。

- 操作（カメラ切替・解像度・fps・録画開始/停止・ライトなど）は iPhone と PC のどちらからでもできる。
- 接続は Wi-Fi / 有線 LAN / **USB 直結** を選べる。
- PC 側は「Mado」という 1 つのデスクトップアプリ（macOS / Windows / Linux）。動くのは**ローカルだけ**（同じ LAN と USB）。クラウドやアカウントは使わない。

### 既存手段を使わない理由（要件の根拠）
- Mac の連係カメラ: 使うカメラ（超広角など）を選べない、画角が狭くなる、PC 録画と両立しない。
- Safari から送る Web 版（以前あった `public/camera.*`）: 1080p60 などが出ない、USB 直結不可、HTTPS の証明書警告。2 章のとおり廃止した。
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
        ビューアー (http://localhost:8080/) ─ Mado の画面の中 / この PC のブラウザ
          ├─ WebCodecs で H.264 をデコードして表示
          └─ OBS 用の画面 (現 /viewer?clean=1) → OBS ブラウザソース → 仮想カメラ (Windows・Linux)
        Mac のカメラ「Mado」(desktop/camera-extension/。CoreMediaIO Camera Extension。6.3)
          └─ ほかのアプリが使い始めたら /ws に role:'vcam' でつなぎ、ライブ映像を VideoToolbox で
             デコードして Zoom / Meet / FaceTime などへ (Mado の画面を閉じていても使える)
```

**iPhone アプリを常に WebSocket サーバーにする**のが要点。Wi-Fi でも USB でも、サーバーから見た違いは「どこに TCP 接続するか」だけになり、プロトコルが 1 つで済む。

### 以前の Web 版（廃止）
- 以前は iPhone の Safari から `/camera` を開いて送る Web 版（`public/camera.*`。WebRTC / JPEG のプレビュー、MediaRecorder の録画を `/upload` で送る）があったが、2026-11-30 に廃止した。iPhone はアプリ Mado だけを使う。
- 理由: アプリは有料の Apple Developer Program で入れていて約 1 年もつので、予備の出番がない。Web 版のためだけに HTTPS 8443・自己署名証明書・WebRTC / JPEG の経路が残り、サーバー・ビューアー・PC アプリ（6 章）が重くなる。画質も 1080p60 不可・USB 不可でアプリに劣る。
- 古い `/camera` のブックマークはビューアーへ 302 で移る（5 章）。

### 名前
- 名前は **Mado**（英字で統一。カタカナ・ひらがな表記は使わない）。「iPhone Cam Relay」「CamRelay」の表記はすべて Mado に置き換える。
- Xcode のターゲット・スキームは `Mado`、プロジェクトは `ios/Mado.xcodeproj`（XcodeGen で生成）。Bonjour は `_mado._tcp`、`hello` の `app` は `"mado-ios"`。
- 呼び名（2026-12-02 決定）: iPhone のアプリは「Mado クライアント」/ "Mado Client"、PC のアプリ（サーバーを含む）は「Mado サーバー」/ "Mado Server"。ホーム画面・Dock・メニューバーに出るアプリの名前はどちらも「Mado」のまま。画面の文言で**相手側**を指すときはこの呼び名にし（例「iPhone で Mado クライアントを開いてください」、iPhone 側の「Mado サーバーを開く」）、**自分自身**を指すとき（「Mado を開く」「Mado について」「Mado を終了」）は「Mado」のまま。冒頭の注のとおり、通信の向きとは逆。
- Bundle ID は `ios/Local.xcconfig` で各自が決める（例 `com.<自分の名前>.mado`）。一度決めたら変えない（App ID の増やしすぎを避けるため。12 章）。

## 3. iPhone アプリ = Mado クライアント (ios/)

- 言語: Swift 5.10+ / SwiftUI。対象: iOS 17 以上（iPhone 11 で動くこと）。
- プロジェクト: XcodeGen（`ios/project.yml`）。`.xcodeproj` は生成物として扱う。
- 使うフレームワーク: AVFoundation, VideoToolbox, Network, SwiftUI, UIKit（共有シートなど）。外部ライブラリなし。
- 署名は有料の Apple Developer Program のチームで行う。Capabilities・エンタイトルメントの追加は着手前に相談する（12 章）。

### 3.1 カメラ
- `AVCaptureDevice.DiscoverySession` で、背面の超広角・広角・望遠と前面を列挙する。選ぶのは「背面」か「前面」で、背面のレンズは倍率で決まる（下の「ズーム」）。**機種で見つかったものだけ**を出す。
- **ズーム（2026-12-31）**: 倍率は広角を 1× とした表示の値。計算は `ios/Mado/Camera/ZoomMath.swift`（画面に依存しない。`test:native` が確かめる）。
  - `videoZoomFactor` = 倍率 × （そのカメラの広角の `videoZoomFactor`）。単体レンズでは 倍率 ÷ レンズの倍率。`virtualDeviceSwitchOverVideoZoomFactors` から計算する。
  - 範囲: 背面は一番広いレンズ（iPhone 11 は 0.5×）〜 5×（端末の上限が低ければそこまで）。前面は 1×〜5×。
  - 単体レンズを使うとき（4K60 など）、2 本指・ホイール・長押しはレンズをまたがない（1× から下げると 1× で止まる。超広角のときは 0.9× まで）。レンズが替わるのは、ボタンと ＋− の 1 回だけ。録画は同じファイルのまま。
  - カメラの形式が変わっても（録画の開始など）同じ倍率に戻す。背面の倍率は覚えておき、前面から戻ったら同じ倍率。前面は 1× から。
  - 動かし方: ボタンはなめらかに（下の「レンズ切り替えのなめらか化」と同じ動き）、指とホイールはすぐ、長押しは 2 倍になるのに約 3 秒（`ZoomMath.secondsPerDouble`）。
  - 止まって 0.5 秒たったら設定に保存し、PC に `config` を 1 回送る。アプリを開き直しても、つなぎ直しても同じ倍率。
- **レンズの切り替えで録画を分けない**（純正カメラと同じくシームレスに。フェーズ 2 で決定）:
  - 背面のレンズ同士は、仮想カメラ（レンズをまとめた 1 台。`builtInTripleCamera` > `builtInDualWideCamera` > `builtInDualCamera`）を 1 台として使い、`videoZoomFactor` だけを変える。倍率は `virtualDeviceSwitchOverVideoZoomFactors` から決める（DualWide なら 超広角 = 1.0、広角 = 2.0。表示は広角を 1× として 0.5× / 1× / 2× など）。入力もフォーマットも変わらないので、同じファイルのまま続く。
  - `setPrimaryConstituentDeviceSwitchingBehavior(.restricted, [])` で、レンズは倍率だけで替わる（明るさ・距離による勝手な切り替えをしない）。前の版の「自動」（`back-auto`）は、iPhone・PC とも `back-wide` に読み替える。
  - 仮想カメラで要求した形式が使えず、単体レンズなら使えるときは単体レンズを使う（下の iPhone 11 の 4K60）。このときのレンズ切り替えは入力の差し替えになり、映像が一瞬止まるが、形式が同じなのでファイルは同じまま続く。
  - **レンズ切り替えのなめらか化（フェーズ 2b）**: 背面レンズ同士（超広角⇄広角、Pro は望遠も）の切り替えは、`videoZoomFactor` を一気に変えず、`CADisplayLink` で毎フレーム更新して **easeInOutCubic**（最初ゆっくり・途中で加速・最後はすっと止まる。純正カメラの 0.5×⇄1× に近い「ビュン」）で補間する（`ramp(toVideoZoomFactor:withRate:)` は一定速度なので使わない）。倍率は対数で補間する。時間とカーブは `LensZoom`（`CameraController.swift`）の定数: 0.5×⇄1×（1 段）で `duration` = 0.35 秒、距離に比例して `minDuration` 0.15〜`maxDuration` 0.6 秒。iPhone と PC のどちらから切り替えても同じ動き（どちらも `config.deviceId` → `configure` を通る）。ズーム中もフレームは途切れず、録画も同じファイルで続き、プレビューにも同じ動きで映る。動いている途中で別のレンズ（逆方向を含む）が選ばれたら、今の倍率から新しい目標へそのまま折り返す。ズームが着いたあとに 35mm 換算の焦点距離を更新する。設定 `config.lensSwitch`（`smooth` / `instant`、既定 `smooth`。iPhone の設定にだけ置く。録画中も変更可）が `instant` なら一気に変える。**前面⇄背面と、単体レンズに切り替わる場合（iPhone 11 の 4K60 など。入力の差し替え）は対象外**。
  - 前面⇄背面は入力を差し替える。解像度・fps が同じなら同じファイルで続ける（切り替え中の短い空白は可。音声は途切れない）。
  - part を分けるのは、届いたフレームの寸法か fps が今のファイルと違うときだけ（解像度・fps・形式を変えたとき、または切り替え先で同じ形式が使えないとき）。
  - **iPhone 11 の実測（2026-11-29、フォーマット一覧と切り替えの確認）**: 仮想カメラ（DualWide）の 16:9 は **4K は 30fps まで**（4K60 なし）。4K30 では超広角⇄広角がズームだけで切り替わる（実際のレンズ `activePrimaryConstituent` も切り替わることを確認）。単体の超広角・広角・前面はどれも 4K60 がある。→ 4K60 では単体レンズを使い、レンズ切り替えは一瞬止まる（同じファイル）。それ以外の組み合わせ（1080p60 など）は仮想カメラでシームレス。
- 選んだカメラの `formats` から、要求した解像度と fps を満たすものを `activeFormat` に設定し、`activeVideoMin/MaxFrameDuration` で fps を固定する。満たせない場合は一番近いもの（縦横比 16:9 を守り、fps より解像度を優先。例 4K60 が無ければ 4K30）にして、実際の値を状態として返す。同じフォーマットなら設定し直さない（映像が一瞬止まるため）。
- **解像度は 720p / 1080p / 4K、fps は 24 / 30 / 60**。120fps と高画質モードは入れない（2026-11-28 決定）。
- **手ぶれ補正は既定で「オフ」**（画角が狭くなるのを避けるため）。設定で off / standard / cinematic を選べる。
- 向き: `videoRotationAngle` で横固定（既定は横向き、設定で縦も選べる）。`AVCaptureDevice.RotationCoordinator` の `videoRotationAngleForHorizonLevelCapture`（端末の傾き）を見て、横向きならどちらに倒して持っても 0° / 180° のうち正立する方にする（縦向き設定なら 90° / 270°）。端末を平らに置いた・縦にしたときは直前の向きを保つ。録画中に持ち替えても正立を保つ（寸法は変わらないので同じファイル）。画面は縦固定のまま。
- ライト: `AVCaptureDevice.torchMode` を切り替える。前面カメラ・ライトのない機種では押せない（前面に切り替えると消える）。発熱（`.serious` 以上）になったら自動でオフにして知らせる。状態は PC と共有する（4 章 `config.torch`）。
- 画面スリープ防止: `UIApplication.shared.isIdleTimerDisabled = true`。
- 中断（着信・バックグラウンド）は `AVCaptureSession.wasInterruptedNotification` で検知する。復帰したら再開し、録画中なら新しいパートとして続ける。iOS の制約でバックグラウンドでは撮れない。
- 発熱: `ProcessInfo.thermalState` が `.serious` 以上でカード「高温です」と「1080p・30fpsに下げる」「続ける」を出す（すでに 1080p・30fps 以下なら「下げる」は出さない。「続ける」で閉じ、`.nominal` / `.fair` に戻るまで再表示しない）。`.critical` になったら自動で 1080p・30fps に下げて知らせる。**録画中でも下げる**（録画の設定の変更禁止の例外。録画は止めず、新しい part で続く）。**`.critical` のあいだは 4K・60fps に上げられない**（iPhone の設定・PC のビューアーとも。選択肢を薄くして押せなくし、PC から来た変更も iPhone が断って「高温のため4K・60fpsは使えません」と返す）。`.serious` は制限しない。`.fair` 以下に戻れば解除。高温のあいだはライトをつけられない。

### 3.2 録画系
- `AVAssetWriter(contentType: .mpeg4Movie)` を使い、`outputFileTypeProfile = .mpeg4AppleHLS`、`preferredOutputSegmentInterval = 1 秒` で、ファイルを書かずにデリゲートで fMP4 断片（初期化セグメント + 各セグメント）を受け取る。
- 断片の時刻（`tfdt`）は **0 秒から始める**（2026-12-05、issue #19）: part の最初の映像フレームの PTS を基準にし、映像・音声の両方のサンプルを `CMSampleBufferCreateCopyWithNewTiming` で基準を引いた時刻にしてから append する（`startSession(atSourceTime: .zero)`・`initialSegmentStartTime = .zero`。音ずれしないよう同じ基準。基準より前の音声は入れない）。撮影の記録の `t` は今まで通り最初の映像フレームからの秒数。以前のアプリはキャプチャの時計のまま（0 起点ではない）送っていたので、**サーバーも断片の tfdt を part の先頭が 0 秒になるよう書き換えて保存する**（今のアプリなら引く秒数はほぼ 0）。基準は part の最初に書く断片の「トラックごとの tfdt を秒にした最小値」（音声は映像より 0.1 秒ほど早く始まるので両トラック共通の値）で、以後の断片も各トラックの timescale でその秒数を引く（同じ長さの書き換え。box の大きさは変わらない。`fmp4.js`）。基準は `data/resume.json` の `tfdtBase` に覚え、サーバー再起動をまたいで前のファイルに足すときも同じ値を引く（5 章「切断後の続き」）。プロトコルは変えていない。以前の版で保存した先頭が 0 秒でないファイル・fMP4 のまま残ったファイルは `node tools/fix-recording.js <file.mp4>...` で直せる（fMP4 の時刻を 0 起点に直してから、サーバーと同じ処理で普通の mp4 に仕上げる。ffmpeg は使わない。普通の mp4 は何もしない）。
- **録画の仕上げ（2026-12-05、issue #19）**: 確定した録画は、**サーバーが自分で** fMP4（ftyp + moov + moof/mdat…）を moov が先頭の普通の mp4（ftyp + moov + 1 つの mdat。faststart）に仕上げる（`fmp4.js` の `finalize`。Node だけ・依存なし・無劣化。**OS・ffmpeg の有無に関係なく同じ処理**。以前は ffmpeg の再 mux で、ffmpeg の無い PC（Windows など）では fMP4 のまま残っていた）。
  - 断片の `tfhd`（base_data_offset・default-base-is-moof・既定の duration/size/flags）・`tfdt`・各 `trun`（data_offset・サンプルごとの duration/size/flags/composition offset。version 1 の負の値も）と `trex` の既定値から、サンプル表（`stts`・`ctts`・`stss`・`sdtp`・`stsz`・`stsc`・`co64`。HEVC は `sgpd`/`sbgp` も）を作る。チャンクは trun ごとに 1 つ、チャンクの位置は常に `co64`（4GB を超える録画があるため）。mdat の中の並びは元のファイルの順（映像と音声が交互のまま）。書きかけの末尾の断片（データが途中まで）は捨てる。
  - `mvhd`・`tkhd`・`mdhd` に長さを入れ、`mvex` を外す。ftyp は `isom`（`.mov` なら `qt  `）。作成時刻は init の値のまま。
  - 映像と音声の開始のずれは**表示時刻**どおりに保ち、トラックごとに `edts/elst` で合わせる: 映像の開始は最小の表示時刻（tfdt から積んだ DTS + composition offset）、音声の開始は tfdt + priming（下）。映画の 0 秒は、いちばん早く始まるトラックの開始。ほかのトラックは空の編集でそのぶん後ろに置く。B フレーム（負の composition offset）があるトラックは offset を全体にずらして 0 以上にし（`ctts` version 0）、`elst` の media_time で最初の表示時刻にそろえる。
    - trun version 1 の composition offset は符号付きで、表示時刻 = DTS + offset（ISO/IEC 14496-12 の意味どおり）。AVAssetWriter は最初のフレームを offset 0（表示時刻 = DTS）にし、前に出すフレームを負の offset で書く。Apple が同じ入力から書く普通の mp4 も、`ctts` version 1（負あり）・elst の media_time 0 で同じ並び（30fps・60fps、0 起点・ずれのある開始で 1 ms 以内に一致を確認、2026-12-05）。
    - ffmpeg は断片の負の offset を読むと、その分（dts_shift）を表示時刻に**足す**ので、ffmpeg で fMP4 を見る・再 mux すると映像が 2 フレームほど（30fps で約 67 ms）遅れて見える。以前の ffmpeg の再 mux の出力はこのずれを持っていた。ffprobe で fMP4 の pts − dts を見て「最初のフレームの offset が正」と読まないこと（`tools` や調べもので比べるときは trun の値を見る）。
  - HEVC の同期サンプルは、最初の VCL の NAL の種類（IDR か CRA か）を `sgpd`/`sbgp` の `sync` サンプルグループに書く（Apple の普通の mp4 と同じ）。サンプルの依存関係は断片の sample flags のまま `sdtp` に書く。AVAssetWriter の HEVC は CRA のあとに CRA より前に表示するフレーム（RASL）を置くので、`sync` グループが無いと AVFoundation がその辺りへシークしたときにフレームを出せない（ffmpeg の再 mux の出力も 1 秒ごとに 3 フレームほど出せなかった）。AAC はエンコーダーの遅れ（priming。Apple の AAC-LC は 2112 サンプル。AVAssetWriter は断片の tfdt をその分前にずらして書く）を `elst` の media_time で飛ばす（AVFoundation は elst が無くても飛ばすが ffmpeg などは飛ばさないので、明示して両方そろえる。AVAssetWriter が普通の mp4 を書くときと同じ形）。
  - 撮影情報（下）は `moov/meta`（hdlr `mdta`・`keys`・`ilst`）に書く。
  - 数 GB でもメモリに載せない（moof だけ読み、サンプルのデータは少しずつ写す。非同期で、仕上げのあいだもサーバーは止まらない）。一時ファイル（`.remux-tmp`）に書いてから置き換え、失敗したら fMP4 のまま残してログに理由を出す。`REMUX=off` で仕上げを止められる（fMP4 のまま。テスト・調べもの用）。
  - fMP4 のまま閉じているあいだ（PC で止めて続きを待つ・サーバー終了時。5 章）は、mvex に mehd（全体の長さ）を入れることは**しない**（moov に余白が無く、moov が大きくなるとファイル全体を書き直すことになり、先頭の init が変わって続きをつなげなくなるため）。fMP4 のままでも先頭 0 秒なら長さはプレーヤーが断片から出す。
- コーデック: HEVC（既定）/ H.264。ビットレートは `config.bitrate`（Mbps。`0` = 自動、`20` / `35` / `50` / `70` / `100`。PC の設定ウィンドウで選ぶ。録画中は変えない）。自動は 720p 10 / 1080p 20 / 4K 45 Mbps を基準に、60fps は ×1.55、H.264 は ×1.4（4K30 ≒ 45Mbps、4K60 ≒ 70Mbps）。iPhone の `RecSettings.autoBitrate` とビューアーの `autoRecMbps`（common.js）は同じ式。音声は AAC 48kHz。
- 断片は順序番号を付けて送り、**ack を受けるまで保持**する。メモリ上限（既定 256MB）を超えたらアプリの一時フォルダ（`tmp/`）に退避し、ack を受けたら即削除する。
- 解像度・fps・コーデックの変更、切り替え先で同じ形式が使えないとき、中断（着信・アプリがバックグラウンドへ移ったときなど）で録画を区切り、同じ `recId` の次の part（2, 3 …）として続ける。レンズ・前面⇄背面の切り替えだけでは区切らない（3.1）。サーバーは 2 つめ以降の part を `<1 本目と同じ時刻>_<解像度>_<fps>-2.mp4` のように保存し、撮れていない時間を記録に残す（5 章「録画の保存」）。
- 撮影情報（フェーズ 2 で決定。位置情報は記録しない）:
  1. **mp4 のファイル単位のメタデータ**: 機種・アプリ名とバージョン・撮影日時・開始時のレンズ名と焦点距離（35mm 換算）・解像度・fps・コーデック。iPhone は init のヘッダー `info` で送り、サーバーが仕上げ（上）のときに `moov/meta` の QuickTime の mdta キー（`com.apple.quicktime.make/model/software/creationdate`、`com.mado.lens/camera/focal_length_35mm/zoom_factor/resolution/fps/codec/os`）で書く（ffmpeg の `-movflags use_metadata_tags` と同じ形。ffprobe の `format_tags` に出る）。あとで自分で ffmpeg を通すときも `-map_metadata 0 -movflags use_metadata_tags` を付ければ残る。AVAssetWriter の HLS 断片には `metadata` が入らない（確認済み）ので、fMP4 のままのあいだ（`REMUX=off` など）は mp4 には入らず json だけになる。
     - 焦点距離（35mm 換算）は `activeFormat.videoFieldOfView`（横の画角）と `videoZoomFactor` から、動画の横幅を 36mm とみなして `18 × zoom / tan(画角/2)` で出す。
  2. **撮影の記録（json）**: 録画ファイルごとに同じ名前の `.json` をサーバーに保存する。`events` に時系列で: `lens`（カメラ・倍率・焦点距離）、`zoom`（動きが止まったときの倍率）、`lens-active`（実際に映しているレンズ）、`exposure`（ISO・シャッター速度・ホワイトバランス K/tint・フォーカス位置。変化したとき、または 1 秒ごと）、`stabilization`、`orientation`（回転角）、`torch`、`connection`（iPhone から見た切断/接続、`by:"pc"` は PC から見た切断/再接続）、`thermal`、`interrupted`。各項目に `t`（そのファイルの先頭からの秒数）と `at`（iPhone の時刻 ms）。part の最初に今の状態をまとめて記録する。
     - iPhone はセグメントのヘッダー `log`（そのセグメントの間の分）と rec-end の `log`・`duration` で送る。断片と同じく ack まで保持し、tmp にも `seg-N.log.json` として書くので、切断中・アプリ再起動後も失われない。重複したセグメントの `log` は取り込まない。
     - サーバーは 3 秒ごとと確定時に json を書く（確定時は `complete:true`）。ビューアーの「録画したファイル」から保存できる。

### 3.3 接続が切れたときの録画
- **録画は止めない**。まだ PC に届いていない断片は `tmp/` に置き、つながり直したら `seq` 順に送る。PC から ack が来た断片はすぐ消す。
- 「iPhone に録画ファイルを残さない」は「**送り終わったら残らない**」と読む。
- `tmp/` の中身は、アプリの再起動時にも必ず処理する（PC につながれば送る、送る先の録画が無効なら消す）。
- 空き容量が 2 GB を切ったら録画を止め、撮影画面のカードで知らせる。
- Wi-Fi の帯域が録画のビットレートより細いときは、未送信が増え続ける。未送信量は撮影画面と PC に常に出す。
- **アプリを閉じたとき（2026-12-03 に実機の記録から確認）**: 録画中にホームへ戻る・アプリの切り替え画面を開くと、iOS がカメラを止める（`AVCaptureSession` の中断）。そこで今の part を閉じて rec-end を積み、メモリの断片を tmp に書く（`spillAll`）。iPhone の待ち受けも止まるので PC からは切断に見える。
  - アプリが生きたまま前に戻ったとき: 同じ録画（同じ `recId`）の次の part として自動で撮り続ける（着信と同じ）。前の part とのあいだは撮れていない（実機の記録では 4〜11 秒）。PC には 2 本になる（5 章。2 本目は `-2`、記録に抜けた時間）。
  - アプリが終了させられたとき: 録画は止まる。開き直しても**録画は自動で始めない**（勝手に撮り始めない方が安全）。tmp に残った分（`recovered:true`）を送る。PC が確定済みの part の送り直しは重複として ack だけ返す（5 章）。
  - 以前は、確定（`ack {end:true}`）が iPhone に届く前に切れた part を iPhone が送り直すと、PC が `cont` の別ファイルを作っていた（2026-12-03 に直した）。

### 3.4 プレビュー系（ライブ映像）
- `VTCompressionSession` で H.264 をリアルタイムエンコードする（RealTime=true、AllowFrameReordering=false、キーフレーム間隔 1〜2 秒）。
- 呼び名は「ライブ映像」（PC の画面・Mac のカメラ「Mado」（6.3）・OBS に出す映像）。行き先は 3 つとも同じ映像（同じ画質）で、Mac のカメラから画質は変えない。解像度・fps・ビットレートは録画と別に設定する。縮小は `VTPixelTransferSession`。画質は `config.webcam`: `720p30`（3Mbps）/ `720p60`（4Mbps）/ `1080p30`（6Mbps）/ `1080p60`（10Mbps、既定。USB の標準）/ `4k30`（20Mbps）。括弧は自動のビットレート。ビットレートは `config.liveBitrate`（Mbps。`0` = 自動、`2` / `4` / `6` / `10` / `20`。録画中も変えられる）。縦横比はカメラのまま、短い辺（720 / 1080 / 2160）を合わせる。fps はカメラのフレームを間引いて合わせる。**録画していないあいだはライブ映像に合わせてカメラの fps・解像度を上げる。録画中は上げない**（録画中のライブ映像は録画の fps・解像度を超えない）。規則（2026-12-12、issue #33。`PreviewQuality.captureMode`・`AppModel.captureSettings`。ビューアーの `common.js` の `captureMode` / `liveCaptureMode` も同じ規則で、`npm run test:native` が全部の組み合わせで同じ答えか確かめる）:
  - 上げるのは、録画していない・PC に映像を送っている（ビューアーか Mac のカメラがある）ときだけ。基準は実際に流す画質（下の「自動で下げる」のあと）。送り始めたらすぐ上げ、送らなくなったら **10 秒たってから**戻す（ビューアーの開き直し・Mac のカメラや preview の接続のつなぎ直しのような短い途切れのたびに形式を変えないため。形式を変えると映像が一瞬止まり、レンズの切り替わる音がして露出も合わせ直しになる。`AppModel.holdLiveCamera`）。
  - 形式を変えると `videoZoomFactor` が 1（仮想カメラでは超広角）に戻るので、形式を変えたときはズームを動かさずにすぐ選んだレンズの倍率に合わせる（以前はなめらかなズームで戻していて、一瞬超広角に切り替わって見えた。録画の開始で形式を戻すときは最初の part にも入っていた。2026-12-12）。
  - 録画の形式がすでに足りている（短い辺 ≥ ライブ映像の短い辺、かつ fps ≥ ライブ映像の fps）なら変えない。
  - 足りなければ、解像度はライブ映像が 4K30 なら 4K、それ以外（720p30 / 720p60 / 1080p30 / 1080p60）は **1080p**（720p のフォーマットは binning・画角が違うことがあるので使わず、1080p から縮小する）。fps はライブ映像の fps。録画が 4K でライブ映像が 1080p60 なら 1080p60（4K60 にはしない。電池・発熱）。
  - 例: 録画 1080p30 + ライブ 1080p60 → カメラ 1080p60。録画 720p30 + ライブ 720p60 → 1080p60。録画 720p30 + ライブ 1080p30 → 1080p30。録画 4K30 + ライブ 1080p60 → 1080p60。録画 1080p24 + ライブ 1080p30 → 1080p30。録画 1080p60 + ライブ 4K30 → 4K30。録画 4K60 + ライブ 1080p60 → 変えない。
  - レンズ・手ぶれ補正などほかの値は録画の設定のまま。仮想カメラでその形式が使えなければ単体レンズに切り替える（3.1）。保存する設定・PC に送る `config` は録画の設定のまま。高温・Wi-Fi で録画中などでライブ映像が下がれば、カメラも規則どおり戻る。
  - 以前は録画していないあいだの 4K30 だけを上げていて（2026-12-05）、ほかは「fps は増やさない」だった。既定のライブ映像は 1080p60 なので、録画を 30fps にしている人はライブ映像も 30fps になり、理由もどこにも出なかった（#33）。

  **録画を始めるときは先にカメラを録画の形式に戻し、その形式（寸法と fps）のフレームが届いてから最初の part を作る**（届かなければ 2 秒で始める。1080p60 → 1080p30 のように寸法が同じで fps だけ戻ることがあるので、fps はフレームの間隔で確かめる。2026-12-12）。録画の開始時刻（`status.recording.startedAt`・撮影画面の経過時間）は最初のフレームが入った時刻に合わせ直す（切り替えで 0.5 秒ほど映像が止まり、そのぶん遅れるため。part の `info.startedAt` はもともと最初のフレームの時刻）。録画を止めたら、規則どおりライブ映像のためにカメラを上げ直す。4K60 は無い。
  - **ホームから戻ったとき（2026-12-12、1.0.2）**: バックグラウンドに入ると iOS がハードウェアエンコーダーのセッション（`VTCompressionSession`）を無効にする。戻ってカメラのフレームが来ても、古いセッションは `VTCompressionSessionGetPixelBufferPool` が nil を返し続ける（iPhone 11 で確認）ので、以前は接続が切れずに戻ると、ライブ映像が 1 枚も出ないままになっていた（接続が切れてからつながり直すと作り直されて直っていた）。今は `PreviewEncoder` が、プールが nil・縮小やエンコードの失敗・コールバックのエラー・1 秒以上コールバックが返らないときにセッションを捨てて次のフレームで作り直し、キーフレームから始める（続けて失敗するときは 0.5 秒あける）。バックグラウンドに入るとき・カメラの中断が終わったとき・ランタイムエラーから再開したときも先に作り直す印を付ける（`reset()`）。サーバーも保険として、preview の接続があって映像を流したいのに 2 秒以上フレームが来なければ 2 秒おきに `keyframe` を頼む。録画中も変えられるが、`4k30` にすることだけは録画中は選べない（iPhone・ビューアーとも 4K30 を無効表示、サーバーも断る）。使える画質は下の「自動で下げる」の表のとおり。
  - 選ぶ場所: PC の設定ウィンドウ（解像度 720p / 1080p / 4K と fps 30 / 60）では 5 つ全部。iPhone の設定とメイン画面の「画質」は `1080p30` / `1080p60` / `4k30` の 3 つのセグメント。720p にしているときは 3 つとも選ばれていない表示にし、「いまは 720p60」を出す。iPhone の設定には新しい項目を足さない（ビットレートは PC だけ）。
  - **自動で下げる**（2026-12-01 決定。ライブ映像だけを使う人のため、録画していなければ Wi-Fi でも 1080p60 を使える）:

    | 画質 | 使えるとき |
    | --- | --- |
    | `720p30` / `720p60` / `1080p30` | いつでも |
    | `1080p60` | Wi-Fi で録画中でないとき（有線ならいつでも）。高温（`thermal` が serious 以上）でないとき |
    | `4k30` | 有線で、録画していないとき。高温でないとき |

    - 選んだ画質が今使えないときは、iPhone が自動で `1080p30` に下げて流す（fps はなるべく保つ: 4K30 → 1080p30、1080p60 → 1080p30）。使えるようになったら選んでいた画質に戻す。Wi-Fi で 1080p60 のまま録画を始めたら、録画の開始と同時に 1080p30 に下げ、止めたら 1080p60 に戻す（録画の送信を優先するため）。
    - 下げた値は `config.webcam`（選んだ画質）に保存しない。判定は iPhone（`PreviewQuality.allowed` / `live`。Wi-Fi かどうかは自分の接続が USB かどうか）で、ビューアー・設定ウィンドウも同じ規則（common.js の `liveAllowed` / `liveState`）で出す。両者が全部の組み合わせで同じ答え・同じ文言になることを `npm run test:native` が確かめる（`test/live-rule.swift`）。
    - 選択のセグメントは、実際に流れている画質ではなく**選んでいた画質**を選ばれた状態にする。その下に、下げているときだけ「いつ元に戻るか」を短く出す（画質名は選んでいた画質。「USB」ではなく「有線」と書く）。ビューアーの画質カード・設定ウィンドウ・iPhone の設定と撮影画面で同じ文言（`public/strings.js` の `live.*`、iPhone は `Str.liveBack`）:

      | 状況 | 注意書き |
      | --- | --- |
      | Wi-Fi・録画していない・4K30 を選んでいる | 有線にすると 4K30 に戻ります |
      | 録画中で下げている（Wi-Fi で 1080p60、または有線で 4K30） | 録画が終わると 1080p60 に戻ります |
      | Wi-Fi・録画中・4K30 を選んでいる | 有線で録画していないときに 4K30 に戻ります |
      | 高温で下げている | iPhone が冷えると 1080p60 に戻ります |
      | 下げていない | 何も出さない |

    - 選べないもの（無効表示、サーバーも断る）: 録画中は 4K30、Wi-Fi では 4K30、Wi-Fi で録画中は 1080p60。高温のときは選べるが、冷えるまでは 1080p30 で流す。
    - 以前（2026-12-01 の途中まで）は Wi-Fi のあいだ常に 1080p30 までにしていて、自動で下げた値が選択中に見えていたため、押すと 1080p30 が選んだ画質として保存されてしまった。今は選択に選んでいた画質を出すので起きない。
  - 以前の `540p30` は廃止（保存されていたら既定に戻す）。`720p30` / `720p60` は一度廃止したが 2026-12-01 に戻した。
- 録画系と同じカメラのフレーム（同じ向き・同じレンズ）を使う。H.264 Main、`MaxFrameDelayCount=0`。
- キーフレームには SPS/PPS を付けて送る。ビューアーが途中から接続した時は、次のキーフレームを要求できる。
- 送信が詰まったら古いフレームを捨てる（遅延を貯めない）。録画系とは逆の方針。具体的には:
  - プレビューは録画とは**別の WebSocket 接続**（preview チャンネル、4 章）で送る。録画の大きな断片（4K60 で 1 個 約 9MB）の後ろで待たされないため。
  - サーバーは受け取ったフレームごとに `preview-ack {pts}` を返す。iPhone は ack 待ちが 3 フレームを超えたら新しいフレームを捨て、次のキーフレームまで送らない（キーフレームを要求する）。1 秒返事が無いものは失われたとみなす。往復時間は遅延の目安にも使う。
  - エンコーダーが 2 フレーム以上処理中のときもそのフレームは捨てる。
  - サーバーはビューアーごとに、送信バッファが 1MB を超えたら次のキーフレームまで送らない。ビューアーはデコード待ちが 2 を超えたら捨ててキーフレームを要求する。
- ビューアーが 1 つも無いときは、サーバーの `preview {enabled:false}` でエンコードを止める（電池・発熱）。Mac のカメラ（`role:'vcam'`）はビューアーと同じに数える（vcam だけがつながっていてもエンコードを続ける）。

### 3.5 端末名
- iOS 16 以降、`UIDevice.current.name` では端末名を読めない（`com.apple.developer.device-information.user-assigned-device-name` は Apple の承認が要る）。
  - 表示名は経路によらず同じ順: ① 設定「この iPhone の名前」（任意）を `hello.device` で送ったもの → ② 未設定なら、USB は PC 側が lockdown 経由で読んだ `DeviceName`（セッションを張らない `GetValue`。基本情報なのでペアリングの鍵は使わない）、Wi-Fi は「iPhone」。
  - 未設定のときアプリは `hello.device` を送らない（機種名は `hello.model` = `utsname.machine` で別に送る）。名前は端末内（UserDefaults）にだけ持ち、PC とは共有しない。変えたら接続中でも `hello` を送り直す。
  - 古いアプリは未設定でも機種名を `device` で送るので、入れ直すまでは機種名が出る。

## 4. プロトコル（iPhone ⇄ サーバー）

WebSocket（iPhone が `ws://<iPhone>:8765/` で待ち受け）。テキストフレームは JSON、バイナリフレームは次の形式。

サーバーは同じ iPhone に **2 本**接続する（フェーズ 2）。接続したら最初に `{type:"channel", name:"main"|"preview"}` を送る（有線で来なければ main とみなす）。有線は平文、Wi-Fi は鍵で暗号化した接続だけ（4.1）。
- **main**: 録画断片・ack・設定・状態など、下の表の全部。
- **preview**: プレビュー映像（0x03）と `preview-ack` だけ。main がつながったあとに張り、main が切れたら閉じる。同じ種類の新しい接続が来たら iPhone は古い方を閉じる。

```
[1 byte: kind][4 bytes: ヘッダー長 N (uint32 BE)][N bytes: ヘッダー JSON][残り: ペイロード]
kind 0x01 = 録画の初期化セグメント   header: {recId, part, mime, width, height, fps}
kind 0x02 = 録画のセグメント         header: {recId, part, seq}
kind 0x03 = プレビュー映像 (H.264 Annex B, 1 アクセスユニット。preview チャンネルで送る)
                                     header: {pts (µs), key: bool, codec: "avc1.xxxxxx", width, height,
                                              lat (撮影→送信 ms), net (iPhone→サーバー ms の目安 = preview-ack の往復の半分)}
kind 0x05 = iPhone がつながっていないときの画像 (サーバー → Mac のカメラだけ。6.5)   header: {rev}   ペイロード: JPEG
                                     サーバーがビューアーへ中継するときに st (サーバーの受信時刻 ms) を足す
kind 0x04 = プレビュー音声 (任意・後回し)
```

JSON メッセージ:

| 方向 | type | 内容 |
| --- | --- | --- |
| iPhone → サーバー | `hello` | `{app:"mado-ios", version, build, device, model, id, cameras:[{id,label,detail,position,hasTorch,modes}]}`。`modes` は使える 解像度×fps（例 `"4k60"`）。`id` はインストールごとの ID（初回に UUID を作って UserDefaults に保存。Bonjour の TXT の `id` と同じ。TXT の項目は `id`・`name`・`sim`（iOS シミュレーターで動いているときだけ `"1"`。実機では載せない））。サーバーは `id` で保存した鍵を選ぶ（4.1） |
| iPhone → サーバー | `status` | iPhone の今の状態。`actual`, `camera`, `codec`, `recording`, `pendingBytes`, `transport`, `thermal`, `torch`, `dimmed`, `preview`, `freeBytes`, `error` など（下の「`status` の主な項目」） |
| iPhone → サーバー | `rec-end` | `{recId, part, lastSeq, log?, duration?}` |
| iPhone → サーバー | `config` | iPhone 側で設定を変えたとき（下と同じ形）。サーバーが保存し、ほかのビューアーに配る |
| サーバー → iPhone | `config` | 共有設定（`data/config.json`）と同じキー + `stabilization`, `orientation`, `torch` |
| サーバー → iPhone | `channel` | 接続して最初に送る。`{name:"main"\|"preview"}`。main には `version`, `build`, `pc {id, name}`, `pair`（持っている鍵の ID か null。4.1） |
| 両方 | `secure` / `pair-*` | ペアリングと暗号化（4.1） |
| サーバー → iPhone | `record` | `{action:"start"|"stop"}` |
| サーバー → iPhone | `ack` | `{recId, part, seq}` |
| サーバー → iPhone | `zoom` | `{to:2.5}` なめらかに（ボタン・＋−）／ `{to:2.43, live:true}` すぐ（1 秒に 30 回まで。サーバーが間引く）／ `{dir:1}` `{dir:-1}` ゆっくり動かし続ける、`{dir:0}` で止める。押しているあいだ 0.3 秒ごとに送り直し、iPhone は 1 秒届かなければ自分で止める |
| iPhone → サーバー | `zoom-state` | `{factor}`。ズームが動いているあいだ、1 秒に 10 回まで。サーバーはビューアーに渡す |
| サーバー → iPhone | `keyframe` | プレビューのキーフレーム要求（ビューアーが来たとき・取りこぼしたとき。500ms に 1 回まで） |
| サーバー → iPhone | `preview` | `{enabled}`。ビューアーが 1 つ以上あれば true |
| サーバー → iPhone | `dim` | `{on}`。iPhone の画面を暗くする（黒画面）/ 戻す |
| サーバー → iPhone | `preview-ack` | `{pts}`（preview チャンネル）。受け取ったプレビューのフレーム |
| サーバー → iPhone | `channel` | `{name:"main"|"preview"}`。接続の最初に 1 回。main には `version` と `build`（Mado サーバーのバージョン。iPhone の設定の足元に出す）も付く |

録画の送信と ack（フェーズ 1 で決定）:
- `config` は両方向とも `{type:"config", config:{...}}`。カメラは `config.deviceId` に安定 ID（`back-ultrawide` / `back-wide` / `back-tele` / `back-auto` / `front`）、形式は `config.codec`（`hevc` / `h264`）。
- `hello.features`: この iPhone が使える機能の一覧（`"zoom"`）。無い iPhone には、PC は `zoom` を送らず、レンズの切り替え（`config.deviceId`）を出す。
- `status.zoom`: `{factor, min, max, stops:[0.5,1], pinchMin, pinchMax, moving}`。`stops` は機種にあるレンズの倍率、`pinchMin`〜`pinchMax` は 2 本指・ホイール・長押しで動ける範囲。
- `status` の主な項目: `actual {width,height,frameRate,stabilization,lens,zoom,focal35,rotation,seamless}`（カメラの実際の形式。録画していないあいだはライブ映像のために録画の設定より上がることがある（1080p60・4K30 など）。3.4）, `camera`, `codec`, `recording {recId, startedAt} | null`, `pendingBytes`, `transport:"wifi" | "usb"`(iPhone から見た接続元が 127.0.0.1 / ::1 なら USB。usbmuxd 経由のため), `thermal`, `torch`（実際の状態）, `dimmed`, `preview {width,height,fps,kbps,dropped,rttMs,quality}`, `freeBytes`, `error`。サーバーはビューアーへ `{type:"native-status", status, rec}` として流す（`rec` は今の録画のファイル名と PC に届いた量 `{fileName, bytes, totalBytes, part}`）。iPhone は状態が変わったときと 1 秒ごとに送る。
- 初期化セグメント（0x01）は seq を持たない。サーバーは書き込み後に `ack {recId, part, init:true}` を返す。ヘッダーの `info` はファイル単位の撮影情報（3.2）: `{make, model, machine, app, version, os, createdAt, startedAt, camera, lens, zoom, focal35, width, height, fps, codec, bitrate, stabilization, rotation}`。`startedAt` はその part の撮り始め（iPhone の時刻、ミリ秒。2026-12-03 に追加）。サーバーは前の part の `startedAt` + `duration`（rec-end）と比べて、あいだの撮れていない時間を出す（5 章）。`startedAt` の無い古いアプリは `createdAt`（秒まで）で代わりにする。
- セグメント（0x02）の `seq` は part ごとに 0 から。サーバーは書き込み後に `ack {recId, part, seq}`。ヘッダーの `log` はそのセグメントの間の撮影記録（3.2、配列）。重複したセグメントの `log` は捨てる。
- `rec-end {recId, part, lastSeq}`（セグメントが 0 個なら `lastSeq:-1`）。サーバーは lastSeq まで書き終えたら確定し `ack {recId, part, end:true}` を返す。iPhone はこの ack を受けるまで rec-end を再送する。
- iPhone は part の全項目が ack されるまで init を保持し、（再）接続のたびに **init → 未 ack のセグメント（seq 順）→ rec-end** の順に送り直す。
- サーバー: 開いている part への init は重複として ack だけ返す。**rec-end まで届いて確定した part**（`ack {end:true}` が届く前に切れた・アプリが閉じられた）の init・セグメント・rec-end も重複として ack だけ返す（`data/resume.json` に `{ended:true}` を 7 日覚えるので、サーバーを再起動しても同じ。2026-12-03）。それ以外で知らない part・確定済みの part に init が来たら（サーバー再起動・長時間の切断後・切れたまま PC で止めたあと）、**同じ録画の前のファイルにつなげるなら後ろに足して 1 本にする**（5 章「切断後の続き」）。つなげないときは新しいファイル（前のファイルがあると分かっているなら名前に `cont`）を作り、最初に来た seq から受け付ける。メッセージの形は変えていない（2026-12-02）。`seq < 期待値` は重複として ack だけ返して捨てる。`seq > 期待値` は捨てる（iPhone が順に送り直す）。
- アプリ起動時に tmp から戻した part は、init のヘッダーに `recovered:true` を付ける（落ちる前にメモリにあった分は失われているため）。サーバーはその part に限り seq の飛びを受け入れ、rec-end で確定する。
- サーバーは 4 秒ごとに WebSocket の ping を送り、応答がなければ切断して 2 秒ごとにつなぎ直す。切断中の part は 6 時間届かなければ受信済み分で確定する。
- ビューアー → サーバー: `{type:"native-connect", target:"192.168.x.x[:8765]"}` で 1 台加える（`data/native.json` に保存。14.1）。
- ビューアーの `record {action:"stop"}` は、iPhone がつながっていなくても書きかけの録画ファイルがあれば受け付ける（5 章「切れたまま止める」）。そのとき iPhone へは何も送れないので、つながり直して最初の `status` の `recording.recId` が止めた録画と同じなら、サーバーが `record {action:"stop"}` を送る（2026-12-03）。

- **録画の設定は iPhone と PC で 1 つを共有する**。どちらで変えても両方に反映する。録画中は変更不可（UI で無効表示）。
  - つながっていないあいだに iPhone で変えた項目は UserDefaults に置いておき、次につないだとき、PC から最初の `config` を受けたあと、その項目だけ iPhone の値にして送り返す（iPhone を優先。プロトコルは変えない）。`torch` は除く。
  - 録画中に変えられないのは `resolution` `fps` `codec` `stabilization` `orientation` `audio` `bitrate`。サーバーは iPhone の録画中にこれらの変更を断り、ビューアーに `error` を返す。iPhone も録画中はこれらを無視する。カメラ（`deviceId`）・`torch`・`webcam` は録画中も変えられる（ただしライブ映像を `4k30` にすることだけは録画中は断る。ほかの画質へは変えられる）。
  - iPhone は PC から `config` を受け取ったら、当てたあとの実際の設定を `config` で送り返す（使えないカメラ・前面のライトなどを直した値）。サーバーは差分だけを保存・配信するので往復は止まる。
  - カメラはサーバーの `data/config.json` では `nativeDeviceId` として持ち、iPhone とは `config.deviceId` でやりとりする（以前の Web 版の名残。`data/config.json` に `deviceId` は保存しない）。
  - 共有設定の項目は `resolution` `fps` `audio` `codec`（`hevc` / `h264`）`stabilization` `orientation` `torch` `nativeDeviceId` `zoom` `webcam` `lensSwitch` `bitrate` `liveBitrate` だけ。サーバーは起動時に `data/config.json` を読むとき、知らない項目（以前の Web 版の `previewMode` `previewBitrate` `previewFps` `jpegQuality` `facing` など）と使えない値（`codec:"auto"` など）を読み飛ばして既定値にする。
  - `config.webcam`: ライブ映像の画質（3.4。`720p30` / `720p60` / `1080p30` / `1080p60` / `4k30`）。使えないとき（3.4 の表）は iPhone が 1080p30 に下げて流すが、この値（選んだ画質）は変えない。
  - `config.bitrate`: 録画のビットレート Mbps（3.2。`0` = 自動 / 20 / 35 / 50 / 70 / 100。録画中は変更不可）。
  - `config.liveBitrate`: ライブ映像のビットレート Mbps（3.4。`0` = 自動 / 2 / 4 / 6 / 10 / 20。録画中も変更可）。
  - `config.zoom`: 落ち着いた倍率（0.1〜20。iPhone が範囲に丸める）。`config.deviceId` は倍率に合うレンズ（`back-ultrawide` / `back-wide` / `back-tele`）か `front` で、iPhone が入れる。動いている途中の値は送らず、ファイルにも書かない。録画中も変更可。
    - iPhone が `config.zoom` を当てるのは、つないで最初の `config` と、最後にやりとりした値と違うとき。ほかの設定と一緒に古い倍率が届いても戻さない。`deviceId` が 前面⇄背面 に変わったら、背面は前の倍率、前面は 1×。
    - 前の版の PC（`zoom` が無い）から違う `deviceId` が来たら、そのレンズの倍率にする。サーバーは、倍率がまだ分からないあいだ（`null`）は `zoom` を送らない。
    - 同時に触ったら、最後に来た操作が勝つ。
  - `config.lensSwitch`: 背面レンズの切り替え `smooth` / `instant`（3.1。既定 `smooth`。録画中も変更可）。
- 再接続した時: iPhone は未 ack の断片を `seq` 順に送り直し、サーバーは重複を捨てる。
- サーバー → ビューアー: プレビューは `/ws` の上でバイナリとして中継する（先頭 1 byte が `0x03` の H.264 フレーム（上の形式 + `st`）だけ）。各ビューアーにはキーフレームから送る。`server` メッセージの `standby {mode, rev, image}` は、iPhone がつながっていないときに映すもの（6.5。`image` = 画像があるか）。`vcam` には、つないだときと変わったときに `{type:"standby", mode, rev}` と、画像のときは 0x05 を送る。
- ビューアー → サーバー（`/ws`）: 最初に `hello {role}`（`viewer` = 映像を出す画面、`settings` = 設定の画面、`vcam` = Mac のカメラ（6.3）。`cli` = コマンド `mado`（6.4）。`settings` は状態と設定だけを受け取り、映像は送られず、ビューアーの数（プレビューを止めるかの判断）にも入らない。`vcam` は**同じ PC（ループバック）からだけ**受け付け（ほかからは `error` を送って close コード 4003 で閉じる）、映像の中継（キーフレームから）・キーフレームの要求・プレビューを止めるかの数え方はビューアーと同じ。`server` メッセージの `viewers` には数えず、`vcam: {active}` で出す）。`cli` も同じ PC からだけで、映像は送らず数にも入れない。`native-status` のたびと仕上げが終わったときに `rec-files {recId, files:[{path, done, duration}]}`（今か最後の録画のファイル。`done` = 仕上げまで終わった）も受け取る。続けて送れるもの: `setConfig {patch}`、`record {action}`（iPhone アプリへ。つながっていなければ `error`）、`keyframe`、`dim {on}`、`ping {t}` → `pong {t, st}`（遅延の目安のための時計合わせ）、`native-connect {target}`、`setStandby {mode}`（6.5。同じ PC からだけ）。

### 4.1 ペアリングと暗号化（2026-12-31）

会員登録・ログイン・外部のサーバーは使わない。鍵は iPhone と PC の中だけに置く。

| 場面 | 動き |
| --- | --- |
| 有線 | 数字なし。つないだときに鍵を渡して保存し、次から Wi-Fi でも自動でつながる |
| Wi-Fi の初回 | PC で「つなぐ」→ iPhone に 6 桁 → PC に入力 |
| Wi-Fi の 2 回目から | 自動。通信は全部暗号化 |
| 鍵の無い PC から Wi-Fi | つながない。端末情報・映像・録画を一切送らない |
| 削除した PC・iPhone | Wi-Fi はもう一度 6 桁から。有線でつなぐとまた保存 |
| 前の版から上げた人 | 鍵が無いので Wi-Fi は 1 回だけ 6 桁。有線で 1 回つなげば不要 |
| 片方だけ古い版 | Wi-Fi はつながず「Mado を更新してください」。有線は今まで通り使える |

#### 使うもの
- **Noise Protocol Framework** (noiseprotocol.org) の決まった型をそのまま使う。独自の暗号は作らない。
  - 初回 (ペアリング): `Noise_NN_25519_AESGCM_SHA256`
  - 2 回目から (通常の接続): `Noise_NNpsk0_25519_AESGCM_SHA256` (`psk` = 保存した 32 バイトの鍵)
- 部品は OS / Node の標準だけ（iPhone は `ios/Mado/Net/Noise.swift`・`Pairing.swift`、PC は `noise.js`・`secure.js`）: iPhone は CryptoKit (Curve25519・HMAC・SHA256・AES.GCM)、PC は `node:crypto`。依存は増やさない。
- 標準の TLS にしない理由: 6 桁の数字を TLS の事前共有鍵にすると、通信を録られたあと総当たりで破られる。証明書は iPhone で標準の部品だけでは作りにくい。
- Noise の 1 通 65535 バイトの上限だけは守らない (録画の断片は数 MB のため。AES-GCM の上限よりはずっと小さい)。ハンドシェイクは守る。

#### 鍵
- 1 組 = `{pair (UUID), key (乱数 32 バイト), 相手の id・名前, 最後に使った日時}`。iPhone が作る。
- iPhone: Keychain (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`)。PC: `data/native.json` の `known` (ファイルの権限は 0600。一時ファイルに書いて置き換える)。
- PC は自分の ID (`pcId`、UUID) を `data/native.json` に持つ。名前は Mac ならコンピュータ名、ほかは `os.hostname()`。60 文字まで。
- 鍵・数字・Noise の中身はログに出さない。ビューアーへの `server` メッセージにも鍵を入れない。
- iPhone の Keychain はアプリを消しても残るので、`installId` が無い初回起動では鍵を全部消してから始める。

#### 有線 (iPhone から見た接続元が 127.0.0.1 / ::1)
- 今の平文の WebSocket のまま (ケーブルの中なので暗号化しない。発熱も増やさない)。
- PC は `channel` (main) に `pc:{id,name}` と `pair` (持っている鍵の `pair`、無ければ `null`) を付ける。
- iPhone はその `pair` を知らなければ鍵を作り `{type:"pair-key", pair, key, iphone:{id,name}}` を返す。PC は保存して `{type:"pair-ok", pair}`。iPhone は `pair-ok` を受けて保存し、同じ `pcId` の古い鍵を消す。
- 古い版はどちらも知らない項目・メッセージを無視するので、今まで通り動く。

#### Wi-Fi (それ以外)
最初の 1 通は必ず `secure`。ほかのもの (古い PC の `channel` など) が来たら何も返さず閉じ、iPhone に「PCのMadoを更新してください」を出す。

通常の接続 (main・preview とも 1 本ずつ):
1. PC → `{type:"secure", v:1, mode:"session", pair, channel, m:<base64 Noise 1 通目>}`
2. iPhone → `{type:"secure", v:1, m:<base64 Noise 2 通目>}`。だめなら `{type:"secure", v:1, error}` を返して閉じる (`pair-required` 鍵が無い・合わない / `busy` ほかの PC が使用中 / `version`)。ペアリングを断るときも同じ形で、`busy`（接続待ちの画面でない・ほかの PC とペアリング中）か `wait`（下の 60 秒）。
3. 以後は全部バイナリフレーム。中身は `AES-GCM([1 バイト: 0=JSON, 1=今のバイナリ][本文])`。追加データは空、番号は Noise どおり向きごとに 0 から 1 ずつ。復号に失敗したら閉じる。平文に戻さない。
4. **iPhone は、暗号化された最初の `channel` を復号できてから** main / preview として扱う (1 通目の録画・再送だけで今の接続を追い出されないように)。

- prologue は UTF-8 で `mado/1|session|<pair>|<channel>`、ペアリングは `mado/1|pair`。Noise の payload は空。
- preview は、今の main と同じ `pair` のときだけ受ける。
- ハンドシェイクは 5 秒で打ち切る。途中の接続は同時に 4 本まで。

ペアリング (PC で「つなぐ」を押したときだけ。自動の再接続からは始めない):
1. `mode:"pair"` で NN のハンドシェイク。ここからの通信は暗号化されるが、相手はまだ確かめていない。
2. PC → `{type:"pair-start", pc:{id,name}}`。iPhone は接続待ちの画面のときだけ受け、6 桁 (`000000`〜`999999`、`SystemRandomNumberGenerator`) を表示して `{type:"pair-code-shown", iphone:{id,name}}`。
3. PC で 6 桁を入れたら、数字を送らずに両方が同じ数字を知っていることを確かめる (Bluetooth の Passkey Entry と同じやり方)。数字を 20 ビットの整数とし、上のビットから i = 0〜19 で:
   - `C = HMAC-SHA256(key = 使い捨ての乱数 32 バイト, "mado-pair-v1" ‖ 役 (PC=0x01, iPhone=0x02) ‖ i ‖ ビット (0/1) ‖ h)`。`h` は Noise の handshake hash。
   - PC → `pair-c {i,c}`、iPhone → `pair-c {i,c}`、PC → `pair-n {i,n}`、iPhone は確かめてから → `pair-n {i,n}`、PC が確かめる。
   - 1 つでも違えばその場で終わり。順番・i・役が違うもの、二度目のものも終わり。比較は一定時間の比較で。
4. 20 回そろったら `pair-key` → `pair-ok` (有線と同じ)。閉じて、通常の接続でつなぎ直す。
- **6 桁は 1 回きり**。間違い・切断・取り消し・2 分たったら捨て、次は新しい数字。5 回続けて違ったら 60 秒受け付けない。違ったとき、PC は続けて次のペアリングを始め、新しい数字を待つ。
- この形なら、間に入った相手が当てられるのは 1 回 100 万分の 1 で、通信を録っても数字も鍵も分からない。

#### 同時に来たとき
- 同じ PC の新しい接続は、今まで通り古い方を置き換える。
- **録画中・未送信ありで、今の PC がつながっているあいだは、ほかの PC を `busy` で断る** (有線も)。待機中は、有線だけ割り込める。有線を断るときも `{type:"secure", v:1, error:"busy"}` を返して閉じ、PC は 10 秒あけて試す。
- 今の PC と切れているときは、鍵のある PC と有線の PC がつなげる (残りの録画を受け取れるように)。

#### PC がつなぐ相手
- 自動でつなぐのは鍵のある iPhone だけ。鍵は mDNS の `id`、見つかっていなければ最後に使った IP（`lastIp`）で選ぶ。
- 使う人が「つなぐ」を押した・IP を入れた・共有の URL を開いたとき（`native-connect`）は、鍵があれば通常の接続、無ければペアリング。
- `pair-required` が返ったら、その iPhone には自動でつながず「つなぐ」を出す。前の版の iPhone（`secure` に平文の `hello` を返す）なら閉じて「iPhone の Mado を更新してください」を出し、自動では試し直さない。
- ビューアー → サーバー: `{type:"pair-code", code}`（6 桁）、`{type:"pair-cancel"}`、`{type:"native-forget", id}`（同じ PC からだけ。録画中は断る）。`server` メッセージの `native` に `pairing {stage:"connecting"|"code"|"checking", name, error?} | null`、`saved [{id, name, lastUsed, current}]`、`trying`（つなごうとしている接続先）。
- テスト: `npm run test:noise`（公開の試験データ）、`npm run test:pairing`（本物の `CameraServer.swift` を Mac で動かして確かめる）。

## 5. サーバー（server.js）

- Node.js。HTTP 8080（ビューアー・API・`/ws`）だけ。HTTPS・証明書は使わない（Web 版の廃止で不要になった。2 章）。
- **開ける相手**（`access.js` の `allow`。`server.js` の `allowRequest` が、すべての HTTP と `/ws` の入り口で最初に見る）: 既定では**この PC からだけ**開ける。待ち受けは `0.0.0.0` のまま。
  - 接続元: 接続元と接続先のアドレスが同じ（ループバック、またはこの PC の IP で開いた）なら可。ほかの PC は、設定「ほかの PC からも開く」（既定オフ。`data/app.json` の `lan`、環境変数 `MADO_LAN=1` なら常にオン）がオンのときだけ可。
  - Host: `localhost` / `127.0.0.1` / `[::1]` / この PC の LAN の IP。設定がオンのときは PC の名前（`os.hostname()` とその `.local`）も可。ほかは断る。
  - Origin があるときは、名前とポートが Host と同じでなければ断る（`null` も）。Mac のカメラ・PC アプリ・コマンドは Origin を送らないので可。
  - 断るときは 403。ページ（`Accept` に `text/html`）には短い案内「この PC からだけ開けます」、`/ws` は握手で 403。
  - 設定は `/ws` の `setLan {on}`（同じ PC からだけ）。オフにしたら、ほかの PC からの `/ws` をその場で閉じる。`server` メッセージの `lan`（今開けるか）と `lanEnv`（環境変数で固定）で画面に出す。
- `setGuide {guide}`（`off` / `center` / `thirds` / `golden`。ほかの値は無視）: メイン画面のガイド線（9 章）。`data/app.json` の `guide` に覚え、`server` メッセージの `guide` で開いている画面に知らせる。iPhone には送らない。
- `server` メッセージの `cameraConnected` は iPhone アプリがつながっているか（`native.connected` と同じ）。
- 「ネイティブカメラ」接続。経路は 3 通りを同時に待ち受ける:
  1. USB（下の「USB」。常に待ち受ける）
  2. 手動で指定した IP（環境変数 `NATIVE_CAMERA=192.168.x.x:8765`、またはビューアーの入力欄）
  3. mDNS（Bonjour、`_mado._tcp`）で見つけたもの（下の「Wi-Fi の iPhone を見つける」）
  - **先につながった経路を使い、両方つながったら USB を優先する**。切り替えのボタンは無い。iPhone は main を 1 本しか持たない（新しい接続が古い方を置き換える）ので、つながっていないあいだだけ両方に接続を試し、USB を試している最中に Wi-Fi が先に開いたら 0.4 秒待って USB を優先する。Wi-Fi で使っているときも 2 秒ごとに USB を試し、つながれば USB に切り替える。**録画中でも切り替える**（断片は順序番号付きで、iPhone は ack を受けるまで持っていて、新しい main（becomeMain）で送信状態を戻して ack の無い断片から送り直すので、欠けも重複もしない。サーバーは同じ seq を二重に書かない）。接続した直後は iPhone の状態（`status`）を受け取るまで待つ。ライブ映像の画質（`config.webcam`）は経路で変えない。Wi-Fi に切り替わって今の画質が使えなくなったら（Wi-Fi の 4K30、Wi-Fi で録画中の 1080p60）、iPhone が 1080p30 に下げて流し、有線に戻れば選んでいた画質に戻す（3.4）。サーバーは Wi-Fi のあいだ、4K30 と、録画中の 1080p60 への変更を断る。録画中に経路が変わったら、撮影の記録（.json）の events に `{type:"connection", state:"switched", by:"pc", transport}` を残す（切れて戻ったときは `state:"restored"`）。
  3. USB（usbmuxd 経由）
- 録画断片は `createRecording` / `finalizeRecording` で保存し、確定したら普通の mp4 に仕上げる（3.2「録画の仕上げ」。ffmpeg は使わない）。保存先は下の「保存先」。
- ビューアーの URL に `?iphone=<IP>` が付いていたら、その IP に接続する（iPhone の「共有」ボタンから開いたとき用。ビューアーが `native-connect` を送る）。
- 同じ PC から IP アドレスで開かれたら localhost へ移す: `/`・`/index.html`・`/viewer` へのリクエストで、接続元と接続先のアドレスが同じ（`::ffff:` は外して比べる）なのに Host が `localhost` / `127.0.0.1` / `::1` でなければ、`http://localhost:8080/viewer` に同じクエリで 302。http の IP アドレスのページは安全なコンテキストにならず、WebCodecs が使えないため（iPhone の「共有」の URL は PC の IP で届く）。ほかの PC からはそのまま。
- PC アプリから起動されたサーバー（`MADO_APP_TOKEN` がある）で、同じ PC から `/viewer?iphone=<IP>` が `&here=1` なしで開かれたら、その IP を Wi-Fi の接続先にし（`native-connect` と同じ）、`/api/app/status` の `focusSeq` を 1 増やす（アプリが Mado の画面を前に出す）。ブラウザーのタブには案内だけを返す: ロゴ、見出し「Mado で開きました」、本文「iPhone (<IP>) につなぎます。このタブは閉じてかまいません。」、リンク「このブラウザーで開く」（同じ URL に `&here=1`）。
- Wi-Fi で 10 秒つながらないあいだは、`server` メッセージの `native.error` に理由を入れる（「つながりません: 接続が拒否されました」「つながりません: 応答がありません」「つながりません: この PC から届きません (ローカルネットワークの許可を確認)」など）。ビューアーは IP 欄の下に危険色で出す。接続先を変えたとき・つながったときに消える。再試行は続ける。
- **Wi-Fi の iPhone を見つける**（`mdns.js`。Node 標準の `dgram` だけ。依存なし）:
  - iPhone は `NWListener.service` の TXT レコードに `id`（インストールごとの ID）と `name`（表示名。設定の「この iPhone の名前」、無ければ機種名）を載せる。
  - iOS シミュレーターの Mado クライアントは TXT に `sim=1` も載せる（`#if targetEnvironment(simulator)`）。サーバーは `sim=1` の端末を「見つかった iPhone」の一覧と自動接続から外す（開発中の Mac で「iPhone (シミュレーター)」が 169.254.x で出ないように）。`MADO_SHOW_SIMULATOR=1` のときだけ出す（開発・スクリーンショット用）。IP を手で入れればシミュレーターにもつなげる。`sim` の無い古い版のシミュレーターは区別できないので出る。
  - サーバーは 3 秒ごとに `224.0.0.251:5353` へ `PTR _mado._tcp.local`（と、知っているインスタンスの `SRV` / `TXT`、ホストの `A`）を問い合わせる。問い合わせは使い捨てのポートから送る（5353 以外からの問い合わせには相手がユニキャストで答える決まりなので、macOS の mDNSResponder と 5353 を取り合わない）。5353 にも共有で入り、告知・さよなら（TTL 0）も聞く。出口（IPv4 のインターフェース）ごとに送る。アドレスはリンクローカル（169.254）より普通のものを使う。
  - 約 10 秒応答が無ければ一覧から消す。`serverState().native.found` に `[{id, name, ip, port, target, known, current}]` を出す。
  - **保存した iPhone**（`data/native.json` の `known` に鍵がある。4.1）が見つかり、まだつながっていなければ、4 台になるまで自動でその IP を Wi-Fi の接続先にしてつなぐ（14.1）。USB 優先のルールはそのまま。
  - **自動でつなぐのは鍵を持っている iPhone だけ**。それ以外は、ビューアーの接続待ちの Wi-Fi の欄に名前と「つなぐ」を出す（IP は `title`）（`native-connect` を送る）。IP を手で入れる欄も残す。
  - `MDNS=0` で無効。テストでは `MDNS_ADDRESS=127.0.0.1:<port>` で問い合わせ先を偽の応答に向ける（`npm run test:mdns`）。
- **切断後の続き（サーバー再起動をまたぐ。2026-12-02）**: 録画中に Mado サーバーを終了して開き直しても、1 回の録画（同じ `recId`・`part`）は 1 本のファイルにする。
  - サーバーは終了時（と、切れたまま PC で止めたとき）に録画中のファイルを仕上げず fMP4（init + moof/mdat）のまま閉じる。iPhone は（再）接続で同じ init のバイト列と ack の無いセグメントを送り直し、セグメントの tfdt・mfhd の番号は前の続き。
  - `data/resume.json` に part ごとの `{file, initHash (init の SHA-256), nextSeq, size, tfdtBase (断片の tfdt から引いている秒数。3.2), at}` を覚える。`tfdtBase` の無い古い覚え書き（tfdt をそのまま書いていた版）でつなぐときは、前のファイルの最初の moof から基準を読み、前の分の tfdt もその場で 0 起点に直してから続きを足す。init・セグメントを書き終えたら **ack を返す前に** 更新する（ack した分は必ず覚えている）。7 日たった項目は読み込み時に捨てる。仕上げた項目は消す。録画が終わった（rec-end で確定）項目は `{ended:true, at}` だけにする（送り直しを重複として扱うため。4 章）。
  - 知らない part に init が来たとき、覚え書きがあり、init のハッシュが同じ・前のファイルが今の保存先にあって覚えた長さ以上・先頭が同じ init（= 仕上げていない fMP4）なら、前のファイルを覚えた長さに切り詰め（ack していない書きかけを捨てる。iPhone が送り直す）、その後ろに続きのセグメントを足す。seq は覚えた `nextSeq` から受け付け、それより前は重複として ack だけ返す。ファイル名・撮影の記録（`.json`。`resumed` に時刻、`events` に `{type:"connection", state:"resumed", by:"pc"}`）はそのまま使い、確定するときに全体を 1 回仕上げる。ビューアーの録画カードにはそのファイルが「いちばん新しいファイル」として出る（更新時刻が新しくなる）。
  - つながないとき（init が違う = 画質・向きなどが変わった、前のファイルが無い・短い・仕上げ済み、保存先を変えた、切り詰められない）は前のファイルに触らず、今まで通り `cont` の別ファイルにして、理由をログに出す。
  - 前のファイルを壊さないため: 足すのは覚えた長さの後ろだけで、それより前は書き換えない。足している途中で落ちても、次につなぐときに覚えた長さまで切り詰めるので、ack した分までの fMP4 として読める。
- **ファイル名（2026-12-03）**: `<時刻>_<幅>x<高さ>_<fps>fps.mp4`。同じ録画の 2 つめ以降の part は、時刻を 1 本目のファイルと同じにして末尾に `-2`, `-3` …（例 `20261203-075833_1920x1080_60fps-2.mp4`。解像度・fps はその part のもの）。1 本目が分からない（サーバーを再起動した）ときは `recId` の先頭の時刻（iPhone で撮り始めた時刻）。つなげない続きは `_cont`。以前は `_part2`。
- **撮れていない時間**: 2 つめ以降の part の撮影の記録（`.json`）に `previousFile`（同じ録画の前のファイル名）と `gapSeconds`（前の part の撮り終わりからこの part の撮り始めまでの秒数。0.1 秒単位、iPhone の時刻から。分からなければ `null`）を書く。映像に「再接続中」などの文字は焼き込まない（編集で困るため）。撮れていない時間がある別の part は 1 本につなげない（`gapSeconds` が 0 に近い part の区切り＝画質の変更も、init が違うのでつなげない）。`/api/recordings` は各ファイルの `previousFile`・`gapSeconds` も返す。
- **切れたまま止める（2026-12-03）**: 録画中に iPhone と切れた（アプリが閉じられた・Wi-Fi が切れた）ままでも、ビューアーの「録画を止める」で、PC に届いた分でファイルを閉じる。仕上げず fMP4 のまま閉じ、`resume.json` の覚え書きも残すので、あとから iPhone が残り（tmp に残った分・まだ撮っていた分）を送ってきたら「切断後の続き」と同じく前のファイルの後ろに足して 1 本にする（足せなければ `cont`）。撮影の記録に `{type:"stopped", by:"pc", connected:false}`。続きが来ないまま 10 分たったら普通の mp4 に仕上げる（`MADO_DEFERRED_REMUX_MS`。そのあとに続きが来たら `cont`）。サーバーを終了したときは仕上げないまま（次の起動で続きが来ればつなぐ）。iPhone がまだ同じ録画を続けていたら、つながり直したときに止める（4 章）。
- 録画ファイルと同じ名前の `.json`（撮影の記録、3.2）を保存する。`/api/recordings` は mp4 ごとに `json`（あれば）と `duration`（faststart 済みなら mvhd、無ければ json の値）を返し、json 単体は並べない。
- `POST /api/open-folder`: 保存先をファイルマネージャーで開く（この PC から開いたビューアーだけ）。
- `POST /api/reveal {name}`: その録画ファイルを選んだ状態でファイルマネージャーを開く（Mac は `open -R`、Windows は `explorer /select,`、Linux はフォルダを開く）。この PC から開いたビューアーだけ。保存先の外のファイルは開かない。
- `/settings`: 設定の画面（`public/settings.*`）。`/app/*` は Mado の画面の中のリンク用（アプリが横取りする。ブラウザーで開かれても 204 を返すだけ）。
- 保存先: `REC_DIR` が既定。PC アプリの設定から `POST /api/app/rec-dir {dir}`（合言葉つき）で変えると `data/app.json` に覚え、次の起動からも（`REC_DIR` より優先して）使う。録画中・書きかけのファイルがあるときは断る（409 と `{error}`）。変えたら `server` メッセージの `recDir` で画面に知らせる。`server` メッセージには `recording`（`/api/app/status` と同じ）も入る。
- iPhone がつながっていないときの画像（6.5）: `POST /api/standby-image`（本文は JPEG そのまま。同じ PC からだけ。JPEG でなければ 415、4MB を超えたら 413）、`GET /standby.jpg`。
- PC アプリ用（6 章）: `GET /api/app/status` → `{connected, device, transport, recording, startedAt, focusSeq, vcam: {active}}`（`vcam.active` = Mac のカメラにほかのアプリが映している = `role:'vcam'` の接続がある。`server` メッセージにも同じ `vcam`）（`recording` は iPhone で録画中か、書きかけの録画ファイルがあるか。iPhone と切れても、受信中のファイルが確定するまでは true）、`POST /api/app/shutdown`（録画中のファイルを確定して終了）。localhost からで、PC アプリが起動時に渡す合言葉（環境変数 `MADO_APP_TOKEN`）を `X-Mado-Token` ヘッダーで送ったときだけ使える（ブラウザーのページからは送れない）。
- 環境変数 `PUBLIC_DIR` でビューアーのファイルの場所を変えられる（PC アプリは同梱した `public/` を指す）。`MADO_EXIT_ON_STDIN_END=1` なら stdin が閉じたら終了する（PC アプリが落ちたときに 8080 を握ったまま残らないように）。
- 旧トップと旧ビューアー（`/viewer-web`）、Web 版（`/camera`）は廃止。`/` は端末によらず常に `/viewer` へ 302（クエリはそのまま）。`/viewer-web` と `/camera` も `/viewer` へ（古いブックマーク用）。
- USB:
  - フェーズ 3a では libimobiledevice の `iproxy` を子プロセスで使っていたが、フェーズ 3b で **usbmuxd に直接つなぐ**形に置き換えた（`usbmux.js`。外部パッケージなし。iproxy は不要）。
  - usbmuxd の場所: macOS / Linux は `/var/run/usbmuxd`（UNIX ソケット）、Windows は `127.0.0.1:27015`（Apple Devices アプリ / iTunes の Apple Mobile Device Service）。環境変数 `USBMUXD_SOCKET_ADDRESS`（`UNIX:/path` か `host:port`）で変えられる。テストや USB を使わない環境だけ `NATIVE_USB=0` で無効にできる。
  - プロトコル（XML plist）: パケットは `[16 byte ヘッダー (LE): 全体の長さ, version=1, message=8, tag][plist]`。
    - サーバー起動時から `Listen` を常に張り、`Attached` / `Detached` で抜き差しを知る。`ConnectionType` が `USB` の端末だけ使う（`Network` = Wi-Fi 同期は使わない）。複数台つながっていたら、それぞれにつなぐ (4 台まで。14.1)。
    - iPhone の 8765 へは `Connect {DeviceID, PortNumber}`（`PortNumber` はネットワークバイトオーダー）。`Result` の `Number` が 0 なら、その接続がそのまま iPhone の TCP になり、その上で WebSocket を張る（main・preview の 2 本とも）。
    - `Attached` のたびに lockdown（iPhone の 62078 番。`[4 byte 長さ (BE)][plist]`）へ `GetValue {Key:"DeviceName"}` を送り、端末名を読む（挿した直後は 1 秒おきに 4 回まで試す）。
    - usbmuxd との接続が切れたら 3 秒ごとにつなぎ直す。iPhone の抜き差しは `Detached` と WebSocket の切断・2 秒ごとの再接続で自動的に追従する。USB の iPhone がつながっていないあいだは USB への接続を試さない。
  - `server` メッセージの `native.transport` は今使っている経路 `'usb'` / `'wifi'`、`native.usb` は `{ready, missing, disabled?, help?, error?, device?}`（`ready` = usbmuxd につながっている、`device` = USB でつながっている iPhone の端末名）。`native.device` は 3.5 の順（アプリの名前 > USB なら lockdown の端末名 > 「iPhone」）。接続バッジは「<名前> · USB」。
  - ビューアーの USB の欄は**状態だけ**でボタンは無い: 待機中は通常の濃さで「ケーブルを挿すと始まります」、USB でつながったら緑の印と「USB でつながっています」を出し、Wi-Fi の欄は控えめ（枠だけ・入力欄を隠す）にする。Wi-Fi でつながったときは逆。usbmuxd につながらないときは OS ごとの案内。グレーアウトは本当に使えないとき（`NATIVE_USB=0` で `usb.disabled`）だけ。
  - つながってから最初の映像が届くまでも、このカードを「映像を待っています」として出す（つながった経路が見えるように）。
  - usbmuxd につながらないとき（`ENOENT` / `ECONNREFUSED`）は `usb.missing` を立て、OS ごとの案内（`usb.help`。Windows は Apple Devices アプリ、Linux は usbmuxd のパッケージ）をビューアーとサーバーのログ（1 回だけ）に出す。Wi-Fi は使える。3 秒ごとに再試行するので、入れたあとは再起動不要。
  - iPhone が「このコンピュータを信頼」していないと usbmuxd が接続を断ることがある（信頼すれば次の再試行でつながる）。

## 6. PC アプリ = Mado サーバー（Tauri）

- **Tauri** のアプリに Node サーバーを同梱する（Node は単体実行ファイルにして Tauri の sidecar として起動）。Electron は重いので使わない。
- Mado の画面に、ビューアー（`http://localhost:8080/`）をそのまま表示する。プレビュー・録画操作・設定・ファイル一覧はこの画面で完結する。
- 同じ画面は、この PC のブラウザーでも開ける。設定「ほかの PC からも開く」をオンにすると、同じ LAN のほかの PC からも `http://<このPCのアドレス>:8080/` で開ける（5 章「開ける相手」）。OBS 用の画面も URL で OBS に読み込む。
- Mado の画面を閉じてもサーバーは止めない。Mac はメニューバー、Windows・Linux は通知領域（トレイ）にアイコンを残す。メニューの並びは「状態 / 端末名、Mado を開く、設定…、ブラウザーで開く、ログイン時に起動、終了」。録画中に「終了」を選んだら確認を出す。
- **設定ウィンドウ**: ビューアーの「設定」ボタン、⌘,、アプリのメニュー「Mado」の「Mado について」の下の「設定…」、メニューバーのメニューの「設定…」のどれからでも、別の小さなウィンドウ（幅 500・高さ 820、大きさ固定）で `http://localhost:8080/settings?app=1&login=0|1` を開く。開いていれば新しく開かずに前に出す。閉じたとき、メイン画面も隠れていれば Dock から消す。
  - アプリかどうかは URL の印（メイン画面は `/?app=1`、設定は `?app=1`）で見分ける。ページから Tauri の機能は呼ばない。ページの中のリンク `/app/open-settings`・`/app/pick-rec-dir`・`/app/login?on=0|1` をウィンドウの `on_navigation` で横取りする。
  - 「この PC」タブ（アプリのときだけ）: 「保存した iPhone」（名前、「接続中 · USB」か最後の日、「削除」。確認を 1 回。録画中は押せない。4.1）、「ほかの PC からも開く」（既定オフ。説明「オンにすると、同じ Wi-Fi の人が操作でき、録画も見られます。」。5 章）、保存先と「変更」（`tauri-plugin-dialog` のフォルダを選ぶダイアログ → 合言葉つきの `/api/app/rec-dir`。断られたら理由をダイアログで出す。録画中は「変更」を押せない）、ログイン時に起動（メニューバーの項目と同じ設定。どちらで変えても両方を合わせる。設定ウィンドウへは `window.MadoApp.set({login})` を eval で伝える）、線を引いて「Mac のカメラ」（Mac のアプリで拡張が入っているビルドだけ。6.3）。ブラウザーで `?app=1` を付けても、保存先は合言葉が無いので変えられない。
- ログイン時に自動で起動するか選べる（既定はオフ）。
- タイトルバーは OS 標準のものを使う（自前で描かない）。
- コードは 3 OS 共通。OS ごとに違うのはパッケージする工程だけ。
- 実装（`desktop/`）:
  - サーバーの単体実行化: esbuild で server.js・usbmux.js・ws を 1 つの CommonJS にまとめ、nodejs.org 公式の Node（LTS）に `node --build-sea` で埋め込む（`scripts/build-server.mjs`）。Homebrew の node は Homebrew のライブラリに動的リンクしていてほかの PC で動かないので使わない。sidecar は `src-tauri/binaries/mado-server-<target triple>`。`public/` は単体実行ファイルに入れず、アプリのリソースとして同梱する。
  - sidecar に渡すもの: `PUBLIC_DIR`、`REC_DIR`（既定は Mac なら `~/Movies/Mado`。設定ウィンドウで変えたらサーバーの `data/app.json` が優先）、`DATA_DIR`（OS のアプリデータの場所の `Mado`）、`MADO_APP_TOKEN`、`MADO_EXIT_ON_STDIN_END=1`。ffmpeg は使わない（録画の仕上げはサーバー自身が行う。3.2。以前は Homebrew の ffmpeg を探して `FFMPEG_PATH` で渡していた）。サーバーのログはアプリのログフォルダの `server.log`。
  - Mado の画面は最初に同梱の「起動しています」画面を出し、8080 が応答したらビューアーへ移る。新しいウィンドウで開くリンク（再生・OBS 用の画面）はいつものブラウザーで開き、「保存」はダウンロードフォルダへ。
  - Mado の画面を閉じたら隠して Dock からも消す（Mac）。メニューの一番上に状態（「録画中 00:12:34」/「待機中」/「接続待ち」）と、つながっていれば「<名前> · USB」を 1 秒ごとに出す（`/api/app/status`）。
  - メニューバーのアイコンと横の文字（`MadoRecIndicator.png` の上段。1 秒ごと）:

    | 状態 | アイコン | 横の文字 |
    | --- | --- | --- |
    | 未接続 | いつものマーク（テンプレート画像）を不透明度 45% で | なし |
    | 接続中 | いつものマーク（テンプレート画像） | なし |
    | 録画中 | マーク全体を赤 `#E5484D` で（テンプレートにしない） | 経過時間 `12:34`。1 時間を超えたら `1:02:03` |
    | 録画中で iPhone と切断 | 赤いマーク | `切断中` |

    - 赤はメニューバーが明るくても暗くても見えるように、マークの一部ではなく全体を塗る。画像は `desktop/scripts/make-icons.swift` で作る（18pt の @1x / @2x。メニューバーには @2x を使う）。
    - 経過時間は等幅の数字（Mac は `NSStatusItem` のボタンに `monospacedDigitSystemFont` を付ける）にして、毎秒の更新で幅が揺れないようにする。
  - `focusSeq` が増えたら Mado の画面を前に出す（iPhone の「共有」の URL をこの PC のブラウザーで開いたとき。5 章）。
  - 二重起動はしない（`tauri-plugin-single-instance`）。2 つ目を開いたら 1 つ目の Mado の画面を前に出して、2 つ目は終わる。
  - アプリの識別子は `im.yam.mado.desktop`（iPhone アプリは `im.yam.mado`）。サーバーのログは `~/Library/Logs/im.yam.mado.desktop/server.log`。
  - 終了（メニューバー・⌘Q）は `/api/app/status` が録画中なら確認（「終了」/「続ける」）を出し、`/api/app/shutdown` でサーバーを止めてから終わる。ログアウトなど確認を出せない終わり方でも、サーバーに終了を頼んで録画を確定させる。
  - ログイン時に起動は LaunchAgent（`tauri-plugin-autostart`）。ログイン時の起動では画面を出さずメニューバーにだけ置く。Windows のストア版（MSIX）は StartupTask（`MadoStartup`）を使う。Run キーは MSIX の中では効かないため（`main.rs` の `login_item`）。

### 6.1 配布物

| OS | 形式 | USB 直結に要るもの |
| --- | --- | --- |
| Mac（Apple シリコン。Intel の Mac 向けは今は作らない） | `.dmg`（Developer ID で署名・公証済み。6.2） | なし（usbmuxd は OS に入っている） |
| Windows | MSIX（Microsoft Store が署名。名前は `Mado - Recorder & Webcam`、Store ID `9NVX9RV28CTG`） | **Apple Devices アプリ**（Microsoft Store、無料）。無ければアプリ内で案内（下） |
| Windows（ストアを使えないとき） | 署名なしの `.exe` インストーラー（NSIS。ユーザーごとに入れる。日本語・英語）。Releases にだけ置く。ストア版と同時に入れない | 上と同じ |
| Linux（**ベータ**） | `.AppImage` と `.deb` | `usbmuxd` パッケージ（無ければ案内） |

- **Mac と Windows（ストア版）が正式、Linux はベータ**（実機の Linux では動かしていない）。Mac のカメラ（6.3）は Mac だけ。
- Wi-Fi・有線 LAN だけで使うなら、どの OS でも追加のソフトは要らない。
- ビルド: `desktop/` の `npm run build`（`scripts/build-app.mjs`）が OS を見て作り分ける。Mac は `.app`・`.dmg`、Windows は `--bundles nsis`、Linux は `--bundles appimage,deb`。サーバーの単体実行化（`scripts/build-server.mjs`）は Windows では公式の Node の `.zip` を取ってきて（Windows 標準の `System32\tar.exe` で開く）`mado-server-x86_64-pc-windows-msvc.exe` を作る。Mac のカメラ（`scripts/build-camera.mjs`）は Mac 以外では何もしない。`build.rs` の Mac のカメラの部分は、作る先の OS（`CARGO_CFG_TARGET_OS`）が Mac のときだけ。
- GitHub Actions（`.github/workflows/desktop.yml`）: `ci/**`・`release/**` への push と手動（workflow_dispatch）で、`windows-latest` と `ubuntu-22.04` でビルドし、配布物を artifact（`mado-windows` / `mado-linux`）に上げる。`v*` のタグのときは、下書き（prerelease）のリリースに置く（公開は手で）。Mac は署名と Mac のカメラが要るので、手元の Mac で作る。
- **MSIX**（Windows のジョブで `.exe` のあとに作る）: `desktop/scripts/pack-msix.ps1` が、本体・サーバー・`public/`・`desktop/msix/`（マニフェストのひな形とアイコン。アイコンは `make-msix-assets.sh` で作り直す）を集め、Windows SDK の MakePri・MakeAppx で包む。版は `tauri.conf.json` の版 + `.0`。
  - 名前・発行元は Partner Center で予約した値が既定。GitHub の Variables（`MSIX_IDENTITY_NAME`・`MSIX_PUBLISHER`・`MSIX_PUBLISHER_DISPLAY_NAME`）があればそちら。
  - 署名はストアがするので、出すのは未署名のもの（artifact `mado-windows-msix`）。GitHub の Releases には入れない。
  - 同じジョブで、使い捨ての証明書で署名した写しをランナーに入れて起動し、8080 が応答するかを見る（`test-msix.ps1`）。
  - 設定とログはパッケージ専用の場所に置かれ、アンインストールで消える。録画（`ビデオ\Mado`）は残る。
  - ファイアウォールの許可（`mado-server.exe` の TCP 8080 と UDP。プライベートとドメインだけ）はマニフェストに書く。
- **Apple Devices が無いとき**（Windows だけ。`MadoUsbDriverNotice`）: usbmuxd の 27015 につながらなければ（`usb.helpKey` = `usb.noAppleDevices`）、接続待ちの USB の行と、設定 →「この PC」の「USB で使う」に「Apple Devices が入っていません」と「Microsoft Store で開く」を出す。トレイの状態の行とツールチップにも出す。3 秒ごとに試し直すので、入れたあとの再起動は要らない。値は `links.js` と `main.rs` の `mod links`。
- OS ごとの違い（コードは共通。`#[cfg(target_os = "macos")]` で分ける）:
  - アプリのメニュー（Mado・編集・ウインドウ）は Mac だけ。Windows・Linux は窓にメニューの帯を付けず、操作はトレイのメニューから。
  - メニューバーの経過時間の等幅数字（`NSStatusItem`）と Mac のカメラは Mac だけ。Windows・Linux のトレイの横の文字は `set_title`（出ない環境もある）。
  - 録画ファイルの「表示」: Mac は `open -R`（「Finder で表示」）、Windows は `explorer /select,`（"Show in Explorer"）、Linux はフォルダーを `xdg-open` で開く（"Show"）。サーバーの `/api/reveal`（5 章）。
  - ログイン時に起動: Mac は LaunchAgent、Windows は `.exe` ならレジストリの Run・ストア版なら StartupTask、Linux は `~/.config/autostart/` の `.desktop`（`tauri-plugin-autostart`。AppImage から動いているときは `APPIMAGE` の場所を登録する。プラグインがそうする）。
- 開くときの警告（署名していないため）: Windows の `.exe` は SmartScreen の「Windows によって PC が保護されました」→「詳細情報」→「実行」。Linux の AppImage は実行権限を付ける（`chmod +x Mado_*.AppImage`）。`.deb` は `sudo apt install ./Mado_*.deb`。
- 未確認（実機が無い）: Windows・Linux での起動・トレイ・Wi-Fi の自動検出（Windows はファイアウォールの許可のダイアログ）・USB（Apple Devices / usbmuxd）・映像の表示・ログイン時に起動・アンインストール。ストア版の StartupTask・ファイアウォールの規則・設定の置き場所・Apple Devices の検出。

### 6.2 署名と公証
- Mac アプリの作り方は 2 つ（`desktop/scripts/build-app.mjs`。2026-12-03 から）:

  | | 開発用 `npm run build` | 配る版 `npm run release` |
  | --- | --- | --- |
  | 使いみち | 開発者の Mac で試す | ほかの Mac に配る（`.dmg`） |
  | 証明書 | Apple Development（`APPLE_SIGNING_IDENTITY`。無ければ ad-hoc） | Developer ID Application（`APPLE_RELEASE_IDENTITY`） |
  | Mac のカメラのプロファイル | この Mac を登録した開発プロファイル（`xcodebuild build`） | Developer ID のプロファイル（端末の登録なし。`xcodebuild archive` → `-exportArchive`） |
  | タイムスタンプ | なし（`--timestamp=none`） | 安全なタイムスタンプ（`--timestamp`） |
  | 公証 | しない | アプリと `.dmg` をそれぞれ公証して staple |
  | 対象 | この Mac | Apple シリコン（aarch64）だけ |

- ID などは環境変数か `desktop/Local.env`（Git 管理しない。例と説明は `desktop/Local.env.example`）から渡し、`tauri.conf.json` やコミットするファイルには書かない（`desktop/scripts/signing.mjs`）。ログには種類だけ出す（`identityLabel`）。
  - `APPLE_SIGNING_IDENTITY`: 開発用の証明書。証明書が無い環境（ほかの人・CI）では ad-hoc 署名（`-`）でビルドする。
  - `APPLE_RELEASE_IDENTITY`: 配る版の Developer ID Application 証明書（名前か SHA-1）。
  - `APPLE_NOTARY_PROFILE`: 公証の資格情報の notarytool のキーチェーンプロファイルの名前（`mado-notary`。`xcrun notarytool store-credentials` で作る。Apple ID とアプリ用パスワードはキーチェーンにだけ入れ、ファイルに書かない）。
  - 配る版は、この 2 つ・キーチェーンの証明書・資格情報が使えること（`notarytool history`）・Apple シリコンであることを最初に確かめ、無ければビルドの前に止める。
- どちらでも bundle 全体を署名する（識別子 = Bundle ID、Info.plist も署名に結び付く）。リンカーが付ける署名だけだと、macOS のローカルネットワークの許可が効かず、Wi-Fi で iPhone につながらない（`EHOSTUNREACH`）。
  - sidecar（`mado-server`）も同じ ID で署名し、Hardened Runtime を有効にする（`--options runtime`）。V8 の JIT のため `com.apple.security.cs.allow-jit` と `allow-unsigned-executable-memory` を付ける（`src-tauri/entitlements.plist`）。配る版は `build-server.mjs` の署名も `--timestamp`（`MADO_RELEASE=1`）。
  - Info.plist に `NSLocalNetworkUsageDescription`「同じネットワークの iPhone の Mado クライアントにつなぐために使います。」（`src-tauri/Info.plist`。英語は `src-tauri/locales/en.lproj/InfoPlist.strings`）。
  - ad-hoc 署名はビルドのたびに身元が変わるので、ローカルネットワークの許可が出直すことがある。証明書で署名すれば続く。
- **配る版の流れ**（`npm run release`）:
  1. サーバーの単体実行化（Developer ID・`--timestamp`）→ Mac のカメラ（`build-camera.mjs` の配る版。下）→ `tauri build --bundles app`。
  2. 署名は内側から: 拡張（Xcode の書き出しのまま）→ sidecar → アプリ。どれにも `com.apple.security.get-task-allow` が無いことを確かめる（あれば止める）。
  3. 公証 ①: アプリを `ditto -c -k --keepParent` で zip にし、`xcrun notarytool submit --keychain-profile <APPLE_NOTARY_PROFILE> --wait` → `xcrun stapler staple Mado.app`。
  4. 公証 ②: staple したアプリから `hdiutil` で `.dmg` を作り（背景と並びを付ける。下の「`.dmg` の見た目」）、`codesign --timestamp` で `.dmg` も署名 → `notarytool submit --wait` → `stapler staple` で `.dmg` に。
     公証が `Accepted` でなければ `notarytool log <id>` の `issues` を出して止める。
  5. 出すもの（`desktop/src-tauri/target/release/bundle/dmg/`）: `Mado_<version>_aarch64.dmg`、名前を固定したコピー `Mado-mac.dmg`、その SHA-256 `Mado-mac.dmg.sha256`（`<hash>  Mado-mac.dmg`）。
  6. 最後に確かめる（どれか違えば止める）: `spctl -a -vvv -t exec Mado.app` が `source=Notarized Developer ID`、`spctl -a -vvv -t open --context context:primary-signature` で `.dmg` も同じ、`xcrun stapler validate` を両方、`codesign --verify --deep --strict`、`codesign -dv` でアプリ・sidecar・拡張・`.dmg` に Developer ID と `Timestamp`。
- **`.dmg` の見た目**: 開くと Mado.app が左、「アプリケーション」が右に並び、間に矢印の背景（`desktop/dmg/background.png` と `@2x`、Kasane すみのライト `#eeecea`、アイコンの下に淡いタイル、下に「Mado を Applications へドラッグ / Drag Mado to Applications」）。ウィンドウの中身は 640×400 ポイント、アイコン 128、文字 13、アイコンの中心は Mado.app (180, 170)・Applications (460, 170)。ツールバー・サイドバー・ステータスバー・パスバーは出さない。
  - **背景はライトだけ**: Finder は背景画像があるとダークモードでもラベルを黒で描くので、明るい地にしている（ダーク用は作らない）。
  - 作り方（`build-app.mjs`）: stage に `.background/background.tiff`（`tiffutil -cathidpicheck` で 1x と 2x を 1 つに）を置き、書き込める UDRW の `.dmg` を `hdiutil attach` して、`osascript` で Finder に並びと背景を書かせる（`.DS_Store`）→ `hdiutil detach` → UDZO に変換。Finder の操作は初回に macOS の許可（オートメーション）が要る。失敗したとき、配る版は止め、開発用は警告して無地の `.dmg` で続ける。Mac のカメラを入れないビルド（tauri が `.dmg` を作る）は `tauri.conf.json` の `bundle.macOS.dmg` に同じ並び（`windowSize` はタイトルバー込みなので高さ 432。背景は 1x の png だけで、文字の大きさは指定できない）。背景を作り直すときの元は `desktop/dmg/background-source.html`（Zen Maru Gothic。フォントはリポジトリに入れない）。
- 公証した Mac 版は、ダウンロードして開いても「開発元を確認できません」が出ない（ダブルクリックで開ける。Mac のカメラも入れられる）。
- **ダウンロードの経路**: アプリ・サイトのリンクは `https://mado.yam.im/download/`（`site/mado/download/index.html`）に向け、そこは OS ごとのカードを出すふつうのページ（日英）で、Mac のボタンが `https://github.com/yamamotoxqx/mado/releases/latest/download/Mado-mac.dmg`（このリポジトリの Releases の最新）を指す。ボタンを出すかどうかはページの頭の `READY`（`site/README.md`）。置き場所を変えるときはこのページだけ直す。Release の作り方は `docs/RELEASING.md`。
- Windows・Linux は署名していないので、初めて開くときに OS の警告が出る:
  - Windows の `.exe`: SmartScreen「PC が保護されました」→「詳細情報」→「実行」。ストア版は Microsoft Store が署名するので出ない。
  - Linux: 警告なし（AppImage は実行権限を付ける）。
- **Mac のカメラ（6.3）のプロファイルとエンタイトルメント**:
  - アプリ（`im.yam.mado.desktop`）: `com.apple.developer.system-extension.install`、App Group `<Team ID>.im.yam.mado.desktop`、`com.apple.application-identifier` / `com.apple.developer.team-identifier`（いつもの JIT の 2 つに足す。チーム ID は Git に入れないので `build-app.mjs` が `desktop/build/entitlements.app.plist` を作る）。System Extension のエンタイトルメントにはプロビジョニングプロファイル（`Contents/embedded.provisionprofile`）が要る。
  - 拡張（`im.yam.mado.desktop.camera`）: App Sandbox、同じ App Group、`com.apple.security.network.client`。`CMIOExtensionMachServiceName` は App Group を頭に付けた `<Team ID>.im.yam.mado.desktop.camera`。
  - プロファイルは Xcode の自動署名に作らせる: `desktop/camera-extension/` の入れ物のアプリ `MadoCameraHost`（Bundle ID は PC アプリと同じ `im.yam.mado.desktop`、同じエンタイトルメント。配らない）をいっしょにビルドすると、App ID の System Extension・App Groups と、プロファイルができる。それを Tauri のアプリに入れる。
    - 開発用（`npm run build`）: `xcodebuild build -allowProvisioningUpdates -allowProvisioningDeviceRegistration` で、この Mac を登録した開発プロファイル（約 1 年有効）。
    - 配る版（`npm run release`）: `xcodebuild archive`（scheme `MadoCameraHost`、Release）→ `xcodebuild -exportArchive`（`method` developer-id、`signingStyle` automatic、`teamID`）を `-allowProvisioningUpdates` で。Xcode が `im.yam.mado.desktop` の **Developer ID のプロファイル**（「Mac Team Direct Provisioning Profile」。System Extension・App Groups 入り、端末の登録なし）を作り、拡張を Developer ID で署名する。拡張（Sandbox・チーム ID を頭に付けた App Group・network.client）はプロファイルの要るエンタイトルメントを持たないので、拡張のプロファイルはふつう作られない（あれば同じように確かめる）。書き出した `MadoCameraHost.app` の中の拡張と `Contents/embedded.provisionprofile` を使う。プロファイルが Developer ID 用（`ProvisionedDevices` が無く `ProvisionsAllDevices` が true）で `APPLE_RELEASE_IDENTITY` の証明書が入っていること、拡張が Developer ID で署名され `get-task-allow` が無いことを確かめ、違えば止める。Apple Developer のサイトで手で作ったものを使うときは `desktop/Local.env` の `MAC_PROVISION_PROFILE` に場所を書く（Git に入れない）。チーム ID は `APPLE_TEAM_ID`（無ければ `ios/Local.xcconfig` の `DEVELOPMENT_TEAM`）。プロファイルにアプリを署名する証明書が入っていなければ、ビルドを止める。
  - 開発用は Apple Development 証明書と開発プロファイル（登録した Mac でだけ動く）。ほかの Mac に配るのは配る版（Developer ID + 公証）。
  - System Extension は、アプリが `/Applications` にあるときだけ入れられる（macOS の決まり）。

### 6.3 Mac のカメラ「Mado」（Camera Extension。フェーズ 4b）
- 画像: `MadoMacCamera.png`（設定ウィンドウ「この PC」の行と状態、ほかのアプリに映るもの、カメラの一覧）。
- **ゴール**: OBS なしで、Zoom・Google Meet（Chrome / Safari）・FaceTime・Photo Booth・QuickTime のカメラの一覧に「Mado」が出て、選ぶとライブ映像が映る。Windows・Linux は今まで通り OBS（4a）。
- 中身: `desktop/camera-extension/`（Swift、XcodeGen の `project.yml`）。CoreMediaIO Camera Extension（System Extension）。識別子 `im.yam.mado.desktop.camera`、カメラの名前「Mado」（デバイス・ストリームの ID は固定の UUID。アプリが選んだカメラを覚えられるように）。使うのは Apple 標準だけ（CoreMediaIO / VideoToolbox / CoreImage / Network、マークを描く CoreGraphics）。対象は macOS 12.3 以上。
  - ほかのアプリがカメラを使い始めたとき（`startStream`）だけ `ws://127.0.0.1:8080/ws` に `hello {role:'vcam'}` でつなぎ、ビューアーと同じライブ映像（0x03、H.264）と `server` メッセージを受け取る。`stopStream` で切る。つながらなければ 1 秒ごとにつなぎ直す。つながっているあいだは 2 秒ごとに `ping` を送り（サーバーは `pong`。古い版のサーバーにもある）、6 秒なにも届かない・相手が TCP を閉じた（close が来ない）ときも切れたとみなしてつなぎ直す（サーバーが落ちた・入れ替わったのにマークのまま止まらないように）。キーフレームを待っているあいだは 1 秒ごとに `keyframe` を送り、iPhone がつながり直した（`cameraConnected` が true になった）ときもすぐ送る。サーバーは iPhone が切れたらビューアー・Mac のカメラの全部をキーフレーム待ちに戻し、preview の接続を張り直したら（映像を受け取る相手がいれば）キーフレームを頼む。拡張とサーバーの版がずれても使うのは `hello`・`server.cameraConnected`・0x03・`keyframe`・`ping` だけ（前からあるもの）なので映る（6.5 の `standby` と 0x05 は、知らない版の拡張は捨てる）。Mado の画面の中でデコードした映像を渡す作りにはしない（Mado の画面を閉じていても使えるように）。
  - `VTDecompressionSession`（同期・RealTime）でデコードし、`VTPixelTransferSession`（Letterbox）で出力の大きさの BGRA にする。デコードに失敗したら `keyframe` を送り、次のキーフレームまで捨てる。
  - 出力の形式: 16:9 の **1920×1080（既定）** と 1280×720 の 2 つ。どちらも 1 つの形式で **30fps と 60fps** を選べる（`minFrameDuration` = 1/60、`maxFrameDuration` = 1/30、`validFrameDurations` = [1/60, 1/30]）。既定は 1080p・30fps（ビデオ通話のアプリは 30 で受けるため）。アプリが `activeFormatIndex`（大きさ）や `frameDuration`（fps。45fps より速ければ 60、それ以外は 30）を変えてきたら、出す大きさと間隔を切り替える。ライブ映像が 30fps のときに 60 を選ばれたら、同じフレームを 2 回ずつ出す。
    - 以前（2026-12-01 まで）は大きさと fps の組み合わせごとに形式を 3 つ並べていたが、同じ大きさで fps だけ違う形式は AVFoundation から両方 30fps に見え（`videoSupportedFrameRateRanges` が 30〜30）、OBS で 60 を選べなかった。
  - 出す枠（送るたびに 1 フレーム先へ進む。枠の 1/3 フレーム前から送ってよい。遅れは 1/3 フレームまでしか取り戻さない）が空いていれば新しいフレームをすぐ送り、来なくても半フレームごとに見て fps の間隔で最後の画像を出し続ける（ライブ映像 60fps・出力 30fps でも 30 枚に収まる。以前の「前に送ってから半フレーム以上」では 40fps 前後出ていた。止まると映らなくなるアプリがあるため出し続ける）。左右反転はしない（反転はアプリ側）。
  - 映すもの（**文字は出さない**。会議の相手にも見えるため）:

    | 状態 | 映すもの |
    | --- | --- |
    | つながっている | ライブ映像をそのまま。縦向きのときは左右を黒で埋める |
    | 切断中（この開始のあとに一度でも映像が出て、`cameraConnected` が false になった） | 最後のフレームをぼかして（1080p で 18px。CIGaussianBlur）暗く（×0.78）。ビューアーの `?clean=1` と同じ。つながり直しても最初の映像が届くまではこのまま。5 秒たったら、選んだ画面（マーク・画像・グリーンバック）に変わる（6.5） |
    | iPhone を待っている / サーバーにつながらない | 選んだ画面（6.5）。はじめの設定はマーク: すみ色 `#171717` の真ん中に Mado のマーク（7.3 の形、`#5c5b59`、高さの 15%） |

  - 画質はライブ映像の設定（`config.webcam`）のまま。拡張から画質は変えない。音声（Mac のマイクとして使う）は今はやらない。
  - 遅れの目安: 5 秒ごとに `lat + net + (送った時刻 − st)` と内訳（サーバー→拡張・デコード・送るまで）を、拡張のログ（`log stream --predicate 'subsystem == "im.yam.mado.desktop.camera"'`）と、サーバーへの `stats`（`where:"vcam"`。`MADO_LOG_LATENCY=1` のときサーバーのログに `[遅れ Mac のカメラ]`）に出す。
- 同梱: `npm run build` / `npm run release`（`desktop/scripts/build-app.mjs`）が `scripts/build-camera.mjs` で拡張をビルドし（開発用は `xcodebuild -allowProvisioningUpdates -allowProvisioningDeviceRegistration`、配る版は archive → Developer ID の書き出し。6.2）、`tauri build --bundles app` のあと `Mado.app/Contents/Library/SystemExtensions/im.yam.mado.desktop.camera.systemextension` に入れる。拡張の `CFBundleVersion` はビルドごとに増やす（2026-01-01 からの分。増えないと入れ直しても置き換わらない）。PC アプリは起動時（状態の確認のとき）に、入っている拡張の版がアプリの中のものと違えば、自動で activation を出して置き換える（1 回の起動につき 1 回。同じチームの置き換えは macOS の許可が要らない）。署名は内側から: 拡張（Xcode が署名）→ sidecar（JIT のエンタイトルメントだけ。Tauri はアプリと同じものを付けるので署名し直す）→ アプリ。`.dmg` は署名し直したアプリから `hdiutil` で作る。チーム ID と証明書が無いビルド（ad-hoc・CI）には入れない（設定にも行を出さない）。
- 入れる・外す（PC アプリ。`desktop/src-tauri/sysext/SystemExtension.swift` を build.rs が静的ライブラリにしてリンク）: `OSSystemExtensionRequest` の activation / deactivation。置き換えの確認（`actionForReplacingExtension`）は常に置き換える。状態は `propertiesRequest` で起動時・設定ウィンドウを開いたとき・許可待ちのあいだ（設定ウィンドウに戻ったときと 3 秒ごと）に確かめる。
- 設定ウィンドウ「この PC」の「Mac のカメラ」（ログイン時に起動の下に線を引く。Mac のアプリで拡張が入っているときだけ `&mac=1&vcam=<状態>` で出す。ブラウザー・Windows・Linux では出さない）:

  | 状態 | 表示 | ボタン |
  | --- | --- | --- |
  | 入っていない（`none`） | ● 入っていません / Zoom や FaceTime で使えるカメラ | 入れる（`/app/vcam-install`） |
  | macOS の許可待ち（`waiting`） | ● 許可を待っています / システム設定で「許可」を押してください | システム設定を開く（`/app/vcam-settings`。macOS 15 以降は「一般 → ログイン項目と機能拡張」、14 は「プライバシーとセキュリティ」） |
  | 使える（`enabled`） | ● 使えます / Zoom や FaceTime のカメラで「Mado」を選ぶ | 外す（`/app/vcam-uninstall`） |
  | ほかのアプリが映している（`enabled` かつサーバーの `vcam.active`） | ● 使用中 / Zoom や FaceTime のカメラで「Mado」を選ぶ | 外す（押せない） |
  | アプリケーションフォルダの外から開いた（`outside`） | ● 使えません / Mado を「アプリケーション」に入れてください | なし |

  - 下に「Zoom や FaceTime で「Mado」を選ぶと、ライブ映像が映ります。」。入れる・外すの最中はボタンを押せない。失敗したらトースト「Mac のカメラ: <理由>」。
  - アプリからページへは `window.MadoApp.set({vcam: {state, busy, error, errorSeq}})`、ページからアプリへは `/app/vcam-*` のリンクを `on_navigation` で横取り（6 章のやり方と同じ）。文言は `public/strings.js` の `vcam.*`。

### 6.4 コマンド `mado`

ターミナル・Stream Deck・スクリプトから、開いている Mado を動かす（`cli.js`）。Mado 本体は起動せず、`ws://127.0.0.1:8080/ws` に `role:"cli"` で入って画面と同じ命令を送る（5 章）。

| コマンド | 内容 |
| --- | --- |
| `mado` / `mado open` | Mado を開く。開いていれば前に出す |
| `mado status` | iPhone・録画中か・経過時間・倍率 |
| `mado record [30m]` | 録画を始める。時間（`90s`・`10m`・`1h`）を付けると、その時間だけ録って止め、ファイルの場所を出す |
| `mado stop` | 止めて、未送信の分と仕上げを待ち、ファイルの場所を出す |
| `mado zoom 2`・`mado camera front\|back`・`mado light on\|off` | iPhone に反映されるまで待つ |
| `mado list` | 新しい録画 10 本 |
| `--iphone 名前` | 2 台以上のとき、`status`・`zoom`・`camera`・`light` の相手（14.6） |
| `mado help`・`mado --version` | |

- 結果は標準出力、経過とエラーは標準エラー。`--json` は標準出力に JSON を 1 つだけ（`ok`、失敗なら `error` と `message`。キーは英語で固定）。文言は Mado の言語の設定、自動なら OS。
- 終了コード: 0 成功 / 1 失敗 / 2 打ち間違い / 3 Mado が開いていない / 4 iPhone がつながっていない。録画中の `record` と、録画していないときの `stop` は何もせず 0。
- 録画が 10 秒たっても始まらなければ理由を出して 1。`record 30m` は時計の時刻で見る。途中の Ctrl+C（1.5 秒以内にもう一度押すと、止めずに終わる）・ターミナルを閉じる → 止めてから終わる。ほかから止められたら、待つのをやめて場所を出す。スリープや強制終了では止められない。
- 録画の設定・保存先・削除・ペアリングはコマンドに入れない。
- 配り方: 同梱の `mado-server` が兼ねる（`sea-main.js`。単体実行ファイルで、アプリの合言葉 `MADO_APP_TOKEN` が無ければコマンドになる）。
  - Mac: 設定「この PC」の「コマンド」→「入れる」で、`/usr/local/bin/mado` からアプリの中の `mado-server` へのリンクを作る（管理者の確認は macOS）。同じ名前の別のものがあれば触らない。`/Applications` に無い Mado からは押せない。
  - Windows: ストア版は入れると使える（マニフェストの App execution alias `mado.exe`）。署名なしの `.exe` では使えない。
  - Linux: アプリの `mado` に引数が付いていたら、窓を出さず `mado-server` に渡す（`--autostart` を除く）。

### 6.5 iPhone がつながっていないときの画面

通話・配信（Mac のカメラ「Mado」と OBS 用の `?clean=1`）に、iPhone がつながっていないあいだ映すもの。操作画面と iPhone の画面は変えない。設定の「ライブ映像」のいちばん下で選ぶ（見本は `docs/design/MadoStandby.png`。この PC で開いたときだけ出す）。

| 選ぶもの | Mac のカメラ | OBS のブラウザソース（`?clean=1`） |
| --- | --- | --- |
| **マーク**（はじめの設定） | Mado のマーク（6.3） | Mac のカメラと同じ絵 |
| **画像** | 選んだ画像 | 選んだ画像 |
| **グリーンバック** | `#00FF00` 一色 | **透明**（後ろの映像がそのまま見える。OBS の中 = `window.obsstudio` があるときだけ。ふつうのブラウザーでは緑） |

- 途中で切れたとき: どれを選んでいても **5 秒ぼかしてから**その画面へ（短い切断でちらつかせない）。つながったら、最初の映像が届いたときに戻す。Mado のサーバーと切れたときも同じで、最後に受け取った設定の画面を出す。まだ何も映っていなければ、ぼかさずすぐその画面。`?clean=1` は、設定をまだ 1 度も受け取っていないあいだだけ黒。
- Mado が足す文字は映さない。縦向きの映像の左右は黒のまま。
- 覚える場所: `data/app.json` の `standby {mode: "mark" | "image" | "green", rev}` と `data/standby.jpg`（1 枚だけ）。`rev` は変えるたびに増える。画像のファイルが無ければマークとして扱う。
- 画像は設定の画面が 1920×1080 に切り抜いて（中央。透明の部分は `#171717`）JPEG にしてから送る（撮影情報は残らない）。読めなければ「この画像は使えません」。まだ無いのに「画像」を選ぶと選ぶ画面が開き、やめたら元の選択のまま。サーバーは JPEG の先頭と大きさ（4MB まで）を確かめ、一時ファイルに書いて置き換える。
- Mac のカメラ: 届いた設定と画像を拡張の入れ物（コンテナ）に覚え、Mado を起動していないときも選んだ画面を出す（`Standby.swift`）。書けない・壊れているときはマーク。画像は出力の大きさに合わせて 1 回だけ作って使い回す。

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

**iPhone の映像の上の操作とシートは、iOS 標準の Liquid Glass**（2026-12-31。画像 `MadoGlass*`・`MadoZoomPhone`）。枠線・影なしの決まりの例外。PC は Kasane のまま。
- ガラスは自分で描かず、iOS 26 からの `glassEffect`・`GlassEffectContainer` を使う。iOS 17・18 は、並びと大きさが同じで透けない暗い塗り。分岐は `Theme.swift` の `madoGlass(in:)` と `GlassGroup` だけに置く。
- 映像の上で読めるように、ライト・ダークとも暗いガラスと白い文字。録画の状態と録画ボタンはガラスにしない（録画中・録画停止は透けない赤、録画開始は白に赤い点）。
- 設定は標準の `Form` と `Picker`。シートの背景は塗らず、行にはガラスを付けない。

### 7.2 アプリアイコン
- 形: 正方形の窓わく（角丸）を十字で 4 つに分け、真ん中にレンズ、右上にフラッシュの点。
- 色: 標準 = 背景 #eeecea / 線 #201f1e。ダーク = 背景 #171717 / 線 #e8e8e7。色付き（iOS 18 の Tinted）= 背景 #000 / 線 #a3a3a3。
- 1024×1024 の正方形 PNG（角丸なし、透過なし）を 3 種類。Asset Catalog の AppIcon（Single Size、Any / Dark / Tinted）に入れる。書き出し済み: `docs/design/icon/AppIcon-{light,dark,tinted}.png`（元の SVG も同じ場所）。
- 寸法（viewBox 100）: わく 18.5〜81.5・角丸 10、線 5、レンズ半径 11（中は背景色）、中心と右上 (71.5, 28.5) の点は半径 3.2。

### 7.3 アプリ内のロゴ
- iPhone の接続待ち・起動画面と PC ビューアーのヘッダーで、「Mado」の文字の左にアイコンの形を置く（角丸タイルなし、線は文字色、レンズの中は背景色）。
- 小さく出すので線は 7、点は半径 3.6。`docs/design/icon/logo-mark-*.svg`。

### 7.4 画面の文言

1. メイン画面（iPhone の接続待ち・撮影、PC のビューアー）には、見出し・状態・ボタンだけを出す。使い方の説明は出さない。
2. 文で出してよいのは、失敗とその直し方、高温や容量、録画の欠け、人に確かめる問いだけ。
3. 押せない理由は、押したとき（4 秒）と `title` で出す。読み上げでも分かるようにする（`role="status"`・`aria-disabled`）。
4. 説明は設定の中の、名前だけでは分かりにくい項目に 1 行だけ。
5. 「覚えます」「初回だけ」「〜するだけ」「ここに〜が出ます」のような言い回しを使わない（英語の remember / just / only once / will appear here も）。
6. 「番号」と書かず、「IPアドレス」「数字」と書く。

## 8. iPhone アプリの画面

| 画面 | 画像 | いつ出るか |
| --- | --- | --- |
| 起動画面 | `MadoLaunch` / `MadoLaunchDark` | 毎回。背景 bg、中央にロゴ（96pt）と「Mado」。動きなし |
| ようこそ | `MadoWelcome` | 初回のみ。しくみの図（iPhone で撮る → Mado サーバーが受け取る → 録画 / Webカメラ）。「はじめる」→ 許可、「PCの準備を見る」→ 使い方 |
| はじめての許可 | `MadoPermission` | 初回。カメラ・マイク・ローカルネットワークの用途を先に見せ、「許可する」で iOS の確認を順に出す |
| カメラが使えない | `MadoDenied` | カメラの許可が拒否されているとき。「設定を開く」で `UIApplication.openSettingsURLString` |
| 接続待ち | `MadoConnect` / `MadoConnectDark` | 許可済みで PC とつながっていないとき |
| 撮影画面 | `MadoCamera` ほか（8.1） | PC とつながったあと |
| 設定 | `MadoSettings` / `MadoSettingsDark` | 撮影画面・接続待ちの歯車から（シート） |
| 黒画面 | `MadoDim` | 撮影画面の月のボタン。真っ黒にして明るさを最低に。録画・送信は続ける。タップで戻る（明るさを元に戻す）。撮影画面が消えて接続待ちに戻るとき（切断して、録画も未送信も無い）も解く。録画中か未送信が残っているあいだは黒画面のまま。録画中は「録画中 00:12:34」の前に直径 7pt の暗い赤の点（`#73292B`。文字と同じくらいの明るさ）を付ける（`MadoRecIndicator.png` の下段） |
| 使い方 | `MadoGuide` / `MadoGuideWindows` | 接続待ちの右下「使い方」、設定からも |

- 初回の流れ: 起動画面 → ようこそ → 許可 → 接続待ち。2 回目以降: 起動画面 → 接続待ち（許可が外れていれば「カメラが使えない」）。「ようこそを見た」は UserDefaults に保存。
- 起動画面は Info.plist の `UILaunchScreen` で、背景色（Asset Catalog の色、ライト/ダーク）と画像（ロゴ＋文字を 1 枚にした PDF か PNG、ライト/ダーク）を指定する（iOS の起動画面は静止画のみ）。

### 8.1 撮影画面の状態
- 画像は `MadoGlassCamera`・`MadoGlassLost`・`MadoZoomPhone`・`MadoQualityPhone`（上の段はこれが新しい）・`MadoDeviceFixes`（画質のパネルと水平はこれが新しい）。
- 上（録画していないとき）: 左に接続（✓ USB / ✓ Wi-Fi / 再接続中）、右端に画質のボタン「1080p · 30fps ⌄」。
  - 押すと、すぐ下に 2 段のパネル（720p / 1080p / 4K と 24fps / 30fps / 60fps）。1 段ごとに細長い丸い溝（白の不透明度 0.16、余白 4pt）で、選んだものの白い丸が横にすべる（0.3 秒。PC のスイッチと同じ。PC や設定から変わったときも、fps が一緒に変わったときも）。「視差効果を減らす」ならすぐ切り替える。カードの上に重ね、下の部品を動かさない。選ぶとすぐ反映し、パネルは開いたまま。
  - 閉じる: ボタンをもう一度押す、パネルの外を触る（触った部品もそのまま動く。「録画開始」は 1 回で始まる）、録画・設定・黒画面を始める、撮影画面が消える、VoiceOver の閉じる操作。時間では閉じない。「視差効果を減らす」なら動きを付けない。
  - 今のカメラで使えない組み合わせは薄くして押せない。解像度を選んだとき、今の fps がその解像度に無ければ、使える中で一番近い小さい fps に一緒に変える。使える組み合わせがまだ分からなければ薄くしない。
  - 高温（critical）の 4K と 60fps は薄くし、押すと「高温のため4K・60fpsは使えません」を出してパネルを閉じる。
- 上（録画中）: 「録画中 00:00:00」（透けない赤）と、その横に接続と録画の解像度・fps。表示だけ。
- **ガイド線**（`MadoGuidesPhone`。設定の「画面」で オフ / 中央 / 3分割 / 黄金比）: 映像の幅と高さの 1/2、1/3 と 2/3、0.382 と 0.618 に縦と横の線。白 1pt の外側に薄い黒。映像の上、ボタンやカードの下で、触っても下に届く。
  - プレビューは画面いっぱいに広げていて映像の端が切れているので、**切れる前の映像（9:16）の枠**から位置を決める（`ios/Mado/Camera/GuideMath.swift`。`test:native` が確かめる）。手ぶれ補正がオンだと録画は少し狭く切り取られ、3分割と黄金比は少しずれることがある。
- **水平**（設定の「画面」でオン）: `CMMotionManager` の重力から出す。
  - **水平に近いときだけ出す**: 傾きが 8° 以内に入ったら出し、10° を超えたら消す（0.2 秒でふわっと）。まっすぐのあいだは出したまま。角度の数字は出さない。
  - 立てているとき: 線を 3 つに分け、左右の短い線（26pt）は動かず、置いた向き（縦・左右の横・逆さのうち近いもの）のまっすぐを示す。真ん中の長い線（150pt）だけが傾き、本当の水平を指す。1° 未満で 3 つがつながって 1 本の黄色い線になり、1.5° を超えるまで戻さない。
  - 真下・真上に向けているとき（重力の z が 0.9 以上。0.87 を切ると線に戻る）: 固定の十字と、低い方へ動く十字（10° で 60pt、そこで止まる）。1° 未満で重なって黄色。出る・消える境目は線と同じ。
  - センサーは毎秒 15 回。オンで撮影画面が見えているあいだだけ動かす（黒画面・シート・アプリの外・接続待ちでは止める）。値は端末の外に送らず、記録もしない。
- ガイド線と水平は画面に重ねるだけで、**録画とライブ映像には入らない**。
- 切れたときはカード「接続が切れました / 録画は続行中。つながったら残りを送ります。」。
- **発熱**（`MadoCameraHot`）: カード「高温です」と「1080p・30fpsに下げる」「続ける」（3.1）。
- **録画中のフチ**（`MadoRecIndicator.png` の下段）: 録画中は画面の外周に 3pt の赤い線（Asset Catalog の `rec` = `#E5484D`、ライト/ダーク共通）。にじみ・点滅なし。PC と切れていても録画中なら出す。黒画面では出さない。画面の角の半径に合わせる（非公開 API は使わず、画面の縦のピクセル数で決める。iPhone 11 は 41.5pt、ホームボタンのある機種は 0）。触れても下に届く。
- 映像の上を 2 本指でズーム。触っているあいだだけ倍率と目盛りを出し、離して 1 秒で消える（`MadoZoomPhone`）。
- 下（上から）: 「未送信 ○ MB · ライブ映像 1080p60」の小さな行（未送信が無ければライブ映像だけ）、ズームのボタン（機種にあるレンズだけ。今の範囲のボタンだけ「2.4×」のように今の倍率に変わり、押すと元の倍率に戻る。VoiceOver は「ズーム、2.4倍」、上下のスワイプで変わる）、その右に前面⇄背面、いちばん下にライト・黒画面・録画ボタン・設定。

### 8.2 接続待ち
- 右上に歯車。設定（8.3）を開く。
- 今のカメラのプレビュー（小）と「切り替え」。
- つなぎ方: USB、Wi-Fi（iPhone の IP アドレス。無ければ「Wi-Fiにつないでください」）と「共有」ボタン。
- 共有: `UIActivityViewController` で、PC のビューアーをそのまま開ける URL（例 `http://<PCのアドレス>:8080/viewer?iphone=192.168.1.23`）を送る。PC のアドレスは、最後につながった PC の接続元 IPv4（UserDefaults に保存）。まだ分からないときは iPhone の IP だけを送る。Wi-Fi につながっていない（IP が無い）あいだは押せない。
- ペアリング中だけ標準のシート: 「PCに入力」、PC の名前、等幅の 6 桁（3 桁ずつ。VoiceOver は 1 桁ずつ）、「キャンセル」。設定や使い方を開いていたら閉じる。撮影画面・録画中・黒画面には出さない（4.1）。
- Wi-Fi で前の版の PC が来たら「PCのMadoを更新してください」。
- 下に「使い方」。

### 8.3 設定
- 撮影画面の歯車と、接続待ちの右上の歯車から開く（シート）。PC とつながっていなくても全部の項目を変えられる。開いたまま PC とつながっても閉じない。
- 標準の `NavigationStack` + `Form` + `Picker`（メニュー）。高さは中と大。順番: 使うカメラ（背面 / 前面）、録画（解像度・フレームレート・形式・手ぶれ補正・向き）、ライブ映像（画質・レンズ切り替え）、画面（ガイド線・水平）、保存したPC、この iPhone（名前。空なら機種名を薄く。3.5）、使い方・フィードバックを送る（フォームが決まっているときだけ。9.3）、Mado について（9.2）。
- 「保存したPC」: 名前、「接続中 · USB」か最後の日、「削除」（確認を 1 回。録画中は押せない）。1 台もなければ「まだありません」。有線で新しく保存したときは、撮影画面に 4 秒「「<PC>」を保存しました」（4.1）。
- 言語の行は置かない（言語は iOS の設定アプリの「設定 → Mado → 言語」で変える。9.1）。
- 解像度とフレームレートは撮影画面からも変えられる（8.1）。
- 「画面」の 2 つはこの iPhone だけの設定（UserDefaults）。PC とは共有せず、録画中も変えられる。
- 録画の設定は PC と共有。録画中は変更不可（「録画中は変更できません」を出す）。高温のときに選べない項目は薄くする。

### 8.4 使い方
- 上で PC の種類（Mac / Windows / Linux）を選ぶと手順の文言が変わる。初期値は前回選んだもの。
- PC の準備: ① PC に Mado を入れる ② 開く（Mac は警告なし。Windows・Linux は初回の警告の越え方。6.2）③ iPhone とつなぐ（Windows は Apple Devices、Linux は usbmuxd が要る）。
- 「ダウンロードリンクを送る」: 共有シートでダウンロードの入り口 `https://mado.yam.im/download/`（`Links.download`、`ios/Mado/Util/Links.swift`。そのページから Releases の最新の `.dmg` を落とす。6.2）を送る。
- ② 開くの文言: Mac は公証済みなので「警告は出ません。ダブルクリックで開けます」。Windows は「警告が出たら「詳細情報」→「実行」」（SmartScreen）、Linux は「AppImageは実行権限をつけて開く」。
- Webカメラにする: Mac なら、Zoom などのカメラで「Mado」を選ぶ（Mado サーバーの設定 →「この PC」で入れる。6.3）。Windows・Linux は OBS のブラウザソースに Mado サーバーの URL → 仮想カメラ開始。

## 9. PC ビューアー（public/viewer.*）

- 画像: `MadoViewerSimple` / `MadoViewerSimpleDark`（録画中）、`MadoRecCard`（録画カードの録画中・待機中）、`MadoViewerLost`（切断したとき）、`MadoSettingsWindow`（設定ウィンドウ）、`MadoViewerWaiting`（接続待ち）。英語版の参考は `MadoViewerSimpleEn`（英語対応は次の作業）。Mado の画面に入れた姿は `MadoServerApp`。見た目は iPhone と同じすみ。ライト/ダークは `prefers-color-scheme`。
- 文言は `public/strings.js` に 1 か所にまとめる（JS は `MadoT('key', {..})`、HTML は `data-t` / `data-t-title` / `data-t-aria` / `data-t-ph`）。今は日本語だけ。
- レイアウト: 左に映像（16:9）とその下の操作バー、右にカード 2 枚。幅が狭いと右のカードは下に回る。
- ヘッダー: ロゴ「Mado」、接続バッジ「<iPhone の名前> · <USB / Wi-Fi>」（例「XXXのiPhone · USB」、3.5）、「再接続中…」または「接続待ち」。右端に「設定」ボタン（歯車と文字）。
- 映像の上: 録画中バッジと、その隣に録画の解像度・fps（`status.actual`。**録画中だけ**出す。録画していないあいだはカメラがライブ映像のために上がっている（1080p60・4K30 など）ことがあり、録画の形式と食い違うため。今の画質は下のライブ映像の表示で分かる。2026-12-05）。
- 操作バー: ズーム「− 1× ＋」と前面⇄背面（ズームの無い前の版の iPhone には、代わりにレンズの切り替え）、ライト（iPhone と状態を共有。前面・接続待ちでは押せない）、iPhone の画面を暗くする、表示の回転（表示だけ。録画には影響しない）、全画面、録画ボタン「録画開始」/「録画停止」。
- ズーム（`public/zoom.js`。画像 `MadoZoomPc`）: 真ん中の数字は今の倍率で、押すと 1×。＋− は 1 回で 0.5× 分（2.4 → 2.5 → 3、2.4 → 2）、0.4 秒からは長押しで、離すと止まる。窓の外で離した・窓が隠れた・切れたときも止める。
  - 映像の上でホイール・2 本指のスワイプ（上で拡大）、2 本指で広げる・縮める（Mac アプリと Safari は `gesturechange`、ほかは `ctrlKey` の付いた `wheel`、タッチ画面は 2 本の指の距離）。映像の外で始まったスクロール・動き始めの小さな動き・指を離したあとの惰性ではズームしない。
  - ボタン以外で動かしているあいだだけ、映像の下寄りの真ん中に倍率を出す（止まって 1 秒で消える。全画面で操作バーが隠れていても出す）。`?clean=1` には出さず、操作も受けない。
- **ガイド線**（`MadoGuidesPc`）: 設定の「ライブ映像」で選ぶ。位置と見た目は 8.1 と同じで、iPhone の設定とは別。canvas のすぐ上の `<svg>` に引き、`viewBox` を映像の大きさ、回転を canvas と同じにする（黒い余白には出ない）。映像が出ているときだけで、接続待ち・再接続中は消す。2 台以上では大きい枠の 1 台だけに出し、下の小さい枠と「並べる」には出さない（14.6）。録画・`?clean=1`・Mac のカメラには入らない。
- 映像の下: 「1080p · 60fps · 82ms」（この画面の解像度・fps・遅れの目安）。切断中は出さない。
- 右のカード（この 2 枚だけ）:
  1. 録画: 経過時間（待機中は 00:00:00 を薄く）。その下にファイルの行を 1 つ（名前・説明・「表示」）。
     - 録画中: 今書いているファイル、説明「書き込み中」。「PCに届いた分 4.1 GB・未送信 12 MB」とバー。
     - 待機中: 最後に保存したファイル、説明「12:34 · 4.1 GB · 保存しました」（長さ・サイズ）。バーは出さない。1 本もないときは「まだありません。」
     - 同じ録画の前のファイルとのあいだに撮れていない時間（`gapSeconds`、1 秒以上）があれば、説明の後ろに小さく「途中で 12 秒抜けています」（英語 `12 s missing before this file`）。録画中・「録画したファイル」の一覧も同じ。
     - 下に「フォルダを開く」。「表示」は `/api/reveal`。
     - ほかの PC のブラウザーから開いたとき（設定「ほかの PC からも開く」がオンのときだけ。localhost でないとき）は「表示」「フォルダを開く」を出さず、録画カードの下に一覧のカード「録画したファイル」（名前・サイズ・日時と「保存」）を出す。
  2. 画質: 「録画」の解像度（720p / 1080p / 4K）と fps（24 / 30 / 60）のセグメント（録画中は薄くして押せない）、「ライブ映像」の 1080p30 / 1080p60 / 4K30（3.4。選択は選んでいた画質。自動で下げているときは下に「録画が終わると 1080p60 に戻ります」などの注意書き、720p のときは「いまは 720p60」）。録画中に押したときだけ「録画中は録画の画質を変えられません」（7.4 の 3）
  - 以前の「録画の設定」「ライブ映像」「録画したファイル」のカードはなくした。中身は設定ウィンドウか上の 2 枚へ。
- 設定（`/settings`）: 上に「録画 / ライブ映像 / この PC」のタブ（この PC は PC アプリのときだけ。6 章）。
  - 録画: 解像度、fps、保存の形式、ビットレート（自動のときは「自動 (約70Mbps)」と今の目安）、向き（横 / 縦）、レンズ切り替え（なめらか / すぐ）、手ぶれ補正、音声。録画中だけ下に「録画中は変えられません」（レンズ切り替えだけは録画中も変えられる）。
  - ライブ映像: 解像度（720p / 1080p / 4K）、fps（30 / 60）、ビットレート（「自動 (4Mbps)」など）、OBS に入れる URL とコピー、iPhone がつながっていないときの画面（6.5）、ガイド線（オフ / 中央 / 3分割 / 黄金比）。4K のときは 60 を薄く。録画中と Wi-Fi のときは 4K にできない。Wi-Fi で録画中は 1080p60 にできない。自動で下げているときは「いつ元に戻るか」（3.4）。
  - PC アプリでは設定ウィンドウ（6 章）。ブラウザーでは別のウィンドウにせず、メイン画面の上に重ねて出す（中身は同じページを iframe で。`?overlay=1` で見出しと閉じるボタン。閉じるボタンか Esc で閉じる）。
- **切断したとき**（`MadoViewerLost`）: そのページで一度でも映像が出たあとに iPhone と切れたら、canvas に最後のフレームを残し、ぼかして（blur 18px）少し暗くする。真ん中には「再接続中…」（小さなくるくると文字。黒の半透明の丸いチップ）だけ。接続バッジも「再接続中…」。操作バーは薄くして押せない（表示の回転と全画面は使える）。録画中だったなら左上の「録画中 00:12:34」は赤いまま進め続け（`startedAt` から）、録画カードの未送信も最後の値のまま出す。**録画中に切れたとき（PC に書きかけのファイルがある = `server.recording`）は「録画停止」だけは押せる**（`R` も確認つきで使える）。押すと PC に届いた分でファイルを閉じる（5 章「切れたまま止める」）。一度も映像が出ていなくても同じ。つながり直して最初の映像が届いたら 0.3 秒でぼかしを外す（届くまではチップ「映像を待っています…」）。30 秒たってもつながらなければ、ぼかした映像の上に接続待ちの案内（「iPhone で Mado を開く」）を重ね、接続バッジも「接続待ち」にする。OBS 用の画面（`?clean=1`）も同じようにぼかすが、文字は出さず、5 秒たったら選んだ画面に変わる（6.5）。一度もつながっていないときは今まで通りの接続待ちの画面。
- 接続待ち: 映像の場所に「iPhone で Mado を開く」と USB / Wi-Fi のつなぎ方。Wi-Fi は見つかった iPhone の名前と「つなぐ」（mDNS。5 章。IP は `title`）と、「IPアドレスを入力」（押すと入力欄と「つなぐ」が出る）。つながらない理由は、人が「つなぐ」を押したときだけ出す（「つながりません: iPhone で Mado を開いてください」など）。ローカルネットワークの許可と、版が合わないときの「更新してください」だけは、自動で試しているあいだも出す。ペアリング中は代わりに「iPhone の数字を入力」、iPhone の名前、6 マス、「キャンセル」（6 つそろったら送る。貼り付け可。違ったら赤で「数字が違います。iPhone の新しい数字を入力」。4.1）。操作バーは無効表示。
- WebCodecs の `VideoDecoder`（`optimizeForLatency`）で kind 0x03 をデコードし `<canvas>` に描く。WebCodecs が使えない場合は「このブラウザでは映像を表示できません」と出す。安全なコンテキストでない（http の IP アドレスで開いた）ときは「この開き方では映像を出せません。Mado を動かしている PC で開いてください (http://localhost:8080/)。」と出す。
- 遅延の目安 = `lat`（iPhone の撮影→送信）+ `net`（iPhone→サーバー）+ サーバー→ビューアー（受け取った時点の時刻と `st`、`ping/pong` で合わせた時計の差から）+ デコード時間 + 約 1 フレーム（描画）。0.1 の指数移動平均で出す。2026-12-01 まではサーバー→ビューアーをデコードが終わった時点で測っていて、デコードの時間を二重に数えていた（直した。同じ遅れでも表示は約 1 デコード分小さくなる）。
  - 調査用: ビューアーは 5 秒ごとに内訳 `{total, lat, net, transit, decode, fps, size, where}` を `stats` で送り、サーバーは環境変数 `MADO_LOG_LATENCY=1` のときだけログに書く（`[遅れ]`。PC アプリの窓でも測れる。`open --env MADO_LOG_LATENCY=1 /Applications/Mado.app`）。`?debug=1` ならブラウザーのコンソールにも出す。
  - 実測（2026-12-01、iPhone 11・USB・1080p60）: 合計 約 200ms（直す前の式）。内訳は lat 約 50〜60、net 1〜2、デコード 約 70（デコーダーが約 4 フレームためる）。1080p30 ではデコード待ちが倍（約 135）になり、合計 約 340ms。
- 撮影の記録（json）は録画と同じフォルダに置く（メイン画面の一覧はなくした。フォルダから開く）。
- **全画面**（全画面ボタン / `F`）: 映像だけでなく、映像と操作バーを包む `#player` を `requestFullscreen` する（映像の要素だけだと全画面中に操作できない）。ブラウザーの全画面（F11、`display-mode: fullscreen`）でも同じ見た目（`.fs`）にする。
  - 全画面中はマウスを動かす（タッチ・キー入力でも）と、映像の下に操作バー（ズーム・前面⇄背面・ライト・画面を暗くする・回転・全画面解除・録画開始/停止）と、録画中バッジ・解像度 fps・未送信量が重なって出る。3 秒動かさないと消え、カーソルも隠す（バーの上にマウスがあるあいだは消さない）。録画中は録画バッジだけ常に出す。
- **キーボード**（`?clean=1` では無効。入力欄・選択欄にフォーカスがあるとき、Ctrl/⌘/Alt つきのときも無効）: `R` = 録画開始 / 停止、`F` = 全画面の切替、`L` = ライト、`+`（`=`）と `-` = ズーム（押しっぱなしは長押し）、`0` = 1×、`1`〜`4` = 機種にあるレンズの倍率と前面（iPhone 11 は 0.5×・1×・前面）、`Esc` = 全画面の解除（ブラウザー）。**停止は誤操作防止の確認つき**: `R` を押すと「録画を止めますか？」が出て、もう一度 `R` か `Enter` で止める（「続ける」か `Esc`、5 秒で閉じる）。開始は確認なし。ボタンのクリックでの停止は確認なし。
- 「レンズ切り替え: なめらか / すぐ」は iPhone の設定と PC の設定ウィンドウに置く（メイン画面には出さない。値は共有設定 `config.lensSwitch`）。
- 「画質」と設定ウィンドウの「録画」には、要求した形式がそのカメラで使えないとき・実際の値が違うときの注意を出す。レンズの切り替えで映像が一瞬止まる形式（`actual.seamless=false`）では、レンズが替わる操作をしたときに「切り替え中」を 4 秒出す。「実際は … で撮っています」は、録画していないあいだに `actual` がライブ映像のためにカメラを上げた形式（3.4 の規則。`common.js` の `liveCaptureMode`。実際に流す画質は `status.preview.quality`）と同じときは出さない（ライブ映像のためにカメラを上げているだけ。2026-12-12 に 4K30 だけから一般の規則に広げた）。iPhone の撮影画面のバッジは、このあいだは録画の設定を出し（録画される画質の意味）、設定の「実際: …」は出さない。

### 9.1 言語（日本語と英語。2026-12-02）
- 言語は **ja と en の 2 つ**。日本語以外の言語の人には英語を出す。英語も日本語と同じく短く（ボタンは Title Case、説明は文の形）。訳の一覧は `docs/strings-en.md`。
- **PC（Mado サーバー）**: 設定ウィンドウの「この PC」に「言語: 自動 / 日本語 / English」（既定は自動）。サーバーが `data/app.json` の `lang`（`auto` / `ja` / `en`）に覚える。
  - 変えるのは `/ws` の `setLang {lang}`（同じ PC からだけ）。サーバーは `server` メッセージの `lang` で知らせ、開いている画面（ビューアー・設定）は読み込み直す（OBS 用の `?clean=1` は文字が無いのでそのまま）。PC アプリは `/api/app/status` の `lang`（設定が自動なら OS の言語）を見て、アプリのメニュー・メニューバーのメニュー・設定の窓のタイトルを作り直す。
  - ページの言語: サーバーは `/strings.js` の先頭に `window.MadoLangSetting`（設定）と `window.MadoAppLang`（設定が ja / en ならそれ、自動なら PC アプリが渡した OS の言語 `MADO_OS_LANG`。分からなければ null）を付けて返す。設定が ja / en ならそれ、自動なら PC アプリの中（`?app=1`）は `MadoAppLang`、ブラウザーは `navigator.language`。`<html lang>` も合わせる。
  - サーバーが作る HTML（共有の URL の案内ページ）は、設定が自動なら `Accept-Language` の先頭（ja なら日本語、ほかは英語）。保存先を変えられないときの理由（PC アプリのダイアログ）は PC アプリの言語。
  - サーバーからビューアーへのエラーは `error {key, vars, message}`（`key` を `public/strings.js` で訳す。`message` は日本語のまま残す）。Wi-Fi の「つながりません: …」は `native.errorKey {key, vars}`、USB の案内は `usb.helpKey`。ログは日本語のまま。iPhone が送るエラー（`native-status` の `error`）は iPhone の言語のまま出す。
  - カメラの名前（超広角など）は iPhone が送る `label` ではなく、ID からこの画面の言語で出す（`cam.<id>`）。iPhone と PC の言語が違ってもそろう。
  - 文言の置き場所: ビューアー・設定は `public/strings.js`（ja と en のキーは同じ。`npm run test:strings` が確かめる）、Mac アプリのメニュー・ダイアログ・メニューバーの文字は `desktop/src-tauri/src/main.rs` の `i18n` の表（OS の言語は Mac は `defaults read -g AppleLanguages`、Windows は `HKCU\Control Panel\International` の `LocaleName`、Linux は `LANG` など）。ローカルネットワークの許可の説明は `src-tauri/locales/*.lproj/InfoPlist.strings`（Info.plist に `CFBundleLocalizations` ja / en）。起動中の画面（`desktop/ui/index.html`）は WebView の言語。
  - 設定ウィンドウは `?tab=rec|live|pc` で開くタブを決められる。
- **iPhone（Mado クライアント）**: iOS の言語に従う。言語は iOS の設定アプリ（設定 → Mado → 言語）だけで変える。アプリの中（設定画面を含む）には言語の選択も、iOS の設定へ飛ぶ「言語」の行も置かない。
  - String Catalog: `ios/Mado/Localizable.xcstrings`（元の言語は日本語。日本語の文字をそのままキーにする）と `ios/Mado/InfoPlist.xcstrings`（カメラ・マイク・ローカルネットワークの説明）。`Text` に変数で渡す文字は `String(localized:)`。`project.yml` は `developmentLanguage: ja`（knownRegions に en が入る）。
  - DEBUG ビルドの起動引数 `-madoScreen welcome|permission|denied|connect|guide|camera|settings` でその画面を直接出せる（`-AppleLanguages "(en)"` と合わせてスクリーンショット用）。
- 訳さないもの: Mado、iPhone、USB、Wi-Fi、OBS、解像度と fps の表記（1080p60 など）、ファイル名、コードのコメント、ログ、撮影情報の .json のキー。Mac のカメラの名前「Mado」もそのまま。

### 9.2 Mado について（設定の一番下）とバージョン（2026-12-02）
- PC の設定ウィンドウ（アプリでもブラウザーでも、どのタブでも）と iPhone の設定画面の一番下に、区切りの線のあと、小さめの文字・薄い色で出す（Kasane の足元の書き方）:

  ```
  Mado
  iPhone を PC の録画機と Web カメラに            (Turn your iPhone into a recorder and webcam for your computer)
  Mado サーバー 1.0.0 (12) · Mado クライアント 1.0.0 (12)
  サイト · GitHub · プライバシー · フィードバック  (Website · GitHub · Privacy · Feedback)
  MIT License
  Built with care by yamamotoxqx, assisted by Claude   (英語でもこのまま)
  ```

  - バージョンの行: PC は「Mado サーバー …」と、つながっているときだけ「 · Mado クライアント …」（`hello` の `version` と `build`）。iPhone は「Mado クライアント …」と、つながっていれば「 · Mado サーバー …」（main の `channel` の `version` と `build`）。
  - リンク: サイト `https://mado.yam.im/`、プライバシー `https://mado.yam.im/#privacy`、フィードバックは 9.3 の URL（フォームが未設定なら出さない）。GitHub（`https://github.com/yamamotoxqx/mado`）は**リポジトリを公開するまで出さない**（`links.js` などの `repoPublic` / `REPO_PUBLIC`。2026-12-05 に公開したので true）。「MIT License」の文字は今から出し、GitHub を出すときから LICENSE へのリンクにする。
  - 開き方: PC アプリの中ではいつものブラウザー（`/app/open-url?u=…` をアプリが横取り。開けるのは足元のリンクだけ。フィードバックは `/app/feedback`）。ブラウザーでは新しいタブ。iPhone は `SFSafariViewController`。
- ライセンス: リポジトリの一番上に `LICENSE`（MIT、`Copyright (c) 2026 yamamotoxqx`）。公開の前に確かめることは `docs/PUBLISHING.md`。
- **バージョンの出どころは 1 つ**:
  - Mac アプリ（Mado サーバー）: `desktop/src-tauri/tauri.conf.json` の `version`（CFBundleShortVersionString）。**ビルド番号（CFBundleVersion）は git のコミット数で自動で増える**（`git rev-list --count HEAD`。2026-12-03）。`build-app.mjs` が数えて、`tauri build --config` で Info.plist の CFBundleVersion に入れ、同じ値を `MADO_BUILD_NUMBER` で build.rs に渡す（メニューの「Mado について」・サーバーの `MADO_BUILD`・設定の足元に出る番号）。git が無いときは `bundle.macOS.bundleVersion`（"1"）。サーバーは PC アプリから `MADO_VERSION` / `MADO_BUILD` で受け取る（`npm start` のときは tauri.conf.json と git を読む）。`/api/info` と `server` メッセージの `version` / `build`。Mac のカメラ（拡張）の CFBundleVersion は別（2026-01-01 からの分。6.3）。
  - iPhone（Mado クライアント）: `CFBundleShortVersionString` と `CFBundleVersion`（`ios/project.yml` の `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION`）。
  - 今の値: Mac は 1.1.0 (コミット数)、iPhone は 1.1.0（`ios/project.yml`）。Windows のストア版は 1.1.0.0（6.1）。

### 9.3 フィードバック（2026-12-02）
- iPhone・Mac アプリ・ブラウザーの設定から「フィードバックを送る」で Google フォームを開く。フォームの ID と項目の番号は 3 か所に同じ値で置く: `public/links.js`（`feedbackForm`・`feedbackEntries`）、`ios/Mado/Util/Links.swift`、`desktop/src-tauri/src/main.rs` の `mod links`（`npm run test:strings` が同じか確かめる）。**空のあいだは「フィードバックを送る」を出さない**（2026-12-03 にフォームの値を入れた。今は出る）。
- フォームは「事前入力した URL」（`https://docs.google.com/forms/d/e/<ID>/viewform?usp=pp_url&entry.<A>=…&entry.<B>=…&entry.<C>=…`）。アプリが入れるのは 3 つだけ:
  - アプリ: `iPhone 1.0.0 (12)` / `Mac 1.0.0 (12)` / ブラウザーは `Browser · Mado Server 1.0.0 (12)`
  - 端末: `iPhone12,1 · iOS 18.1 · ja` / `macOS 15.1 · arm64 · ja`（ブラウザーは `macOS · en` のように OS と言語だけ）
  - つなぎ方: `USB` / `Wi-Fi` / `未接続`（英語は `Not connected`）。PC 側は `USB · iPhone12,1` のように相手の機種（`hello.model`）も
  - 名前・IP アドレス・端末名（「山本の iPhone」など）は入れない。
- iPhone: 設定の下の方に「フィードバックを送る」の行。押すと `SFSafariViewController`（SafariServices）でアプリの中に開く。
- Mac アプリ: アプリのメニュー「Mado」の「設定…」の下に「フィードバックを送る…」。いつものブラウザーで開く。設定ウィンドウの足元（9.2）のリンク `/app/feedback` も同じ（アプリが横取りし、`/api/app/status` の接続と機種から事前入力する）。
- ブラウザーの設定: 足元のリンクから、`links.js` の `feedbackUrl()` で作った URL を新しいタブで開く。
- アプリ自身は何も送らない（送るのはフォームを開いた人が書いた内容だけ）ので、App Store のプライバシーの答え（データを収集しない）は変えない。サイト（`site/mado`）のプライバシーに「フィードバックのフォームに書いた内容は、返事と改善のためだけに Google フォームで受け取ります」（英語も）。
- フォームの持ち主は yamamotoxqx の Google アカウント。サポートの連絡先は mado@yam.im (サイトのサポート欄は App Store 準備のプロンプトで足す)。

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
| 5a | PC アプリ化（Tauri、Mac） | `.dmg` を開くだけで入り、起動でサーバーも立ち上がる。Mado の画面を閉じてもメニューバーに残る |
| 5b | 3 OS の自動ビルド | タグで Mac / Windows / Linux の配布物が Releases に置かれる |
| 4b | Mac のカメラ「Mado」（CoreMediaIO Camera Extension。6.3） | OBS なしで、Zoom・Google Meet（Chrome / Safari）・FaceTime・Photo Booth・QuickTime のカメラの一覧に「Mado」が出て、選ぶとライブ映像が映る。設定ウィンドウ「この PC」で入れる・外すができ、状態（入っていない・許可待ち・使える・使用中・使えない）が出る（2026-12-01 着手。System Extension と App Groups は了承済み） |
| 6.5 | ペアリングと暗号化 (4.1) | Wi-Fi の初回は 6 桁、2 回目から自動。有線で一度つないだ PC は 6 桁なしで Wi-Fi でもつながる。鍵の無い PC には何も送らない。削除するとつながらない。暗号化ありの Wi-Fi 録画で欠け・発熱の悪化がない。フェーズ 7 (複数の iPhone) より先 |
| 6.6 | ズーム（3.1・4・9 章） | 1080p60・4K30・4K60 で録画しながらズームしても、ファイルが 1 つで欠けない。4K60 で 2 本指を縮めても 1× で止まる。長押し中にケーブルを抜くと止まる |
| 6.7 | iPhone の Liquid Glass（7.1・8 章） | iOS 26 以降はガラス、17・18 は同じ並びの塗り。4K60 を 10 分録画しても、発熱の段階が 1.0.2 より早く上がらない。明るい映像の上で文字が読める |
| 6.8 | Windows のストア版（6.1） | Actions で MSIX ができ、ランナーに入って 8080 が応答する。実機の Windows で、ストアから入れて起動・ログイン時に起動・Wi-Fi・USB が動く |
| 6.9 | コマンド `mado`（6.4） | 録画・停止・ズームなどが動き、終了コードと `--json` が決めたとおり。Mac は設定から入れて、新しいターミナルで `mado status` が動く |
| 7 | 複数の iPhone の同時接続 (14 章) | 2 台以上を USB / Wi-Fi でつなぎ、どれか 1 つの録画ボタンで全台の録画が始まり・止まり、iPhone ごとのファイルが 1 つのフォルダにできる。途中で 1 台が切れてもほかは止まらず、切れた分もあとで届く。1 台だけのときの画面・ファイルは今までと同じ |

## 11. やらないこと（今は）

- インターネット越しの公開、Android 版、120fps・高画質モード。

## 12. Apple Developer Program（有料）での署名

- 2026-11 に有料の Apple Developer Program に登録済み（チーム ID は `ios/Local.xcconfig` に書く。Git 管理しない）。実機に入れたアプリの署名（プロビジョニングプロファイル）は約 1 年有効。**7 日ごとの入れ直しは不要**。
- 無料時代の制限（自作アプリ 3 つまで、App ID は 7 日に 10 個まで）はなくなった。それでも Bundle ID は一度決めたら変えない。
- iPhone アプリの機能（カメラ・マイク・ローカルネットワーク・Bonjour・WebSocket）は Capabilities なしで動く。
- **使っているエンタイトルメント**（2026-12-01 から。Mac アプリだけ。6.2・6.3）: System Extension（`com.apple.developer.system-extension.install`、PC アプリ）と App Groups（`<Team ID>.im.yam.mado.desktop`、PC アプリと Mac のカメラ）、拡張の App Sandbox・`network.client`。Push、iCloud、Network Extension などはほかには使わない。新しく足すときは着手前に相談する。
- 開発を始めるとき: iPhone の「設定 → プライバシーとセキュリティ → デベロッパモード」をオン、Xcode に Apple ID でサインインして Team を選ぶ、iPhone の「設定 → 一般 → VPN とデバイス管理」で開発元を信頼する。
- 有料登録で可能になること: Mac のカメラ（4b。着手済み）、PC アプリの Developer ID 署名と公証（6.2。2026-12-02 に決めて着手済み。配る版は `npm run release`）、TestFlight / App Store 配布（iPhone アプリ。2026-11-30 に決定。13 章）。
- 証明書: 開発用は Apple Development、配る Mac アプリは Developer ID Application（キーチェーンに入れる。証明書・鍵・プロファイルは Git に入れない）。公証の資格情報は notarytool のキーチェーンプロファイル（6.2）。
- プロファイルが無料時代のまま残って有効期限が 7 日のときは、`~/Library/Developer/Xcode/UserData/Provisioning Profiles/` の該当ファイルを退避してから `-allowProvisioningUpdates` でビルドし直すと作り直される。

## 13. App Store 配布（2026-12-05）

- 2026-12-06 に 1.0 を App Store で公開（App ID 6842335041、https://apps.apple.com/jp/app/id6842335041）。サイトの紹介ページとダウンロードページに Apple 公式の App Store バッジ（`site/mado/img/appstore-badge-{ja,en}-{black,white}.svg`、画像は変えない）を置き、iPhone の Safari 向けに `apple-itunes-app` の meta を入れる。
- iPhone アプリ（Mado クライアント）を App Store で無料配信する（2026-11-30 決定）。PC アプリ（Mado サーバー）は App Store ではなく、サイト（`https://mado.yam.im/download/`）から .dmg で配る（6.1・6.2）。
- 輸出コンプライアンス: `ios/Mado/Info.plist` に `ITSAppUsesNonExemptEncryption` = NO。使う暗号は Apple の OS に入っているもの（CryptoKit。4.1）だけで、Apple の表では書類が不要（[Apple の説明](https://developer.apple.com/help/app-store-connect/reference/app-information/export-compliance-documentation-for-encryption/)）。App Store Connect で聞かれたら「標準の暗号を使う・OS 内のものに限る」で答える。最終判断は提出者。米国への年次の自己申告が別に要る場合があると Apple は書いている。
- App のプライバシー: 「データの収集なし」（映像・音声・端末名は利用者自身の PC にだけ送るので、Apple の言う「収集」にあたらない）。プライバシーマニフェストは `ios/Mado/PrivacyInfo.xcprivacy`（トラッキングなし・収集するデータなし。Required Reason API は UserDefaults = CA92.1、空き容量 = E174.1（空き 2 GB を切ったら録画を止める。3.2）、起動からの時間 = 35F9.1（`CACurrentMediaTime` で経過時間を測る。念のため））。Required Reason API を新しく使ったら追記する。`Mado/` の中にあるので XcodeGen が Copy Bundle Resources に入れる。
- 外部 SDK・解析・広告を入れない（入れると App のプライバシーの回答が変わる）。サイトの解析（site/README.md）はページだけで、アプリには入れない。
- App Store Connect の URL: サポート `https://mado.yam.im/#support`、プライバシーポリシー `https://mado.yam.im/#privacy`。問い合わせ先は `mado@yam.im`。
- 審査には公証済みの Mac アプリ（6.2、`https://mado.yam.im/download/`）とデモ動画が要る（iPhone だけでは動かないため）。
- バージョン: `MARKETING_VERSION`（最初は 1.0.0）。`CURRENT_PROJECT_VERSION`（ビルド番号）はアップロードのたびに 1 ずつ上げる（9.2）。アップロードの手順は `ios/README.md`。

## 14. 複数の iPhone の同時接続

見本は `docs/design/MadoMulti*.png`。本物の iPhone 2 台以上での動きは**未確認** (偽の iPhone で確かめた)。

### 14.1 つなぐ
- 同時に **4 台まで**。USB と Wi-Fi は混ぜてよい。経路の選び方 (USB 優先・切り替え) は iPhone ごとに今の規則のまま。同じ iPhone (`hello.id`) を二重に数えない。
- 鍵を持っている iPhone (4.1) は、4 台になるまで自動でつなぐ。順番は、録画・未送信が残っている iPhone → 有線 → 最後に使った順。
- 初めての iPhone は「iPhone を追加」で「つなぐ」を押す。Wi-Fi は 6 桁、有線は数字なし (4.1 と同じ)。ペアリングは**同時に 1 台ずつ**。そのあいだ、つながっている iPhone の映像と録画は止めない。
- 有線でつないだ iPhone は、今までと同じで自動でつなぐ (はじめてなら鍵を渡して覚える)。
- 5 台目はつながず、「つなげるのは4台までです」を出す。つながっている iPhone を自動で外さない。
- 「接続を切る」を押した iPhone は、Mado サーバーを開き直すか、もう一度「つなぐ」を押すまで自動でつながない。鍵は消さない。録画中・未送信ありのときは押せない。

- 接続の持ち方:
  - `hello` が来るまで、どの iPhone か分からないことがある。`hello.id` が同じ 2 本目は、新しい接続のほうを引き継いで 1 つにまとめる。
  - 切れた iPhone は、録画・未送信が残っていれば台数に数えたまま残す。無ければ 1 分で一覧から外す。
  - `data/native.json` の `target` と `targets` に Wi-Fi の接続先、`webcam` に通話・配信に映す iPhone の ID を覚える。

#### 画面とのやりとり (`/ws`)
- `hello` に `multi:true` を付けた画面だけが、iPhone の番号つきで受け取る。ライブ映像 (0x03) のヘッダー・`native-status`・`zoom-state` に `phone:<ID>` が付く。
- 付けない相手 (`vcam`・`?clean=1`・前の版・設定・コマンド) には、今までの形で 1 台だけを見せる。映像を受けるものは通話・配信に映す 1 台、ほかは録画中の 1 台か、いなければ最初の 1 台。
- `server` に `phones: [{id, connected, device, model, version, build, cameras, features, transport, webcam, busy}]` と `maxPhones`、`native.addable: [{id, name, via, usb | target}]` (「つなぐ」で加えられる iPhone)。
- 画面 → サーバー: `{type:"native-connect", target}` か `{type:"native-connect", usb}` は 1 台加える。`{type:"native-disconnect", phone}`、`{type:"webcam", phone}`。`zoom`・`dim`・`keyframe` は `phone` を付ける。付いていないものは 1 台のときだけ受ける。
- 断ったときの `error` の `key`: `err.maxPhones` (4 台)、`err.phoneBusy` (録画中・未送信あり)。

### 14.2 録画
- 録画ボタンは**つながっている全台**を開始・停止する。PC でも、どの iPhone で押しても同じ。
- 開始を押した時点でつながっている iPhone を、その 1 回 (テイク) のメンバーにする。始められない iPhone があっても残りは始め、「「手もと」は録画を始められませんでした」と理由を出す。
- **人が押した停止だけが全台に効く**。発熱・電話・空き容量などで 1 台が止まっても、ほかは続ける。
- 切れた iPhone は撮り続け、つながり直したら未送信分を送る (3.3)。切れているあいだに停止を押したら、つながり直したときに止める (今の動きを iPhone ごとに)。
- 切れている iPhone の停止ボタンは、その 1 台だけを止める (PC に届かないため)。届いてもほかへ広げない。
- 録画中に加わった iPhone は映像だけ出し、録画は自動で始めない。「録画に加える」でその 1 台だけ始める。
- 停止の確認は「3台の録画を止めますか？」。1 台のときの出し方は今と同じ。

- やりとり:
  - 画面 → サーバー `{type:"record", action:"start"|"stop"}` は全台。`phone` を付けると「録画に加える」(その 1 台だけ)。`action` は必ず書く。
  - PC → iPhone `{type:"record", action, take:{id, count}}`。iPhone は `take` を録画の `info` に入れて返す。全台へ同時に送り、返事を待たない。
  - iPhone のボタンは、2 台以上のとき `{type:"record-request", action, by:"user"}` を送り、PC が全台へ配る。1 秒返事がなければ、その iPhone だけ始める・止める。1 秒以内に続けて届いた開始は 1 回と数える。
  - 始められない iPhone は `{type:"record-failed", reason:"storage"}` を送る。5 秒たっても始まらない iPhone も知らせる (`err.recStart`・`err.recStartFull`)。
  - テイクは `data/takes.json` に覚える (新しい 50 回分)。サーバーを開き直しても、続きは同じフォルダの同じファイルに入る。

### 14.3 保存
- **2 台以上で始めた録画は、1 回ごとにフォルダを 1 つ**作る: `<開始時刻>/<iPhone の名前>_<解像度>_<fps>.mp4`。
- 1 台で始めた録画は、今と同じ場所・同じ名前。そこへあとから加わった iPhone は、同じ場所に同じ開始時刻 + 名前で保存する (書き込み中のファイルは動かさない)。
- ファイル名の iPhone の名前は、使えない文字と Windows の予約名 (`CON` など)・末尾の点と空白を直し、40 文字まで。空なら `iPhone`。同じ名前は `_2` を付ける。録画中に名前を変えても、そのファイルの名前は変えない。
- 一覧・表示・再開・`.json`・`fix-recording` は 1 段下のフォルダまで扱う (名前は `<フォルダ>/<ファイル>`。フォルダは開始時刻の形のものだけ)。`/api/open-folder` に `{name}` を付けると、その録画のフォルダを開く。保存先の外へ出るパスは断る。

### 14.4 時刻合わせ
- 全台で音声を録り、編集ソフトの「音で同期」を使ってもらうのが基本。
- 加えて、PC が iPhone ごとの時計のずれを測り、テイクの ID と、PC の時計にそろえた最初の映像の時刻を `.json` に書く。精度は**未確認**なので、画面やサイトで「ぴったり合う」と書かない。mp4 へのタイムコードは次の段階。

- 時計合わせ: PC が `{type:"clock", t}` を 5 回送り、iPhone は `{type:"clock", t, at}` を返す。往復が一番速かった回から、ずれ (iPhone − PC) を出す。つながった直後と 30 秒ごと。
- `.json` の `take`: `{id, count, phone, clockOffsetMs, rttMs, startedAtPc}`。`startedAtPc` は最初の映像の時刻を PC の時計に直したもの。1 台だけの録画には書かない。

### 14.5 設定
| | 項目 |
| --- | --- |
| **全台共通** | 録画の解像度・fps・形式・ビットレート・音声、手ぶれ補正、ライブ映像の画質 |
| **iPhone ごと** (iPhone の ID で覚える) | 使うカメラ・ズーム、ライト、画面を暗くする、**向き**、ビューアーの回転 |

- 向きを iPhone ごとにする理由: 真上から撮る 1 台だけ縦、のように置き方で変わるため。手ぶれ補正を共通にする理由: 画角が変わるので、そろっていないと編集で困るため。
- **選んだ画質を使えない iPhone は、その 1 台だけ使える中で一番近い画質に下げる**。ほかの iPhone と共通の設定は変えない。録画の行に「この iPhone は 4K · 30fps で録画します」と出す。
  - 近い順: 解像度を守って fps を下げる → 解像度を 1 段下げる。形式が使えなければ H.264。
  - 共通の画質は、つながっている 1 台でも使えれば選べる。どの iPhone でも使えないものは押せない。
- **発熱などで自動で下げたときも、その 1 台だけ**。共通の設定に書き戻さない。
- 共通の設定は、人が変えたときだけ PC に送る。つながっていないあいだに iPhone で変えた設定は、ほかの iPhone がもうつながっていれば共通の分は使わず (PC の今の値に合わせる)、iPhone ごとの分だけ使う。

- `data/config.json`: 共通の設定はこれまでどおり。iPhone ごとの分は `phones: {<ID>: {nativeDeviceId, zoom, torch, orientation}}`。はじめての iPhone には今の値を写す (2 台目からはライトを消しておく)。1 台だけのときは両方を同じ値にする。

#### 設定のやりとり
- iPhone → PC の `config` に `by` を付ける。`"user"` は人が変えたもので、`changed: ["fps", …]` の項目だけを使い、共通の項目はほかの iPhone にも送る。`"device"` は PC の設定を当てた結果や自動で下げた値で、iPhone ごとの項目だけを使う。
- `offline:true` は、つながっていないあいだに人が変えた分。ほかの iPhone がもうつながっていれば共通の項目は使わず、PC の今の値を送り返す。
- `by` の無い `config` (1.1.0 まで) は、1 台だけのときは全部、2 台以上のときは iPhone ごとの項目だけを使う。
- PC → iPhone の `config` には、変わった項目を `changed` で付ける (つながった直後は付けない = 全部)。変えた本人には送り返さない。
- `hello.features` の `"multi"` で、この形を知っている iPhone を見分ける。使える画質は `cameras[].modes`、形式は `caps.codecs`。
- 下げているあいだ、`status` に `limitedBy:"thermal"` と `limited:{resolution, fps}` が付く。画面には `server.phones[]` の `config` (その iPhone の設定) と `limited:{resolution, fps, by:"thermal"|"device"}` で届く。
- 熱で下げた iPhone は、人が画質を変えるまで下げたまま。2 台以上のとき「1080p・30fpsに下げる」を押しても、その 1 台だけ。
- `setConfig` の iPhone ごとの項目には `phone` を付ける。付いていないものは 1 台のときだけ受ける。
- PC → iPhone: `{type:"group", count, recording, webcam}`。つながっている台数・録画中の台数・通話・配信に映っているか。変わったときだけ送る。

### 14.6 PC の画面
- **1 台のときは今の画面のまま**。「並べる」や「通話・配信に映す」も出さない。追加の入口だけ、接続の表示「✓ …のiPhone · USB」を押すと出る。
- 2 台以上: 「1台を大きく」(既定) か「並べる」(2×2)。右上で切り替え、選んだ方を覚える。
- 「1台を大きく」では、大きい映像の下に全台を小さく並べる。狭い窓では横に流す。
- 映像を押すと、その iPhone が**操作する iPhone** (太い枠)。下のバー (ズーム・前後切り替え・ライト・画面を暗くする・回転・全画面) はその 1 台に効き、左端に名前を出す。
- 名前を押すと「名前を変える」「iPhone に名前を表示」「接続を切る」。「iPhone に名前を表示」は、その iPhone の画面に名前を大きく 3 秒出す (どれがどれか見分けるため)。
- 切断 (ぼかし + 「再接続中…」) は映像ごと。
- 録画カードは iPhone ごとに 1 行 (名前・サイズ・未送信)。止めたあとは、その 1 回のファイルを並べる。「フォルダを開く」はそのテイクのフォルダを開く。画質カードには「3台共通」。
- 「iPhone を追加」には見つかった iPhone の名前と USB / Wi-Fi、「つなぐ」だけ。1 台も見つからないときだけ「ケーブルでつなぐか、同じ Wi-Fi で Mado を開く」。説明の一言は足さない。
- キー: Shift+1〜4 = iPhone を選ぶ、G = 並べ方、W = 通話・配信に映す。1〜4・+・−・0 はズームのまま。
- コマンド `mado`: 2 台以上のとき `record`・`stop` は全部、`zoom`・`camera`・`light` は操作する iPhone。`--iphone 机の上` で 1 台を選び (`record`・`stop` には付けられない)、`status` は全部を並べる。
- ホイールと 2 本指のズーム: **操作する iPhone の映像の上だけ**で効く。ほかの映像の上では何もしない (選んでいない iPhone の画角を、うっかり変えないため)。
- メニューバー: 「iPhone 3台」。どれか録画中なら赤。
- 1 台だけで、通話・配信に映す相手がその 1 台でないときは、「通話・配信に映す」を出す (切れた前の相手から替えられるように)。
- 録画ボタンで止めるときも、2 台以上を録画していれば確認を出す。
- やりとり (画面 → サーバー):
  - `{type:"view", big:<ID>|null, phone:<ID>}`: 大きく出している iPhone (「並べる」なら `null`) と、操作する iPhone。サーバーは最後の `phone` を `server.selected` に入れ、`mado` が使う。
  - `{type:"set-name", phone, name}` と `{type:"identify", phone}`: サーバーは名前の前後の空白と改行を除き、40 文字までにして、その iPhone に `phone` なしで送る。iPhone は名前を自分の設定に入れ、`hello` を送り直す。
- `mado` は `multi:true` で入る。`status --json` は 2 台以上で `iphones: […]`、`stop --json` の `files` には `iphone` (名前) が付く。`stop` は全台のファイルを待つ。始まらなかった iPhone は `notStarted`。

### 14.7 ライブ映像と、通話・配信に映す iPhone
- 小さく出している映像は `720p30`。**下げるのは送る映像だけで、カメラの形式は変えない** (選ぶたびに映像が一瞬止まるため)。「並べる」では全部 `720p30`。
- 「通話・配信に映す」は、Zoom・FaceTime などの通話アプリ (Mac のカメラ「Mado」) と OBS に出す 1 台を選ぶこと。英語は "Show in calls & streams"、出ているときは "In calls & streams"、小さい映像の印は「通話・配信」/ "Calls & streams"。
- 通話・配信に映している iPhone の映像は下げない。
- 「操作する iPhone」と「通話・配信に映す iPhone」は別。変わるのは「通話・配信に映す」(出ているときは「通話・配信に表示中」) を押したときだけ。
- **通話・配信に使われているあいだは、切れても別の iPhone に自動で替えない** (見せるつもりのない映像を出さないため。ぼかし、または未接続のときの画面 (6.5) を出す)。使われていないときに相手がいなければ、最初につながった iPhone にする。
- Mac のカメラ「Mado」と OBS 用の `?clean=1` は 1 つのまま、選んだ 1 台を出す。
- PC → iPhone `{type:"preview", enabled, size:"full"|"small"}`。`small` は 720p30。どの画面でも大きく出していない iPhone が `small`、どの画面にも通話・配信にも出していない iPhone は `enabled:false`。

### 14.8 iPhone の画面
- 1 台だけのときは今のまま。
- 2 台以上: 上に「正面 · ほかに2台」(録画中は「正面 · 3台で撮影中」)、ボタンは「3台で録画」「3台の録画停止」。通話・配信に映っている 1 台には「通話・配信に表示中」。
- 設定の共通の項目の見出しに「3台共通」。向きは iPhone ごとなので「この iPhone」に移す。
- 録画ボタンに台数が入りきらなければ、台数を外す。
- 「iPhone に名前を表示」が届いたら、名前を大きく 3 秒出す。黒画面なら、そのあいだだけ明るさを戻す。
- 切れているあいだは台数の表示を消し、ボタンは「録画停止」に戻す。

### 14.9 気をつけること
- 4K60 は 1 台 約 70Mbps、3 台で約 210Mbps。何台まで安定するかは**未確認** (実機で測って決める)。
- `/viewer?iphone=<IP>` は「その IP につなぐ」で使用中。iPhone を選ぶ URL には `cam=<iPhone の ID>` を使う。

### 参考にしたもの
- [Final Cut Pro の Live Multicam](https://support.apple.com/guide/final-cut-pro-ipad/dev001f44ba3/ipados): 4 台まで、どれで押しても全台が録画、設定は共通 + 1 台ごとの調整、使えない設定は一番近いものに。
- [Blackmagic Camera の複数台表示](https://www.provideocoalition.com/blackmagic-adds-remote-controlling-and-monitoring-multiple-iphones-to-the-blackmagic-camera-app/): 並べて見て、まとめても 1 台ずつでも操作できる。
