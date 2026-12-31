// 文言のテスト (npm run test:strings)。SPEC 9.1
//  - public/strings.js の ja と en のキーが同じ
//  - HTML の data-t / data-t-title / data-t-aria / data-t-ph がすべて辞書にある
//  - JS の T('…') / T.msg('…') の文字のキーがすべて辞書にある
//  - サーバーが送る key (key: 'err.…' / usb.help… / wifi.…) が辞書にある
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUB = path.join(__dirname, '..', 'public');
let failed = 0;
const ok = (c, m) => { console.log(`  ${c ? '✓' : '✗'} ${m}`); if (!c) failed++; };

const ctx = { window: {}, location: { search: '' }, navigator: { language: 'ja' }, document: { documentElement: {} }, URLSearchParams };
vm.runInNewContext(fs.readFileSync(path.join(PUB, 'strings.js'), 'utf8'), ctx);
const { ja, en } = ctx.window.MadoStrings;
const jk = Object.keys(ja), ek = Object.keys(en);
const onlyJa = jk.filter(k => !(k in en)), onlyEn = ek.filter(k => !(k in ja));
ok(!onlyJa.length && !onlyEn.length, `ja と en のキーが同じ (${jk.length} 個)${onlyJa.length ? ' en に無い: ' + onlyJa.join(', ') : ''}${onlyEn.length ? ' ja に無い: ' + onlyEn.join(', ') : ''}`);
const emptyEn = ek.filter(k => !String(en[k]).trim());
ok(!emptyEn.length, `en に空の訳が無い${emptyEn.length ? ': ' + emptyEn.join(', ') : ''}`);
// 差し込み ({n} など) が同じ
const vars = s => [...String(s).matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(',');
const badVars = jk.filter(k => k in en && vars(ja[k]) !== vars(en[k]));
ok(!badVars.length, `差し込みが ja と en で同じ${badVars.length ? ': ' + badVars.join(', ') : ''}`);

const missing = new Set();
for (const f of fs.readdirSync(PUB).filter(f => f.endsWith('.html'))) {
  const html = fs.readFileSync(path.join(PUB, f), 'utf8');
  for (const m of html.matchAll(/data-t(?:-title|-aria|-ph)?="([^"]+)"/g)) if (!(m[1] in ja)) missing.add(`${f}: ${m[1]}`);
}
for (const f of fs.readdirSync(PUB).filter(f => f.endsWith('.js') && f !== 'strings.js')) {
  const js = fs.readFileSync(path.join(PUB, f), 'utf8');
  for (const m of js.matchAll(/\bT(?:\.msg)?\(\s*'([\w-]+(?:\.[\w-]+)+)'/g)) if (!(m[1] in ja)) missing.add(`${f}: ${m[1]}`);
  for (const m of js.matchAll(/'((?:s|vcam|lang|cam|rec|wait|live|err|wifi|usb|about|fb)\.[\w-]+)'/g)) if (!(m[1] in ja) && !/^cam\.$/.test(m[1])) missing.add(`${f}: ${m[1]}`);
}
const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
for (const m of server.matchAll(/key: '([\w.]+)'/g)) if (!(m[1] in ja)) missing.add(`server.js: ${m[1]}`);
for (const m of server.matchAll(/'((?:usb|wifi)\.[\w]+)'/g)) if (!(m[1] in ja)) missing.add(`server.js: ${m[1]}`);
ok(!missing.size, `使っているキーがすべて辞書にある${missing.size ? ': ' + [...missing].join(' / ') : ''}`);

// iPhone の String Catalog: 全部に英語の訳がある。Swift の日本語の文字が Text("…") か String(localized:) を通っている
for (const f of ['Localizable', 'InfoPlist']) {
  const cat = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'ios', 'Mado', `${f}.xcstrings`), 'utf8'));
  const none = Object.entries(cat.strings).filter(([, v]) => v.shouldTranslate !== false && !(((v.localizations || {}).en || {}).stringUnit || {}).value);
  ok(cat.sourceLanguage === 'ja' && !none.length, `iPhone の ${f}.xcstrings に英語の訳が全部ある (${Object.keys(cat.strings).length} 個)${none.length ? ' 無い: ' + none.map(x => x[0]).join(' / ') : ''}`);
}
{
  const cat = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'ios', 'Mado', 'Localizable.xcstrings'), 'utf8')).strings;
  const jp = /[぀-ヿ一-鿿]/;
  const raw = [];
  const walk = d => { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, n.name); if (n.isDirectory()) walk(p); else if (n.name.endsWith('.swift')) check(p); } };
  const check = p => {
    fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
      const code = line.replace(/\s\/\/\s.*$/, '');
      if (/^\s*\/\//.test(line) || /print\(|log\.|Logger|NSLog/.test(line) || !jp.test(code)) return;
      for (const m of code.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
        if (!jp.test(m[1]) || m[1].includes('\\(')) continue;   // 差し込みのある文字は %@ などのキーになるので省く
        const before = code.slice(0, m.index);
        if (/(Text|accessibilityLabel|TextField|Section|Picker|LabeledContent|navigationTitle|String\(localized:)\s*\($|String\(localized:\s*$/.test(before.trimEnd()) || /String\(localized: $/.test(before)) {
          if (!(m[1] in cat)) raw.push(`${path.basename(p)}:${i + 1} カタログに無い「${m[1]}」`);
        } else raw.push(`${path.basename(p)}:${i + 1} 訳を通らない「${m[1]}」`);
      }
    });
  };
  walk(path.join(__dirname, '..', 'ios', 'Mado'));
  ok(!raw.length, `iPhone の日本語の文字がすべてカタログを通る${raw.length ? ': ' + raw.join(' / ') : ''}`);
}

// リンクとフィードバックのフォームの値が 3 か所 (public/links.js・iOS の Links.swift・Rust の mod links) で同じ (SPEC 9.3)
{
  const lctx = { window: {}, URLSearchParams };
  vm.runInNewContext(fs.readFileSync(path.join(PUB, 'links.js'), 'utf8'), lctx);
  const L = lctx.window.MadoLinks;
  const js = [L.site, L.privacy, L.github, L.license, String(L.repoPublic), L.feedbackForm, L.feedbackEntries.app, L.feedbackEntries.device, L.feedbackEntries.connection];
  const sw = fs.readFileSync(path.join(__dirname, '..', 'ios/Mado/Util/Links.swift'), 'utf8');
  const sv = n => { const m = new RegExp(`static let ${n} = "?([^"\\n]*)"?`).exec(sw); return m ? m[1] : '(無い)'; };
  const swift = ['site', 'privacy', 'github', 'license', 'repoPublic', 'feedbackForm', 'feedbackEntryApp', 'feedbackEntryDevice', 'feedbackEntryConnection'].map(sv);
  const rs = fs.readFileSync(path.join(__dirname, '..', 'desktop/src-tauri/src/main.rs'), 'utf8');
  const rv = n => { const m = new RegExp(`pub const ${n}: [^=]+= "?([^";]*)"?;`).exec(rs); return m ? m[1] : '(無い)'; };
  const rust = ['SITE', 'PRIVACY', 'GITHUB', 'LICENSE', 'REPO_PUBLIC', 'FEEDBACK_FORM', 'FEEDBACK_ENTRY_APP', 'FEEDBACK_ENTRY_DEVICE', 'FEEDBACK_ENTRY_CONNECTION'].map(rv);
  ok(JSON.stringify(js) === JSON.stringify(swift) && JSON.stringify(js) === JSON.stringify(rust), `リンクとフォームの値が 3 か所で同じ${JSON.stringify(js) === JSON.stringify(swift) && JSON.stringify(js) === JSON.stringify(rust) ? '' : `: js ${JSON.stringify(js)} / swift ${JSON.stringify(swift)} / rust ${JSON.stringify(rust)}`}`);
  ok(L.feedbackUrl({ app: 'a', device: 'b', connection: 'c' }) === '' || L.feedbackForm, 'フォームが未設定なら URL は空 (「フィードバックを送る」を出さない)');
  const store = [L.appleDevices, L.appleDevicesStore];
  ok(JSON.stringify(store) === JSON.stringify(['APPLE_DEVICES', 'APPLE_DEVICES_STORE'].map(rv)), 'Apple Devices のリンクが画面と PC アプリで同じ');
  // ダウンロードの入り口は iPhone の Links.download だけが使う。サイトの /download/ (site/mado/download/index.html) と同じ
  {
    const dl = (/static let download = URL\(string: "([^"]*)"\)/.exec(sw) || [])[1];
    ok(dl === `${L.site}download/`, `iPhone の Links.download がサイトの /download/ (${dl})`);
    ok(fs.existsSync(path.join(__dirname, '..', 'site/mado/download/index.html')), 'サイトに download/index.html がある');
  }
  // 値を入れたときの URL の形 (今の値にかかわらず、試しの値に差し替えて確かめる)
  const t = { window: {}, URLSearchParams };
  vm.runInNewContext(fs.readFileSync(path.join(PUB, 'links.js'), 'utf8').replace(/feedbackForm: '[^']*'/, "feedbackForm: 'F'").replace(/feedbackEntries: \{[^}]*\}/, "feedbackEntries: { app: '1', device: '2', connection: '3' }"), t);
  const u = t.window.MadoLinks.feedbackUrl({ app: 'Browser · Mado Server 1.0.0 (12)', device: 'macOS · ja', connection: 'USB · iPhone12,1' });
  ok(u.startsWith('https://docs.google.com/forms/d/e/F/viewform?usp=pp_url&entry.1=') && new URL(u).searchParams.get('entry.3') === 'USB · iPhone12,1', `値を入れると事前入力の URL になる (${u.slice(0, 70)}…)`);
}

console.log(failed ? `\n失敗 ${failed} 件` : '\nすべて成功');
process.exit(failed ? 1 : 0);
