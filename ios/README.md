# Mado クライアント (iPhone アプリ)

docs/SPEC.md の 3 章・8 章を参照。

```
cp ios/Local.xcconfig.example ios/Local.xcconfig   # Team ID と Bundle ID を書く
cd ios && xcodegen generate
xcodebuild -project ios/Mado.xcodeproj -scheme Mado -destination 'generic/platform=iOS' -allowProvisioningUpdates build
```

- `Mado.xcodeproj` は生成物 (Git 管理しない)。ファイルを足したら `xcodegen generate` をやり直す。
- 構成: `Camera/` カメラ (3.1)、`Recording/` 録画と送信待ちバッファ (3.2・3.3)、`Net/` WebSocket サーバー (4)、`UI/` 画面 (8)。
- `Mado/PrivacyInfo.xcprivacy` はプライバシーマニフェスト。Required Reason API を新しく使ったら追記する (SPEC 13 章)。

## App Store へのアップロード

SPEC 13 章。署名は Local.xcconfig のチーム。

1. Xcode で Product > Archive (スキーム Mado、Any iOS Device)。またはコマンドで:
   ```
   xcodebuild -project ios/Mado.xcodeproj -scheme Mado -configuration Release -destination 'generic/platform=iOS' -archivePath build/Mado.xcarchive -allowProvisioningUpdates archive
   ```
2. Organizer > Distribute App > App Store Connect > Upload
3. ビルド番号 (`project.yml` の `CURRENT_PROJECT_VERSION`) はアップロードごとに 1 ずつ上げる (同じ番号は受け付けられない)。上げたら `xcodegen generate` をやり直す。

