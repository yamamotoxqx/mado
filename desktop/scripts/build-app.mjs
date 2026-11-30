// Mac アプリ (.app / .dmg) を作る: サーバーの単体実行化 → tauri build → 署名の確認。
//   署名の ID は scripts/signing.mjs で決める (環境変数 APPLE_SIGNING_IDENTITY か desktop/Local.env。無ければ ad-hoc)。
//   ad-hoc でも bundle 全体を署名する (識別子 = Bundle ID、Info.plist も署名に結び付く)。
//   リンカーが付ける署名だけだと、macOS のローカルネットワークの許可が効かないため。公証はしない (SPEC 6.2)
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { signingIdentity, identityLabel } from './signing.mjs';

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const id = signingIdentity();
const env = { ...process.env, APPLE_SIGNING_IDENTITY: id };
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit', cwd: DESKTOP, env });

run(process.execPath, [path.join(DESKTOP, 'scripts', 'build-server.mjs')]);
run(path.join(DESKTOP, 'node_modules', '.bin', 'tauri'), ['build', '--bundles', 'app,dmg']);

if (process.platform === 'darwin') {
  const app = path.join(DESKTOP, 'src-tauri', 'target', 'release', 'bundle', 'macos', 'Mado.app');
  const describe = f => {
    const r = spawnSync('codesign', ['-dv', '--entitlements', ':-', f], { encoding: 'utf8' });
    const out = (r.stderr || '') + (r.stdout || '');
    const pick = k => (new RegExp(`^${k}=(.*)$`, 'm').exec(out) || [])[1] || '?';
    return { identifier: pick('Identifier'), flags: pick('CodeDirectory v=\\d+ size=\\d+ flags'), jit: /allow-jit/.test(out), sealed: /Sealed Resources/.test(out) };
  };
  console.log(`\n署名: ${identityLabel(id)}`);
  for (const f of [app, path.join(app, 'Contents', 'MacOS', 'mado-server')]) {
    const d = describe(f);
    console.log(`  ${path.relative(path.dirname(app), f)}: 識別子 ${d.identifier}, ${d.flags}${d.jit ? ', JIT 許可' : ''}${d.sealed ? ', リソース封印' : ''}`);
  }
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  console.log('  codesign --verify: OK');
  const dmgDir = path.join(DESKTOP, 'src-tauri', 'target', 'release', 'bundle', 'dmg');
  for (const f of fs.readdirSync(dmgDir).filter(n => n.endsWith('.dmg'))) console.log(`\n.dmg: ${path.join(dmgDir, f)}`);
}
