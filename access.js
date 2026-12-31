'use strict';
// PC の画面・録画・/ws を開いてよい相手かを決める (SPEC 5「開ける相手」)。server.js の HTTP と WebSocket の入り口の両方で使う。
// サーバーの状態に触らない純粋な関数だけ (test/http-sim.js が接続元を差し替えて確かめる)

function bareAddr(a) { return String(a || '').replace(/^::ffff:/, ''); }
function isLoopbackAddr(a) { a = bareAddr(a); return a === '::1' || /^127\./.test(a); }
/** 接続元と接続先が同じ = この PC から (IP アドレスで開いても分かる) */
function sameMachine(remote, local) {
  const r = bareAddr(remote);
  return !!r && (isLoopbackAddr(r) || r === bareAddr(local));
}

/** "host:port" → {name, port}。読めなければ null */
function splitHost(h) {
  const m = /^(\[[0-9a-f:.]+\]|[^:\s/@]+)(?::(\d{1,5}))?$/i.exec(String(h || '').trim());
  if (!m) return null;
  return { name: m[1].toLowerCase(), port: m[2] ? +m[2] : 80 };
}

/**
 * remote / local: 接続元と接続先のアドレス。host / origin: 同じ名前のヘッダー。
 * lan: 設定「ほかの PC からも開く」。addresses: この PC の LAN の IP。hostname: この PC の名前
 */
function allow({ remote, local, host, origin, lan = false, addresses = [], hostname = '' }) {
  if (!lan && !sameMachine(remote, local)) return false;
  const h = splitHost(host);
  if (!h) return false;
  const names = ['localhost', '127.0.0.1', '[::1]', ...addresses];
  if (lan && hostname) {
    const base = hostname.toLowerCase().replace(/\.local$/, '');
    names.push(hostname.toLowerCase(), base, `${base}.local`);
  }
  if (!names.includes(h.name)) return false;
  if (origin === undefined) return true;   // ページ以外 (Mac のカメラ・PC アプリ・コマンド) は Origin を送らない
  const m = /^http:\/\/([^/]+)$/i.exec(String(origin));
  const o = m && splitHost(m[1]);
  return !!o && o.name === h.name && o.port === h.port;
}

module.exports = { allow, sameMachine, bareAddr };
