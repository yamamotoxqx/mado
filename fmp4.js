'use strict';
// 断片化 MP4 (fMP4) の小さな読み書き。依存なし (SPEC 3.2・5 章「録画の保存」)。
//
// iPhone (AVAssetWriter) の断片は tfdt (断片の先頭の時刻) がキャプチャの時計のまま (起動からの秒数など) で来る。
// そのまま保存すると、ffmpeg で整えない PC (ffmpeg の無い Mac・Windows、PC で止めて fMP4 のままの間) では
// 先頭が数百秒から始まるファイルになり、プレーヤーで長さがおかしく壊れて見える (issue #19)。
// そこで part の最初の断片で「トラックごとの tfdt を秒にした最小値」を基準にして、全部の断片の tfdt から引いて書く。
// 音声は映像より少し早く始まるので、基準は両トラック共通 (映像だけを基準にすると音声が負になる)。
// 書き換えは同じ長さのまま (box の大きさは変わらない)。
const fs = require('fs');

// buf の [start, end) にある box を並べる。{type, start, size, header (8 か 16)}
function boxes(buf, start = 0, end = buf.length) {
  const out = [];
  let p = start;
  while (p + 8 <= end) {
    let size = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    let header = 8;
    if (size === 1) {
      if (p + 16 > end) break;
      size = Number(buf.readBigUInt64BE(p + 8));
      header = 16;
    } else if (size === 0) size = end - p;
    if (size < header || p + size > end) break;
    out.push({ type, start: p, size, header });
    p += size;
  }
  return out;
}
const child = (buf, box, type) => boxes(buf, box.start + box.header, box.start + box.size).find(b => b.type === type);
const children = (buf, box, type) => boxes(buf, box.start + box.header, box.start + box.size).filter(b => b.type === type);

// init (ftyp + moov) から トラック ID → timescale。読めなければ空の Map
function parseInit(buf) {
  const tracks = new Map();
  const moov = boxes(buf).find(b => b.type === 'moov');
  if (!moov) return tracks;
  for (const trak of children(buf, moov, 'trak')) {
    const tkhd = child(buf, trak, 'tkhd');
    const mdia = child(buf, trak, 'mdia');
    const mdhd = mdia && child(buf, mdia, 'mdhd');
    if (!tkhd || !mdhd) continue;
    const t = tkhd.start + tkhd.header;
    const trackId = buf.readUInt32BE(t + (buf[t] === 1 ? 20 : 12));    // version 1: 作成・変更時刻が 64bit
    const m = mdhd.start + mdhd.header;
    const timescale = buf.readUInt32BE(m + (buf[m] === 1 ? 20 : 12));
    if (timescale > 0) tracks.set(trackId, timescale);
  }
  return tracks;
}

// 断片 (moof と mdat の並び。styp・sidx があってもよい) の中の時刻の欄。
// [{kind:'tfdt'|'sidx', trackId, timescale?, at (時刻の欄の位置), wide (64bit か), time (BigInt)}]
function timeFields(buf) {
  const out = [];
  for (const b of boxes(buf)) {
    if (b.type === 'moof') {
      for (const traf of children(buf, b, 'traf')) {
        const tfhd = child(buf, traf, 'tfhd');
        const tfdt = child(buf, traf, 'tfdt');
        if (!tfhd || !tfdt) continue;
        const trackId = buf.readUInt32BE(tfhd.start + tfhd.header + 4);
        const v = tfdt.start + tfdt.header;
        const wide = buf[v] === 1;
        const at = v + 4;
        out.push({ kind: 'tfdt', trackId, at, wide, time: wide ? buf.readBigUInt64BE(at) : BigInt(buf.readUInt32BE(at)) });
      }
    } else if (b.type === 'sidx') {
      const v = b.start + b.header;
      const wide = buf[v] === 1;
      const trackId = buf.readUInt32BE(v + 4);
      const timescale = buf.readUInt32BE(v + 8);
      const at = v + 12;
      out.push({ kind: 'sidx', trackId, timescale, at, wide, time: wide ? buf.readBigUInt64BE(at) : BigInt(buf.readUInt32BE(at)) });
    }
  }
  return out;
}

// 基準の秒数 = 断片の中のトラックごとの tfdt を秒にした最小値。tfdt が無ければ null
function baseSeconds(seg, tracks) {
  let base = null;
  for (const f of timeFields(seg)) {
    if (f.kind !== 'tfdt' || !tracks.has(f.trackId)) continue;
    const s = Number(f.time) / tracks.get(f.trackId);
    if (base === null || s < base) base = s;
  }
  return base;
}

// 断片の tfdt (と sidx) から基準の秒数を引く (seg をその場で書き換える)。
// 戻り値: {changed: 書き換えた欄の数, clamped: 基準より前で 0 にした欄の数}
function shiftSegment(seg, tracks, base) {
  const r = { changed: 0, clamped: 0 };
  if (!(base > 0)) return r;
  for (const f of timeFields(seg)) {
    const ts = f.kind === 'sidx' ? f.timescale : tracks.get(f.trackId);
    if (!ts) continue;
    const ticks = BigInt(Math.round(base * ts));
    let t = f.time - ticks;
    if (t < 0n) { t = 0n; r.clamped++; }
    if (f.wide) seg.writeBigUInt64BE(t, f.at);
    else seg.writeUInt32BE(Number(t), f.at);
    r.changed++;
  }
  return r;
}

// ファイルを先頭から見て、moov と moof を読む (mdat は読まない)。
// onMoof(buf, pos) が true を返したら、その moof を書き戻す (fd は r+ で開いておく)
function walkFile(fd, size, { onMoov, onMoof }) {
  let p = 0;
  const head = Buffer.alloc(16);
  while (p + 8 <= size) {
    fs.readSync(fd, head, 0, 16, p);
    let len = head.readUInt32BE(0);
    const type = head.toString('latin1', 4, 8);
    if (len === 1) len = Number(head.readBigUInt64BE(8));
    else if (len === 0) len = size - p;
    if (len < 8 || p + len > size) break;   // 書きかけの末尾
    if ((type === 'moov' && onMoov) || ((type === 'moof' || type === 'sidx') && onMoof)) {
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, p);
      if (type === 'moov') onMoov(buf);
      else if (onMoof(buf, p)) fs.writeSync(fd, buf, 0, len, p);
    }
    p += len;
  }
}

// ファイルの情報: {fragmented, tracks, base (最初の moof の基準秒。moof が無ければ null)}
function inspectFile(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    let tracks = new Map(), base = null, fragmented = false;
    walkFile(fd, size, {
      onMoov: buf => { tracks = parseInit(buf); },
      onMoof: buf => {
        if (!fragmented && boxes(buf)[0].type === 'moof') { fragmented = true; base = baseSeconds(buf, tracks); }
        return false;
      },
    });
    return { fragmented, tracks, base };
  } finally { fs.closeSync(fd); }
}

// ファイルの断片の tfdt をその場で基準秒だけ引く (moof だけを読み書き。大きさは変わらない)。
// base を省くと最初の moof から決める。戻り値 {base, changed, clamped}
function shiftFile(file, base = null) {
  const fd = fs.openSync(file, 'r+');
  try {
    const size = fs.fstatSync(fd).size;
    let tracks = new Map();
    const r = { base, changed: 0, clamped: 0 };
    walkFile(fd, size, {
      onMoov: buf => { tracks = parseInit(buf); },
      onMoof: buf => {
        if (r.base === null) r.base = baseSeconds(buf, tracks);
        const s = shiftSegment(buf, tracks, r.base);
        r.changed += s.changed; r.clamped += s.clamped;
        return s.changed > 0;
      },
    });
    return r;
  } finally { fs.closeSync(fd); }
}

// ---------------------------------------------------------------- ffmpeg で整えるとき (server.js の remux と tools/fix-recording.js)
// 撮影情報 (init のヘッダーの info) → mp4 のメタデータ (QuickTime の mdta キー。SPEC 3.2)
function nativeMetadata(info) {
  if (!info || typeof info !== 'object') return {};
  const s = v => String(v).replace(/[\r\n]/g, ' ').slice(0, 200);
  const m = { 'com.apple.quicktime.make': 'Apple' };
  if (info.model) m['com.apple.quicktime.model'] = s(info.model);
  m['com.apple.quicktime.software'] = s(`Mado ${info.version || ''}`.trim());
  if (info.createdAt) m['com.apple.quicktime.creationdate'] = s(info.createdAt);
  if (info.lens) m['com.mado.lens'] = s(info.lens);
  if (info.camera) m['com.mado.camera'] = s(info.camera);
  if (info.focal35) m['com.mado.focal_length_35mm'] = s(info.focal35);
  if (info.zoom) m['com.mado.zoom_factor'] = s(info.zoom);
  if (info.width && info.height) m['com.mado.resolution'] = `${info.width | 0}x${info.height | 0}`;
  if (info.fps) m['com.mado.fps'] = s(info.fps);
  if (info.codec) m['com.mado.codec'] = s(info.codec);
  if (info.os) m['com.mado.os'] = s(info.os);
  return m;
}

// fMP4 をストリームコピーで普通の mp4 に整える ffmpeg の引数 (無劣化。faststart と撮影情報)
function remuxArgs(input, output, metadata) {
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-fflags', '+genpts', '-i', input, '-map', '0', '-c', 'copy'];
  const meta = Object.entries(metadata || {});
  const ext = require('path').extname(output).toLowerCase();
  if (meta.length) {
    // use_metadata_tags で QuickTime の mdta として書く (あとで ffmpeg で再 mux するときも同じ指定で残る)
    args.push('-map_metadata', '0', '-movflags', '+faststart+use_metadata_tags');
    for (const [k, v] of meta) args.push('-metadata', `${k}=${v}`);
  } else if (ext === '.mp4' || ext === '.mov') args.push('-movflags', '+faststart');
  args.push(output);
  return args;
}

module.exports = { boxes, parseInit, timeFields, baseSeconds, shiftSegment, inspectFile, shiftFile, nativeMetadata, remuxArgs };
