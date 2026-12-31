# 英語の訳の一覧

`node tools/strings-en.js` で作り直す。訳を直すときは元のファイル (各節の見出し) を直してから作り直す。

## PC の画面 (public/strings.js)

| キー | 日本語 | English |
| --- | --- | --- |
| `settings` | 設定 | Settings |
| `conn.waiting` | 接続待ち | Waiting |
| `conn.reconnecting` | 再接続中… | Reconnecting… |
| `conn.via` | {name} · {via} | {name} · {via} |
| `stage.waitingVideo` | 映像を待っています… | Waiting for video… |
| `stage.insecure` | この開き方では映像を出せません。Mado サーバーを動かしている PC で開いてください (http://localhost:8080/)。 | Video can't be shown when opened this way. Open it on the computer running Mado Server (http://localhost:8080/). |
| `stage.noWebcodecs` | このブラウザでは映像を表示できません（WebCodecs 非対応）。Chrome・Edge・Safari の新しい版で開いてください。 | This browser can't show the video (no WebCodecs). Use a recent Chrome, Edge, or Safari. |
| `stage.decodeError` | 映像を表示できません: {err} | Can't show the video: {err} |
| `stage.hot` | 高温です | Too hot |
| `stage.rec` | 録画中 {t} | REC {t} |
| `stage.pending` | 未送信 {n} | Pending {n} |
| `wait.title` | iPhone で Mado を開く | Open Mado on your iPhone |
| `wait.titleConn` | 映像を待っています | Waiting for video |
| `wait.usb` | USBケーブルでつなぐ | Connect with USB |
| `wait.usbOn` | USB でつながっています | Connected via USB |
| `wait.usbDisabled` | このPCでは USB を使わない設定です | USB is turned off on this computer |
| `wait.wifi` | 同じWi-Fiでつなぐ | Connect over Wi-Fi |
| `wait.wifiOn` | Wi-Fi でつながっています | Connected via Wi-Fi |
| `wait.connect` | つなぐ | Connect |
| `wait.enterIp` | IPアドレスを入力 | Enter IP Address |
| `wait.connecting` | {ip} につないでいます… | Connecting to {ip}… |
| `wait.ipLabel` | iPhone の IPアドレス | iPhone IP address |
| `zoom.out` | 縮小 | Zoom Out |
| `zoom.reset` | 1×に戻す | Reset to 1× |
| `zoom.in` | 拡大 | Zoom In |
| `bar.flip` | 前面と背面を切り替え | Switch Between Front and Back |
| `bar.switching` | 切り替え中 | Switching… |
| `bar.torch` | ライト (L) | Light (L) |
| `bar.torchHot` | 高温のためライトは使えません | Light isn't available while too hot |
| `bar.torchNone` | このカメラにライトはありません | This camera has no light |
| `bar.dim` | iPhone の画面を暗くする | Turn iPhone screen off |
| `bar.rotate` | 表示を回転（録画には影響しません） | Rotate view (doesn't affect recording) |
| `bar.full` | 全画面 (F) | Full Screen (F) |
| `bar.exitFull` | 全画面を解除 (F・Esc) | Exit Full Screen (F · Esc) |
| `bar.recStart` | 録画開始 | Record |
| `bar.recStop` | 録画停止 | Stop |
| `bar.recTitle` | 録画開始 / 停止 (R) | Record / Stop (R) |
| `confirm.stop` | 録画を止めますか？ | Stop recording? |
| `confirm.yes` | 止める (R) | Stop (R) |
| `confirm.no` | 続ける (Esc) | Continue (Esc) |
| `rec.title` | 録画 | Recording |
| `rec.writing` | 書き込み中 | Writing… |
| `rec.saved` | 保存しました | Saved |
| `rec.gap` | 途中で {n} 秒抜けています | {n} s missing before this file |
| `rec.reveal` | 表示 | Show |
| `rec.none` | まだありません | Nothing yet |
| `rec.got` | PCに届いた分 | Received |
| `rec.amount` | {got}・未送信 {pending} | {got} · pending {pending} |
| `rec.openFolder` | フォルダを開く | Open Folder |
| `rec.files` | 録画したファイル | Recordings |
| `rec.download` | 保存 | Save |
| `rec.onlyHere` | フォルダはこの PC で開いたときだけ開けます | The folder can only be opened on this computer |
| `rec.revealFail` | ファイルを表示できませんでした | Couldn't show the file |
| `q.title` | 画質 | Quality |
| `q.rec` | 録画 | Recording |
| `q.live` | ライブ映像 | Live video |
| `q.locked` | 録画中は録画の画質を変えられません | Recording quality can't be changed while recording |
| `q.liveLocked` | 録画中は 4K30 にできません | 4K30 isn't available while recording |
| `q.liveNow` | いまは {q} | Now {q} |
| `live.backWired` | 有線にすると {q} に戻ります | Back to {q} when wired |
| `live.backRecEnd` | 録画が終わると {q} に戻ります | Back to {q} after recording |
| `live.backWiredIdle` | 有線で録画していないときに {q} に戻ります | Back to {q} when wired and not recording |
| `live.backCool` | iPhone が冷えると {q} に戻ります | Back to {q} when iPhone cools down |
| `tab.rec` | 録画 | Recording |
| `tab.live` | ライブ映像 | Live video |
| `tab.pc` | この PC | This Computer |
| `s.resolution` | 解像度 | Resolution |
| `s.fps` | フレームレート | Frame rate |
| `s.codec` | 保存の形式 | Format |
| `s.codecHevc` | HEVC（容量が小さい） | HEVC (smaller files) |
| `s.codecH264` | H.264（互換性が高い） | H.264 (more compatible) |
| `s.bitrate` | ビットレート | Bitrate |
| `s.auto` | 自動 ({n}Mbps) | Auto ({n} Mbps) |
| `s.autoAbout` | 自動 (約{n}Mbps) | Auto (~{n} Mbps) |
| `s.mbps` | {n} Mbps | {n} Mbps |
| `s.orientation` | 向き | Orientation |
| `s.landscape` | 横 | Landscape |
| `s.portrait` | 縦 | Portrait |
| `s.lens` | レンズ切り替え | Lens switch |
| `s.lensSmooth` | なめらか | Smooth |
| `s.lensInstant` | すぐ | Instant |
| `s.stab` | 手ぶれ補正 | Stabilization |
| `s.stabSub` | オフで画角が広く | Off for a wider view |
| `s.audio` | 音声 | Audio |
| `s.obsUrl` | OBS に入れる URL | URL for OBS |
| `s.obsNote` | OBS のブラウザソースに入れて「仮想カメラ開始」 | Add it as a Browser Source in OBS, then Start Virtual Camera |
| `s.standby` | iPhone がつながっていないとき | When no iPhone is connected |
| `s.sbMark` | マーク | Mark |
| `s.sbImage` | 画像 | Image |
| `s.sbGreen` | グリーンバック | Green screen |
| `s.sbChange` | 画像を変える | Change Image |
| `s.sbBad` | この画像は使えません | Can't use this image |
| `s.guide` | ガイド線 | Guide lines |
| `guide.off` | オフ | Off |
| `guide.center` | 中央 | Center |
| `guide.thirds` | 3分割 | Thirds |
| `guide.golden` | 黄金比 | Golden ratio |
| `s.copy` | コピー | Copy |
| `s.copied` | コピーしました | Copied |
| `s.copyFail` | コピーできませんでした。URL を選んでコピーしてください | Couldn't copy. Select the URL and copy it. |
| `s.lan` | ほかの PC からも開く | Open from Other Computers |
| `s.lanSub` | オンにすると、同じ Wi-Fi の人が操作でき、録画も見られます | Anyone on the same Wi-Fi can control Mado and view recordings |
| `s.recDir` | 保存先 | Save to |
| `s.change` | 変更 | Change |
| `s.locked` | 録画中は変えられません | Can't be changed while recording |
| `s.login` | ログイン時に起動 | Open at Login |
| `s.vcam` | Mac のカメラ | Mac Camera |
| `vcam.none` | 入っていません | Not installed |
| `vcam.noneSub` | Zoom や FaceTime で使えるカメラ | A camera for Zoom and FaceTime |
| `vcam.install` | 入れる | Install |
| `vcam.waiting` | 許可を待っています | Waiting for approval |
| `vcam.waitingSub` | システム設定で「許可」を押してください | Click "Allow" in System Settings |
| `vcam.openSettings` | システム設定を開く | Open System Settings |
| `vcam.enabled` | 使えます | Ready |
| `vcam.inUse` | 使用中 | In use |
| `vcam.listed` | Zoom や FaceTime のカメラで「Mado」を選ぶ | Choose "Mado" as the camera in Zoom or FaceTime |
| `vcam.uninstall` | 外す | Remove |
| `vcam.outside` | 使えません | Not available |
| `vcam.outsideSub` | Mado を「アプリケーション」に入れてください | Move Mado to the Applications folder |
| `vcam.error` | Mac のカメラ: {err} | Mac Camera: {err} |
| `s.close` | 閉じる | Close |
| `s.hot` | 高温のため 4K・60fps は使えません | 4K and 60fps are unavailable while too hot |
| `warn.unsupported` | {cam}では {mode} は使えません。 | {mode} isn't available on {cam}. |
| `warn.actual` | 実際は {mode} で撮っています。 | Actually recording at {mode}. |
| `s.lang` | 言語 | Language |
| `lang.auto` | 自動 | Automatic |
| `lang.ja` | 日本語 | 日本語 |
| `lang.en` | English | English |
| `rec.revealMac` | 表示 | Show in Finder |
| `rec.revealWin` | 表示 | Show in Explorer |
| `cam.back-ultrawide` | 超広角 | Ultra Wide |
| `cam.back-wide` | 広角 | Wide |
| `cam.back-tele` | 望遠 | Telephoto |
| `cam.front` | 前面 | Front |
| `err.vcamLocal` | Mac のカメラは同じ PC からだけ使えます | Mac Camera only works on this computer |
| `err.cliLocal` | コマンドは同じ PC からだけ使えます | The command only works on this computer |
| `err.recLocked` | 録画中は変更できません。止めてから変えてください | Can't change while recording. Stop first. |
| `err.wifi4k` | Wi-Fi では 4K30 にできません | 4K30 isn't available over Wi-Fi |
| `err.wifiRec60` | Wi-Fi で録画中は 1080p60 にできません | 1080p60 isn't available while recording over Wi-Fi |
| `err.badIp` | IPアドレスの形が違います (例 192.168.1.23) | Invalid IP address (e.g. 192.168.1.23) |
| `err.notConnected` | iPhone がつながっていません | iPhone is not connected |
| `conn.count` | iPhone {n}台 | {n} iPhones |
| `bar.recStartN` | {n}台で録画 | Record on {n} |
| `bar.recStopN` | {n}台の録画停止 | Stop {n} recordings |
| `confirm.stopN` | {n}台の録画を止めますか？ | Stop {n} recordings? |
| `q.shared` | {n}台共通 | All {n} iPhones |
| `q.none` | つながっている iPhone では使えません | Not available on the connected iPhones |
| `cam.focus` | 1台を大きく | Focus |
| `cam.grid` | 並べる | Grid |
| `cam.add` | iPhone を追加 | Add iPhone |
| `cam.addNone` | ケーブルでつなぐか、同じ Wi-Fi で Mado を開く | Connect with a cable, or open Mado on the same Wi-Fi |
| `cam.close` | 閉じる | Close |
| `cam.rec` | 録画中 | Recording |
| `cam.webcam` | 通話・配信 | Calls & streams |
| `cam.webcamSet` | 通話・配信に映す | Show in calls & streams |
| `cam.webcamOn` | 通話・配信に表示中 | In calls & streams |
| `cam.rename` | 名前を変える | Rename |
| `cam.save` | 保存 | Save |
| `cam.identify` | iPhone に名前を表示 | Show name on iPhone |
| `cam.disconnect` | 接続を切る | Disconnect |
| `cam.join` | 録画に加える | Add to recording |
| `cam.recOnPhone` | iPhone で録画中 | recording on iPhone |
| `cam.limited` | この iPhone は {q} で録画します | This iPhone records in {q} |
| `err.maxPhones` | つなげるのは4台までです | You can connect up to 4 iPhones |
| `err.phoneBusy` | 録画中か、送っている途中です | Still recording or sending |
| `err.recStart` | 「{name}」は録画を始められませんでした | “{name}” couldn't start recording |
| `err.recStartFull` | 「{name}」は録画を始められませんでした。iPhone の空き容量が足りません | “{name}” couldn't start recording. iPhone is low on storage |
| `pair.title` | iPhone の数字を入力 | Enter the code on your iPhone |
| `pair.wrong` | 数字が違います。iPhone の新しい数字を入力 | Wrong code. Enter the new one on your iPhone |
| `pair.cancel` | キャンセル | Cancel |
| `s.cli` | コマンド | Command |
| `s.cliSub` | ターミナルで mado を使う | Use mado in Terminal |
| `s.cliInstall` | 入れる | Install |
| `s.cliRemove` | 削除 | Remove |
| `s.cliUsed` | /usr/local/bin/mado は使用中です | /usr/local/bin/mado is already in use |
| `s.cliMoved` | Mado を「アプリケーション」フォルダに移してください | Move Mado to the Applications folder |
| `s.usb` | USB で使う | Use USB |
| `s.usbReady` | 使えます | Ready |
| `s.saved` | 保存した iPhone | Saved iPhones |
| `s.savedNone` | まだありません | None yet |
| `s.savedNow` | 接続中 · {via} | Connected · {via} |
| `s.savedLast` | {d} に接続 | Last connected {d} |
| `s.savedDelete` | 削除 | Delete |
| `s.savedDeleteName` | {name} を削除 | Delete {name} |
| `s.savedKeep` | キャンセル | Cancel |
| `wifi.updateIphone` | iPhone の Mado を更新してください | Update Mado on your iPhone |
| `wifi.updateBoth` | iPhone と PC の Mado を更新してください | Update Mado on your iPhone and computer |
| `wifi.busy` | ほかの PC が使用中です | Another computer is using this iPhone |
| `wifi.wait` | 数字が 5 回違いました。1 分後につないでください | Wrong code 5 times. Try again in 1 minute |
| `wifi.fail` | つながりません: {r} | Can't connect: {r} |
| `wifi.refused` | iPhone で Mado を開いてください | open Mado on your iPhone |
| `wifi.timeout` | 応答がありません | No response |
| `wifi.unreachableMac` | この PC から届きません (ローカルネットワークの許可を確認) | Can't reach it from this computer (check Local Network permission) |
| `wifi.unreachable` | この PC から届きません | Can't reach it from this computer |
| `wifi.notMado` | Mado クライアント以外が応答しました | Something other than Mado Client responded |
| `wifi.other` | {e} | {e} |
| `usb.helpMac` | Mac の USB の仕組み (usbmuxd) に接続できません。Mac を再起動してください | Can't connect to the Mac's USB service (usbmuxd). Restart your Mac. |
| `usb.noAppleDevices` | Apple Devices が入っていません | Apple Devices isn't installed |
| `usb.openStore` | Microsoft Store で開く | Open in Microsoft Store |
| `usb.helpLinux` | sudo apt install usbmuxd (Debian / Ubuntu)、sudo dnf install usbmuxd (Fedora) などで入れてください | Install usbmuxd, e.g. sudo apt install usbmuxd (Debian / Ubuntu) or sudo dnf install usbmuxd (Fedora). |
| `err.iphone` | iPhone: {err} | iPhone: {err} |
| `about.tagline` | iPhone を PC の録画機と Web カメラに | Turn your iPhone into a recorder and webcam for your computer |
| `about.server` | Mado サーバー | Mado Server |
| `about.client` | Mado クライアント | Mado Client |
| `about.site` | サイト | Website |
| `about.github` | GitHub | GitHub |
| `about.privacy` | プライバシー | Privacy |
| `about.feedback` | フィードバック | Feedback |
| `about.notConnected` | 未接続 | Not connected |

## Mac アプリのメニュー・ダイアログ (desktop/src-tauri/src/main.rs の i18n)

| キー | 日本語 | English |
| --- | --- | --- |
| `quit_app` | Mado を終了 | Quit Mado |
| `settings` | 設定… | Settings… |
| `about` | Mado について | About Mado |
| `hide` | Mado を隠す | Hide Mado |
| `hide_others` | ほかを隠す | Hide Others |
| `show_all` | すべてを表示 | Show All |
| `edit` | 編集 | Edit |
| `undo` | 取り消す | Undo |
| `redo` | やり直す | Redo |
| `cut` | カット | Cut |
| `copy` | コピー | Copy |
| `paste` | ペースト | Paste |
| `select_all` | すべてを選択 | Select All |
| `window` | ウインドウ | Window |
| `minimize` | しまう | Minimize |
| `fullscreen` | フルスクリーン | Enter Full Screen |
| `close` | 閉じる | Close |
| `waiting` | 接続待ち | Waiting |
| `no_apple_devices` | Apple Devices が入っていません | Apple Devices isn't installed |
| `starting` | サーバーを起動しています | Starting server… |
| `recording` | 録画中 | REC |
| `idle` | 待機中 | Ready |
| `lost` | 切断中 | Disconnected |
| `phones` | iPhone {n}台 | {n} iPhones |
| `open` | Mado を開く | Open Mado |
| `browser` | ブラウザーで開く | Open in Browser |
| `login` | ログイン時に起動 | Open at Login |
| `quit` | 終了 | Quit |
| `quit_title` | 録画中に終了しますか？ | Quit while recording? |
| `quit_body` | 録画中です。終了すると、PC に届いた分までで録画が止まります。 | Recording is in progress. If you quit, the recording stops at what has reached this computer. |
| `quit_ok` | 終了 | Quit |
| `quit_cancel` | 続ける | Continue |
| `settings_title` | 設定 | Settings |
| `pick_dir` | 保存先を選ぶ | Choose Folder |
| `dir_fail` | 保存先を変えられません | Can't Change the Folder |
| `feedback` | フィードバックを送る… | Send Feedback… |
| `not_connected` | 未接続 | Not connected |

## iPhone (ios/Mado/Localizable.xcstrings)

| 日本語 (キー) | English |
| --- | --- |
| %@ に接続 | Last connected %@ |
| %@、%lldfps | %1$@, %2$lldfps |
| %@倍 | %@ times |
| %lld | (訳さない) |
| %lld台で撮影中 | %lld recording |
| %lld台で録画 | Record on %lld |
| %lld台の録画停止 | Stop %lld |
| %lld台共通 | All %lld iPhones |
| 1080p・30fpsに下げる | Lower to 1080p · 30fps |
| 3分割 | Thirds |
| AppImageは実行権限をつけて開く | Make the AppImage executable, then open it |
| H.264（互換性） | H.264 (compatible) |
| HEVC（小さい） | HEVC (smaller) |
| Macなら、ZoomなどのカメラでMadoを選ぶ（Mado サーバーの設定 →「この PC」で入れる）。Windows・LinuxはOBS | On a Mac, choose Mado as the camera in Zoom and others (install it in Mado Server's Settings → This Computer). On Windows and Linux, use OBS. |
| Mado | (訳さない) |
| Mado クライアント %@ | Mado Client %@ |
| Mado サーバー %@ | Mado Server %@ |
| Mado サーバーが受け取る | Mado Server receives it |
| Mado サーバーは無料。ネットには送りません | Mado Server is free. Nothing is sent to the internet. |
| Mado サーバーを開く | Open Mado Server |
| Madoに戻る | Return to Mado |
| OBSのブラウザソースに Mado サーバーの URL を入れて、仮想カメラを開始。MacならZoomなどのカメラでMadoを選ぶ | Add Mado Server's URL as a Browser Source in OBS and start the virtual camera. On a Mac, choose Mado as the camera in Zoom and others. |
| OBS経由でZoomなどに | To Zoom and more via OBS |
| PCに Mado サーバーを入れる | Install Mado Server on your computer |
| PCに入力 | Enter on your computer |
| PCのMadoを更新してください | Update Mado on your computer |
| PCの準備 | Set Up Your Computer |
| PCの準備を見る | How to Set Up Your Computer |
| PCの画面とOBSの映像。録画には影響しません | Video for your computer and OBS. Doesn't affect recordings |
| USBかWi-Fi。PCに Mado サーバーを入れて使います | Over USB or Wi-Fi. Install Mado Server on your computer. |
| USBは Apple Devices アプリが必要。Wi-Fiは同じネットワークに | USB needs the Apple Devices app. For Wi-Fi, use the same network. |
| USBは usbmuxd が必要。Wi-Fiは同じネットワークに | USB needs usbmuxd. For Wi-Fi, use the same network. |
| USBケーブルか、同じWi-Fiでつなぐ | Use a USB cable or the same Wi-Fi |
| Webカメラ | Webcam |
| Webカメラにする | Use as a Webcam |
| Wi-Fiにつないでください | Connect to Wi-Fi |
| Wi-Fi接続用。USBのみなら不要 | For Wi-Fi. Not needed for USB only. |
| iOSの確認が順に出ます | iOS will ask for each one |
| iPhone (シミュレーター) | iPhone (Simulator) |
| iPhone SE (第2世代) | iPhone SE (2nd generation) |
| iPhone SE (第3世代) | iPhone SE (3rd generation) |
| iPhone が冷えると %@ に戻ります | Back to %@ when iPhone cools down |
| iPhone を PC の録画機と Web カメラに | Turn your iPhone into a recorder and webcam for your computer |
| iPhoneで撮る | Shoot with iPhone |
| iPhoneとつなぐ | Connect your iPhone |
| iPhoneをPCのカメラに | Your iPhone as a camera for your computer |
| iPhoneを、PCの高画質カメラに | Your iPhone as a high-quality camera for your computer |
| 「%@」を保存しました | Saved “%@” |
| 「%@」を削除しますか？ | Delete “%@”? |
| いまは %@ | Now %@ |
| この iPhone | This iPhone |
| このアプリ | This app |
| しくみ | How It Works |
| すぐ | Instant |
| つながったら残りを送ります。 | The rest will be sent when reconnected. |
| つなぎ方 | How to Connect |
| なめらか | Smooth |
| はじめる | Get Started |
| ほかに%lld台 | %lld more |
| まだありません | None yet |
| アクセスの許可 | Permissions |
| オフ | Off |
| オフで画角が広く | Off gives a wider view |
| カメラ | Camera |
| カメラが使えません | Camera Unavailable |
| カメラが見つかりません | Camera not found |
| カメラのエラー: %@ | Camera error: %@ |
| カメラの設定に失敗: %@ | Couldn't set up the camera: %@ |
| カメラをオン | Turn on Camera |
| カメラを開けません: %@ | Can't open the camera: %@ |
| ガイド線 | Guide lines |
| キャンセル | Cancel |
| サイト | Website |
| シネマ | Cinematic |
| ズーム | Zoom |
| タップで戻る | Tap to return |
| ダウンロードリンクを送る | Send Download Link |
| フィードバック | Feedback |
| フィードバックを送る | Send Feedback |
| フレームレート | Frame rate |
| プライバシー | Privacy |
| マイク | Microphone |
| ライト | Light |
| ライブ映像 | Live Video |
| ライブ映像 %@ | Live video %@ |
| ライブ映像なし | No live video |
| レンズ切り替え | Lens Switch |
| ローカルネットワーク | Local Network |
| 下のボタンでリンクをPCに送る | Send the link to your computer with the button below |
| 不明 | unknown |
| 中央 | Center |
| 使い方 | How to Use |
| 使うカメラ | Camera |
| 保存したPC | Saved Computers |
| 共有 | Share |
| 再接続中 | Reconnecting |
| 切り替え | Switch |
| 削除 | Delete |
| 前面 | Front |
| 前面と背面を切り替え | Switch Between Front and Back |
| 名前 | Name |
| 向き | Orientation |
| 実際: %lld×%lld · %lldfps | Actual: %lld×%lld · %lldfps |
| 広角 | Wide |
| 形式 | Format |
| 待ち受けに失敗: %@ | Couldn't start listening: %@ |
| 待機中 | Ready |
| 手ぶれ補正 | Stabilization |
| 接続が切れました | Disconnected |
| 接続中 · %@ | Connected · %@ |
| 接続待ち | Waiting |
| 映像を送る | To send video |
| 最大4K・60fpsでPCに保存 | Up to 4K · 60fps, saved to your computer |
| 有線で録画していないときに %@ に戻ります | Back to %@ when wired and not recording |
| 有線にすると %@ に戻ります | Back to %@ when wired |
| 望遠 | Telephoto |
| 未接続 | Not connected |
| 未送信 %@ | Pending %@ |
| 標準 | Standard |
| 横向き | Landscape |
| 水平 | Level |
| 画質 | Quality |
| 画質を下げると止まりにくくなります。 | Lowering the quality helps prevent stopping. |
| 画面 | Display |
| 空き容量が2GBを切ったため録画を止めました | Recording stopped: less than 2 GB free |
| 空き容量が2GB未満のため録画できません | Can't record: less than 2 GB free |
| 続ける | Continue |
| 縦向き | Portrait |
| 背面 | Back |
| 自撮り | Selfie |
| 解像度 | Resolution |
| 設定 | Settings |
| 設定でカメラをオンにしてください。 | Turn on Camera in Settings. |
| 設定を開く | Open Settings |
| 許可する | Allow |
| 警告が出たら「詳細情報」→「実行」 | If a warning appears: More info → Run anyway |
| 警告は出ません。ダブルクリックで開けます | No warning. Just double-click to open |
| 超広角 | Ultra Wide |
| 通話・配信に表示中 | In calls & streams |
| 録画 | Recording |
| 録画が終わると %@ に戻ります | Back to %@ after recording |
| 録画の画質 | Recording quality |
| 録画はiPhoneに残りません。ネットにも送りません | Recordings don't stay on iPhone and aren't sent to the internet |
| 録画は続行中。つながったら残りを送ります。 | Still recording. The rest will be sent when reconnected. |
| 録画を始められません | Can't start recording |
| 録画エラー: %@ | Recording error: %@ |
| 録画中 %@ | REC %@ |
| 録画中は変更できません | Can't be changed while recording |
| 録画停止 | Stop |
| 録画開始 | Record |
| 閉じる | Close |
| 音声を録る（あとでオフ可） | To record audio (can turn off later) |
| 高温です | Too hot |
| 高温のため1080p・30fpsに下げました | Lowered to 1080p · 30fps because it's too hot |
| 高温のため4K・60fpsは使えません | 4K and 60fps are unavailable while too hot |
| 高温のため、4K・60fpsは使えません | 4K and 60fps are unavailable while too hot |
| 高温のためライトは使えません | Light isn't available while too hot |
| 高温のためライトを消しました | Light turned off because it's too hot |
| 黄金比 | Golden ratio |
| 黒画面 | Screen Off |

## iPhone (ios/Mado/InfoPlist.xcstrings)

| 日本語 (キー) | English |
| --- | --- |
| CFBundleDisplayName | Mado |
| CFBundleName | Mado |
| NSCameraUsageDescription | Sends video to your computer for recording. |
| NSLocalNetworkUsageDescription | Connects to Mado Server on a computer on the same Wi-Fi network. |
| NSMicrophoneUsageDescription | Adds audio to recordings. |
