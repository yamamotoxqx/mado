#!/usr/bin/env node
// 保存済みの録画ファイルを直して、普通の mp4 に仕上げる (issue #19)。
//   node tools/fix-recording.js <file.mp4>...
// 以前の Mado サーバーは、ffmpeg が無いと iPhone の断片の時刻 (tfdt) をそのまま書いた fMP4 を残していたので、
// 先頭が数百秒から始まり、プレーヤーで長さがおかしく壊れて見えるファイルがある。
//   - fMP4 (moof がある) で先頭が 0 秒でなければ、断片の tfdt を先頭が 0 秒になるように書き換える
//   - そのあと Mado サーバーと同じ処理 (fmp4.finalize) で moov が先頭の普通の mp4 に仕上げる (無劣化。ffmpeg は使わない)
//     撮影情報 (同じ名前の .json の info) があれば mp4 のメタデータにも入れる
//     (REMUX=off なら仕上げず、時刻だけ直した fMP4 にする。サーバーと同じ)
//   - 普通の mp4 なら何もしない
// どれも一時ファイルに書いてから置き換える。録画中・Mado サーバーが書いている途中のファイルには使わないこと。
'use strict';
const fs = require('fs');
const path = require('path');
const fmp4 = require('../fmp4');

const REMUX = !['0', 'false', 'off'].includes(String(process.env.REMUX || 'on').toLowerCase());

function tmpName(file, tag) {
  const ext = path.extname(file);
  return path.join(path.dirname(file), `.${path.basename(file, ext)}.${tag}${ext}`);
}

async function fixOne(file) {
  const name = path.basename(file);
  let st;
  try { st = fs.statSync(file); } catch { console.error(`✗ ${name}: ファイルがありません`); return false; }
  if (!st.isFile()) { console.error(`✗ ${name}: ファイルではありません`); return false; }
  const info = fmp4.inspectFile(file);
  if (!info.fragmented) { console.log(`- ${name}: 普通の mp4 です (直すところはありません)`); return true; }
  if (!info.tracks.size || info.base === null) { console.error(`✗ ${name}: 断片の時刻を読めません (moov か tfdt がない)`); return false; }
  const shift = info.base > 0;
  if (!shift && !REMUX) { console.log(`- ${name}: すでに先頭が 0 秒です (直すところはありません)`); return true; }

  const tmp = tmpName(file, 'fix-tmp');
  const out = tmpName(file, 'remux-tmp');
  try {
    let src = file;
    if (shift) {
      // 写して時刻を書き換える (元のファイルは仕上げが済むまで触らない)
      fs.copyFileSync(file, tmp, fs.constants.COPYFILE_FICLONE);   // APFS などでは複製せずに写す (速い)。できなければ普通に写す
      const r = fmp4.shiftFile(tmp, info.base);
      console.log(`✓ ${name}: 先頭を 0 秒にしました (${info.base.toFixed(3)} 秒を引く。${r.changed} か所${r.clamped ? `、基準より前の ${r.clamped} か所は 0` : ''})`);
      src = tmp;
    }
    if (!REMUX) {
      fs.renameSync(tmp, file);
      console.log('  REMUX=off なので fMP4 のままにします');
      return true;
    }
    let meta = {};
    try { meta = fmp4.nativeMetadata(JSON.parse(fs.readFileSync(file.replace(/\.(mp4|mov)$/i, '.json'), 'utf8')).info); } catch { /* 無い */ }
    let r;
    try {
      r = await fmp4.finalize(src, out, meta);
    } catch (e) {
      fs.rmSync(out, { force: true });
      if (!shift) throw e;
      fs.renameSync(tmp, file);   // 時刻を直した分は残す
      console.warn(`  普通の mp4 に仕上げられませんでした (時刻を直した fMP4 のままです): ${e.message}`);
      return true;
    }
    fs.renameSync(out, file);
    fs.rmSync(tmp, { force: true });
    const secs = Math.max(...r.tracks.map(t => t.seconds));
    console.log(`✓ ${name}: 普通の mp4 に仕上げました (${secs.toFixed(1)} 秒${r.droppedBytes ? `。書きかけの末尾 ${r.droppedBytes} B は入れない` : ''})`);
    return true;
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    fs.rmSync(out, { force: true });
    console.error(`✗ ${name}: 直せません (${e.message})。元のファイルはそのままです`);
    return false;
  }
}

(async () => {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.log('使い方: node tools/fix-recording.js <file.mp4>...');
    process.exit(2);
  }
  let ok = true;
  for (const f of files) ok = (await fixOne(path.resolve(f))) && ok;
  process.exit(ok ? 0 : 1);
})();
