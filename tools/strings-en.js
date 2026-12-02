// 英語の訳の一覧 docs/strings-en.md を作る (見直し用。SPEC 9.1)。node tools/strings-en.js
//   PC の画面 (public/strings.js)・Mac アプリのメニュー (desktop/src-tauri/src/main.rs の i18n)・iPhone (ios/Mado/*.xcstrings)
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..');
const esc = s => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const out = ['# 英語の訳の一覧', '', '`node tools/strings-en.js` で作り直す。訳を直すときは元のファイル (各節の見出し) を直してから作り直す。', ''];

const ctx = { window: {}, location: { search: '' }, navigator: { language: 'ja' }, document: { documentElement: {} }, URLSearchParams };
vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/strings.js'), 'utf8'), ctx);
const { ja, en } = ctx.window.MadoStrings;
out.push('## PC の画面 (public/strings.js)', '', '| キー | 日本語 | English |', '| --- | --- | --- |');
for (const k of Object.keys(ja)) out.push(`| \`${k}\` | ${esc(ja[k])} | ${esc(en[k])} |`);

const rs = fs.readFileSync(path.join(ROOT, 'desktop/src-tauri/src/main.rs'), 'utf8');
out.push('', '## Mac アプリのメニュー・ダイアログ (desktop/src-tauri/src/main.rs の i18n)', '', '| キー | 日本語 | English |', '| --- | --- | --- |');
for (const m of rs.matchAll(/^\s*\("(\w+)", "((?:[^"\\]|\\.)*)", "((?:[^"\\]|\\.)*)"\),$/gm)) out.push(`| \`${m[1]}\` | ${esc(m[2])} | ${esc(m[3])} |`);

for (const f of ['Localizable', 'InfoPlist']) {
  const p = path.join(ROOT, `ios/Mado/${f}.xcstrings`);
  if (!fs.existsSync(p)) continue;
  const cat = JSON.parse(fs.readFileSync(p, 'utf8'));
  out.push('', `## iPhone (ios/Mado/${f}.xcstrings)`, '', '| 日本語 (キー) | English |', '| --- | --- |');
  for (const [k, v] of Object.entries(cat.strings)) {
    const e = v.shouldTranslate === false ? '(訳さない)' : (((v.localizations || {}).en || {}).stringUnit || {}).value || '**(訳なし)**';
    out.push(`| ${esc(k)} | ${esc(e)} |`);
  }
}
fs.writeFileSync(path.join(ROOT, 'docs/strings-en.md'), out.join('\n') + '\n');
console.log('docs/strings-en.md を書きました');
