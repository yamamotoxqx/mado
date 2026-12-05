#!/usr/bin/env node
// 保存済みの録画ファイルの時刻を直す (issue #19)。
//   node tools/fix-recording.js <file.mp4>...
// 以前の Mado サーバーは、ffmpeg が無いと iPhone の断片の時刻 (tfdt) をそのまま書いていたので、
// 先頭が数百秒から始まり、プレーヤーで長さがおかしく壊れて見えるファイルがある。
//   - fMP4 (moof がある) で先頭が 0 秒でなければ、断片の tfdt を先頭が 0 秒になるように書き換える
//     (一時ファイルに写して書き換えてから置き換える。元の中身は時刻の欄だけが変わる)
//   - すでに 0 起点の fMP4・普通の mp4 なら何もしない
//   - ffmpeg があれば最後に Mado サーバーと同じ引数で普通の mp4 に整える (faststart と撮影情報。無ければしない)
//     (REMUX=off なら ffmpeg があっても整えない。サーバーと同じ)
// 録画中・Mado サーバーが書いている途中のファイルには使わないこと。
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const fmp4 = require('../fmp4');

function findFfmpeg() {
  if (['0', 'false', 'off'].includes(String(process.env.REMUX || '').toLowerCase())) return null;
  const cands = [process.env.FFMPEG_PATH, 'ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].filter(Boolean);
  for (const c of cands) {
    try { if (spawnSync(c, ['-version'], { stdio: 'ignore' }).status === 0) return c; } catch { /* 無い */ }
  }
  return null;
}

function tmpName(file, tag) {
  const ext = path.extname(file);
  return path.join(path.dirname(file), `.${path.basename(file, ext)}.${tag}${ext}`);
}

function fixOne(file, ffmpeg) {
  const name = path.basename(file);
  let st;
  try { st = fs.statSync(file); } catch { console.error(`✗ ${name}: ファイルがありません`); return false; }
  if (!st.isFile()) { console.error(`✗ ${name}: ファイルではありません`); return false; }
  const info = fmp4.inspectFile(file);
  if (!info.fragmented) { console.log(`- ${name}: 普通の mp4 です (直すところはありません)`); return true; }
  if (!info.tracks.size || info.base === null) { console.error(`✗ ${name}: 断片の時刻を読めません (moov か tfdt がない)`); return false; }
  if (!(info.base > 0)) { console.log(`- ${name}: すでに先頭が 0 秒です (直すところはありません)`); return true; }

  // 一時ファイルに写して書き換え、置き換える
  const tmp = tmpName(file, 'fix-tmp');
  try {
    fs.copyFileSync(file, tmp, fs.constants.COPYFILE_FICLONE);   // APFS などでは複製せずに写す (速い)。できなければ普通に写す
    const r = fmp4.shiftFile(tmp, info.base);
    fs.renameSync(tmp, file);
    console.log(`✓ ${name}: 先頭を 0 秒にしました (${info.base.toFixed(3)} 秒を引く。${r.changed} か所${r.clamped ? `、基準より前の ${r.clamped} か所は 0` : ''})`);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    console.error(`✗ ${name}: 書き換えられません (${e.message})。元のファイルはそのままです`);
    return false;
  }

  if (!ffmpeg) { console.log('  ffmpeg を使わないので fMP4 のままにします'); return true; }
  // 撮影情報 (同じ名前の .json の info) があれば mp4 のメタデータにも入れる (Mado サーバーの再 mux と同じ)
  let meta = {};
  try { meta = fmp4.nativeMetadata(JSON.parse(fs.readFileSync(file.replace(/\.(mp4|mov)$/i, '.json'), 'utf8')).info); } catch { /* 無い */ }
  const out = tmpName(file, 'remux-tmp');
  const p = spawnSync(ffmpeg, fmp4.remuxArgs(file, out, meta), { stdio: ['ignore', 'ignore', 'pipe'] });
  if (p.status === 0 && fs.existsSync(out) && fs.statSync(out).size > 0) {
    fs.renameSync(out, file);
    console.log('  ffmpeg で普通の mp4 に整えました (faststart)');
  } else {
    fs.rmSync(out, { force: true });
    console.warn(`  ffmpeg で整えられませんでした (時刻を直した fMP4 のままです): ${String(p.stderr || '').trim().slice(0, 300)}`);
  }
  return true;
}

const files = process.argv.slice(2);
if (!files.length) {
  console.log('使い方: node tools/fix-recording.js <file.mp4>...');
  process.exit(2);
}
const ffmpeg = findFfmpeg();
let ok = true;
for (const f of files) ok = fixOne(path.resolve(f), ffmpeg) && ok;
process.exit(ok ? 0 : 1);
