// Mac の署名に使う ID を決める (SPEC 6.2)。
//   環境変数 APPLE_SIGNING_IDENTITY → desktop/Local.env (Git 管理しない) の順。どちらも無ければ "-" (ad-hoc)
// ID は tauri.conf.json やコミットするファイルには書かない。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function signingIdentity() {
  return process.env.APPLE_SIGNING_IDENTITY || localEnv('APPLE_SIGNING_IDENTITY') || '-';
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
