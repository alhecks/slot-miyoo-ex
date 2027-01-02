'use strict';
// A small card made of nothing but what the tests need: songs that are only
// headers and tags, in the formats as their specifications have them.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

function png(w, h, rgb) {
  const crcTable = [...Array(256)].map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
  const crc = (b) => { let c = ~0; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
  const chunk = (k, d) => { const b = Buffer.concat([Buffer.from(k), d]); return Buffer.concat([u32(d.length), b, u32(crc(b))]); };
  const rows = Buffer.concat([...Array(h)].map((_, y) => Buffer.concat([Buffer.from([0]), ...[...Array(w)].map((_, x) => Buffer.from(rgb.map((c) => Math.min(255, Math.round(c * (0.55 + 0.6 * ((x + y) / (w + h)))))))) ])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', Buffer.concat([u32(w), u32(h), Buffer.from([8, 2, 0, 0, 0])])), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

function flac({ secs = 200, art, ...tags }) {
  const info = Buffer.alloc(34);
  info.writeUIntBE((44100 << 4) | (1 << 1), 10, 3);
  info[12] |= 0;
  info[13] = 0xf0;
  info.writeUInt32BE(secs * 44100, 14);
  const notes = Object.entries(tags).map(([k, v]) => Buffer.from(`${k}=${v}`));
  const vc = Buffer.concat([le(4), Buffer.from('test'), le(notes.length), ...notes.flatMap((n) => [le(n.length), n])]);
  const blocks = [[0, info], [4, vc]];
  if (art) blocks.push([6, Buffer.concat([u32(3), u32(9), Buffer.from('image/png'), u32(0), Buffer.alloc(16), u32(art.length), art])]);
  return Buffer.concat([Buffer.from('fLaC'), ...blocks.flatMap(([k, b], i) => [Buffer.from([k | (i === blocks.length - 1 ? 128 : 0), b.length >> 16, (b.length >> 8) & 255, b.length & 255]), b]), Buffer.alloc(2000, 7)]);
}

function mp3({ frames = 100, art, version = 3, ...tags }) {
  const size = (n) => (version === 4 ? Buffer.from([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]) : u32(n));
  const one = (k, body) => Buffer.concat([Buffer.from(k), size(body.length), Buffer.alloc(2), body]);
  const parts = Object.entries(tags).map(([k, v]) => one(k, version === 4 ? Buffer.concat([Buffer.from([3]), Buffer.from(String(v))]) : Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from(String(v), 'utf16le')])));
  if (art) parts.push(one('APIC', Buffer.concat([Buffer.from([0]), Buffer.from('image/png\0'), Buffer.from([3, 0]), art])));
  const body = Buffer.concat(parts);
  const n = body.length;
  const head = Buffer.concat([Buffer.from('ID3'), Buffer.from([version, 0, 0, (n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127])]);
  // 128 kbit/s at 44.1 kHz: 417 bytes.
  const f = Buffer.alloc(417);
  f.set([0xff, 0xfb, 0x90, 0]);
  return Buffer.concat([head, body, ...Array(frames).fill(f)]);
}

function m4b({ secs = 3600, nam, ART, alb, art }) {
  const atom = (k, ...b) => { const d = Buffer.concat(b); return Buffer.concat([u32(d.length + 8), Buffer.from(k, 'latin1'), d]); };
  const data = (kind, b) => atom('data', u32(kind), u32(0), b);
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(secs * 1000, 16);
  const ilst = [];
  if (nam) ilst.push(atom('\xa9nam', data(1, Buffer.from(nam))));
  if (ART) ilst.push(atom('\xa9ART', data(1, Buffer.from(ART))));
  if (alb) ilst.push(atom('\xa9alb', data(1, Buffer.from(alb))));
  if (art) ilst.push(atom('covr', data(14, art)));
  return Buffer.concat([atom('ftyp', Buffer.from('M4B \0\0\0\0')), atom('mdat', Buffer.alloc(5000, 1)), atom('moov', atom('mvhd', mvhd), atom('udta', atom('meta', u32(0), atom('ilst', ...ilst))))]);
}

function put(root, files) {
  for (const [name, bytes] of Object.entries(files)) {
    const to = path.join(root, ...name.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, bytes);
  }
}

function card(root) {
  const cd = (ALBUM, ARTIST, titles, rgb, more = {}) => Object.fromEntries(titles.map((TITLE, i) => [`Music/${ALBUM.replace(/[:?]/g, '')}/${String(i + 1).padStart(2, '0')} ${TITLE}.flac`, flac({ TITLE, ARTIST, ALBUM, TRACKNUMBER: i + 1, secs: 150 + 37 * i, art: i ? undefined : png(64, 64, rgb), ...more })]));
  put(root, {
    'System/slot': 'x',
    ...cd('Paper Lanterns', 'The Oscillators', ['Low Tide', 'Second Hand', 'Glasshouse', 'Nine Miles Out'], [224, 96, 64]),
    ...cd('Night Bus', 'Ada Vale', ['Terminus', 'Rain Delay', 'Lower Deck'], [60, 110, 190]),
    ...cd('夜のドライブ', '海辺のラジオ', ['終わりの海辺で', '信号'], [150, 90, 200]),
    ...cd('Everything You Left in the Car', 'Mother Tongue', ['Gloves', 'Receipt', 'Map of Ohio', 'Spare Key', 'Umbrella'], [90, 160, 110]),
    ...cd('Field Notes', 'Ada Vale', ['Moth', 'Hinge'], [214, 170, 60]),
    'Music/Singles/Stray.mp3': mp3({ frames: 7000, TIT2: 'Stray', TPE1: 'Ada Vale feat. Nobody' }),
    'Music/Singles/Stray.png': png(40, 40, [200, 60, 120]),
    'Playlists/Sunday.m3u8': '#EXTM3U\n../Music/Night Bus/01 Terminus.flac\n../Music/Gone/01 Lost.flac\n..\\Music\\FIELD NOTES\\02 hinge.flac\n',
    'Playlists/by hand.m3u8': 'Music/Paper Lanterns/01 Low Tide.flac\r\n',
    'Audiobooks/Ann Author/The Long Walk.m4b': m4b({ secs: 36000, nam: 'The Long Walk', ART: 'Ann Author', art: png(50, 50, [70, 130, 140]) }),
    'Audiobooks/Climbing/01.mp3': mp3({ frames: 20000, TIT2: 'Up', TALB: 'Climbing', TPE1: 'Bea Reader', TRCK: '1/2' }),
    'Audiobooks/Climbing/02.mp3': mp3({ frames: 20000, TIT2: 'Down', TALB: 'Climbing', TPE1: 'Bea Reader', TRCK: '2/2' }),
    'Config/audiobooks.state': '180\t10000\t500\tClimbing\tClimbing/02.mp3\n',
    'Games/GBA/Emerald Cave.gba': Buffer.alloc(4000, 1),
    'Games/GBA/Kart Night.gba': Buffer.alloc(4000, 2),
    'Games/GBC/Tiny Quest.gbc': Buffer.alloc(3000, 3),
    'Labels/GBA/Emerald Cave.png': png(128, 66, [40, 160, 120]),
    'Saves/GBA/Emerald Cave.sav': 'save',
  });
}

module.exports = { png, flac, mp3, m4b, put, card };
if (require.main === module) card(process.argv[2]);
