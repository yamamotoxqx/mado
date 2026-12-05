// Mac のカメラ (Camera Extension、desktop/camera-extension/) を作る (SPEC 6.3)。build-app.mjs から呼ぶ。単体でも動く:
//   node scripts/build-camera.mjs
// - XcodeGen で .xcodeproj を作り、xcodebuild -allowProvisioningUpdates で拡張と入れ物のアプリ (MadoCameraHost) をビルドする。
//   Xcode の自動署名が、App ID (im.yam.mado.desktop / .camera) の System Extension・App Groups と、この Mac 用の開発プロファイルを用意する。
// - 拡張の CFBundleVersion はビルドごとに増やす (2026-01-01 からの分)。増えないと入れ直しても置き換わらない
// - PC アプリ (Tauri) に入れるプロファイル: desktop/Local.env の MAC_PROVISION_PROFILE があればそれ、無ければ入れ物のアプリの embedded.provisionprofile
// チーム ID が無い (ad-hoc 署名のビルド・CI) ときは作らない (null を返す。Mac のカメラの無いアプリになる)
// 配る版 (buildCamera({ release: true })。npm run release から。SPEC 6.2):
//   xcodebuild archive → -exportArchive (method developer-id) を -allowProvisioningUpdates で。Xcode が im.yam.mado.desktop の
//   Developer ID のプロファイル (System Extension・App Groups 入り、端末の登録なし) を作り、拡張を Developer ID で署名する
//   (拡張はプロファイルの要るエンタイトルメントを持たないので、拡張のプロファイルはふつう作られない)。
//   書き出した MadoCameraHost.app の中の拡張と embedded.provisionprofile を使う。プロファイルが Developer ID 用で
//   APPLE_RELEASE_IDENTITY の証明書が入っていること、拡張に get-task-allow が無いことを確かめ、違えば止める
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { localEnv, signingIdentity, releaseIdentity, identitySha1 } from './signing.mjs';

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(DESKTOP, '..');
const PROJECT_DIR = path.join(DESKTOP, 'camera-extension');
const DERIVED = path.join(DESKTOP, 'build', 'camera-dd');
const RELEASE_DIR = path.join(DESKTOP, 'build', 'camera-release');
export const EXT_ID = 'im.yam.mado.desktop.camera';
export const APP_ID = 'im.yam.mado.desktop';

/** チーム ID: 環境変数 APPLE_TEAM_ID → desktop/Local.env → ios/Local.xcconfig の DEVELOPMENT_TEAM */
export function teamId() {
  const t = process.env.APPLE_TEAM_ID || localEnv('APPLE_TEAM_ID');
  if (t) return t;
  const x = path.join(ROOT, 'ios', 'Local.xcconfig');
  if (fs.existsSync(x)) {
    const m = /^\s*DEVELOPMENT_TEAM\s*=\s*([A-Z0-9]{10})\s*$/m.exec(fs.readFileSync(x, 'utf8'));
    if (m) return m[1];
  }
  return null;
}

function profileXml(file) {
  return execFileSync('security', ['cms', '-D', '-i', file], { encoding: 'utf8' });
}

/** Developer ID のプロファイルか (ProvisionedDevices が無く、ProvisionsAllDevices が true) */
export function isDeveloperIdProfile(file) {
  const xml = profileXml(file);
  return !/<key>ProvisionedDevices<\/key>/.test(xml) && /<key>ProvisionsAllDevices<\/key>\s*<true\/>/.test(xml);
}

/** 署名に get-task-allow (デバッガーをつなげる。公証で落ちる) が付いているか */
export function hasGetTaskAllow(target) {
  const r = spawnSync('codesign', ['-d', '--entitlements', ':-', target], { encoding: 'utf8' });
  return /com\.apple\.security\.get-task-allow<\/key>\s*<true\/>/.test((r.stdout || '') + (r.stderr || ''));
}

/** プロファイルに入っている証明書の SHA-1 */
export function profileCertSha1s(file) {
  const xml = profileXml(file);
  const block = /<key>DeveloperCertificates<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml);
  if (!block) return [];
  return [...block[1].matchAll(/<data>([\s\S]*?)<\/data>/g)]
    .map(m => crypto.createHash('sha1').update(Buffer.from(m[1].replace(/\s+/g, ''), 'base64')).digest('hex').toUpperCase());
}

export function buildCamera({ quiet = false, release = false } = {}) {
  if (process.platform !== 'darwin') return null;
  if (release) return buildCameraRelease();
  const team = teamId();
  const id = signingIdentity();
  if (!team || id === '-') {
    console.log('\nMac のカメラ: 作りません (署名のチーム ID か証明書が無い。desktop/Local.env の APPLE_TEAM_ID / APPLE_SIGNING_IDENTITY)');
    return null;
  }
  if (spawnSync('xcodegen', ['--version']).status !== 0) throw new Error('xcodegen が要ります (brew install xcodegen)');
  execFileSync('xcodegen', ['generate', '--quiet'], { cwd: PROJECT_DIR, stdio: 'inherit' });

  // 2026-01-01 からの分。ビルドごとに増える
  const version = String(Math.floor((Date.now() - Date.UTC(2026, 0, 1)) / 60000));
  console.log(`\nMac のカメラをビルドします (CFBundleVersion ${version})`);
  xcodebuild(team, [
    '-project', path.join(PROJECT_DIR, 'MadoCamera.xcodeproj'), '-scheme', 'MadoCameraHost', '-configuration', 'Release',
    '-derivedDataPath', DERIVED, '-allowProvisioningUpdates', '-allowProvisioningDeviceRegistration',
    `DEVELOPMENT_TEAM=${team}`, `CURRENT_PROJECT_VERSION=${version}`, 'build',
  ]);
  if (!quiet) console.log('  xcodebuild: OK');

  const products = path.join(DERIVED, 'Build', 'Products', 'Release');
  const ext = path.join(products, `${EXT_ID}.systemextension`);
  const host = path.join(products, 'MadoCameraHost.app');
  const profile = localEnv('MAC_PROVISION_PROFILE') || path.join(host, 'Contents', 'embedded.provisionprofile');
  if (!fs.existsSync(ext)) throw new Error(`拡張ができていません: ${ext}`);
  if (!fs.existsSync(profile)) throw new Error(`プロビジョニングプロファイルがありません: ${profile}`);

  // アプリを署名する証明書がプロファイルに入っていないと、macOS がアプリを起動させない
  if (/^[0-9A-F]{40}$/i.test(id) && !profileCertSha1s(profile).includes(id.toUpperCase())) {
    throw new Error('プロビジョニングプロファイルに、アプリを署名する証明書 (APPLE_SIGNING_IDENTITY) が入っていません。'
      + 'Xcode で同じ証明書を選ぶか、MAC_PROVISION_PROFILE を作り直してください');
  }
  return { ext, profile, team, version };
}

/** xcodebuild を動かし、失敗したらエラーの行だけ出して止める (チーム ID は伏せる) */
function xcodebuild(team, args, what = 'Mac のカメラのビルド') {
  const r = spawnSync('xcodebuild', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const out = (r.stdout || '') + (r.stderr || '');
  if (r.status === 0) return out;
  const errs = out.split('\n').filter(l => /error:|rror Domain/.test(l)).slice(0, 12).join('\n').replaceAll(team, '<Team ID>');
  console.error(errs || out.slice(-4000).replaceAll(team, '<Team ID>'));
  if (/provisioning|Provisioning|profile|No Account|signing certificate|Developer ID/i.test(errs)) {
    console.error([
      '',
      'Mac のカメラの署名 (プロビジョニングプロファイル) を用意できませんでした。',
      '  1. Xcode → Settings → Accounts に Apple ID が入っていて、チームが選べることを確かめる',
      '     (配る版は Developer ID のプロファイルを作るので、チームの Account Holder か Admin の Apple ID が要る)',
      '  2. desktop/camera-extension/MadoCamera.xcodeproj を Xcode で開き、MadoCamera と MadoCameraHost の',
      '     Signing & Capabilities で Team を選ぶ (System Extension と App Groups が自動で付く)',
      '  3. もう一度 npm run build (配る版は npm run release)',
    ].join('\n'));
  }
  throw new Error(`${what}に失敗しました`);
}

/** 配る版: archive → Developer ID で書き出し。拡張とアプリ用のプロファイルを返す */
function buildCameraRelease() {
  const team = teamId();
  const id = releaseIdentity();
  if (!team || !id) throw new Error('配る版の Mac のカメラには、チーム ID と APPLE_RELEASE_IDENTITY (Developer ID Application) が要ります (desktop/Local.env)');
  const sha1 = identitySha1(id);
  if (!sha1) throw new Error('APPLE_RELEASE_IDENTITY の証明書がキーチェーンに見つかりません (security find-identity -v -p codesigning)');
  if (spawnSync('xcodegen', ['--version']).status !== 0) throw new Error('xcodegen が要ります (brew install xcodegen)');
  execFileSync('xcodegen', ['generate', '--quiet'], { cwd: PROJECT_DIR, stdio: 'inherit' });

  const version = String(Math.floor((Date.now() - Date.UTC(2026, 0, 1)) / 60000));
  fs.rmSync(RELEASE_DIR, { recursive: true, force: true });
  fs.mkdirSync(RELEASE_DIR, { recursive: true });
  const archive = path.join(RELEASE_DIR, 'MadoCameraHost.xcarchive');
  const exportDir = path.join(RELEASE_DIR, 'export');

  console.log(`\nMac のカメラ (配る版) をビルドします (CFBundleVersion ${version})`);
  xcodebuild(team, [
    '-project', path.join(PROJECT_DIR, 'MadoCamera.xcodeproj'), '-scheme', 'MadoCameraHost', '-configuration', 'Release',
    '-derivedDataPath', path.join(RELEASE_DIR, 'dd'), '-archivePath', archive, '-allowProvisioningUpdates',
    `DEVELOPMENT_TEAM=${team}`, `CURRENT_PROJECT_VERSION=${version}`, 'archive',
  ], 'Mac のカメラの archive');
  console.log('  xcodebuild archive: OK');

  // Developer ID で書き出す。Xcode がアプリと拡張の Developer ID のプロファイルを作る (自動署名)
  const opts = path.join(RELEASE_DIR, 'ExportOptions.plist');
  fs.writeFileSync(opts, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>method</key><string>developer-id</string>
	<key>destination</key><string>export</string>
	<key>signingStyle</key><string>automatic</string>
	<key>teamID</key><string>${team}</string>
</dict>
</plist>
`);
  xcodebuild(team, ['-exportArchive', '-archivePath', archive, '-exportPath', exportDir, '-exportOptionsPlist', opts,
    '-allowProvisioningUpdates'], 'Mac のカメラの書き出し (Developer ID)');
  console.log('  xcodebuild -exportArchive (developer-id): OK');

  const host = path.join(exportDir, 'MadoCameraHost.app');
  const ext = path.join(host, 'Contents', 'Library', 'SystemExtensions', `${EXT_ID}.systemextension`);
  const profile = path.join(host, 'Contents', 'embedded.provisionprofile');
  const extProfile = path.join(ext, 'Contents', 'embedded.provisionprofile');
  for (const f of [ext, profile]) if (!fs.existsSync(f)) throw new Error(`書き出しにありません: ${path.relative(DESKTOP, f)}`);
  // 拡張のエンタイトルメント (Sandbox・チーム ID を頭に付けた App Group・network.client) はプロファイルが要らないので、
  // Xcode は拡張にはふつう入れない。入っていれば同じように確かめる
  const profiles = [[profile, 'アプリ (im.yam.mado.desktop)']];
  if (fs.existsSync(extProfile)) profiles.push([extProfile, '拡張 (im.yam.mado.desktop.camera)']);
  for (const [f, what] of profiles) {
    if (!isDeveloperIdProfile(f)) throw new Error(`${what}のプロファイルが Developer ID 用ではありません (端末の登録がある)`);
    if (!profileCertSha1s(f).includes(sha1)) throw new Error(`${what}のプロファイルに APPLE_RELEASE_IDENTITY の証明書が入っていません`);
  }
  const signer = spawnSync('codesign', ['-dvv', ext], { encoding: 'utf8' }).stderr || '';
  if (!/^Authority=Developer ID Application:/m.test(signer)) throw new Error('拡張が Developer ID で署名されていません');
  if (hasGetTaskAllow(ext)) throw new Error('拡張に com.apple.security.get-task-allow が付いています');
  console.log('  プロファイル: Developer ID 用 (端末の登録なし)・証明書あり / 拡張: Developer ID・get-task-allow なし');
  return { ext, profile, team, version };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = buildCamera({ release: process.argv.includes('--release') });
  if (r) console.log(`拡張: ${r.ext}\nプロファイル: ${r.profile === localEnv('MAC_PROVISION_PROFILE') ? 'MAC_PROVISION_PROFILE' : '入れ物のアプリのもの'}`);
}
