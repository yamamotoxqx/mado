# Mado

iPhone の Safari でページを開くだけで、カメラ映像を

- **リアルタイム表示**: 低遅延 (WebRTC、画質は控えめ) で別のページから確認
- **録画**: フル画質 (最大 4K) をサーバーの指定フォルダに保存 (遅延あり・iPhone には保存しない)

できる Web アプリです。サーバーは Node.js だけで動くので macOS / Linux / Windows のどれでも使えます。

## 必要なもの

- Node.js 18 以上
- (推奨) ffmpeg — 録画終了後に無劣化で再mux し、シークや再生時間の表示を安定させます。無くても録画はできます。
  - macOS: `brew install ffmpeg` / Ubuntu: `sudo apt install ffmpeg` / Windows: `winget install ffmpeg`

## 起動

```bash
npm install
npm start
```

起動するとターミナルに URL と QR コードが出ます。

| 用途 | URL |
| --- | --- |
| iPhone (カメラ送信) | `https://<サーバーのIP>:8443/camera` |
| PC (確認・操作) | `http://<サーバーのIP>:8080/viewer` |
| OBS ブラウザソース | `http://localhost:8080/viewer?clean=1` |

### iPhone で初めて開くとき

自己署名証明書を使うため「この接続ではプライバシーが保護されません」と表示されます。
**詳細を表示 → このWebサイトを閲覧** で進み、「カメラを開始」をタップしてカメラ・マイクを許可してください。
(Safari でカメラを使うには HTTPS が必須なので、証明書は初回起動時に自動生成しています。)

警告を出したくない場合は [mkcert](https://github.com/FiloSottile/mkcert) などで証明書を作り、iPhone にルート証明書をインストールしたうえで次のように指定します。

```bash
TLS_CERT=./mycert.pem TLS_KEY=./mykey.pem npm start
```

## 使い方

- **カメラ切替**: 前面 / 背面広角 / 超広角 / 望遠 など、Safari が見せるカメラから選べます (iPhone 側の「切替」ボタンでも順送り)。
- **録画解像度・fps**: 720p / 1080p / 4K、24〜60fps。要求どおりにならない組み合わせ (例: 機種によっては 4K60) のときは実際の値と警告が表示されます。
- **コーデック・ビットレート**: 自動 (H.264) / HEVC / VP9 (端末が対応しているもののみ)。ビットレート 0 は自動 (4K30 で 45Mbps など)。
- **録画中に設定を変えた場合**: その時点でファイルを区切り、続きを `_part2` などの新しいファイルに保存します。
- **リアルタイム表示の画質**: 縦解像度・fps・ビットレートを録画とは別に設定できます。WebRTC が繋がらない環境 (別ネットワーク越しなど) では「JPEG 中継」に切り替えるとサーバー経由で表示できます。
- **黒画面**: iPhone 側の「黒画面」で画面を真っ黒にでき、発熱・電池消費を少し抑えられます (送信・録画は継続)。

## 録画の仕組み

1. iPhone の MediaRecorder がフル画質で 1 秒ごとにチャンクを作る
2. 録画専用の WebSocket でサーバーへ順番に送信 (サーバーが受け取った分だけ iPhone のメモリから消す)
3. 回線が細くて送信が追いつかなくても、iPhone 側で溜めながら順に送り続ける (iPhone の画面に「未送信 ○MB」と表示)
4. 接続が切れても自動で再接続し、未着のチャンクから再送 (5 分以内)
5. 停止後、ffmpeg があれば `-c copy` で再mux して完成

保存先は既定で `./recordings`。変更するには:

```bash
REC_DIR=/mnt/storage/camera npm start
# または
node server.js --rec-dir /mnt/storage/camera
```

ファイル名の例: `20261128-174512_3840x2160_30fps.mp4`

## 設定一覧 (環境変数 / 引数)

| 環境変数 | 引数 | 既定値 | 内容 |
| --- | --- | --- | --- |
| `HTTPS_PORT` | `--https-port` | 8443 | HTTPS ポート (iPhone 用) |
| `HTTP_PORT` | `--http-port` | 8080 | HTTP ポート (ビューアー・OBS 用、0 で無効) |
| `REC_DIR` | `--rec-dir` | `./recordings` | 録画の保存先 |
| `REMUX` | `--remux` | auto | `off` で再mux しない |
| `FFMPEG_PATH` | | `ffmpeg` | ffmpeg の場所 |
| `TLS_CERT` / `TLS_KEY` | | (自動生成) | 自前の証明書 |
| `ICE_SERVERS` | | `[]` | 例: `[{"urls":"stun:stun.l.google.com:19302"}]` |

画面で変更した設定は `data/config.json` に保存され、次回も引き継がれます。

## 注意点

- 送信中は Safari を前面にして画面を点けたままにしてください。他のアプリに切り替える・ロックすると iOS がカメラを止めます (戻ると自動で再開し、録画は新しい part に続きます)。
  設定 → 画面表示と明るさ → 自動ロック を「なし」にしておくと安心です。
- 4K・60fps が使えるかは iPhone の機種と iOS / Safari のバージョン次第です。実際の解像度は画面に表示されます。
- 4K で長時間録画すると iPhone が熱くなりやすいです。充電しながら、ケースを外すなどしてください。
- このサーバーには認証がありません。LAN 内で使うか、外部公開する場合はリバースプロキシで認証をかけてください。
- ファイアウォールで 8443 / 8080 を許可してください (macOS は初回起動時のダイアログ、Windows は Defender の許可)。
