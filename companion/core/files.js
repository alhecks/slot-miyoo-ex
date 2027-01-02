'use strict';
// Every change to the card. A file arrives under a name slot passes over, is
// read back, and only then gets its own, so a card pulled out half way has
// nothing broken on it that slot would try to play.

const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const C = require('./card');
const N = require('./names');

const PIECE = 1024 * 1024;
/// FAT32's, which is what these cards have.
const MOST = 2 ** 32 - 1;
/// Left free for saves and slot's own cache.
const SPARE = 64 * 1024 * 1024;

const exists = (p) => fs.stat(p).then((s) => s, () => null);
const PLATFORM_OF = { gb: 'GB', gbc: 'GBC', gba: 'GBA' };

// ---- Working out where things go

async function gather(from, rel, depth, out) {
  const s = await fs.lstat(from);
  if (s.isFile()) {
    out.push({ from, rel, size: s.size });
  } else if (s.isDirectory() && depth < 8) {
    for (const e of await fs.readdir(from, { withFileTypes: true })) {
      if (e.name.startsWith('.') || !(e.isFile() || e.isDirectory())) continue;
      await gather(path.join(from, e.name), [...rel, e.name], depth + 1, out);
    }
  }
}

/// What dropping `sources` on a section would do, without doing any of it.
/// Games and .m4b books go where they belong wherever they were dropped.
async function plan(root, sources, section, bookName) {
  const found = [];
  for (const src of sources) {
    const full = path.resolve(src);
    const inside = path.relative(root, full);
    if (!inside.startsWith('..') && !path.isAbsolute(inside)) {
      throw new Error('That is already on the card.');
    }
    const name = path.basename(full);
    if (!name) throw new Error('Choose folders or files, not a whole drive.');
    await gather(full, [name], 0, found);
  }
  const items = [];
  const left = [];
  const add = (f, to) => items.push({ from: f.from, to: to.map((p, i) => (i ? N.safe(p) : p)).join('/'), size: f.size });
  const dirOf = (f) => path.dirname(f.from).toLowerCase();
  const key = (f) => `${dirOf(f)}/${N.stem(path.basename(f.from)).toLowerCase()}`;
  const extOf = (f) => N.ext(path.basename(f.from));

  const roms = found.filter((f) => PLATFORM_OF[extOf(f)]);
  const platforms = new Map(roms.map((f) => [key(f), PLATFORM_OF[extOf(f)]]));
  const loose = (f) => f.rel.length === 1;
  const isBook = (f) => extOf(f) === 'm4b' || (section === 'books' && C.SOUND.includes(extOf(f)));
  const isSong = (f) => section !== 'books' && C.SONGS.includes(extOf(f));
  const tales = found.filter(isBook);
  const songs = found.filter(isSong);
  const several = tales.filter((f) => loose(f) && extOf(f) !== 'm4b');
  const needsName = several.length > 1;
  const name = needsName ? N.safe(bookName || 'New book') : null;

  // A picture goes with the songs in its folder, or with the one file it is
  // named after.
  const homes = new Map();
  for (const f of [...tales, ...songs]) if (!loose(f)) homes.set(dirOf(f), isBook(f) ? 'Audiobooks' : 'Music');
  const named = new Map([...tales, ...songs].filter(loose).map((f) => [key(f), isBook(f)]));

  for (const f of found) {
    const ext = extOf(f);
    const file = path.basename(f.from);
    const top = isBook(f) ? 'Audiobooks' : isSong(f) ? 'Music' : null;
    if (PLATFORM_OF[ext]) {
      add(f, ['Games', PLATFORM_OF[ext], file]);
    } else if (top && !loose(f)) {
      const deepest = C.DEPTH + 1 + (top === 'Audiobooks' ? 1 : 0);
      if (f.rel.length > deepest) left.push({ name: f.rel.join('/'), why: 'too many folders deep' });
      else add(f, [top, ...f.rel]);
    } else if (top === 'Music') {
      add(f, ['Music', 'Singles', file]);
    } else if (top) {
      add(f, needsName && ext !== 'm4b' ? ['Audiobooks', name, file] : ['Audiobooks', file]);
    } else if (C.ART.includes(ext)) {
      if (ext === 'png' && platforms.has(key(f))) add(f, ['Labels', platforms.get(key(f)), file]);
      else if (!loose(f) && homes.has(dirOf(f))) add(f, [homes.get(dirOf(f)), ...f.rel]);
      else if (loose(f) && named.has(key(f))) {
        add(f, named.get(key(f)) ? ['Audiobooks', file] : ['Music', 'Singles', file]);
      } else if (loose(f) && needsName) add(f, ['Audiobooks', name, file]);
      else left.push({ name: f.rel.join('/'), why: 'a picture with nothing to go with' });
    } else {
      left.push({ name: f.rel.join('/'), why: 'not something Slot can open' });
    }
  }
  const taken = new Set();
  for (const it of items) {
    const low = it.to.toLowerCase();
    const there = await exists(C.real(root, it.to));
    if (taken.has(low)) it.state = 'twice';
    else if (it.size > MOST) it.state = 'big';
    else if (!there) it.state = 'new';
    else it.state = there.size === it.size ? 'there' : 'other';
    taken.add(low);
  }
  const bytes = items.filter((i) => i.state === 'new').reduce((n, i) => n + i.size, 0);
  const room = await space(root);
  return { items, left, bytes, needsName, name, fits: bytes + SPARE <= room.free, free: room.free };
}

async function space(root) {
  const s = await fs.statfs(root);
  return { free: s.bavail * s.bsize, all: s.blocks * s.bsize };
}

// ---- Putting them there

class Cancelled extends Error {}

async function hashOf(file, tell, stop) {
  const h = crypto.createHash('sha1');
  const f = await fs.open(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(PIECE);
    for (;;) {
      if (stop()) throw new Cancelled();
      const { bytesRead } = await f.read(buf, 0, PIECE, null);
      if (!bytesRead) return h.digest('hex');
      h.update(buf.subarray(0, bytesRead));
      tell(bytesRead);
    }
  } finally {
    await f.close();
  }
}

/// `tell` hears of each byte twice: once going on, and once read back.
async function copy(from, to, tell = () => {}, stop = () => false) {
  await fs.mkdir(path.dirname(to), { recursive: true });
  const part = path.join(path.dirname(to), `.${crypto.randomBytes(6).toString('hex')}.part`);
  try {
    const h = crypto.createHash('sha1');
    const src = await fs.open(from, 'r');
    try {
      const dst = await fs.open(part, 'wx');
      try {
        const buf = Buffer.allocUnsafe(PIECE);
        for (;;) {
          if (stop()) throw new Cancelled();
          const { bytesRead } = await src.read(buf, 0, PIECE, null);
          if (!bytesRead) break;
          h.update(buf.subarray(0, bytesRead));
          for (let at = 0; at < bytesRead;) {
            at += (await dst.write(buf, at, bytesRead - at, null)).bytesWritten;
          }
          tell(bytesRead);
        }
        await dst.sync();
      } finally {
        await dst.close();
      }
    } finally {
      await src.close();
    }
    if ((await hashOf(part, tell, stop)) !== h.digest('hex')) {
      throw new Error('What was written to the card does not read back the same.');
    }
    if (await exists(to)) throw new Error('Something with that name has just appeared on the card.');
    await fs.rename(part, to);
  } catch (e) {
    await fs.rm(part, { force: true }).catch(() => {});
    throw e;
  }
}

/// A small file, all at once, in place of whatever was there.
async function write(to, bytes) {
  await fs.mkdir(path.dirname(to), { recursive: true });
  const part = path.join(path.dirname(to), `.${crypto.randomBytes(6).toString('hex')}.part`);
  try {
    const f = await fs.open(part, 'wx');
    try {
      await f.writeFile(bytes);
      await f.sync();
    } finally {
      await f.close();
    }
    if (!(await fs.readFile(part)).equals(Buffer.from(bytes))) {
      throw new Error('What was written to the card does not read back the same.');
    }
    await fs.rename(part, to);
  } catch (e) {
    await fs.rm(part, { force: true }).catch(() => {});
    throw e;
  }
}

// ---- Changing and taking away

/// A copy on the PC of a small file about to be replaced or removed.
async function keep(root, id, attic) {
  const from = C.real(root, id);
  if (!(await exists(from))) return;
  const when = new Date().toISOString().replace(/[:.]/g, '-');
  const to = path.join(attic, when, ...id.split('/'));
  await fs.mkdir(path.dirname(to), { recursive: true });
  await fs.copyFile(from, to);
}

async function drop(root, id, attic) {
  if (attic) await keep(root, id, attic);
  await fs.rm(C.real(root, id), { force: true });
}

/// Takes away folders that are now empty, and never one of the card's own.
async function tidy(root, id) {
  while (id.split('/').length > 1 && !/^(Games|Labels)\//.test(id)) {
    try {
      await fs.rmdir(C.real(root, id));
    } catch {
      return;
    }
    id = C.parent(id);
  }
}

async function removeFiles(root, files, pictures, attic) {
  for (const id of files) await drop(root, id, null);
  for (const id of pictures) await drop(root, id, attic);
  const dirs = new Set([...files, ...pictures].map(C.parent));
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) await tidy(root, d);
}

/// Where new art for something goes, and what would be picked before it.
async function setArt(root, what, bytes, attic) {
  let to;
  let gone = [];
  if (what.kind === 'folder') {
    const { files } = await C.list(root, what.id);
    to = `${what.id}/cover.jpg`;
    gone = files.filter((f) => C.isArt(f) && N.stem(f).toLowerCase() === 'cover');
    gone = gone.map((f) => `${what.id}/${f}`);
  } else if (what.kind === 'beside') {
    to = `${C.parent(what.id)}/${N.stem(C.base(what.id))}.jpg`;
    gone = [to];
  } else if (what.kind === 'label') {
    const [, platform, file] = what.id.split('/');
    to = `Labels/${platform}/${N.stem(file)}.png`;
    gone = [to];
  } else {
    throw new Error('Nothing to put a picture on.');
  }
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const png = bytes[0] === 0x89 && bytes[1] === 0x50;
  if (what.kind === 'label' ? !png : !jpeg) throw new Error('That picture is not in the right format.');
  for (const id of gone) await keep(root, id, attic);
  await write(C.real(root, to), bytes);
  for (const id of gone) {
    if (id.toLowerCase() !== to.toLowerCase()) await drop(root, id, null);
  }
  return to;
}

/// `songs` as the library gives them: an id, or the line of one not found, which
/// is kept as it was in case it comes back.
async function savePlaylist(root, { id, name, songs, stamp }, attic) {
  name = String(name || '').replace(/\s+/g, ' ').trim();
  if (!name) throw new Error('A playlist needs a name.');
  const { files } = await C.list(root, 'Playlists');
  const names = new Set(files.map((f) => f.toLowerCase()));
  let old = null;
  if (id) {
    old = await fs.readFile(C.real(root, id)).catch(() => null);
    if (!old || (stamp && C.stampOf(old) !== stamp)) {
      throw new Error('That playlist has changed on the card. Look at it again first.');
    }
  }
  const same = id && (C.parse(old).name || N.stem(C.base(id))) === name;
  let to = id;
  if (!same) {
    const ext = id ? N.ext(C.base(id)) : 'm3u8';
    const stem = N.safe(name);
    let file = `${stem}.${ext}`;
    const mine = (f) => id && f.toLowerCase() === C.base(id).toLowerCase();
    for (let n = 2; names.has(file.toLowerCase()) && !mine(file); n++) file = `${stem} ${n}.${ext}`;
    to = `Playlists/${file}`;
  }
  const lines = ['#EXTM3U'];
  if (N.stem(C.base(to)) !== name) lines.push(`#PLAYLIST:${name}`);
  for (const s of songs) {
    if (s.id) {
      C.real(root, s.id);
      lines.push(`../${s.id}`);
    } else if (s.line && !/[\r\n]/.test(s.line)) {
      lines.push(s.line);
    }
  }
  if (id) await keep(root, id, attic);
  await write(C.real(root, to), Buffer.from(`${lines.join('\n')}\n`, 'utf8'));
  if (id && to.toLowerCase() !== id.toLowerCase()) {
    const art = C.beside(files, C.base(id));
    if (art) {
      const moved = `Playlists/${N.stem(C.base(to))}.${N.ext(art)}`;
      await fs.rename(C.real(root, `Playlists/${art}`), C.real(root, moved));
    }
    await drop(root, id, null);
  } else if (id && to !== id) {
    await fs.rename(C.real(root, id), C.real(root, to));
  }
  return to;
}

module.exports = {
  plan, copy, write, space, removeFiles, drop, setArt, savePlaylist, Cancelled, SPARE,
};
