// server.js を単体実行ファイル (Node SEA) にして、Tauri の sidecar の場所に置く (SPEC 6)。
//   1. esbuild で sea-main.js (server.js・cli.js)・ws を 1 つの CommonJS にまとめる (SEA は組み込み以外を require できない)
//   2. node --build-sea で Node 本体に埋め込む
//   3. macOS は署名 (Developer ID か ad-hoc。scripts/signing.mjs)
//   4. src-tauri/binaries/mado-server-<target triple> に置く
//
// 埋め込む Node は nodejs.org の公式ビルドを使う。Homebrew の node は /opt/homebrew のライブラリに
// 動的リンクしているので、Homebrew の無い Mac では動かない。
//   NODE_SEA_BIN=/path/to/node で指定。無ければ build/node/ に公式ビルドを取ってくる (SHASUMS256 で検証。Mac・Linux は .tar.gz、Windows は .zip)
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { signingIdentity, identityLabel, ENTITLEMENTS } from './signing.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.resolve(HERE, '..');
const ROOT = path.resolve(DESKTOP, '..');
const OUT = path.join(DESKTOP, 'build');
const NODE_VERSION = process.env.NODE_SEA_VERSION || '26.13.1';   // LTS (Lithium)。--build-sea が使える版

const TRIPLES = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  'win32-x64': 'x86_64-pc-windows-msvc',
};
const key = `${process.platform}-${process.arch}`;
const triple = process.env.TAURI_TARGET_TRIPLE || TRIPLES[key];
if (!triple) throw new Error(`この環境 (${key}) 向けのビルドはまだ用意していません`);
const exe = process.platform === 'win32' ? '.exe' : '';

fs.mkdirSync(OUT, { recursive: true });

// 1. まとめる
const bundle = path.join(OUT, 'server.cjs');
await build({
  entryPoints: [path.join(ROOT, 'sea-main.js')],   // サーバーとコマンド mado を兼ねる (SPEC 6.4)
  outfile: bundle,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  define: { 'process.env.MADO_CLI_VERSION': JSON.stringify(JSON.parse(fs.readFileSync(path.join(DESKTOP, 'src-tauri', 'tauri.conf.json'), 'utf8')).version) },
  // ws の任意の高速化モジュール。無ければ ws が自分で使わない
  external: ['bufferutil', 'utf-8-validate'],
  logLevel: 'warning',
});
// 先頭の #!/usr/bin/env node は esbuild が残すが SEA では不要なだけで害はない
console.log('まとめた:', path.relative(DESKTOP, bundle));

// 2. Node 本体を用意して埋め込む
const nodeBin = process.env.NODE_SEA_BIN || await officialNode();
const ver = execFileSync(nodeBin, ['--version']).toString().trim();
const seaOut = path.join(OUT, `mado-server${exe}`);
const seaConfig = path.join(OUT, 'sea-config.json');
fs.writeFileSync(seaConfig, JSON.stringify({
  main: bundle,
  output: seaOut,
  ...(process.platform === 'win32' ? { executable: unsignedCopy(nodeBin) } : {}),
  disableExperimentalSEAWarning: true,
  useCodeCache: false,
  useSnapshot: false,
}, null, 2));
fs.rmSync(seaOut, { force: true });
execFileSync(nodeBin, ['--build-sea', seaConfig], { stdio: 'inherit' });

// 3. 署名。Developer ID があればそれで、無ければ ad-hoc (Apple シリコンは署名の無い実行ファイルを動かさない)。
//    Hardened Runtime を有効にし、V8 の JIT のための entitlements を付ける。アプリに入れるときも Tauri が同じ ID で署名し直す
if (process.platform === 'darwin') {
  const id = signingIdentity();
  console.log('署名:', identityLabel(id));
  // 配る版 (npm run release が MADO_RELEASE=1 を付ける) は公証のため安全なタイムスタンプを付ける (SPEC 6.2)
  const ts = process.env.MADO_RELEASE === '1' ? ['--timestamp'] : [];
  execFileSync('codesign', ['--force', '--sign', id, '--options', 'runtime', ...ts, '--entitlements', ENTITLEMENTS, seaOut], { stdio: 'inherit' });
}

// 4. sidecar の場所へ
const dest = path.join(DESKTOP, 'src-tauri', 'binaries', `mado-server-${triple}${exe}`);
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.copyFileSync(seaOut, dest);
fs.chmodSync(dest, 0o755);
const mb = (fs.statSync(dest).size / 1048576).toFixed(0);
console.log(`単体実行ファイル: ${path.relative(DESKTOP, dest)} (Node ${ver}, ${mb} MB)`);

// 公式の node.exe の署名を外した写し。署名したまま埋め込むと、署名の位置の情報だけが古く残って PE として壊れ、
// MSIX の署名 (中の exe も 1 つずつ調べる) が 0x800700C1 で失敗する
function unsignedCopy(src) {
  let b = fs.readFileSync(src);
  const opt = b.readUInt32LE(0x3c) + 24;
  const sec = opt + (b.readUInt16LE(opt) === 0x20b ? 112 : 96) + 4 * 8;   // データディレクトリの 4 番 (証明書)
  const at = b.readUInt32LE(sec), len = b.readUInt32LE(sec + 4);
  if (at && at + len !== b.length) throw new Error('node.exe の署名が末尾にありません');
  if (at) { b.fill(0, sec, sec + 8); b.writeUInt32LE(0, opt + 64); b = b.subarray(0, at); }   // チェックサムも消す (無しの意味の 0)
  const dest = path.join(OUT, 'node-unsigned.exe');
  fs.writeFileSync(dest, b);
  return dest;
}

// nodejs.org の公式ビルドを取ってきて、SHASUMS256.txt で確かめる (一度取れば build/node/ を使い回す)
async function officialNode() {
  const plat = { darwin: 'darwin', linux: 'linux', win32: 'win' }[process.platform];
  if (!plat) throw new Error(`この OS (${process.platform}) では NODE_SEA_BIN で node を指定してください`);
  const win = process.platform === 'win32';
  const name = `node-v${NODE_VERSION}-${plat}-${process.arch}`;
  const dir = path.join(OUT, 'node', name);
  const bin = win ? path.join(dir, 'node.exe') : path.join(dir, 'bin', 'node');
  if (fs.existsSync(bin)) return bin;

  const base = `https://nodejs.org/dist/v${NODE_VERSION}/`;
  const tarName = win ? `${name}.zip` : `${name}.tar.gz`;   // Windows は zip だけ
  console.log(`公式の Node を取得: ${base}${tarName}`);
  const sums = await (await fetchOk(base + 'SHASUMS256.txt')).text();
  const want = sums.split('\n').find(l => l.endsWith('  ' + tarName))?.split(/\s+/)[0];
  if (!want) throw new Error('SHASUMS256.txt に ' + tarName + ' がありません');
  const buf = Buffer.from(await (await fetchOk(base + tarName)).arrayBuffer());
  const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (got !== want) throw new Error(`チェックサムが合いません (${got} != ${want})`);

  const parent = path.join(OUT, 'node');
  fs.mkdirSync(parent, { recursive: true });
  const tgz = path.join(parent, tarName);
  fs.writeFileSync(tgz, buf);
  if (win) {
    // Windows 標準の bsdtar (System32\tar.exe。zip も開ける) で展開する。
    //   PATH の tar だと Git の GNU tar (zip を開けない) を拾うことがあるので、SystemRoot からの絶対パスで呼ぶ。
    //   powershell の Expand-Archive は、pwsh 7 から呼ぶと PSModulePath を引き継いで 7 用の Archive モジュールを読み、失敗する
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    execFileSync(tar, ['-xf', tgz, '-C', parent], { stdio: 'inherit' });
  } else {
    execFileSync('tar', ['-xzf', tgz, '-C', parent], { stdio: 'inherit' });
  }
  fs.rmSync(tgz);
  if (!fs.existsSync(bin)) throw new Error(`${tarName} を展開しましたが ${bin} がありません (展開に失敗した可能性)`);
  return bin;
}

async function fetchOk(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r;
}
