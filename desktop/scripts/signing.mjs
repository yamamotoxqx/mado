// Mac の署名に使う ID を決める (SPEC 6.2)。
//   開発用 (npm run build): 環境変数 APPLE_SIGNING_IDENTITY → desktop/Local.env (Git 管理しない) の順。どちらも無ければ "-" (ad-hoc)
//   配る版 (npm run release): APPLE_RELEASE_IDENTITY (Developer ID Application) と公証の APPLE_NOTARY_PROFILE。無ければ止める
// ID は tauri.conf.json やコミットするファイルには書かない。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function signingIdentity() {
  return process.env.APPLE_SIGNING_IDENTITY || localEnv('APPLE_SIGNING_IDENTITY') || '-';
}

/** 配る版の署名 (Developer ID Application)。無ければ '' */
export function releaseIdentity() {
  return process.env.APPLE_RELEASE_IDENTITY || localEnv('APPLE_RELEASE_IDENTITY');
}

/** 公証 (notarytool) のキーチェーンプロファイルの名前。無ければ '' */
export function notaryProfile() {
  return process.env.APPLE_NOTARY_PROFILE || localEnv('APPLE_NOTARY_PROFILE');
}

/** 署名の ID (名前か SHA-1) → キーチェーンの証明書の SHA-1 (大文字)。見つからない・名前が複数に当たるときは null */
export function identitySha1(id) {
  if (!id || id === '-') return null;
  if (/^[0-9A-F]{40}$/i.test(id)) return id.toUpperCase();
  const out = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
  const hits = [...out.matchAll(/^\s*\d+\) ([0-9A-F]{40}) "(.*)"$/gm)].filter(m => m[2] === id || m[2].startsWith(id));
  const uniq = [...new Set(hits.map(m => m[1]))];
  return uniq.length === 1 ? uniq[0] : null;
}

/** desktop/Local.env (Git 管理しない) の値。KEY="value" の形。無ければ '' */
export function localEnv(key) {
  const file = path.join(DESKTOP, 'Local.env');
  if (!fs.existsSync(file)) return '';
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = new RegExp(`^\\s*${key}\\s*=\\s*"?([^"#]*?)"?\\s*(#.*)?$`).exec(line);
    if (m && m[1].trim()) return m[1].trim();
  }
  return '';
}

export const ENTITLEMENTS = path.join(DESKTOP, 'src-tauri', 'entitlements.plist');

/** 表示用 (チーム ID などは出さず、種類だけ) */
export function identityLabel(id) {
  if (id === '-') return 'ad-hoc (証明書なし)';
  if (/^[0-9A-F]{40}$/i.test(id)) return `証明書 SHA-1 ${id.slice(0, 8)}…`;
  return id.replace(/:.*$/, '') + ' 証明書';   // 名前やチーム ID は出さない
}
