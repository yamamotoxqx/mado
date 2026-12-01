// Mac のカメラ (Camera Extension、desktop/camera-extension/) を作る (SPEC 6.3)。build-app.mjs から呼ぶ。単体でも動く:
//   node scripts/build-camera.mjs
// - XcodeGen で .xcodeproj を作り、xcodebuild -allowProvisioningUpdates で拡張と入れ物のアプリ (MadoCameraHost) をビルドする。
//   Xcode の自動署名が、App ID (im.yam.mado.desktop / .camera) の System Extension・App Groups と、この Mac 用の開発プロファイルを用意する。
// - 拡張の CFBundleVersion はビルドごとに増やす (2026-01-01 からの分)。増えないと入れ直しても置き換わらない
// - PC アプリ (Tauri) に入れるプロファイル: desktop/Local.env の MAC_PROVISION_PROFILE があればそれ、無ければ入れ物のアプリの embedded.provisionprofile
// チーム ID が無い (ad-hoc 署名のビルド・CI) ときは作らない (null を返す。Mac のカメラの無いアプリになる)
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { localEnv, signingIdentity } from './signing.mjs';

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(DESKTOP, '..');
const PROJECT_DIR = path.join(DESKTOP, 'camera-extension');
const DERIVED = path.join(DESKTOP, 'build', 'camera-dd');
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

/** プロファイルに入っている証明書の SHA-1 */
function profileCertSha1s(file) {
  const xml = execFileSync('security', ['cms', '-D', '-i', file], { encoding: 'utf8' });
  const block = /<key>DeveloperCertificates<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml);
  if (!block) return [];
  return [...block[1].matchAll(/<data>([\s\S]*?)<\/data>/g)]
    .map(m => crypto.createHash('sha1').update(Buffer.from(m[1].replace(/\s+/g, ''), 'base64')).digest('hex').toUpperCase());
}

export function buildCamera({ quiet = false } = {}) {
  if (process.platform !== 'darwin') return null;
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
  const r = spawnSync('xcodebuild', [
    '-project', path.join(PROJECT_DIR, 'MadoCamera.xcodeproj'), '-scheme', 'MadoCameraHost', '-configuration', 'Release',
    '-derivedDataPath', DERIVED, '-allowProvisioningUpdates', '-allowProvisioningDeviceRegistration',
    `DEVELOPMENT_TEAM=${team}`, `CURRENT_PROJECT_VERSION=${version}`, 'build',
  ], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const out = (r.stdout || '') + (r.stderr || '');
  if (r.status !== 0) {
    const errs = out.split('\n').filter(l => /error:/.test(l)).slice(0, 12).join('\n').replaceAll(team, '<Team ID>');
    console.error(errs || out.slice(-4000).replaceAll(team, '<Team ID>'));
    if (/provisioning|Provisioning|profile|No Account|signing certificate/i.test(errs)) {
      console.error([
        '',
        'Mac のカメラの署名 (プロビジョニングプロファイル) を用意できませんでした。',
        '  1. Xcode → Settings → Accounts に Apple ID が入っていて、チームが選べることを確かめる',
        '  2. desktop/camera-extension/MadoCamera.xcodeproj を Xcode で開き、MadoCamera と MadoCameraHost の',
        '     Signing & Capabilities で Team を選ぶ (System Extension と App Groups が自動で付く)',
        '  3. もう一度 npm run build',
      ].join('\n'));
    }
    throw new Error('Mac のカメラのビルドに失敗しました');
  }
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = buildCamera();
  if (r) console.log(`拡張: ${r.ext}\nプロファイル: ${r.profile === localEnv('MAC_PROVISION_PROFILE') ? 'MAC_PROVISION_PROFILE' : '入れ物のアプリのもの'}`);
}
