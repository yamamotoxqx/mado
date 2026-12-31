<p align="center">
  <img src="docs/design/icon/AppIcon-light.png" width="120" alt="Mado のアイコン">
</p>

<h1 align="center">Mado</h1>

<p align="center">iPhone のカメラを、PC への高画質録画と PC の Web カメラの両方に使う自作システム</p>

---

**Mado** turns your iPhone camera into a high-quality recorder for your computer (up to 4K / 60fps) and a low-latency live camera (webcam). It works only on your local network and USB: free, no watermark, no cloud, no account.

- **Install (iPhone)**: [Mado on the App Store](https://apps.apple.com/app/id6842335041) (iOS 17 or later, free).
- **Install (Mac)**: download from [mado.yam.im/download/](https://mado.yam.im/download/) (macOS 12.3 or later, Apple silicon), open the `.dmg` and drag Mado to Applications. The app is notarized by Apple.
- **Install (Windows)**: get it from the [Microsoft Store](https://apps.microsoft.com/detail/9NVX9RV28CTG) (Windows 10 / 11, 64-bit).
- **Linux (beta)**: packages are on the same [download page](https://mado.yam.im/download/). They are unsigned and not fully tested.
- **License**: [MIT License](LICENSE)

- **Update both apps to 1.1.0**: over Wi-Fi, 1.1.0 and 1.0.x don't connect to each other. USB works with either.
- **Roadmap (planned, not available yet)**: connecting several iPhones at once, and optional cloud save (auto-upload of recordings to Google Drive etc.).

(The rest of this README is in Japanese.)

---

## Mado でできること

- **録画**: 最大 4K / 60fps のフル画質を PC に保存する。iPhone には送り終えた録画を残さない。
- **Web カメラ**: 低遅延の映像を PC に表示し、Zoom / Discord のカメラとして使う。Mac なら、Zoom などのカメラで「Mado」を選ぶ。Windows・Linux は OBS を通す。
- **どちらからでも操作**: ズーム・カメラ切替・解像度・fps・録画開始/停止・ライトを iPhone と PC のブラウザーのどちらからでも操作できる。設定は 1 つを共有する。
- **つなぎ方を選べる**: Wi-Fi・有線 LAN・USB 直結。Wi-Fi は 6 桁の数字で相手を確かめ、通信を暗号化する。
- **コマンドでも動かせる**: `mado record 30m` のように、ターミナルやスクリプトから録画できる。
- **ローカルだけで動く**: 同じ LAN と USB の中だけ。クラウドやアカウントは使わない。
- **無料**: 透かし・広告・課金はない。画面は日本語と英語。

| iPhone (録画中) | PC ビューアー |
| --- | --- |
| <img src="docs/design/MadoCamera.png" width="260" alt="iPhone の撮影画面"> | <img src="docs/design/MadoViewerSimple.png" width="520" alt="PC ビューアー"> |

画像はデザインの書き出しです (`docs/design/`)。映像・数値・ファイル名は仮のものです。

### 今後の予定 (まだ入っていません)

- **複数の iPhone を同時につなぐ**: 何台かの iPhone を 1 つの Mado サーバーに同時につなぎ、まとめて録画・表示する。
- **クラウドに保存**: 録り終えた録画を Google Drive などに自動でアップロードする (使うかどうかは選べる)。


## しくみ

```
Mado クライアント (iPhone, Swift)              Mado サーバー (PC, Node.js サーバー + Tauri アプリ)
  録画系: AVAssetWriter → fMP4 断片  ──録画──▶  順番に書き込み・ack → recordings/*.mp4
  プレビュー系: H.264 低遅延          ──映像──▶  ビューアーへ中継
  WebSocket サーバー (8765, _mado._tcp) ◀─操作──  ビューアー (http://localhost:8080/)
                                                 ├ Mac のカメラ「Mado」(Camera Extension) → Zoom / FaceTime など
                                                 └ OBS 用の画面 → OBS → 仮想カメラ (Windows・Linux)
```

- iPhone アプリが常に WebSocket サーバーになり、PC 側から接続しにいきます。Wi-Fi でも USB でも、違いは「どこに TCP 接続するか」だけです。
- 録画データは順序番号付きで送り、PC から ack が来るまで iPhone が保持します。接続が切れても録画は止めず、つながり直したら残りを送ります。
- 録画とプレビューは別々にエンコードするので、録画は高画質、プレビューは低遅延にできます。

詳しい設計は [docs/SPEC.md](docs/SPEC.md) (仕様の正) を見てください。

## いまの状態

| | 状態 | 入手先 |
| --- | --- | --- |
| iPhone アプリ (Mado クライアント) | 公開中 (無料) | [App Store](https://apps.apple.com/jp/app/id6842335041) |
| Mac アプリ (Mado サーバー) | 公開中 (Developer ID で署名・公証済み) | [ダウンロードページ](https://mado.yam.im/download/) |
| Windows アプリ | 公開中 | [Microsoft Store](https://apps.microsoft.com/detail/9NVX9RV28CTG) |
| Linux アプリ | ベータ (動作確認は十分にできていません) | [ダウンロードページ](https://mado.yam.im/download/) |

- 版ごとのファイルは [Releases](https://github.com/yamamotoxqx/mado/releases) にあります。
- わかっている不具合は [既知の問題](https://mado.yam.im/issues/) ([GitHub の issue](https://github.com/yamamotoxqx/mado/issues)) にまとめています。
- iPhone と PC の Mado は、両方を 1.1.0 以降にしてください。1.1.0 と 1.0.x のあいだは Wi-Fi ではつながりません (USB ではつながります)。
- iPhone 11 で 1080p60 / 4K30 / 4K60 の録画を確認しています。

## 必要なもの

使うだけなら:

- iPhone (iOS 17 以上)
- PC: Mac (Apple シリコン、macOS 12.3 以降) か Windows 10 / 11 (64 ビット)。Linux (x86_64) はベータ
- USB でつなぐとき、Windows は「Apple Devices」アプリ、Linux は `usbmuxd` (下の「3. つなぐ」)

ソースから動かす・ビルドするなら、加えて:

- Node.js 18 以上 (サーバー)
- Mac と Xcode、[XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`)、Apple ID (iPhone アプリ。下の「Apple ID と署名」を参照)
- Rust (PC アプリ。下の「PC アプリ」を参照)

## セットアップ

### 1. PC に Mado を入れる

[ダウンロードページ](https://mado.yam.im/download/) から入れます。Mac は `.dmg` を開いて Mado を「アプリケーション」に入れ、起動します。サーバーもいっしょに立ち上がります。Windows は [Microsoft Store](https://apps.microsoft.com/detail/9NVX9RV28CTG) から入れます。くわしくは下の「Windows」「Linux (ベータ)」。

開発などで、アプリを使わずにソースからサーバーだけを起動するとき:

```bash
npm install
npm start
```

保存先を変えるとき:

```bash
REC_DIR=~/Movies/Mado npm start
```

PC アプリでは、設定 →「この PC」の「保存先」で変えられます。iCloud Drive の中は避けてください (書き込みが詰まることがあります)。

### 2. iPhone アプリを入れる

[App Store](https://apps.apple.com/jp/app/id6842335041) から入れます (無料)。

自分でビルドして入れるときは、次のようにします。

準備:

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

1. iPhone で Mado を開き、カメラ・マイク・ローカルネットワークを許可する。
2. PC で Mado の画面を開く (`npm start` で起動したときはブラウザーで `http://localhost:8080/`)。
3. USB か Wi-Fi でつなぐ。
   - **USB**: ケーブルで PC につなぐ。
   - **Wi-Fi**: PC に出た iPhone の「つなぐ」を押し、iPhone に出た 6 桁の数字を PC に入れる。2 回目からと、USB でつないだことのある iPhone では、数字は要りません。iPhone の名前が出てこないときは、「IPアドレスを入力」を押して、iPhone に出ている IP アドレスを入れる。
4. iPhone か PC の「録画開始」を押す。録画は PC の保存先に mp4 で届きます (Mac アプリは `~/Movies/Mado`、`npm start` は `recordings/`)。

両方つながるときは USB を優先します。`NATIVE_CAMERA=192.168.x.x:8765 npm start` のように、接続先を起動時に指定することもできます。

Wi-Fi でつなぐときは、PC と iPhone を同じネットワークにつないでください。macOS のローカルネットワークやファイアウォールの確認が出たら許可します。

USB でつなぐとき、初めてなら iPhone に出る「このコンピュータを信頼しますか?」で「信頼」を選んでください。

- macOS: そのまま使えます。
- Windows: Microsoft Store の「Apple Devices」アプリ (または iTunes) を入れてください。
- Linux: `usbmuxd` のパッケージを入れてください (例 `sudo apt install usbmuxd`)。

つないだ相手は、iPhone の設定の「保存したPC」と、PC の設定 →「この PC」の「保存した iPhone」で見られ、削除もできます。

### 4. ズームする

- iPhone: 映像の上を 2 本指で広げる・縮める。0.5× や 1× のボタンでも変えられます。
- PC: 映像の下の − と ＋ (長押しで動き続ける)、映像の上でホイールかトラックパッドの 2 本指。キーは `+` `-`、`0` で 1×。

録画しながらでも動かせます。

## Web カメラとして使う

**Mac なら、Zoom などのカメラで「Mado」を選びます。Windows・Linux は OBS を使います (下の「OBS で使う」)。**

### Mac: カメラ「Mado」

1. PC アプリ Mado を「アプリケーション」フォルダに入れて開く (ほかの場所から開くと入れられません)。
2. 設定 (⌘,) →「この PC」→「Mac のカメラ」の **入れる** を押す。
3. 「許可を待っています」になったら **システム設定を開く** → 「一般 → ログイン項目と機能拡張」の「カメラ機能拡張」(macOS 14 までは「プライバシーとセキュリティ」) で Mado を許可する。
4. Zoom・Google Meet (Chrome / Safari)・FaceTime・Photo Booth・QuickTime などのカメラで **Mado** を選ぶ。ライブ映像 (設定の「ライブ映像」の画質のまま) が映ります。

- iPhone を待っているあいだは、すみ色に Mado のマークが映ります。設定の「ライブ映像」の「iPhone がつながっていないとき」で、好きな画像かグリーンバックにも替えられます。iPhone と切れたら、最後のフレームをぼかして映します (画像・グリーンバックなら、5 秒ぼかしてからその画面に)。文字は出しません (会議の相手にも見えるため)。
- 出す形式は 1920×1080 (既定) と 1280×720。どちらも 30fps (既定) と 60fps を選べます。左右反転はしません (反転は Zoom などの側で)。縦向きの映像は左右を黒で埋めます。
- 音声 (Mac のマイクとして使う) はまだありません。マイクは Mac のもの (またはヘッドセット) を選んでください。
- 外すときは同じ行の「外す」。ほかのアプリが映しているあいだ (「使用中」) は外せません。

> 実機の Mac で、カメラとして認識されることと、Photo Booth に映ることを確認しています。すべてのアプリで試したわけではありません。

### OBS で使う (Windows・Linux。Mac でも可)

iPhone の映像を Zoom / Discord のカメラとして使うには、OBS Studio を間に入れます。流れは「Mado のサーバー → OBS 用の画面 → OBS のブラウザソース → OBS の仮想カメラ → Zoom / Discord」です。

> Mac の OBS のブラウザソースに映ることは確認しています (遅れは約 150ms)。仮想カメラから Zoom / Discord に渡すところと、Windows・Linux の OBS は未確認です。OBS の項目名は版によって少し違うことがあります。

#### 1. 映像を出す

1. Mado を起動し、iPhone をつなぐ (上の「つなぐ」)。ビューアーに映像が出ていることを確かめる。
2. ビューアーの「画質」の「ライブ映像」で画質を選ぶ。ふつうは **1080p60** (既定)、Wi-Fi で途切れるときは 1080p30 か、設定の「ライブ映像」で 720p。4K30 は USB で録画していないときだけ使えます。ライブ映像の設定は録画の画質に影響しません。Wi-Fi で録画しているあいだと iPhone が熱いときは自動で 1080p30 に下がり、あとで元に戻ります。

#### 2. OBS に入れる

1. [OBS Studio](https://obsproject.com/) を入れて起動する (macOS は 28 以降を推奨)。
2. 「ソース」の + → **ブラウザ** → 新規作成。
3. プロパティを次のようにする。
   - URL: `http://localhost:8080/viewer?clean=1` (設定 →「ライブ映像」の「OBS に入れる URL」からコピーできます。OBS は Mado と同じ PC で動かしてください。別の PC から IP アドレスで開くと、ブラウザーの制限で映像が出ません)
   - 幅 / 高さ: 横向きの映像なら **1920 × 1080** (4K30 なら 3840 × 2160)
   - 「カスタムフレームレートを使用」にチェックして **60** (iPhone のライブ映像が 60fps のとき。既定の 30 のままだと 30fps になります)
   - 「表示されていないときにソースをシャットダウン」と「シーンがアクティブになったときにブラウザを更新」は**オフ** (オンだと、切り替えのたびに映像が出るまで待たされます)
4. OBS の「設定 → 映像」で、基本解像度と出力解像度を 1920×1080、FPS を 60 にする。ソースを右クリックして「変換 → 画面に合わせる」で、映像がキャンバスいっぱいに出ることを確かめる。

映像が出ないときは、ブラウザソースを右クリック →「更新」。ビューアーを開いたブラウザで映像が出ているのに OBS だけ出ないときは、OBS の内蔵ブラウザが WebCodecs (H.264) に対応していない古い版の可能性があります。OBS を新しくしてください。

iPhone がつながっていないあいだは黒い画面です。設定の「ライブ映像」の「iPhone がつながっていないとき」を「グリーンバック」にすると、OBS では**透明**になり、後ろに置いたソースがそのまま見えます (クロマキーは要りません)。「画像」なら選んだ画像が出ます。

#### 3. 仮想カメラで Zoom / Discord に映す

1. OBS の右下「コントロール」の **仮想カメラ開始** を押す。
2. Zoom / Discord などの「ビデオ」設定で、カメラに **OBS Virtual Camera** を選ぶ。
3. 使い終わったら、OBS で「仮想カメラ停止」。

macOS で初めて仮想カメラを使うとき、「システム設定 → プライバシーとセキュリティ」で OBS の拡張機能の許可を求められることがあります。許可したあと OBS と Zoom を開き直してください。Windows は OBS に最初から入っています。

#### 4. 音声を渡す

Mado のライブ映像には、いまのところ**音声は入っていません** (iPhone のマイクの音は録画ファイルにだけ入ります)。そのため、Zoom / Discord で話すときのマイクは次のどちらかにします。

- **PC のマイク / ヘッドセットをそのまま使う** (いちばん簡単)。Zoom / Discord の「マイク」でそのマイクを選びます。OBS を通す必要はありません。
- **OBS で混ぜた音を、仮想の音声デバイス経由でマイクとして渡す** (BGM や効果音を足したいとき)。

後者の手順 (Mac。[BlackHole](https://existential.audio/blackhole/) 2ch を使う):

1. BlackHole 2ch を入れる (`brew install --cask blackhole-2ch`、または公式サイトから)。入れたあと、Mac の再起動が要ることがあります。
2. 自分でも音を聞きたいときは、「Audio MIDI 設定」で左下の + → **複数出力装置を作成** → 「BlackHole 2ch」とふだん使うスピーカー (ヘッドホン) の両方にチェックを入れる。
3. OBS の「設定 → 音声 → 詳細」で **モニタリングデバイス** を「BlackHole 2ch」(2 で作った複数出力装置でもよい) にする。
4. OBS の「音声ミキサー」の歯車 →「音声の詳細プロパティ」で、入れたい音のソース (マイク、ブラウザソースなど) の「音声モニタリング」を **モニターと出力** (OBS の配信・録画には出さず Zoom にだけ渡すなら「モニターのみ」) にする。ブラウザソースの音を拾うには、ブラウザソースのプロパティで「OBS で音声を制御」にチェックを入れる。
5. Zoom / Discord の「マイク」を **BlackHole 2ch** にする。
6. Zoom / Discord の「スピーカー」は、相手の声を聞く機器 (ふだんのスピーカー) のままにする。BlackHole にすると相手の声が聞こえなくなります。

Windows では、BlackHole の代わりに [VB-CABLE](https://vb-audio.com/Cable/) を入れ、OBS のモニタリングデバイスを「CABLE Input」、Zoom / Discord のマイクを「CABLE Output」にします。

音が出ない・二重に聞こえるときは、OBS のモニタリングが「モニターと出力」のまま、Zoom 側でもマイクに OBS 自身のマイクを重ねて選んでいないか確認してください。

#### 遅延を小さくするコツ

- iPhone と PC は **USB でつなぐ** (Wi-Fi より遅れが小さく安定します)。
- ライブ映像は 1080p60。4K は遅れと負荷が増えるので、Web カメラには使わないのがおすすめです。
- OBS 用の画面 (`?clean=1`) は、遅れを減らすために映像の表示以外の処理 (遅延の計測・時計合わせ・録画一覧の取得・画面の再描画・外部フォントの読み込み) を止めてあります。遅延の目安 (ms) は、ふつうのビューアー (`/viewer`) の映像の下で見られます。
- ビューアーを同じ PC の別タブで開いたままにすると、その分だけ描画の負荷が増えます。OBS に入れたあとは閉じておくと確実です。
- OBS の「設定 → 詳細」の「ブラウザソースのハードウェアアクセラレーション」(ある版のみ) が使えると、描画が軽くなります。

## 主な URL

| 用途 | URL |
| --- | --- |
| PC ビューアー (確認・操作) | `http://localhost:8080/viewer` |
| 設定 | `http://localhost:8080/settings` |
| OBS 用の画面 (OBS のブラウザソース) | `http://localhost:8080/viewer?clean=1` |

`http://localhost:8080/` を開いてもビューアーに移ります。開けるのは、この PC からだけです。設定の「この PC」で「ほかの PC からも開く」をオンにするか、`MADO_LAN=1` を付けて起動すると、同じ LAN のほかの PC からも `http://<PC のアドレス>:8080/` で開けて、操作と録画したファイルの保存ができます (同じ Wi-Fi の人なら誰でも操作でき、録画も見られます)。ただし、ブラウザーの制限で映像は出ません (Mado を動かしている PC の `localhost` でだけ出ます)。

## PC アプリ (desktop/)

Tauri のアプリで、Node のサーバーを単体実行ファイルにして同梱しています。Mado の画面にはビューアー (`http://localhost:8080/`) をそのまま出します。

- Mado の画面を閉じてもサーバーは止まりません。メニューバー (Windows・Linux は通知領域) のアイコンから「Mado を開く」「設定…」「ブラウザーで開く」「ログイン時に起動」「終了」を選べます。録画中は、メニューバーのアイコンが赤くなり経過時間が出ます。録画中に終了しようとすると確認が出ます。
- 設定 (⌘,) は「録画」「ライブ映像」「この PC」の 3 つのタブです。保存先・言語・ログイン時に起動・Mac のカメラは「この PC」にあります。
- 保存先 (Mac): 録画は `~/Movies/Mado` (設定で変えられます)、設定は `~/Library/Application Support/Mado`、サーバーのログは `~/Library/Logs/im.yam.mado.desktop/server.log`。
- 録画は、確定したときにサーバーが自分で普通の mp4 (moov が先頭) に仕上げます。ffmpeg は要りません (Mac・Windows・Linux で同じファイルになります)。
- 以前の版で録った、長さがおかしく見えるファイル・fMP4 のまま残ったファイルは `node tools/fix-recording.js <file.mp4>...` で直せます (時刻を 0 起点に直して普通の mp4 に仕上げる。ffmpeg は使わない)。
- 配る版 ([mado.yam.im/download/](https://mado.yam.im/download/)) は Apple の公証を通しているので、警告は出ません。ダブルクリックで開けます。Apple シリコンの Mac (macOS 12.3 以降) だけです。

ビルド (Mac。Rust と Node が要る):

```bash
brew install rustup
export PATH="/opt/homebrew/opt/rustup/bin:$PATH"   # Homebrew の rustup は PATH に入らない (keg-only)。ビルドする端末で毎回
rustup default stable
cd desktop && npm install
npm run build    # 開発用 (自分の Mac で試す) → src-tauri/target/release/bundle/dmg/Mado_<version>_aarch64.dmg
npm run release  # 配る版 (Developer ID で署名・公証・staple) → 同じ場所に Mado-mac.dmg と .sha256 も
```

`~/.zshrc` に書いておく場合は `export PATH="/opt/homebrew/opt/rustup/bin:$PATH"` を足します (このリポジトリのスクリプトは書き換えません)。

Mac のカメラ (Camera Extension、`desktop/camera-extension/`) も `npm run build` の中で作って `Mado.app/Contents/Library/SystemExtensions/` に入れます (XcodeGen と、Xcode に Apple ID のチームが入っていることが要る)。チーム ID (`desktop/Local.env` の `APPLE_TEAM_ID`、無ければ `ios/Local.xcconfig` の `DEVELOPMENT_TEAM`) と証明書が無いビルド (ad-hoc 署名) には入りません。System Extension のエンタイトルメントに要るプロビジョニングプロファイルは、Xcode の自動署名 (`-allowProvisioningUpdates`) が作ったものを使います (詳しくは SPEC 6.2 / 6.3)。

署名: `desktop/Local.env.example` を `desktop/Local.env` にコピーして使います (`Local.env` は Git 管理しません)。

- 開発用 (`npm run build`): `APPLE_SIGNING_IDENTITY` に Apple Development 証明書の名前を書くと、その証明書とこの Mac を登録した開発プロファイルで署名します (公証しない。登録した Mac でだけ Mac のカメラが動く)。無ければ ad-hoc 署名でビルドします (その場合、ビルドし直すたびに macOS のローカルネットワークの許可が出直すことがあります)。
- 配る版 (`npm run release`): `APPLE_RELEASE_IDENTITY` (Developer ID Application 証明書) と `APPLE_NOTARY_PROFILE` (notarytool のキーチェーンプロファイル) が要ります。出し方は [docs/RELEASING.md](docs/RELEASING.md)。

### Windows

[Microsoft Store](https://apps.microsoft.com/detail/9NVX9RV28CTG) から入れます (Windows 10 / 11、64 ビット)。

- USB でつなぐなら、Microsoft Store の「Apple Devices」も入れます。Wi-Fi だけなら要りません。
- Web カメラとしては OBS の仮想カメラを使います (Mac のカメラは Mac だけです)。
- ストアを使えないときの署名なしの版 (`Mado-windows-setup.exe`) が [Releases](https://github.com/yamamotoxqx/mado/releases) にあります。ストア版と同時に入れないでください。

### Linux (ベータ)

動作確認は十分にできていません。[ダウンロードページ](https://mado.yam.im/download/) から入れられます (x86_64)。

- `.AppImage` は実行権限を付けて開きます (`chmod +x Mado-linux.AppImage && ./Mado-linux.AppImage`)。`.deb` は `sudo apt install ./Mado-linux.deb`。
- USB でつなぐなら `usbmuxd` も入れます。Web カメラとしては OBS の仮想カメラを使います。

### 配布物の作り方 (Windows・Linux)

- 配布物は GitHub Actions (`.github/workflows/desktop.yml`) が作ります。`v*` のタグで下書きの Release に置き、`ci/`・`release/` で始まるブランチへの push と手動実行では Actions の artifact に置きます。
- 手元で作る場合も `cd desktop && npm install && npm run build` (Windows は `nsis`、Linux は `appimage,deb` を作ります。Linux は WebKitGTK などの開発パッケージが要ります。ワークフローの「Linux の依存を入れる」を参照)。

`npm run build` は、まず `scripts/build-server.mjs` で server.js を単体実行ファイルにします (esbuild で 1 つにまとめ、nodejs.org 公式の Node に `--build-sea` で埋め込む。公式 Node は初回に `desktop/build/node/` へ取得してチェックサムを確かめる)。Homebrew の node は Homebrew のライブラリに依存していて、ほかの Mac で動かないので使いません。

## コマンド

開いている Mado を、ターミナルや Stream Deck・スクリプトから動かせます。

```bash
mado record 30m   # 30 分録画して止め、ファイルの場所を出す
mado stop         # 録画を止めて、ファイルの場所を出す
mado help         # ほかのコマンド (status・zoom・camera・light・list など)
```

- Mac: 設定 →「この PC」→「コマンド」の「入れる」。`/usr/local/bin/mado` ができます (Mado は「アプリケーション」フォルダに置いてください)。
- Windows: Microsoft Store 版で使えます。`.exe` 版では使えません。
- Linux: `.deb` はそのまま `mado`、AppImage は `./Mado-linux.AppImage record 30m` のように使います。
- `--json` を付けると結果が JSON になります。終了コードは 0 成功 / 1 失敗 / 2 打ち間違い / 3 Mado が開いていない / 4 iPhone がつながっていない。
- `mado record 30m` を Ctrl+C で止めると、録画も止まります。PC のスリープや強制終了では止められません。録画は iPhone で続きます。
- 開発中は `node cli.js …`。

## 設定 (環境変数 / 引数)

| 環境変数 | 引数 | 既定値 | 内容 |
| --- | --- | --- | --- |
| `REC_DIR` | `--rec-dir` | `./recordings` | 録画の保存先 (PC アプリの設定で変えた保存先があれば、そちらを優先) |
| `NATIVE_CAMERA` | | | Mado クライアント (iPhone) の接続先 (`192.168.x.x:8765`) |
| `NATIVE_USB` | | | `0` で USB を使わない |
| `MDNS` | | | `0` で同じネットワークの iPhone を自動で探さない |
| `USBMUXD_SOCKET_ADDRESS` | | OS ごと | usbmuxd の場所 (`UNIX:/path` か `host:port`) |
| `HTTP_PORT` | `--http-port` | 8080 | ビューアー・OBS 用 |
| `DATA_DIR` | `--data-dir` | `./data` | 設定 (`config.json` / `native.json` / `app.json`) の保存先 |
| `REMUX` | `--remux` | on | `off` で録画を普通の mp4 に仕上げない (fMP4 のまま) |
| `PUBLIC_DIR` | | `./public` | ビューアーのファイルの場所 (PC アプリが同梱分を指す) |
| `MADO_LAN` | | (なし) | `1` でほかの PC からも開けるようにする (設定「ほかの PC からも開く」と同じ) |

## Apple ID と署名

iPhone アプリを自分でビルドして入れる人向けの説明です (App Store から入れるなら要りません)。iPhone アプリは Capabilities なしで動くので、無料の Apple ID でも入れられます。開発者本人は有料の Apple Developer Program のチームで署名しています。

- 有料チーム: 実機のアプリは約 1 年有効で、7 日ごとの入れ直しは要りません。Mac のカメラ「Mado」 と PC アプリの公証 (配る版) もこの登録で行っています。
- 無料の Apple ID: **7 日で起動できなくなります**。ビルドして入れ直せば直り、設定は消えません。自作アプリは同時に 3 つまで、App ID は 7 日に 10 個までなので、**Bundle ID は一度決めたら変えない**でください。
- どちらでも iPhone アプリが使う機能 (カメラ・マイク・ローカルネットワーク・Bonjour・WebSocket) は使えます。

## 以前の Web 版について

以前は iPhone の Safari から送る Web 版 (`/camera`) もありましたが、廃止しました。iPhone はアプリ Mado だけを使います。古い `/camera` のブックマークはビューアーに移ります。

## フォルダ構成

```
server.js      PC のサーバー (録画受信・iPhone への接続・ビューアー配信)
usbmux.js      usbmuxd に直接つなぐ (USB の iPhone への TCP・端末名)
mdns.js        同じネットワークの iPhone を見つける (mDNS)
fmp4.js        録画を普通の mp4 に仕上げる
public/        ブラウザー側 (PC のビューアーと設定)
ios/           iPhone アプリ (Swift / SwiftUI、XcodeGen)。詳しくは ios/README.md
desktop/       PC アプリ (Tauri)。src-tauri/ が Rust 側、scripts/ がサーバーの単体実行化とアイコン、
               camera-extension/ が Mac のカメラ「Mado」(Camera Extension、Swift、XcodeGen)
docs/SPEC.md   設計書 (仕様の正)
docs/RELEASING.md Mac 版を出す手順
docs/PROMPTS.md フェーズごとの Claude Code への指示文
docs/design/   デザインの書き出し画像 (一覧は docs/design/README.md)
site/          紹介ページとダウンロードページ (mado.yam.im)。詳しくは site/README.md
tools/         録画を直す道具 (fix-recording.js) など
test/          テスト (下の「開発」)
```

## 開発

```bash
npm run test:native   # 偽の iPhone で ack・重複・再接続・mp4 の仕上げを確認 (swift と、確かめる用の ffmpeg/ffprobe が要る)
npm run test:usbmux   # 偽の usbmuxd で USB の検出・端末名・接続・抜き差しを確認
npm run test:http     # HTTP の API・設定・保存先の変更などを確認
npm run test:mdns     # 偽の mDNS 応答で、Wi-Fi の iPhone を見つけるところを確認
npm run test:noise    # 暗号の部品が公開の試験データに一致するか、Node と Swift が話せるかを確認
npm run test:pairing  # iPhone 側の本物のコードを Mac で動かして、ペアリングと Wi-Fi の暗号化を確認 (Mac だけ)
npm run test:zoom     # ズームの命令の中継と、PC の操作 (ホイール・トラックパッド・タッチ・キー) を Chrome で確認
npm run test:strings  # 日本語と英語の文言がそろっているかを確認
node --check server.js && node --check usbmux.js && node --check mdns.js && node --check fmp4.js && for f in public/*.js; do node --check "$f"; done
```

開発のルールは [CLAUDE.md](CLAUDE.md) にあります。

## ライセンス

[MIT License](LICENSE) (Copyright (c) 2026 yamamotoxqx)
