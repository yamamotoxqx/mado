// 中身のない入れ物 (project.yml の MadoCameraHost)。
// Xcode の自動署名に PC アプリ (im.yam.mado.desktop) 用のプロビジョニングプロファイルを作らせるためだけにビルドする。
// 配らない・動かさない。build-camera.mjs がこのアプリの embedded.provisionprofile を Tauri のアプリに入れる。
import Foundation
print("MadoCameraHost: プロファイルを作るための入れ物です。Mado.app を使ってください。")
