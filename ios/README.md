# Mado クライアント (iPhone アプリ)

docs/SPEC.md の 3 章・8 章を参照。

```
cp ios/Local.xcconfig.example ios/Local.xcconfig   # Team ID と Bundle ID を書く
cd ios && xcodegen generate
xcodebuild -project ios/Mado.xcodeproj -scheme Mado -destination 'generic/platform=iOS' -allowProvisioningUpdates build
```

- `Mado.xcodeproj` は生成物 (Git 管理しない)。ファイルを足したら `xcodegen generate` をやり直す。
- 構成: `Camera/` カメラ (3.1)、`Recording/` 録画と送信待ちバッファ (3.2・3.3)、`Net/` WebSocket サーバー (4)、`UI/` 画面 (8)。
