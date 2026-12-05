'use strict';
// 断片化 MP4 (fMP4) の小さな読み書き。依存なし (SPEC 3.2・5 章「録画の保存」)。
//
// 以前の iPhone アプリ (AVAssetWriter) の断片は tfdt (断片の先頭の時刻) がキャプチャの時計のまま (起動からの秒数など) で来る。
// そのまま保存すると、fMP4 のままの間 (PC で止めて続きを待つ間・仕上げを止めたとき) は
// 先頭が数百秒から始まるファイルになり、プレーヤーで長さがおかしく壊れて見える (issue #19)。
// そこで part の最初の断片で「トラックごとの tfdt を秒にした最小値」を基準にして、全部の断片の tfdt から引いて書く
// (今の iPhone アプリは 0 起点で送るので引く秒数はほぼ 0)。確定したら finalize で普通の mp4 に仕上げる。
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

// ---------------------------------------------------------------- 普通の mp4 に仕上げる (server.js の remux と tools/fix-recording.js。SPEC 3.2)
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

// fMP4 (ftyp + moov + moof/mdat…) を、moov が先頭の普通の mp4 (ftyp + moov + 1 つの mdat) に仕上げる。
// ffmpeg の `-c copy -movflags +faststart+use_metadata_tags` と同じことを依存なしで行う (無劣化。サンプルのデータはそのまま写す)。
//   - 断片の tfhd / tfdt / trun (と trex の既定値) からサンプル表 (stts・ctts・stss・stsz・stsc・co64) を作る。チャンクは trun ごとに 1 つ
//   - mvhd・tkhd・mdhd に長さを入れ、mvex を外す。B フレーム (composition offset) があるトラックは edts/elst で最初の表示時刻にそろえる
//     (ffmpeg と同じ。音声と映像の開始のずれも tfdt どおりに空の編集で保つ)
//   - 撮影情報は moov/meta (hdlr mdta・keys・ilst) に QuickTime の mdta キーで書く
//   - 書きかけの末尾の断片 (データが途中まで) は捨てる
// 数 GB でもメモリに載せない (moof だけ読み、サンプルのデータは少しずつ写す)。output にそのまま書くので、置き換えは呼ぶ側で行う。
// 戻り値 {tracks: [{trackId, handler, samples, seconds}], fragments, droppedBytes}
const fsp = fs.promises;

async function finalize(input, output, metadata = {}) {
  const fh = await fsp.open(input, 'r');
  let out = null;
  try {
    const size = (await fh.stat()).size;
    // 一番上の box を並べる (moov と moof だけ中身を読む)
    let ftyp = null, moov = null, validEnd = 0;
    const moofs = [];
    const head = Buffer.alloc(16);
    for (let p = 0; p + 8 <= size;) {
      await fh.read(head, 0, 16, p);
      let len = head.readUInt32BE(0);
      const type = head.toString('latin1', 4, 8);
      if (len === 1) len = Number(head.readBigUInt64BE(8));
      else if (len === 0) len = size - p;
      if (len < 8 || p + len > size) break;   // 書きかけの末尾
      if (type === 'ftyp' || type === 'moov' || type === 'moof') {
        const buf = Buffer.alloc(len);
        await fh.read(buf, 0, len, p);
        if (type === 'ftyp') ftyp = buf;
        else if (type === 'moov') moov = buf;
        else moofs.push({ buf, pos: p });
      }
      p += len;
      validEnd = p;
    }
    if (!moov) throw new Error('moov がありません');
    if (!moofs.length) throw new Error('断片 (moof) がありません (fMP4 ではない)');

    // init の moov: トラックと trex の既定値
    const moovBox = boxes(moov)[0];
    const mvhdBox = child(moov, moovBox, 'mvhd');
    if (!mvhdBox) throw new Error('mvhd がありません');
    const movieTs = moov.readUInt32BE(mvhdBox.start + mvhdBox.header + (moov[mvhdBox.start + mvhdBox.header] === 1 ? 20 : 12));
    const trex = new Map();
    const mvex = child(moov, moovBox, 'mvex');
    if (mvex) for (const t of children(moov, mvex, 'trex')) {
      const o = t.start + t.header + 4;
      trex.set(moov.readUInt32BE(o), { sdi: moov.readUInt32BE(o + 4), dur: moov.readUInt32BE(o + 8), size: moov.readUInt32BE(o + 12), flags: moov.readUInt32BE(o + 16) });
    }
    const tracks = new Map();   // trackId → トラック
    for (const trak of children(moov, moovBox, 'trak')) {
      const tkhd = child(moov, trak, 'tkhd');
      const mdia = child(moov, trak, 'mdia');
      const mdhd = mdia && child(moov, mdia, 'mdhd');
      const hdlr = mdia && child(moov, mdia, 'hdlr');
      if (!tkhd || !mdhd) continue;
      const t = tkhd.start + tkhd.header;
      const m = mdhd.start + mdhd.header;
      const trackId = moov.readUInt32BE(t + (moov[t] === 1 ? 20 : 12));
      tracks.set(trackId, {
        trackId, trak, timescale: moov.readUInt32BE(m + (moov[m] === 1 ? 20 : 12)),
        handler: hdlr ? moov.toString('latin1', hdlr.start + hdlr.header + 8, hdlr.start + hdlr.header + 12) : '',
        trex: trex.get(trackId) || { sdi: 1, dur: 0, size: 0, flags: 0 },
        dts: [], dur: [], size: [], sync: [], dep: [], cto: [], chunks: [], end: 0,
      });
    }
    if (!tracks.size) throw new Error('トラックがありません');

    // 断片を読んでサンプルを足す。データが validEnd を超える断片 (書きかけ) からあとは捨てる
    const chunks = [];   // {track, src, bytes, first, count, sdi}
    let fragments = 0, droppedBytes = 0;
    for (const { buf, pos } of moofs) {
      const moof = boxes(buf)[0];
      const adds = [];   // この断片の分 (全部読めたら足す)
      let ok = true;
      let prevEnd = pos;
      for (const traf of children(buf, moof, 'traf')) {
        const tfhd = child(buf, traf, 'tfhd');
        if (!tfhd) continue;
        let o = tfhd.start + tfhd.header;
        const tf = buf.readUIntBE(o + 1, 3);
        const tr = tracks.get(buf.readUInt32BE(o + 4));
        o += 8;
        let base = pos;
        if (tf & 0x01) { base = Number(buf.readBigUInt64BE(o)); o += 8; }
        else if (!(tf & 0x020000)) base = prevEnd;   // 2 つめ以降の traf は前の traf のデータの終わりから
        const sdi = tf & 0x02 ? buf.readUInt32BE(o) : null; if (tf & 0x02) o += 4;
        const defDur = tf & 0x08 ? buf.readUInt32BE(o) : null; if (tf & 0x08) o += 4;
        const defSize = tf & 0x10 ? buf.readUInt32BE(o) : null; if (tf & 0x10) o += 4;
        const defFlags = tf & 0x20 ? buf.readUInt32BE(o) : null;
        if (!tr) continue;
        const D = { sdi: sdi ?? tr.trex.sdi, dur: defDur ?? tr.trex.dur, size: defSize ?? tr.trex.size, flags: defFlags ?? tr.trex.flags };
        const tfdt = child(buf, traf, 'tfdt');
        let dts = tr.end;
        if (tfdt) {
          const v = tfdt.start + tfdt.header;
          dts = Number(buf[v] === 1 ? buf.readBigUInt64BE(v + 4) : BigInt(buf.readUInt32BE(v + 4)));
        }
        let dataPos = base;
        for (const trun of children(buf, traf, 'trun')) {
          let q = trun.start + trun.header;
          const ver = buf[q];
          const rf = buf.readUIntBE(q + 1, 3);
          const n = buf.readUInt32BE(q + 4);
          q += 8;
          if (rf & 0x01) { dataPos = base + buf.readInt32BE(q); q += 4; }
          let firstFlags = null;
          if (rf & 0x04) { firstFlags = buf.readUInt32BE(q); q += 4; }
          const per = ((rf & 0x100) ? 4 : 0) + ((rf & 0x200) ? 4 : 0) + ((rf & 0x400) ? 4 : 0) + ((rf & 0x800) ? 4 : 0);
          if (q + per * n > trun.start + trun.size) { ok = false; break; }
          const c = { tr, src: dataPos, bytes: 0, count: n, sdi: D.sdi, s: { dts: [], dur: [], size: [], sync: [], dep: [], cto: [] } };
          for (let i = 0; i < n; i++) {
            const du = rf & 0x100 ? buf.readUInt32BE((q += 4) - 4) : D.dur;
            const sz = rf & 0x200 ? buf.readUInt32BE((q += 4) - 4) : D.size;
            const fl = rf & 0x400 ? buf.readUInt32BE((q += 4) - 4) : (i === 0 && firstFlags !== null ? firstFlags : D.flags);
            const ct = rf & 0x800 ? (ver === 1 ? buf.readInt32BE((q += 4) - 4) : buf.readUInt32BE((q += 4) - 4)) : 0;
            c.s.dts.push(dts); c.s.dur.push(du); c.s.size.push(sz); c.s.cto.push(ct);
            c.s.sync.push(!(fl & 0x01010000));   // is_non_sync でも sample_depends_on=1 でもない (ffmpeg と同じ見方)
            c.s.dep.push((fl >>> 20) & 0xff);   // is_leading・depends_on・is_depended_on・has_redundancy (sdtp の 1 バイトと同じ並び)
            dts += du; c.bytes += sz;
          }
          if (dataPos < 0 || dataPos + c.bytes > validEnd) { ok = false; break; }
          dataPos += c.bytes;
          if (n) adds.push(c);
        }
        if (!ok) break;
        tr.pendingEnd = dts;
        prevEnd = dataPos;
      }
      if (!ok) { droppedBytes = size - pos; break; }
      for (const c of adds) {
        const tr = c.tr;
        c.first = tr.dts.length;
        for (const k of ['dts', 'dur', 'size', 'sync', 'dep', 'cto']) for (const x of c.s[k]) tr[k].push(x);
        delete c.s;
        tr.chunks.push(c);
        chunks.push(c);
      }
      for (const tr of tracks.values()) if (tr.pendingEnd !== undefined) { tr.end = tr.pendingEnd; delete tr.pendingEnd; }
      fragments++;
    }
    if (!droppedBytes) droppedBytes = size - validEnd;   // 途中までの box
    if (!chunks.length) throw new Error('読めるサンプルがありません');

    // mdat の中の並び: 元のファイルの順 (映像と音声が交互のまま)
    chunks.sort((a, b) => a.src - b.src);
    // HEVC の同期サンプルの NAL の種類 (IDR か CRA か)。'sync' サンプルグループに書く
    for (const tr of tracks.values()) await hevcSyncTypes(fh, moov, tr);
    // 映像と音声の開始のずれは表示時刻どおりに保つ (映像は DTS + composition offset、音声は priming のあと)。
    // 映画の 0 秒 = いちばん早く表示するトラックの最初の表示時刻
    for (const tr of tracks.values()) trackTiming(moov, tr);
    const live = [...tracks.values()].filter(t => t.dts.length);
    const origin = Math.min(...live.map(t => t.firstSec));
    const mvhdDur = { v: 0 };
    const trakBoxes = [];
    for (const tr of tracks.values()) trakBoxes.push(buildTrak(moov, tr, movieTs, origin, mvhdDur));

    // moov を組み立てる (co64 の値は moov の大きさで決まるので、仮の値で大きさを出してから書く)
    const others = boxes(moov, moovBox.start + moovBox.header, moovBox.start + moovBox.size)
      .filter(b => !['mvhd', 'trak', 'mvex', 'meta'].includes(b.type)).map(b => moov.subarray(b.start, b.start + b.size));
    const metaBox = mdtaMeta(metadata);
    const isMov = /\.mov$/i.test(output);
    const ftypOut = isMov
      ? box('ftyp', Buffer.from('qt  '), u32(0x200), Buffer.from('qt  '))
      : box('ftyp', Buffer.from('isom'), u32(0x200), Buffer.from('isomiso2mp41'));
    const makeMoov = dataStart => {
      let at = dataStart;
      for (const c of chunks) { c.out = at; at += c.bytes; }
      return box('moov', timedBox(moov, mvhdBox, mvhdDur.v), ...trakBoxes.map(f => f()), ...others, metaBox ? [metaBox] : []);
    };
    const moovLen = makeMoov(0).length;
    const dataStart = ftypOut.length + moovLen + 16;
    const moovOut = makeMoov(dataStart);
    const dataBytes = chunks.reduce((n, c) => n + c.bytes, 0);
    const mdatHead = Buffer.alloc(16);
    mdatHead.writeUInt32BE(1, 0); mdatHead.write('mdat', 4, 'latin1'); mdatHead.writeBigUInt64BE(BigInt(16 + dataBytes), 8);

    // 書き出す。サンプルのデータは続いているところをまとめて少しずつ写す
    out = await fsp.open(output, 'w');
    await out.write(Buffer.concat([ftypOut, moovOut, mdatHead]));
    const CH = 8 * 1048576;
    const copyBuf = Buffer.alloc(CH);
    for (let i = 0; i < chunks.length;) {
      let src = chunks[i].src, len = chunks[i].bytes, j = i + 1;
      while (j < chunks.length && chunks[j].src === src + len) len += chunks[j++].bytes;
      for (let done = 0; done < len;) {
        const n = Math.min(CH, len - done);
        const { bytesRead } = await fh.read(copyBuf, 0, n, src + done);
        if (bytesRead !== n) throw new Error('読み込みが途中で終わりました');
        await out.write(copyBuf, 0, n);
        done += n;
      }
      i = j;
    }
    await out.sync().catch(() => {});
    return {
      fragments, droppedBytes,
      tracks: live.map(t => ({ trackId: t.trackId, handler: t.handler, samples: t.dts.length, seconds: t.mediaDur / t.timescale })),
    };
  } finally {
    await fh.close();
    if (out) await out.close();
  }
}

// ---- box を作る小さな道具
function u32(n) { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; }
function u64(n) { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; }
function box(type, ...parts) {
  const body = Buffer.concat(parts.flat());
  const h = Buffer.alloc(8);
  h.writeUInt32BE(8 + body.length, 0);
  if (Buffer.isBuffer(type)) type.copy(h, 4); else h.write(type, 4, 'latin1');
  return Buffer.concat([h, body]);
}
function fullBox(type, version, flags, ...parts) {
  const vf = Buffer.alloc(4); vf[0] = version; vf.writeUIntBE(flags, 1, 3);
  return box(type, vf, ...parts);
}
// [値, 値, …] を [個数, 値] の並びにまとめる
function runs(values) {
  const r = [];
  for (const v of values) { const last = r[r.length - 1]; if (last && last[1] === v) last[0]++; else r.push([1, v]); }
  return r;
}

// mvhd・tkhd・mdhd を長さを入れて作り直す (作成・変更時刻や行列などはそのまま。32bit に入らなければ version 1)
function timedBox(buf, b, duration) {
  const s = b.start + b.header, v = buf[s], flags = buf.readUIntBE(s + 1, 3);
  const W = v === 1 ? 8 : 4;
  const rd = o => (v === 1 ? Number(buf.readBigUInt64BE(o)) : buf.readUInt32BE(o));
  let o = s + 4;
  const ctime = rd(o); o += W;
  const mtime = rd(o); o += W;
  const mid = buf.subarray(o, o + (b.type === 'tkhd' ? 8 : 4)); o += mid.length;   // tkhd は track_ID と予約、ほかは timescale
  o += W;
  const rest = buf.subarray(o, b.start + b.size);
  const nv = Math.max(ctime, mtime, duration) > 0xffffffff ? 1 : 0;
  const w = nv ? u64 : u32;
  return fullBox(b.type, nv, flags, w(ctime), w(mtime), mid, w(duration), rest);
}

// AAC のエンコーダーの遅れ (priming)。Apple の AAC-LC は 2112 サンプルで、AVAssetWriter は断片の tfdt をその分だけ前にずらして書く
// (普通の mp4 なら elst の media_time で飛ばす。HLS の断片には elst が無い)。
// AVFoundation は elst の無い AAC でも 2112 を飛ばして読むが、ffmpeg などは飛ばさないので、elst に明示して両方そろえる
const AAC_PRIMING = 2112;
function aacPriming(moov, tr) {
  const stsd = (() => {
    const mdia = child(moov, tr.trak, 'mdia');
    const minf = mdia && child(moov, mdia, 'minf');
    const stbl = minf && child(moov, minf, 'stbl');
    return stbl && child(moov, stbl, 'stsd');
  })();
  if (!stsd || tr.handler !== 'soun') return 0;
  const e = stsd.start + stsd.header + 8;   // 最初のサンプル記述
  if (e + 36 > stsd.start + stsd.size || moov.toString('latin1', e + 4, e + 8) !== 'mp4a') return 0;
  const rate = moov.readUInt16BE(e + 32);   // AudioSampleEntry の samplerate (16.16 の上位)
  return rate > 0 ? Math.round(AAC_PRIMING * tr.timescale / rate) : 0;
}

// トラックの時刻を計算して tr に入れる: サンプルの長さ・composition offset・最初の表示時刻 (秒。firstSec)
function trackTiming(moov, tr) {
  const n = tr.dts.length;
  const ts = tr.timescale;
  // サンプルの長さ: 次のサンプルの dts との差 (断片のあいだのすき間も含める)。最後と、戻っているところは trun の値
  const dur = new Array(n);
  for (let i = 0; i < n; i++) dur[i] = i + 1 < n && tr.dts[i + 1] > tr.dts[i] ? tr.dts[i + 1] - tr.dts[i] : tr.dur[i];
  let mediaDur = 0;
  for (const d of dur) mediaDur += d;
  // composition offset: 負があれば全体を足して 0 以上にし (ctts version 0)、その分は elst の media_time で戻す
  let minCto = 0;
  for (const c of tr.cto) if (c < minCto) minCto = c;   // 数十万サンプルあるので Math.min(...) は使わない
  const shift = minCto < 0 ? -minCto : 0;
  const cto = tr.cto.map(c => c + shift);
  // 最初に表示するサンプルのメディアの時刻 (P)。音声は priming の後ろから見せる
  let P = Infinity, t = 0;
  for (let i = 0; i < n; i++) { if (t + cto[i] < P) P = t + cto[i]; t += dur[i]; }
  const lead = n ? Math.min(aacPriming(moov, tr), Math.max(0, mediaDur - 1)) : 0;
  Object.assign(tr, { durs: dur, mediaDur, shift, ctoOut: cto, P, lead, firstSec: n ? (tr.dts[0] + P - shift + lead) / ts : Infinity });
}

// HEVC のトラックなら、同期サンプルごとに最初の VCL の NAL の種類 (19・20 = IDR、21 = CRA など) を読んで
// tr.syncNal (サンプルの番号 → 種類) に入れる。同期サンプルの頭の数バイトだけ読む
async function hevcSyncTypes(fh, moov, tr) {
  if (tr.handler !== 'vide' || !tr.sync.some(s => !s)) return;
  let stsdBox = tr.trak;
  for (const t of ['mdia', 'minf', 'stbl', 'stsd']) stsdBox = stsdBox && child(moov, stsdBox, t);
  if (!stsdBox) return;
  const stsd = moov.subarray(stsdBox.start, stsdBox.start + stsdBox.size);
  const fmt = stsd.toString('latin1', 20, 24);
  if (fmt !== 'hvc1' && fmt !== 'hev1') return;
  const c = stsd.indexOf('hvcC');
  if (c < 0 || c + 4 + 22 > stsd.length) return;
  const lenSize = (stsd[c + 4 + 21] & 3) + 1;
  const syncNal = new Map();
  const head = Buffer.alloc(6);
  for (const ch of tr.chunks) {
    let pos = ch.src;
    for (let k = 0; k < ch.count; k++) {
      const i = ch.first + k, size = tr.size[i];
      if (tr.sync[i]) {
        for (let p = pos; p + lenSize + 2 <= pos + size;) {
          await fh.read(head, 0, lenSize + 2, p);
          const len = head.readUIntBE(0, lenSize);
          const type = (head[lenSize] >> 1) & 0x3f;
          if (type < 32) { syncNal.set(i, type); break; }   // VCL
          p += lenSize + len;
        }
      }
      pos += size;
    }
  }
  tr.syncNal = syncNal;
}

// 1 つのトラックの trak を作る関数を返す (co64 の値は moov の大きさが決まってから入れる)。
// origin: 映画の 0 秒 = いちばん早く表示するトラックの最初の表示時刻 (秒)。ほかのトラックは空の編集でそのぶん後ろに置く
function buildTrak(moov, tr, movieTs, origin, mvhdDur) {
  const n = tr.dts.length;
  const ts = tr.timescale;
  const { durs: dur, mediaDur, ctoOut: cto, P, lead } = tr;
  const hasCto = cto.some(c => c !== 0);
  let elst = null;
  let tkDur = 0;
  if (n) {
    let mediaTime = P + lead;
    let emptySec = tr.firstSec - origin;
    if (emptySec < 0) { mediaTime += Math.round(-emptySec * ts); emptySec = 0; }
    const empty = Math.round(emptySec * movieTs);
    const span = Math.round((mediaDur - lead) / ts * movieTs);
    tkDur = empty + span;
    if (empty > 0 || mediaTime > 0) {
      const ev = Math.max(empty, span, mediaTime) > 0x7fffffff ? 1 : 0;
      const w = ev ? u64 : u32;
      const ent = [];
      if (empty > 0) ent.push(w(empty), ev ? Buffer.from('ffffffffffffffff', 'hex') : u32(0xffffffff), u32(0x10000));
      ent.push(w(span), w(mediaTime), u32(0x10000));
      elst = box('edts', fullBox('elst', ev, 0, u32(empty > 0 ? 2 : 1), ...ent));
    }
  }
  mvhdDur.v = Math.max(mvhdDur.v, tkDur);

  const trak = tr.trak;
  const tkhd = child(moov, trak, 'tkhd');
  const mdia = child(moov, trak, 'mdia');
  const minf = child(moov, mdia, 'minf');
  const stbl = minf && child(moov, minf, 'stbl');
  const stsd = stbl && child(moov, stbl, 'stsd');
  const raw = b => moov.subarray(b.start, b.start + b.size);
  const kids = (parent, skip) => boxes(moov, parent.start + parent.header, parent.start + parent.size).filter(b => !skip.includes(b.type));

  // サンプル表
  const stts = runs(dur);
  const tables = [];
  tables.push(fullBox('stts', 0, 0, u32(stts.length), ...stts.map(([c, d]) => [u32(c), u32(d)])));
  if (hasCto) {
    const ct = runs(cto);
    tables.push(fullBox('ctts', 0, 0, u32(ct.length), ...ct.map(([c, d]) => [u32(c), u32(d)])));
  }
  if (tr.handler !== 'soun' && tr.sync.some(s => !s)) {
    const idx = [];
    tr.sync.forEach((s, i) => { if (s) idx.push(u32(i + 1)); });
    tables.push(fullBox('stss', 0, 0, u32(idx.length), ...idx));
  }
  // サンプルの依存関係 (断片の sample flags のまま)。HEVC の同期サンプルの前に表示する leading のフレームが分かり、
  // AVFoundation がその辺りへシークしてもフレームを出せる (無いと出せないことがある。Apple の普通の mp4 にもある)
  if (tr.handler !== 'soun' && tr.dep.some(d => d !== 0)) tables.push(fullBox('sdtp', 0, 0, Buffer.from(tr.dep)));
  // HEVC の同期サンプルが IDR か CRA か (Apple の普通の mp4 と同じ 'sync' サンプルグループ)。
  // CRA の前に表示するフレーム (RASL) は CRA より前から復号しないと出せないので、これが無いと AVFoundation が
  // その辺りへシークしたときにフレームを出せない
  if (tr.syncNal && tr.syncNal.size) {
    const kinds = [...new Set(tr.syncNal.values())];
    const group = new Array(n).fill(0);
    for (const [i, t] of tr.syncNal) group[i] = kinds.indexOf(t) + 1;
    const g = runs(group);
    tables.push(fullBox('sgpd', 1, 0, Buffer.from('sync'), u32(1), u32(kinds.length), Buffer.from(kinds)));
    tables.push(fullBox('sbgp', 0, 0, Buffer.from('sync'), u32(g.length), ...g.map(([c, d]) => [u32(c), u32(d)])));
  }
  const same = n > 0 && tr.size.every(s => s === tr.size[0]);
  tables.push(same ? fullBox('stsz', 0, 0, u32(tr.size[0]), u32(n)) : fullBox('stsz', 0, 0, u32(0), u32(n), ...tr.size.map(u32)));
  const stsc = [];
  tr.chunks.forEach((c, i) => {
    const last = stsc[stsc.length - 1];
    if (!last || last[1] !== c.count || last[2] !== c.sdi) stsc.push([i + 1, c.count, c.sdi]);
  });
  tables.push(fullBox('stsc', 0, 0, u32(stsc.length), ...stsc.map(e => e.map(u32))));

  return () => {
    const co64 = fullBox('co64', 0, 0, u32(tr.chunks.length), ...tr.chunks.map(c => u64(c.out)));
    const stblOut = box('stbl', stsd ? raw(stsd) : [], ...tables, co64);
    const minfOut = box('minf', ...kids(minf, ['stbl']).map(raw), stblOut);
    const mdiaOut = box('mdia', ...kids(mdia, ['minf']).map(b => (b.type === 'mdhd' ? timedBox(moov, b, mediaDur) : raw(b))), minfOut);
    return box('trak', timedBox(moov, tkhd, tkDur), elst ? [elst] : [],
      ...kids(trak, ['tkhd', 'edts', 'mdia']).map(raw), mdiaOut);
  };
}

// 撮影情報 → moov/meta (hdlr mdta・keys・ilst)。ffmpeg の use_metadata_tags と同じ形 (ffprobe の format_tags に出る)
function mdtaMeta(metadata) {
  const ent = Object.entries(metadata || {}).filter(([k, v]) => k && v !== undefined && v !== null);
  if (!ent.length) return null;
  const hdlr = fullBox('hdlr', 0, 0, u32(0), Buffer.from('mdta'), Buffer.alloc(12), Buffer.alloc(1));
  const keys = fullBox('keys', 0, 0, u32(ent.length), ...ent.map(([k]) => box('mdta', Buffer.from(k, 'utf8'))));
  const ilst = box('ilst', ...ent.map(([, v], i) => box(u32(i + 1), box('data', u32(1), u32(0), Buffer.from(String(v), 'utf8')))));
  return fullBox('meta', 0, 0, hdlr, keys, ilst);
}

module.exports = { boxes, parseInit, timeFields, baseSeconds, shiftSegment, inspectFile, shiftFile, nativeMetadata, finalize };
