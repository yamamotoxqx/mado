// PC アプリを作る。Mac は .app / .dmg、Windows は .exe (NSIS)、Linux は .AppImage / .deb (Windows・Linux はベータ。SPEC 6.1)。
// Mac の流れ: サーバーの単体実行化 → Mac のカメラ (拡張) → tauri build → 拡張とプロファイルを入れて署名し直す → .dmg。
//   署名の ID は scripts/signing.mjs で決める (環境変数 APPLE_SIGNING_IDENTITY か desktop/Local.env。無ければ ad-hoc)。
//   ad-hoc でも bundle 全体を署名する (識別子 = Bundle ID、Info.plist も署名に結び付く)。
//   リンカーが付ける署名だけだと、macOS のローカルネットワークの許可が効かないため。公証はしない (SPEC 6.2)
// Mac のカメラ (SPEC 6.3) は、チーム ID と証明書があるときだけ入れる (build-camera.mjs)。そのときは
//   - 拡張を Contents/Library/SystemExtensions/、プロファイルを Contents/embedded.provisionprofile に入れる
//   - 署名は内側から: 拡張 (Xcode が署名済み) → sidecar (JIT のエンタイトルメントだけ) → アプリ (System Extension・App Group も)
//     Tauri は sidecar にもアプリと同じエンタイトルメントを付けるので、System Extension のものを付けたアプリはここで署名し直す
//   - .dmg は署名し直したアプリから hdiutil で作る (tauri の dmg は署名し直す前のアプリになるため)
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { signingIdentity, identityLabel, ENTITLEMENTS } from './signing.mjs';
import { buildCamera, EXT_ID, APP_ID } from './build-camera.mjs';

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const id = signingIdentity();
// ビルド番号 = git のコミット数 (SPEC 9.2)。Info.plist の CFBundleVersion と、メニュー・設定の足元に出す番号 (build.rs の MADO_BUILD) を同じにする
const buildNumber = (() => {
  const r = spawnSync('git', ['rev-list', '--count', 'HEAD'], { cwd: DESKTOP, encoding: 'utf8' });
  const n = r.status === 0 ? r.stdout.trim() : '';
  return /^\d+$/.test(n) ? n : JSON.parse(fs.readFileSync(path.join(DESKTOP, 'src-tauri', 'tauri.conf.json'), 'utf8')).bundle.macOS.bundleVersion;
})();
const env = { ...process.env, APPLE_SIGNING_IDENTITY: id, MADO_BUILD_NUMBER: buildNumber };
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit', cwd: DESKTOP, env });

console.log(`ビルド番号: ${buildNumber} (git のコミット数)`);
run(process.execPath, [path.join(DESKTOP, 'scripts', 'build-server.mjs')]);
const camera = buildCamera();   // Mac 以外では何もしない (null)
// 作る配布物: Mac は .app と .dmg (Mac のカメラを入れるときの .dmg は下で作り直す)、Windows は署名なしの .exe (NSIS)、Linux は .AppImage と .deb (ベータ。SPEC 6.1)
const bundles = { darwin: camera ? 'app' : 'app,dmg', win32: 'nsis', linux: 'appimage,deb' }[process.platform];
if (!bundles) throw new Error(`この OS (${process.platform}) 向けの配布物はまだ用意していません`);
// node_modules/.bin/tauri は Windows では .cmd になり、シェルなしでは起動できないので、CLI の JS を node で直接動かす
// ビルド番号は Info.plist の CFBundleVersion に入れる (Windows・Linux では使われない)
run(process.execPath, [path.join(DESKTOP, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'), 'build', '--bundles', bundles,
  '--config', JSON.stringify({ bundle: { macOS: { bundleVersion: buildNumber } } })]);

if (process.platform !== 'darwin') {
  const BUNDLE = path.join(DESKTOP, 'src-tauri', 'target', 'release', 'bundle');
  for (const sub of ['nsis', 'appimage', 'deb']) {
    const dir = path.join(BUNDLE, sub);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter(n => /\.(exe|AppImage|deb)$/.test(n))) {
      console.log(`配布物: ${path.join(dir, f)} (${(fs.statSync(path.join(dir, f)).size / 1048576).toFixed(0)} MB)`);
    }
  }
}

if (process.platform === 'darwin') {
  const BUNDLE = path.join(DESKTOP, 'src-tauri', 'target', 'release', 'bundle');
  const app = path.join(BUNDLE, 'macos', 'Mado.app');
  const sidecar = path.join(app, 'Contents', 'MacOS', 'mado-server');
  const describe = f => {
    const r = spawnSync('codesign', ['-dv', '--entitlements', ':-', f], { encoding: 'utf8' });
    const out = (r.stderr || '') + (r.stdout || '');
    const pick = k => (new RegExp(`^${k}=(.*)$`, 'm').exec(out) || [])[1] || '?';
    return {
      identifier: pick('Identifier'), flags: pick('CodeDirectory v=\\d+ size=\\d+ flags'), jit: /allow-jit/.test(out), sealed: /Sealed Resources/.test(out),
      sysext: /system-extension\.install/.test(out), group: /application-groups/.test(out), sandbox: /app-sandbox/.test(out),
    };
  };

  if (camera) {
    const sysDir = path.join(app, 'Contents', 'Library', 'SystemExtensions');
    fs.rmSync(sysDir, { recursive: true, force: true });
    fs.mkdirSync(sysDir, { recursive: true });
    execFileSync('ditto', [camera.ext, path.join(sysDir, `${EXT_ID}.systemextension`)]);
    fs.copyFileSync(camera.profile, path.join(app, 'Contents', 'embedded.provisionprofile'));

    // アプリのエンタイトルメント = いつもの (JIT) + System Extension を入れる + App Group。チーム ID は Git に入れないのでここで作る
    const base = fs.readFileSync(ENTITLEMENTS, 'utf8');
    const extra = `
	<key>com.apple.application-identifier</key>
	<string>${camera.team}.${APP_ID}</string>
	<key>com.apple.developer.team-identifier</key>
	<string>${camera.team}</string>
	<key>com.apple.developer.system-extension.install</key>
	<true/>
	<key>com.apple.security.application-groups</key>
	<array>
		<string>${camera.team}.${APP_ID}</string>
	</array>
`;
    const appEnt = path.join(DESKTOP, 'build', 'entitlements.app.plist');
    fs.mkdirSync(path.dirname(appEnt), { recursive: true });
    fs.writeFileSync(appEnt, base.replace(/<\/dict>\s*<\/plist>\s*$/, `${extra}</dict>\n</plist>\n`));

    const sideId = describe(sidecar).identifier;
    const sign = (target, ents, ident) => execFileSync('codesign', [
      '--force', '--sign', id, '--options', 'runtime', '--timestamp=none', '--entitlements', ents,
      ...(ident && ident !== '?' ? ['--identifier', ident] : []), target,
    ], { stdio: 'inherit' });
    sign(sidecar, ENTITLEMENTS, sideId);
    sign(app, appEnt, APP_ID);

    // .dmg (アプリと「アプリケーション」へのリンク)
    const dmgDir = path.join(BUNDLE, 'dmg');
    fs.rmSync(dmgDir, { recursive: true, force: true });
    fs.mkdirSync(dmgDir, { recursive: true });
    const stage = path.join(DESKTOP, 'build', 'dmg-stage');
    fs.rmSync(stage, { recursive: true, force: true });
    fs.mkdirSync(stage, { recursive: true });
    execFileSync('ditto', [app, path.join(stage, 'Mado.app')]);
    fs.symlinkSync('/Applications', path.join(stage, 'Applications'));
    const version = JSON.parse(fs.readFileSync(path.join(DESKTOP, 'src-tauri', 'tauri.conf.json'), 'utf8')).version;
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x64';
    execFileSync('hdiutil', ['create', '-volname', 'Mado', '-srcfolder', stage, '-ov', '-format', 'UDZO',
      path.join(dmgDir, `Mado_${version}_${arch}.dmg`)], { stdio: 'ignore' });
    fs.rmSync(stage, { recursive: true, force: true });
  }

  console.log(`\n署名: ${identityLabel(id)}`);
  const targets = [app, sidecar];
  if (camera) targets.push(path.join(app, 'Contents', 'Library', 'SystemExtensions', `${EXT_ID}.systemextension`));
  for (const f of targets) {
    const d = describe(f);
    const ents = [d.jit && 'JIT 許可', d.sysext && 'System Extension', d.group && 'App Group', d.sandbox && 'Sandbox'].filter(Boolean).join('・');
    console.log(`  ${path.relative(path.dirname(app), f)}: 識別子 ${d.identifier}, ${d.flags}${ents ? `, ${ents}` : ''}${d.sealed ? ', リソース封印' : ''}`);
  }
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  console.log('  codesign --verify: OK');
  console.log(`  ビルド番号: ${buildNumber}`);
  console.log(camera ? `  Mac のカメラ: 入れた (CFBundleVersion ${camera.version})` : '  Mac のカメラ: 入っていない');
  const dmgDir = path.join(BUNDLE, 'dmg');
  for (const f of fs.readdirSync(dmgDir).filter(n => n.endsWith('.dmg'))) console.log(`\n.dmg: ${path.join(dmgDir, f)}`);
}
