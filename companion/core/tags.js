'use strict';
// What a song or a book says about itself. Only the parts of each format that
// hold that are read: a card reader is slow and there may be thousands.

const fs = require('fs/promises');

const MAX_TAG = 32 * 1024 * 1024;

async function read(file, at, n) {
  const buf = Buffer.alloc(n);
  const { bytesRead } = await file.read(buf, 0, n, at);
  return buf.subarray(0, bytesRead);
}

const count = (s) => {
  const n = parseInt(s, 10);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

const put = (tags, key, value) => {
  const v = typeof value === 'string' ? value.replace(/\0+$/, '').trim() : value;
  if (v !== '' && v != null && tags[key] == null) tags[key] = v;
};

async function tagsOf(path, wantArt = false) {
  const file = await fs.open(path, 'r');
  try {
    const size = (await file.stat()).size;
    const head = await read(file, 0, 12);
    if (head.toString('latin1', 0, 4) === 'fLaC') return await flac(file, 4, wantArt);
    if (head.toString('latin1', 4, 8) === 'ftyp') return await mp4(file, size, wantArt);
    if (head.toString('latin1', 0, 3) === 'ID3') {
      const end = synchsafe(head, 6) + 10;
      const after = await read(file, end, 4);
      if (after.toString('latin1') === 'fLaC') return await flac(file, end + 4, wantArt);
      const tags = id3(await read(file, 0, Math.min(end, MAX_TAG)), wantArt);
      tags.secs = await mp3Length(file, end, size);
      tags.sound = tags.secs != null;
      return tags;
    }
    const secs = await mp3Length(file, 0, size);
    return { secs, sound: secs != null };
  } finally {
    await file.close();
  }
}

// ---- FLAC

const VORBIS = {
  TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', ALBUMARTIST: 'albumArtist',
  'ALBUM ARTIST': 'albumArtist',
};

async function flac(file, at, wantArt) {
  const tags = { sound: false };
  let best = -1;
  for (let last = false; !last;) {
    const head = await read(file, at, 4);
    if (head.length < 4) break;
    last = (head[0] & 0x80) !== 0;
    const kind = head[0] & 0x7f;
    const n = head.readUIntBE(1, 3);
    at += 4;
    if (kind === 0) {
      const b = await read(file, at, 18);
      const rate = b.readUIntBE(10, 3) >> 4;
      const samples = (b[13] & 15) * 2 ** 32 + b.readUInt32BE(14);
      tags.sound = rate > 0;
      if (rate && samples) tags.secs = samples / rate;
    } else if (kind === 4) {
      vorbis(await read(file, at, n), tags);
    } else if (kind === 6 && wantArt) {
      const art = picture(await read(file, at, n));
      // The front cover, or else the first there is.
      if (art && (best < 0 || (art.kind === 3 && best !== 3))) {
        best = art.kind;
        tags.art = art.bytes;
      }
    }
    at += n;
  }
  return tags;
}

function vorbis(b, tags) {
  let at = 4 + b.readUInt32LE(0);
  let n = b.readUInt32LE(at);
  for (at += 4; n > 0 && at + 4 <= b.length; n--) {
    const len = b.readUInt32LE(at);
    const text = b.toString('utf8', at + 4, at + 4 + len);
    at += 4 + len;
    const eq = text.indexOf('=');
    const key = text.slice(0, eq).toUpperCase();
    const value = text.slice(eq + 1);
    if (VORBIS[key]) put(tags, VORBIS[key], value);
    else if (key === 'TRACKNUMBER') put(tags, 'number', count(value));
    else if (key === 'DISCNUMBER') put(tags, 'disc', count(value));
  }
}

function picture(b) {
  try {
    let at = 4;
    at += 4 + b.readUInt32BE(at);
    at += 4 + b.readUInt32BE(at);
    at += 16;
    const n = b.readUInt32BE(at);
    return { kind: b.readUInt32BE(0), bytes: b.subarray(at + 4, at + 4 + n) };
  } catch {
    return null;
  }
}

// ---- MP3

const synchsafe = (b, at) =>
  ((b[at] & 127) << 21) | ((b[at + 1] & 127) << 14) | ((b[at + 2] & 127) << 7) | (b[at + 3] & 127);

const ID3 = {
  TIT2: 'title', TPE1: 'artist', TALB: 'album', TPE2: 'albumArtist',
  TT2: 'title', TP1: 'artist', TAL: 'album', TP2: 'albumArtist',
};

function text(b) {
  const body = b.subarray(1);
  let s;
  if (b[0] === 0) s = body.toString('latin1');
  else if (b[0] === 3) s = body.toString('utf8');
  else if (b[0] === 2 || (body[0] === 0xfe && body[1] === 0xff)) s = wide(body);
  else s = body.toString('utf16le');
  return s.replace(/^\ufeff/, '').split('\0')[0];
}

function wide(b) {
  const even = Buffer.from(b.subarray(0, b.length & ~1));
  return even.swap16().toString('utf16le');
}

function id3(b, wantArt) {
  const tags = {};
  const version = b[3];
  const short = version === 2;
  if (b[5] & 0x80 && version < 4) b = Buffer.concat([b.subarray(0, 10), synced(b.subarray(10))]);
  let at = 10;
  if (b[5] & 0x40) at += version === 4 ? synchsafe(b, 10) : b.readUInt32BE(10) + 4;
  let best = -1;
  while (at + 10 < b.length && b[at]) {
    const key = b.toString('latin1', at, at + (short ? 3 : 4));
    let n;
    if (short) n = b.readUIntBE(at + 3, 3);
    else n = version === 4 ? synchsafe(b, at + 4) : b.readUInt32BE(at + 4);
    const flags = short ? 0 : b[at + 9];
    at += short ? 6 : 10;
    let body = b.subarray(at, at + n);
    at += n;
    if (version === 4) {
      if (flags & 1) body = body.subarray(4);
      if (flags & 2) body = synced(body);
    }
    if (!body.length) continue;
    if (ID3[key]) put(tags, ID3[key], text(body));
    else if (key === 'TRCK' || key === 'TRK') put(tags, 'number', count(text(body)));
    else if (key === 'TPOS' || key === 'TPA') put(tags, 'disc', count(text(body)));
    else if (wantArt && (key === 'APIC' || key === 'PIC')) {
      const art = attached(body, short);
      if (art && (best < 0 || (art.kind === 3 && best !== 3))) {
        best = art.kind;
        tags.art = art.bytes;
      }
    }
  }
  return tags;
}

function synced(b) {
  const out = Buffer.alloc(b.length);
  let n = 0;
  for (let i = 0; i < b.length; i++) {
    out[n++] = b[i];
    if (b[i] === 0xff && b[i + 1] === 0) i++;
  }
  return out.subarray(0, n);
}

function attached(b, short) {
  let at = short ? 4 : b.indexOf(0, 1) + 1;
  const kind = b[at++];
  if (b[0] === 1 || b[0] === 2) {
    while (at + 1 < b.length && (b[at] || b[at + 1])) at += 2;
    at += 2;
  } else {
    at = b.indexOf(0, at) + 1;
  }
  return at > 0 && at < b.length ? { kind, bytes: b.subarray(at) } : null;
}

const RATES = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};

/// A layer III frame's length in bytes, and what it says of the rest.
function frame(b, at) {
  if (at + 4 > b.length || b[at] !== 0xff || (b[at + 1] & 0xe6) !== 0xe2) return null;
  const v = (b[at + 1] >> 3) & 3;
  const rate = b[at + 2] >> 4;
  const hz = [44100, 48000, 32000][(b[at + 2] >> 2) & 3];
  if (v === 1 || rate === 0 || rate === 15 || !hz) return null;
  const one = v === 3;
  const real = hz / (one ? 1 : v === 2 ? 2 : 4);
  const samples = one ? 1152 : 576;
  const kbps = RATES[one ? 1 : 2][rate];
  const pad = (b[at + 2] >> 1) & 1;
  const mono = b[at + 3] >> 6 === 3;
  const info = at + 4 + (one ? (mono ? 17 : 32) : mono ? 9 : 17);
  return { bytes: Math.floor((samples / 8) * kbps * 1000 / real) + pad, samples, hz: real, kbps, info };
}

async function mp3Length(file, start, size) {
  const b = await read(file, start, 64 * 1024);
  for (let at = 0; at + 4 < b.length; at++) {
    const f = frame(b, at);
    if (!f) continue;
    // One header can be chance; two in a row are a song.
    if (at + f.bytes + 4 < b.length && !frame(b, at + f.bytes)) continue;
    const mark = b.toString('latin1', f.info, f.info + 4);
    if ((mark === 'Xing' || mark === 'Info') && b[f.info + 7] & 1) {
      return (b.readUInt32BE(f.info + 8) * f.samples) / f.hz;
    }
    if (b.toString('latin1', at + 36, at + 40) === 'VBRI') {
      return (b.readUInt32BE(at + 50) * f.samples) / f.hz;
    }
    return ((size - start - at) * 8) / (f.kbps * 1000);
  }
  return undefined;
}

// ---- MP4

const ILST = {
  '\xa9nam': 'title', '\xa9ART': 'artist', '\xa9alb': 'album', aART: 'albumArtist',
};

async function* atoms(file, at, end) {
  while (at + 8 <= end) {
    const h = await read(file, at, 16);
    if (h.length < 8) return;
    let n = h.readUInt32BE(0);
    let body = at + 8;
    if (n === 1) {
      n = Number(h.readBigUInt64BE(8));
      body = at + 16;
    } else if (n === 0) {
      n = end - at;
    }
    if (n < 8 || at + n > end) return;
    yield { kind: h.toString('latin1', 4, 8), at: body, end: at + n };
    at += n;
  }
}

async function within(file, box, ...path) {
  for (const kind of path) {
    let found = null;
    for await (const a of atoms(file, box.at, box.end)) {
      if (a.kind === kind) {
        found = a;
        break;
      }
    }
    if (!found) return null;
    // `meta` has four bytes of its own before what is in it.
    box = kind === 'meta' ? { ...found, at: found.at + 4 } : found;
  }
  return box;
}

async function mp4(file, size, wantArt) {
  const tags = { sound: false };
  const moov = await within(file, { at: 0, end: size }, 'moov');
  if (!moov) return tags;
  const mvhd = await within(file, moov, 'mvhd');
  if (mvhd) {
    const b = await read(file, mvhd.at, 32);
    const [scale, long] = b[0]
      ? [b.readUInt32BE(20), Number(b.readBigUInt64BE(24))]
      : [b.readUInt32BE(12), b.readUInt32BE(16)];
    if (scale) tags.secs = long / scale;
    tags.sound = true;
  }
  const ilst = await within(file, moov, 'udta', 'meta', 'ilst');
  if (!ilst) return tags;
  for await (const a of atoms(file, ilst.at, ilst.end)) {
    const art = a.kind === 'covr';
    if (!(ILST[a.kind] || a.kind === 'trkn' || a.kind === 'disk' || (art && wantArt))) continue;
    const data = await within(file, a, 'data');
    if (!data || data.end - data.at > MAX_TAG) continue;
    const b = (await read(file, data.at, data.end - data.at)).subarray(8);
    if (art) put(tags, 'art', b);
    else if (ILST[a.kind]) put(tags, ILST[a.kind], b.toString('utf8'));
    else if (b.length >= 4) put(tags, a.kind === 'trkn' ? 'number' : 'disc', b.readUInt16BE(2) || undefined);
  }
  return tags;
}

module.exports = { tagsOf };
