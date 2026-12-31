# docs/design

claude.ai のキャンバス「Mado デザイン」から書き出した画像。2026-11-28 書き出し。
正はキャンバス (https://claude.ai/artifact/37VF2BQX9eoK8mmSH69ix9)。画面を変えたらここも差し替える。

- 映像の部分はダミーの枠。数値・ファイル名・IP は仮の値。
- 画像は実寸より大きく書き出している (iPhone 画面は 390×844pt を約 1.7 倍)。寸法は SPEC 7 章のトークンを正とする。
- スクロールする画面 (設定・PC ビューアー) は、最初に見える範囲だけ写っている。続きの項目は SPEC 8.3 / 9 章を見る。

## iPhone アプリ

| ファイル | 画面 | フェーズ |
| --- | --- | --- |
| MadoLaunch.png / MadoLaunchDark.png | 起動画面 | 1 |
| MadoPermission.png | はじめての許可 | 1 |
| MadoDenied.png | カメラが使えない | 1 |
| MadoConnect.png / MadoConnectDark.png | 接続待ち | 1 |
| MadoCameraIdle.png | 撮影画面・待機中 | 1 |
| MadoCamera.png / MadoCameraDark.png | 撮影画面・録画中 | 1 |
| MadoCameraLost.png | 撮影画面・再接続中 | 1 |
| MadoDim.png | 黒画面 | 1 |
| MadoSettings.png / MadoSettingsDark.png | 設定 | 2b (フェーズ 1 は解像度・fps・形式だけ) |
| MadoCameraHot.png | 撮影画面・発熱 | 2b |
| MadoWelcome.png | ようこそ | 2b |
| MadoGuide.png / MadoGuideWindows.png | 使い方 (Mac / Windows) | 2b |
| MadoRecIndicator.png (下段) | 録画中のフチ・黒画面の点 | 5a |

## PC

| ファイル | 画面 | フェーズ |
| --- | --- | --- |
| MadoViewer.png / MadoViewerDark.png | ビューアー・録画中 (旧。右に 4 枚のカード) | 2 |
| MadoViewerWaiting.png | ビューアー・接続待ち | 2 |
| MadoServerApp.png | Mado の画面とメニューバー / トレイ | 5a |
| MadoRecIndicator.png (上段) | メニューバーの録画表示 (未接続・接続中・録画中・切断中) | 5a |
| MadoViewerSimple.png / MadoViewerSimpleDark.png | ビューアー・録画中 (右は録画と画質の 2 枚。今のメイン画面) | 5a のあと |
| MadoRecCard.png | 録画カードの録画中・待機中 | 5a のあと |
| MadoViewerLost.png | 切断したとき (最後のフレームをぼかして「再接続中…」) | 5a のあと |
| MadoSettingsWindow.png | 設定ウィンドウ (録画 / ライブ映像 / この PC) | 5a のあと |
| MadoViewerSimpleEn.png | ビューアーの英語版 (参考。英語対応は次の作業) | — |
| MadoMacCamera.png | Mac のカメラ (Camera Extension): 設定ウィンドウ「この PC」の「Mac のカメラ」の行と状態 (入れる前・許可待ち・使える・使用中・使えない)、ほかのアプリに映るもの (16:9、文字なし: ライブ映像・縦向きは左右を黒・切断中はぼかし・待っているときはマーク)、カメラの一覧 (例: Zoom)。SPEC 6.3 | 4b |

## ペアリング (SPEC 4.1)

| ファイル | 画面 | フェーズ |
| --- | --- | --- |
| MadoPairingIphone.png | 接続待ちの 6 桁・有線で保存したとき・設定の「保存したPC」 | 6.5 |
| MadoPairingPc.png | 6 桁の入力・設定の「保存した iPhone」 | 6.5 |
| MadoPairingPcWrongDark.png | 6 桁が違ったとき (ダーク) | 6.5 |

## Windows の USB (SPEC 6.1)

| ファイル | 画面 | フェーズ |
| --- | --- | --- |
| MadoUsbDriverNotice.png | Apple Devices が無いとき (接続待ちの USB の行・設定の「USB で使う」) | 6.8 |

## Liquid Glass (iPhone。SPEC 7.1・8)

レンズの並びと「使うカメラ」は `MadoZoomPhone.png` が新しい (0.5×・1×、背面・前面だけ)。

| ファイル | 画面 | フェーズ |
| --- | --- | --- |
| MadoGlassCamera.png | 撮影画面 (録画中・待機中・明るい映像) | 6.7 |
| MadoGlassLost.png | 接続が切れたとき | 6.7 |
| MadoGlassSettings.png | 設定 (小さく開いたとき・広げたとき・ダーク) | 6.7 |

## ズーム (SPEC 3.1・9)

| ファイル | 画面 | フェーズ |
| --- | --- | --- |
| MadoZoomPhone.png | iPhone の撮影画面 (いつもの・2 本指・ズームしたあと) と設定 | 6.6 |
| MadoQualityPhone.png | iPhone の撮影画面の画質ボタン (いつもの・押したとき・録画中) | SPEC 8.1 |
| MadoZoomPc.png | PC の操作バーとズーム中 | 6.6 |

## ガイド線と水平 (SPEC 8.1・9)

| ファイル | 画面 | フェーズ |
| --- | --- | --- |
| MadoGuidesPhone.png | iPhone の撮影画面 (中央と水平・3分割・黄金比) | SPEC 8.1 |
| MadoDeviceFixes.png | iPhone の画質のパネル (すべるスイッチ) と、水平の新しい出方 (上の画像より新しい) | SPEC 8.1 |
| MadoGuidesPc.png | PC の画面 (中央) と、PC・iPhone の設定 | SPEC 9 |

## 複数の iPhone・つながっていないときの画面 (2026-12-31)

| ファイル | 中身 | SPEC |
| --- | --- | --- |
| MadoMultiPcFocus.png / MadoMultiPcGrid.png | PC の画面「1台を大きく」「並べる」 | 14.6 |
| MadoMultiPcLost.png | 1 台が切れたとき・あとから加わった 1 台 | 14.6 |
| MadoMultiPcAdd.png | 「iPhone を追加」 | 14.6 |
| MadoMultiPhoneIdle.png / MadoMultiPhoneRec.png | iPhone の撮影画面 (待機中・録画中) | 14.8 |
| MadoStandby.png | iPhone がつながっていないときの画面 (設定と、通話・配信に映るもの) | 6.5 |

## アイコン

| ファイル | 中身 |
| --- | --- |
| MadoIcon.png | アイコンのデザイン一覧 (参考) |
| icon/AppIcon-light.png / -dark.png / -tinted.png | AppIcon 用 1024×1024 (角丸なし・透過なし)。Asset Catalog にそのまま入れる |
| icon/logo-mark-light.svg / -dark.svg | アプリ内ロゴ (線 7)。SwiftUI では Shape で描くか、SVG を PDF にして Asset Catalog に入れる |
| icon/*.svg | 上の PNG の元データ |
