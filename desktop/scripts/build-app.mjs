// PC アプリを作る。Mac は .app / .dmg、Windows は .exe (NSIS)、Linux は .AppImage / .deb (Linux はベータ。SPEC 6.1)。
// Mac の流れ: サーバーの単体実行化 → Mac のカメラ (拡張) → tauri build → 拡張とプロファイルを入れて署名し直す → .dmg。
//   署名の ID は scripts/signing.mjs で決める (環境変数 APPLE_SIGNING_IDENTITY か desktop/Local.env。無ければ ad-hoc)。
//   ad-hoc でも bundle 全体を署名する (識別子 = Bundle ID、Info.plist も署名に結び付く)。
//   リンカーが付ける署名だけだと、macOS のローカルネットワークの許可が効かないため。
// Mac のカメラ (SPEC 6.3) は、チーム ID と証明書があるときだけ入れる (build-camera.mjs)。そのときは
//   - 拡張を Contents/Library/SystemExtensions/、プロファイルを Contents/embedded.provisionprofile に入れる
//   - 署名は内側から: 拡張 (Xcode が署名済み) → sidecar (JIT のエンタイトルメントだけ) → アプリ (System Extension・App Group も)
//     Tauri は sidecar にもアプリと同じエンタイトルメントを付けるので、System Extension のものを付けたアプリはここで署名し直す
//   - .dmg は署名し直したアプリから hdiutil で作る (tauri の dmg は署名し直す前のアプリになるため)。背景と並びは Finder に書かせる (makeStyledDmg)
//
// 2 つのモード (SPEC 6.2):
//   npm run build   … 開発用。Apple Development + この Mac を登録した開発プロファイル。自分の Mac で試す。公証しない
//   npm run release … 配る版 (node scripts/build-app.mjs --release)。Developer ID Application (APPLE_RELEASE_IDENTITY) で
//                     署名し (安全なタイムスタンプ付き)、アプリと .dmg をそれぞれ公証して staple する (APPLE_NOTARY_PROFILE)。
//                     Mac のカメラは Xcode の Developer ID の書き出しのものを使う。Apple シリコン (aarch64) だけ。
//                     出すもの: bundle/dmg/Mado_<version>_aarch64.dmg と、名前を固定したコピー Mado-mac.dmg・Mado-mac.dmg.sha256
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { signingIdentity, releaseIdentity, notaryProfile, identitySha1, identityLabel, ENTITLEMENTS } from './signing.mjs';
import { buildCamera, hasGetTaskAllow, EXT_ID, APP_ID } from './build-camera.mjs';

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE = process.argv.includes('--release');

// .dmg の見た目 (SPEC 6.2)。ウィンドウの中身 640×400 ポイント、アイコン 128、文字 13。
// 座標はアイコンの中心。背景 (desktop/dmg/background*.png) のタイルと矢印に合わせてある。tauri.conf.json の bundle.macOS.dmg も同じ値
const DMG_WINDOW = { width: 640, height: 400 };
const DMG_APP_POS = [180, 170];
const DMG_APPS_POS = [460, 170];
const DMG_TITLEBAR = 32;   // Finder の bounds はタイトルバーを含むので、その分を足す (macOS 26 で 32 ポイント)

if (RELEASE) {
  // 配る版は Mac (Apple シリコン) だけ。足りないものがあれば、ビルドの前に止める
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('npm run release は Apple シリコンの Mac だけで作ります (Intel の Mac 向けは今は作らない)');
  if (!releaseIdentity()) throw new Error('APPLE_RELEASE_IDENTITY (Developer ID Application 証明書) がありません。desktop/Local.env.example を見て desktop/Local.env に書いてください');
  if (!identitySha1(releaseIdentity())) throw new Error('APPLE_RELEASE_IDENTITY の証明書がキーチェーンに見つかりません (security find-identity -v -p codesigning)');
  if (!notaryProfile()) throw new Error('APPLE_NOTARY_PROFILE (notarytool のキーチェーンプロファイル) がありません。desktop/Local.env に書いてください');
  const h = spawnSync('xcrun', ['notarytool', 'history', '--keychain-profile', notaryProfile()], { encoding: 'utf8' });
  if (h.status !== 0) throw new Error(`公証の資格情報 (notarytool のキーチェーンプロファイル「${notaryProfile()}」) が使えません: ${(h.stderr || '').trim().split('\n').pop()}`);
}
const id = RELEASE ? releaseIdentity() : signingIdentity();
// ビルド番号 = git のコミット数 (SPEC 9.2)。Info.plist の CFBundleVersion と、メニュー・設定の足元に出す番号 (build.rs の MADO_BUILD) を同じにする
const buildNumber = (() => {
  const r = spawnSync('git', ['rev-list', '--count', 'HEAD'], { cwd: DESKTOP, encoding: 'utf8' });
  const n = r.status === 0 ? r.stdout.trim() : '';
  return /^\d+$/.test(n) ? n : JSON.parse(fs.readFileSync(path.join(DESKTOP, 'src-tauri', 'tauri.conf.json'), 'utf8')).bundle.macOS.bundleVersion;
})();
const env = { ...process.env, APPLE_SIGNING_IDENTITY: id, MADO_BUILD_NUMBER: buildNumber, ...(RELEASE ? { MADO_RELEASE: '1' } : {}) };
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit', cwd: DESKTOP, env });

console.log(`ビルド番号: ${buildNumber} (git のコミット数)${RELEASE ? ' / 配る版 (Developer ID + 公証)' : ''}`);
run(process.execPath, [path.join(DESKTOP, 'scripts', 'build-server.mjs')]);
const camera = buildCamera({ release: RELEASE });   // Mac 以外では何もしない (null)
if (RELEASE && !camera) throw new Error('配る版には Mac のカメラが要ります (チーム ID が無い)');
// 作る配布物: Mac は .app と .dmg (Mac のカメラを入れるときの .dmg は下で作り直す)、Windows は署名なしの .exe (NSIS。正式版はストアの MSIX で、pack-msix.ps1 が作る)、Linux は .AppImage と .deb (ベータ。SPEC 6.1)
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
  const extIn = path.join(app, 'Contents', 'Library', 'SystemExtensions', `${EXT_ID}.systemextension`);
  const dmgDir = path.join(BUNDLE, 'dmg');
  const version = JSON.parse(fs.readFileSync(path.join(DESKTOP, 'src-tauri', 'tauri.conf.json'), 'utf8')).version;
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x64';
  const dmg = path.join(dmgDir, `Mado_${version}_${arch}.dmg`);
  const describe = f => {
    const r = spawnSync('codesign', ['-dv', '--entitlements', ':-', f], { encoding: 'utf8' });
    const out = (r.stderr || '') + (r.stdout || '');
    const pick = k => (new RegExp(`^${k}=(.*)$`, 'm').exec(out) || [])[1] || '?';
    return {
      identifier: pick('Identifier'), flags: pick('CodeDirectory v=\\d+ size=\\d+ flags'), jit: /allow-jit/.test(out), sealed: /Sealed Resources/.test(out),
      sysext: /system-extension\.install/.test(out), group: /application-groups/.test(out), sandbox: /app-sandbox/.test(out),
      timestamp: /^Timestamp=/m.test(out),
    };
  };

  if (camera) {
    const sysDir = path.dirname(extIn);
    fs.rmSync(sysDir, { recursive: true, force: true });
    fs.mkdirSync(sysDir, { recursive: true });
    execFileSync('ditto', [camera.ext, extIn]);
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

    // 開発用はタイムスタンプなし (オフラインでも作れる)。配る版は公証のため安全なタイムスタンプを付ける
    const ts = RELEASE ? '--timestamp' : '--timestamp=none';
    const sideId = describe(sidecar).identifier;
    const sign = (target, ents, ident) => execFileSync('codesign', [
      '--force', '--sign', id, '--options', 'runtime', ts, '--entitlements', ents,
      ...(ident && ident !== '?' ? ['--identifier', ident] : []), target,
    ], { stdio: 'inherit' });
    sign(sidecar, ENTITLEMENTS, sideId);
    sign(app, appEnt, APP_ID);
  }

  if (RELEASE) {
    for (const [f, what] of [[app, 'アプリ'], [sidecar, 'sidecar (mado-server)'], [extIn, 'Mac のカメラ']]) {
      if (hasGetTaskAllow(f)) throw new Error(`${what}に com.apple.security.get-task-allow が付いています (公証で落ちる)`);
    }
    execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
    // ① アプリを公証して staple。.dmg の中のアプリにも公証の証明が入る (オフラインでも警告が出ない)
    const zip = path.join(DESKTOP, 'build', 'notary', 'Mado.zip');
    fs.rmSync(path.dirname(zip), { recursive: true, force: true });
    fs.mkdirSync(path.dirname(zip), { recursive: true });
    execFileSync('ditto', ['-c', '-k', '--keepParent', app, zip]);
    notarize(zip, 'アプリ');
    staple(app);
  }

  if (camera) {
    // .dmg (Mado.app を左、「アプリケーション」へのリンクを右。矢印の背景つき。SPEC 6.2)
    fs.rmSync(dmgDir, { recursive: true, force: true });
    fs.mkdirSync(dmgDir, { recursive: true });
    try {
      makeStyledDmg(app, dmg);
    } catch (e) {
      // 配る版は無地の .dmg を出さない。開発用は警告して無地で続ける
      if (RELEASE) throw new Error(`.dmg の見た目を付けられませんでした: ${e.message}`);
      console.warn(`\n警告: .dmg の見た目を付けられませんでした (無地の .dmg で続けます): ${e.message}`);
      makePlainDmg(app, dmg);
    }
  }

  if (RELEASE) {
    // ② .dmg を署名して公証し、staple する
    execFileSync('codesign', ['--force', '--sign', id, '--timestamp', dmg], { stdio: 'inherit' });
    notarize(dmg, '.dmg');
    staple(dmg);
    const fixed = path.join(dmgDir, 'Mado-mac.dmg');
    fs.copyFileSync(dmg, fixed);
    const sha = crypto.createHash('sha256').update(fs.readFileSync(fixed)).digest('hex');
    fs.writeFileSync(`${fixed}.sha256`, `${sha}  Mado-mac.dmg\n`);
  }

  console.log(`\n署名: ${identityLabel(id)}`);
  const targets = [app, sidecar];
  if (camera) targets.push(extIn);
  for (const f of targets) {
    const d = describe(f);
    const ents = [d.jit && 'JIT 許可', d.sysext && 'System Extension', d.group && 'App Group', d.sandbox && 'Sandbox'].filter(Boolean).join('・');
    console.log(`  ${path.relative(path.dirname(app), f)}: 識別子 ${d.identifier}, ${d.flags}${ents ? `, ${ents}` : ''}${d.sealed ? ', リソース封印' : ''}${RELEASE ? `, タイムスタンプ ${d.timestamp ? 'あり' : 'なし'}` : ''}`);
  }
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  console.log('  codesign --verify --deep --strict: OK');
  console.log(`  ビルド番号: ${buildNumber}`);
  console.log(camera ? `  Mac のカメラ: 入れた (CFBundleVersion ${camera.version})` : '  Mac のカメラ: 入っていない');

  if (RELEASE) {
    // 確かめる: Gatekeeper の判定・staple・署名・各部のタイムスタンプ。どれか違えば止める
    console.log('\n配る版の確認:');
    const results = [];
    const check = (label, ok, detail = '') => { results.push(ok); console.log(`  ${ok ? 'OK ' : 'NG '} ${label}${detail ? ` — ${detail}` : ''}`); };
    const sh = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8' }); return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}` }; };
    const line = (out, re) => (out.split('\n').find(l => re.test(l)) || '').trim();
    let r = sh('spctl', ['-a', '-vvv', '-t', 'exec', app]);
    check('spctl -t exec Mado.app', r.ok && /source=Notarized Developer ID/.test(r.out), line(r.out, /^source=/));
    r = sh('spctl', ['-a', '-vvv', '-t', 'open', '--context', 'context:primary-signature', dmg]);
    check('spctl -t open .dmg', r.ok && /source=Notarized Developer ID/.test(r.out), line(r.out, /^source=/));
    for (const f of [app, dmg]) {
      r = sh('xcrun', ['stapler', 'validate', f]);
      check(`stapler validate ${path.basename(f)}`, r.ok && /worked/.test(r.out));
    }
    r = sh('codesign', ['--verify', '--deep', '--strict', app]);
    check('codesign --verify --deep --strict Mado.app', r.ok);
    for (const f of [app, sidecar, extIn, dmg]) {
      r = sh('codesign', ['-dvv', f]);
      const devId = /^Authority=Developer ID Application:/m.test(r.out);
      check(`${path.basename(f)}: Developer ID・Timestamp`, devId && /^Timestamp=/m.test(r.out), line(r.out, /^Timestamp=/) || '(タイムスタンプなし)');
    }
    for (const f of [app, sidecar, extIn]) check(`${path.basename(f)}: get-task-allow なし`, !hasGetTaskAllow(f));
    if (results.includes(false)) throw new Error('配る版の確認に通らないものがあります (上の NG)');

    const fixed = path.join(dmgDir, 'Mado-mac.dmg');
    console.log(`\n.dmg: ${dmg}`);
    console.log(`      ${fixed} (${(fs.statSync(fixed).size / 1048576).toFixed(1)} MB)`);
    console.log(`SHA-256: ${fs.readFileSync(`${fixed}.sha256`, 'utf8').split(' ')[0]} (${fixed}.sha256)`);
  } else {
    for (const f of fs.readdirSync(dmgDir).filter(n => n.endsWith('.dmg'))) console.log(`\n.dmg: ${path.join(dmgDir, f)}`);
  }
}

/** notarytool で公証する (終わるまで待つ)。Accepted でなければログの issues を出して止める */
function notarize(file, what) {
  console.log(`\n公証 (${what}): ${path.basename(file)} を送って結果を待ちます (数分かかります)`);
  const r = spawnSync('xcrun', ['notarytool', 'submit', file, '--keychain-profile', notaryProfile(), '--wait', '--output-format', 'json'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  let res = {};
  try { res = JSON.parse(r.stdout); } catch { /* 下で止める */ }
  if (!res.id) throw new Error(`公証に送れませんでした: ${(r.stderr || r.stdout || '').trim()}`);
  console.log(`  提出 ID ${res.id}: ${res.status}`);
  if (res.status !== 'Accepted') {
    const log = spawnSync('xcrun', ['notarytool', 'log', res.id, '--keychain-profile', notaryProfile()], { encoding: 'utf8' });
    let issues = log.stdout;
    try { issues = JSON.stringify(JSON.parse(log.stdout).issues, null, 2); } catch { /* そのまま出す */ }
    console.error(issues || log.stderr);
    throw new Error(`公証が通りませんでした (${what}: ${res.status})`);
  }
}

/** 作業用のフォルダーに Mado.app と /Applications へのリンクを置く */
function stageDmg(app, withBackground) {
  const stage = path.join(DESKTOP, 'build', 'dmg-stage');
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  execFileSync('ditto', [app, path.join(stage, 'Mado.app')]);
  fs.symlinkSync('/Applications', path.join(stage, 'Applications'));
  if (withBackground) {
    // 1x と 2x を 1 つの tiff にする (Retina でぼけない)
    const bg = path.join(stage, '.background');
    fs.mkdirSync(bg);
    execFileSync('tiffutil', ['-cathidpicheck', path.join(DESKTOP, 'dmg', 'background.png'), path.join(DESKTOP, 'dmg', 'background@2x.png'),
      '-out', path.join(bg, 'background.tiff')], { stdio: 'ignore' });
    execFileSync('chflags', ['hidden', bg]);
  }
  return stage;
}

/** 今までどおりの無地の .dmg (開発用で見た目を付けられなかったとき) */
function makePlainDmg(app, dmg) {
  const stage = stageDmg(app, false);
  execFileSync('hdiutil', ['create', '-volname', 'Mado', '-srcfolder', stage, '-ov', '-format', 'UDZO', dmg], { stdio: 'ignore' });
  fs.rmSync(stage, { recursive: true, force: true });
}

/**
 * 背景と並びを付けた .dmg を作る。書き込める .dmg をつなぎ、Finder に見た目 (.DS_Store) を書かせてから圧縮する。
 * 初回は「(ターミナルなど) が Finder を制御しようとしています」の許可が出る (システム設定 → プライバシーとセキュリティ → オートメーション)
 */
function makeStyledDmg(app, dmg) {
  if (fs.existsSync('/Volumes/Mado')) {
    throw new Error('「Mado」というボリュームが既につながっています。Finder で取り出してから、もう一度ビルドしてください');
  }
  const stage = stageDmg(app, true);
  const tmp = path.join(DESKTOP, 'build', 'Mado-rw.dmg');
  fs.rmSync(tmp, { force: true });
  let mount = null;
  try {
    // 中身 + 余白 (.DS_Store とファイルシステムの分)
    const mb = Math.ceil(Number(execFileSync('du', ['-sk', stage], { encoding: 'utf8' }).split(/\s/)[0]) / 1024) + 20;
    execFileSync('hdiutil', ['create', '-volname', 'Mado', '-srcfolder', stage, '-format', 'UDRW', '-fs', 'HFS+', '-size', `${mb}m`, '-ov', tmp], { stdio: 'ignore' });
    // Finder から見えるよう -nobrowse は付けない
    const out = execFileSync('hdiutil', ['attach', '-readwrite', '-noverify', '-noautoopen', tmp], { encoding: 'utf8' });
    mount = (out.split('\n').map(l => l.split('\t').pop().trim()).find(l => l.startsWith('/Volumes/'))) || null;
    if (!mount) throw new Error(`hdiutil attach のマウント先が分かりません: ${out.trim()}`);
    const disk = path.basename(mount);
    // macOS が作る .fseventsd も隠す。隠しファイルを表示する設定の Mac でも並びを崩さないよう、下でウィンドウの外へ置く
    // (重なっていると、Finder が開き直すときにアイコンをずらす)
    for (const n of ['.background', '.fseventsd', '.Trashes']) if (fs.existsSync(path.join(mount, n))) spawnSync('chflags', ['hidden', path.join(mount, n)]);

    const [L, T] = [200, 120];
    const bounds = [L, T, L + DMG_WINDOW.width, T + DMG_WINDOW.height + DMG_TITLEBAR];
    const script = `
tell application "Finder"
  tell disk "${disk}"
    open
    set current view of container window to icon view
    set toolbar visible of container window to false
    set statusbar visible of container window to false
    set pathbar visible of container window to false
    set sidebar width of container window to 0
    set the bounds of container window to {${bounds.join(', ')}}
    set opts to the icon view options of container window
    set arrangement of opts to not arranged
    set icon size of opts to 128
    set text size of opts to 13
    set background picture of opts to file ".background:background.tiff"
    set position of item "Mado.app" of container window to {${DMG_APP_POS.join(', ')}}
    set position of item "Applications" of container window to {${DMG_APPS_POS.join(', ')}}
    repeat with n in {".background", ".fseventsd", ".Trashes"}
      if exists item n of container window then set position of item n of container window to {${DMG_WINDOW.width + 200}, ${DMG_APP_POS[1]}}
    end repeat
    close
    open
    update without registering applications
    delay 2
    close
  end tell
end tell`;
    const r = spawnSync('osascript', ['-e', script], { encoding: 'utf8', timeout: 180000 });
    if (r.status !== 0) {
      throw new Error(`Finder の操作 (osascript) に失敗しました: ${(r.stderr || r.error?.message || '').trim()}\n` +
        '  初回は「(ターミナルなど) が Finder を制御しようとしています」の許可が出ます。許可していなければ、' +
        'システム設定 → プライバシーとセキュリティ → オートメーションで、使っているアプリの「Finder」をオンにしてください');
    }
    // Finder が .DS_Store を書き終えるのを待つ
    const ds = path.join(mount, '.DS_Store');
    for (let i = 0; i < 20 && !fs.existsSync(ds); i++) execFileSync('sleep', ['0.5']);
    if (!fs.existsSync(ds)) throw new Error('.DS_Store ができませんでした (Finder が見た目を保存していない)');
    execFileSync('sleep', ['1']);
    execFileSync('sync');
    detach(mount);
    mount = null;
    execFileSync('hdiutil', ['convert', tmp, '-format', 'UDZO', '-imagekey', 'zlib-level=9', '-ov', '-o', dmg], { stdio: 'ignore' });
  } finally {
    if (mount) { try { detach(mount); } catch { /* 下の rm だけ行う */ } }
    fs.rmSync(tmp, { force: true });
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

/** 取り出す (新しい macOS では hdiutil detach が非推奨なので diskutil eject)。Finder や Spotlight がつかんでいて外れないことがあるので数回やり直し、最後は force */
function detach(mount) {
  for (let i = 0; i < 5; i++) {
    const r = spawnSync('diskutil', i === 4 ? ['eject', 'force', mount] : ['eject', mount], { encoding: 'utf8' });
    if (r.status === 0) return;
    execFileSync('sleep', ['2']);
  }
  throw new Error(`${mount} を外せませんでした`);
}

function staple(file) {
  execFileSync('xcrun', ['stapler', 'staple', file], { stdio: 'ignore' });
  console.log(`  staple: ${path.basename(file)}`);
}
