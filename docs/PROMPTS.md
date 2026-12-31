# Claude Code への指示文

過去のフェーズの記録。今の仕様は `docs/SPEC.md`。

各フェーズの開始時に、下の文を Claude Code にそのまま貼る。
始める前に **Shift+Tab でプランモード**にして、計画を確認してから実行させる。
1 フェーズ = 1 セッションが目安。終わったらコミットして `/clear` する。

---

## フェーズ 0: 準備 (モデル: Sonnet) ※済んでいれば飛ばす

```
このリポジトリは Mado (旧称 iPhone Cam Relay) です。CLAUDE.md と docs/SPEC.md を読んでください。
まず名前を Mado に統一してください (package.json の name を mado に、画面の表示名・README・サーバーの起動メッセージの「iPhone Cam Relay」を「Mado」に。英字で統一)。
git の初期化と .gitignore の整備 (node_modules, recordings, data, cert, ios/*.xcodeproj, ios/Local.xcconfig, DerivedData, desktop/target) をして、
最初のコミットを作ってください。
そのうえで、私の Mac にフェーズ 1 に必要な道具 (Xcode, xcodegen, ffmpeg) が揃っているか確認し、
足りないものはインストール方法を教えてください (勝手にインストールしないこと)。
```

## フェーズ 1: iPhone アプリ最小版 + PC で録画を受け取る (モデル: Opus)

貼る前に: claude.ai から受け取った `CLAUDE.md`・`docs/SPEC.md`・`docs/PROMPTS.md`・`docs/design/` をリポジトリに上書きコピーしておく。
私がやること: Xcode に Apple ID でサインイン、iPhone のデベロッパモードをオン、`ios/Local.xcconfig` に Team ID と Bundle ID を書く (Claude Code が例ファイルを作る)。

```
docs/SPEC.md のフェーズ 1 を実装してください。目標は「iPhone と Mac を Wi-Fi でつなぎ、iPhone で撮った録画が Mac に mp4 として届く」ところまでです。
関係する章: 2 (構成・名前), 3.1〜3.3, 3.5 の Wi-Fi 部分, 4 (kind 0x01/0x02 と hello/status/rec-end/config/record/ack), 5, 7, 8 (フェーズ 1 の画面だけ), 12。

[iPhone アプリ]
- ios/ に XcodeGen で Mado アプリを作る (iOS 17+, SwiftUI, ターゲットとスキームは Mado)。Team ID と Bundle ID は ios/Local.xcconfig から読む。ios/Local.xcconfig.example を作り、本物は私が作る。
- Capabilities は追加しない (SPEC 12)。署名は `ios/Local.xcconfig` の Team ID で行う。Info.plist に NSCameraUsageDescription, NSMicrophoneUsageDescription, NSLocalNetworkUsageDescription, NSBonjourServices (_mado._tcp) を入れる。
- カメラ: SPEC 3.1。機種で見つかったレンズだけを出す。解像度 720p/1080p/4K × 24/30/60fps、手ぶれ補正は既定オフ、実際に効いた値を status で返す。
- 録画: SPEC 3.2・3.3。AVAssetWriter の fMP4 断片を seq 付きで送り、ack まで保持 (メモリ 256MB を超えたら tmp/ へ)。接続が切れても録画は続け、つながり直したら未 ack 分から送る。アプリ起動時に tmp/ の残りを処理する。空きが 2GB を切ったら止める。
- 通信: NWListener で ws://:8765 を待ち受け、Bonjour で _mado._tcp を告知する (SPEC 4)。
- 画面: docs/design/README.md で「フェーズ 1」の画面だけを、画像どおりに作る (起動画面, はじめての許可, カメラが使えない, 接続待ち, 撮影画面の 待機中/録画中/再接続中, 黒画面)。設定は解像度・fps・形式だけの簡易版でよい。ライト/ダークは端末に従う。色は SPEC 7.1。ようこそ・使い方・発熱・ライト・共有はフェーズ 2b なので作らない (ボタンも置かないか、無効表示)。
- アプリアイコン: docs/design/icon/AppIcon-{light,dark,tinted}.png を Asset Catalog の AppIcon (Any/Dark/Tinted) に入れる。
- 録画の開始と停止は、この段階では iPhone の撮影画面のボタンで行う。

[サーバー]
- server.js にネイティブカメラへの接続を追加する。接続先は環境変数 NATIVE_CAMERA=192.168.x.x:8765 と、今のビューアーに足す IP 入力欄 (見た目は今のままでよい。新デザインはフェーズ 2)。
- 録画断片 (kind 0x01/0x02) を受け取り、既存の createRecording / finalizeRecording / ffmpeg 再 mux を流用して保存し、ack を返す。重複 seq は捨てる。
- 録画の設定 (config) は data/config.json に保存し、iPhone とやりとりする形だけ作っておく。
- (当時は「Web 版 (public/camera.*) を壊さない」としていた。Web 版は 2026-11-30 に廃止。SPEC 2 章)

[やらないこと]
- プレビュー映像・ブラウザからの操作 (フェーズ 2)、USB (フェーズ 3)、Tauri (フェーズ 5)。

[確認]
- xcodebuild でビルドが通るところまで確認する。サーバー側は、iPhone の代わりに断片を送る小さなテスト (node スクリプト) で、受信・ack・重複・再接続後の再送・mp4 の生成を確認する。
- 実機で確かめていないことは「未確認」と書く。
- 最後に、私が実機で確認する手順を箇条書きで出す。含めること: Local.xcconfig の書き方、ビルドと devicectl でのインストール、初回のデベロッパモードと「VPN とデバイス管理」での信頼、PC 側の起動コマンド、確認すること (超広角で 1080p60 と 4K30 を各 1 分録画して再生できるか、4K60 を試した結果、録画中に Wi-Fi を 10 秒切って戻して欠けないか、送り終えたあと iPhone の tmp が空か、未送信量の動き)。
```

## フェーズ 2: プレビュー + ブラウザ操作 + 新しい PC ビューアー (モデル: Opus)

```
docs/SPEC.md のフェーズ 2 を実装してください。関係する章: 3.4, 4, 5, 7, 9。
- iPhone: VTCompressionSession で H.264 の低遅延プレビュー (SPEC 3.4)。送信が詰まったら古いフレームを捨てる。
- サーバー: kind 0x03 をビューアーへ中継する。ビューアーからの config / record / keyframe を iPhone へ転送する。iPhone で変えた config もビューアーに配る (設定は iPhone と PC で 1 つを共有、録画中は変更不可)。?iphone=<IP> で開かれたらその IP に接続する。
- ビューアー: docs/design/MadoViewer*.png と SPEC 9 章のとおりに作り直す (Kasane すみ、prefers-color-scheme でライト/ダーク)。WebCodecs で表示し、遅延の目安を出す。ライトのボタンも iPhone と状態を共有する。Webカメラ用の画面 (今の ?clean=1) は残す。
- カメラ切り替えで録画を分けない (純正カメラのようにシームレスに): 背面レンズ同士は builtInDualWideCamera / builtInTripleCamera を 1 台として使い、videoZoomFactor (超広角 0.5× / 広角 1× / 望遠 2×) で切り替えて同じファイルで続ける。前面⇄背面も解像度・fps が同じなら同じファイルで続ける (切り替え中の短い空白は可)。part を分けるのは解像度・fps・形式を変えたときと、切り替え先で同じ形式が使えないときだけ。iPhone 11 の自動切替カメラで 4K60 が使えるか確かめて結果を報告する。SPEC 3.1・3.2 も同じコミットで更新する。
- 撮影情報の記録: (1) mp4 にファイル単位のメタデータを入れる (機種・アプリ名とバージョン・撮影日時・開始時のレンズ名と焦点距離 (35mm 換算)・解像度・fps・コーデック)。ffmpeg の再 mux で消えないようにする (-movflags use_metadata_tags など)。(2) 録画ごとに同じ名前の .json をサーバーに保存し、時系列で記録する: レンズの切り替えとズーム倍率、ISO・シャッター速度・ホワイトバランス・フォーカス位置 (変化したとき、または 1 秒ごと)、手ぶれ補正・向き、接続の切断と再接続、発熱状態。iPhone からは status に載せるか専用メッセージで送る (SPEC 4 に追記)。位置情報は記録しない。ビューアーの「録画したファイル」から json も保存できるようにする。SPEC 3.2 に追記する。
実機で私が確認するので、確認手順と、見てほしい数値 (遅延・fps・未送信量) を最後に出してください。録画の向き (横向きでどちら向きに持っても正立するか) も確認項目に入れてください。
```

## フェーズ 2b: iPhone の残りの画面 (モデル: Sonnet)

```
docs/SPEC.md のフェーズ 2b を実装してください。関係する章: 3.1 (ライト・発熱), 3.5, 8。
docs/design/README.md で「2b」の画面 (ようこそ, 使い方 Mac/Windows/Linux, 設定の全項目, 発熱, ライト, 接続待ちの共有ボタン) を画像どおりに作り、
初回の流れ (起動画面 → ようこそ → 許可 → 接続待ち) を入れてください。設定の「この iPhone の名前」は hello.device で送ります。
使い方の「ダウンロードリンクを送る」の URL は、まだ配布ページがないので定数にして TODO を書いてください。
- PC ビューアーの全画面: 全画面ボタン (またはブラウザーの全画面) にしても、操作できるようにする。映像を表示している要素ではなく、映像と操作バーを包む要素を requestFullscreen する。全画面中はマウスを動かすと映像の下に操作バー (カメラ切替・ライト・画面を暗くする・回転・全画面解除・録画開始/停止) と録画中バッジ・未送信量が重なって出て、3 秒動かさないと消える。録画中は録画バッジだけ常に表示する。キーボード: R = 録画開始/停止 (誤操作防止のため停止は確認を出すか長押し)、F = 全画面の切替、L = ライト、1〜4 = カメラ切替、Esc = 全画面解除。入力欄にフォーカスがあるときはショートカットを無効にする。SPEC 9 章に追記する。
- レンズ切り替えをなめらかに: 背面レンズ同士 (超広角⇄広角、Pro は望遠も) を切り替えるとき、videoZoomFactor を一気に変えるのではなく ramp(toVideoZoomFactor:withRate:) で約 0.5 秒かけてズームする (0.5×→1× なら rate 2 前後。見た目で調整)。iPhone と PC のどちらから切り替えても同じ動きにする。ズーム中もフレームは途切れさせず、録画も同じファイルで続ける。途中で別のレンズを押されたらそこから向きを変える。設定に「レンズ切り替え: なめらか / すぐ」を置き、既定はなめらか。前面⇄背面は対象外。SPEC 3.1 に追記する。
```

## フェーズ 3a: USB 直結 (iproxy) (モデル: Sonnet)

```
docs/SPEC.md のフェーズ 3a を実装してください。
サーバーに USB モード (環境変数 NATIVE_USB=1、またはビューアーの切替) を追加し、iproxy 8765 8765 を子プロセスで起動して
ws://127.0.0.1:8765 に接続します。iPhone の抜き差しで自動的につなぎ直してください。接続バッジに「USB」と出してください。
iproxy が無い場合は、OS ごとのインストール方法を表示してください。
```

## フェーズ 3b: usbmuxd 直接 (モデル: Opus)

```
docs/SPEC.md のフェーズ 3b を実装してください。iproxy を使わずに、Node から usbmuxd (plist プロトコル) に直接接続して、
iPhone の 8765 番ポートに TCP でつなぎます。lockdown で DeviceName を読んで接続バッジに出してください (SPEC 3.5)。
外部パッケージを使う場合は候補と理由を先に提示して、私の許可を取ってください。
```

## フェーズ 4a: OBS で Web カメラ化 (モデル: Sonnet)

```
docs/SPEC.md のフェーズ 4a として、Webカメラ用の画面を OBS のブラウザソースで使い、OBS の仮想カメラで
Zoom/Discord に映すまでの手順を README に追記してください。音声を渡す方法 (Mac の BlackHole など) も書いてください。
Webカメラ用の画面で、遅延が最小になるよう不要な処理が動いていないかも確認してください。
```

## フェーズ 5a: PC アプリ化 (Tauri、Mac) (モデル: Opus)

```
docs/SPEC.md のフェーズ 5a を実装してください。関係する章: 6, docs/design/MadoServerApp.png。
desktop/ に Tauri のアプリを作り、Node サーバーを単体実行ファイルにして sidecar として同梱します。
窓には http://localhost:8080/ を表示し、窓を閉じてもメニューバーに残してください (窓を開く / ブラウザーで開く / ログイン時に起動 / 終了、録画中の終了は確認)。
まず私の Mac (Apple シリコン) 向けの .dmg を署名なしで作るところまで。Tauri や単体実行化の道具を入れる前に、何を入れるか一覧で見せて許可を取ってください。
```

## フェーズ 5b: 3 OS の自動ビルド (モデル: Sonnet)

```
docs/SPEC.md のフェーズ 5b として、GitHub Actions でタグを付けたら Mac (.dmg)・Windows (.msi/.exe)・Linux (.AppImage/.deb) をビルドして Releases に置くワークフローを作ってください。署名はしません。
Windows と Linux で USB に必要なもの (Apple Devices / usbmuxd) が無いときにアプリ内で案内が出ることも確認してください。
```

---

## 困ったとき

- 実機でおかしい: 症状 + サーバーのログ + ビューアーのスクショ を貼って「原因の仮説を 3 つ出して、確かめ方から提案して」と頼む。
- アプリが開かない: 有料チームなら約 1 年は失効しない。署名が切れたときは「iOS アプリをビルドして実機に入れ直して」と頼む (設定は消えない)。
- UI を変えたい: claude.ai のプロジェクトでデザインを決め、画像を docs/design/ に置いてから「docs/design/xxx.png に合わせて」と頼む。
- 迷走しはじめた: `/clear` して「SPEC のフェーズ N の続き。今の状態は git log と git diff を見て」から始め直す。
