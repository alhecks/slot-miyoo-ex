'use strict';
// What is on a card, by the same rules as slot: library.rs, index.rs, books.rs
// and scan.rs. Everything is known by its path from the top of the card, with
// forward slashes, which is its `id`.

const fs = require('fs/promises');
const path = require('path');
const { tagsOf } = require('./tags');
const N = require('./names');

const SONGS = ['flac', 'mp3'];
const SOUND = ['m4b', 'm4a', 'mp3', 'flac'];
const ART = ['jpg', 'jpeg', 'png'];
const ART_NAMES = ['cover', 'folder', 'front', 'album', 'albumart'];
const PLATFORMS = { GB: ['gb', 'gbc'], GBC: ['gb', 'gbc'], GBA: ['gba'] };
const TOPS = ['Music', 'Playlists', 'Audiobooks', 'Games', 'Labels'];
const DEPTH = 3;
const AT_ONCE = 4;

const isArt = (name) => ART.includes(N.ext(name));
const base = (id) => id.slice(id.lastIndexOf('/') + 1);
const parent = (id) => id.slice(0, id.lastIndexOf('/'));

/// The real path of an id, and never one outside what this app looks after.
function real(root, id) {
  const parts = String(id).split('/');
  const bad = parts.some((p) => !p || p === '.' || p === '..' || /[\\:\0]/.test(p));
  if (bad || !TOPS.includes(parts[0])) throw new Error(`Not a place on the card: ${id}`);
  return path.join(root, ...parts);
}

async function list(root, id) {
  let entries;
  try {
    entries = await fs.readdir(real(root, id), { withFileTypes: true });
  } catch (e) {
    if (e.code === 'ENOENT') return { files: [], dirs: [] };
    throw e;
  }
  entries = entries.filter((e) => !e.name.startsWith('.'));
  const names = (of) => of.map((e) => e.name).sort(N.natural);
  return {
    files: names(entries.filter((e) => e.isFile())),
    dirs: names(entries.filter((e) => e.isDirectory())),
  };
}

/// The likeliest cover first, as slot picks it.
function pictures(files) {
  const rank = (f) => {
    const at = ART_NAMES.indexOf(N.stem(f).toLowerCase());
    return at < 0 ? ART_NAMES.length : at;
  };
  return files.filter(isArt).sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));
}

function beside(files, name) {
  const low = files.map((f) => f.toLowerCase());
  for (const ext of ART) {
    const at = low.indexOf(`${N.stem(name)}.${ext}`.toLowerCase());
    if (at >= 0) return files[at];
  }
  return null;
}

async function discs(root) {
  const found = [];
  const walk = async (id, depth) => {
    const { files, dirs } = await list(root, id);
    if (depth < DEPTH) for (const d of dirs) await walk(`${id}/${d}`, depth + 1);
    const songs = files.filter((f) => SONGS.includes(N.ext(f)));
    if (!songs.length) return;
    const loose = depth === 0 || (depth === 1 && base(id).toLowerCase() === N.SINGLES);
    found.push({
      id,
      name: base(id),
      loose,
      files: songs.map((f) => `${id}/${f}`),
      pictures: pictures(files).map((f) => `${id}/${f}`),
      art: loose ? Object.fromEntries(songs.map((f) => [f, beside(files, f)])) : null,
    });
  };
  await walk('Music', 0);
  return found.sort((a, b) => N.natural(a.id, b.id));
}

async function books(root) {
  const found = [];
  const walk = async (id, depth) => {
    const { files, dirs } = await list(root, id);
    const sound = files.filter((f) => SOUND.includes(N.ext(f)));
    const isWhole = (f) => depth === 0 || N.ext(f) === 'm4b';
    const parts = sound.filter((f) => !isWhole(f)).map((f) => `${id}/${f}`);
    for (const d of dirs) {
      if (depth > 0 && N.withoutPart(d) === '') {
        const sub = await list(root, `${id}/${d}`);
        const more = sub.files.filter((f) => SOUND.includes(N.ext(f)));
        parts.push(...more.map((f) => `${id}/${d}/${f}`));
      } else if (depth < DEPTH) {
        await walk(`${id}/${d}`, depth + 1);
      }
    }
    const whole = new Map();
    for (const f of sound.filter(isWhole)) {
      const key = N.withoutPart(N.stem(f)) ?? N.stem(f).toLowerCase();
      whole.set(key, [...(whole.get(key) || []), f]);
    }
    const alone = depth > 0 && whole.size + (parts.length ? 1 : 0) === 1;
    const own = pictures(files).map((f) => `${id}/${f}`);
    for (const of of whole.values()) {
      const near = beside(files, of[0]);
      found.push({
        id: alone ? id : `${id}/${of[0]}`,
        name: N.stem(of[0]),
        folder: alone,
        files: of.map((f) => `${id}/${f}`),
        pictures: alone ? own : near ? [`${id}/${near}`] : [],
      });
    }
    if (parts.length) {
      found.push({ id, name: base(id), folder: true, files: parts, pictures: own });
    }
  };
  await walk('Audiobooks', 0);
  return found.sort((a, b) => N.natural(a.name, b.name));
}

async function games(root) {
  const found = [];
  for (const [platform, exts] of Object.entries(PLATFORMS)) {
    const roms = (await list(root, `Games/${platform}`)).files;
    const labels = new Map(
      (await list(root, `Labels/${platform}`)).files.map((f) => [f.toLowerCase(), f]),
    );
    for (const f of roms.filter((r) => exts.includes(N.ext(r)))) {
      const label = labels.get(`${N.stem(f)}.png`.toLowerCase());
      found.push({
        id: `Games/${platform}/${f}`,
        platform,
        title: N.stem(f),
        label: label ? `Labels/${platform}/${label}` : null,
      });
    }
  }
  return found.sort((a, b) => N.natural(a.title, b.title));
}

// ---- Playlists

function parse(bytes) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    text = bytes.toString('latin1');
  }
  let name = null;
  const lines = [];
  for (const raw of text.replace(/^\ufeff/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#PLAYLIST:')) name = line.slice(10).trim() || null;
    else if (line && !line.startsWith('#')) lines.push(line);
  }
  return { name, lines };
}

/// What a playlist's line may mean, in small letters, likeliest first.
function places(line) {
  let s = line.replace(/\\/g, '/');
  if (/^[a-z]:\//i.test(s)) s = s.slice(2);
  s = s.replace(/^\/mnt\/SDCARD\//, '/');
  const tries = s.startsWith('/') ? [s] : [`Playlists/${s}`, s];
  return tries.map((t) => {
    const parts = [];
    for (const p of t.split('/')) {
      if (p === '..') {
        if (!parts.length) return null;
        parts.pop();
      } else if (p && p !== '.') {
        parts.push(p.toLowerCase());
      }
    }
    return parts.join('/');
  }).filter(Boolean);
}

async function playlists(root, songIds) {
  const at = new Map(songIds.map((id) => [id.toLowerCase(), id]));
  const { files } = await list(root, 'Playlists');
  const found = [];
  for (const f of files.filter((n) => ['m3u8', 'm3u'].includes(N.ext(n)))) {
    const id = `Playlists/${f}`;
    const bytes = await fs.readFile(real(root, id));
    const { name, lines } = parse(bytes);
    const art = beside(files, f);
    found.push({
      id,
      name: name || N.stem(f),
      songs: lines.map((line) => {
        const hit = places(line).find((p) => at.has(p));
        return hit ? { id: at.get(hit) } : { line };
      }),
      art: art ? `Playlists/${art}` : null,
      stamp: stampOf(bytes),
    });
  }
  return found;
}

const stampOf = (bytes) => require('crypto').createHash('sha1').update(bytes).digest('hex');

// ---- All of it

/// Where each book was left: slot writes `speed ms byte id file`, latest first.
async function kept(root) {
  const text = await fs
    .readFile(path.join(root, 'Config', 'audiobooks.state'), 'utf8')
    .catch(() => '');
  const at = new Map();
  for (const line of text.split('\n')) {
    const [speed, ms, , id, file] = line.split('\t');
    if (file) at.set(id, { speed: Number(speed), ms: Number(ms), file });
  }
  return at;
}

/// Tags read before, by path, size and time. `memory` is a plain object that
/// whoever calls this keeps between runs.
async function tagged(root, ids, memory, step) {
  const out = new Map();
  const next = {};
  let i = 0;
  const work = async () => {
    while (i < ids.length) {
      const id = ids[i++];
      const file = real(root, id);
      try {
        const s = await fs.stat(file);
        const key = `${id}|${s.size}|${Math.floor(s.mtimeMs)}`;
        const tags = memory[key] || (await tagsOf(file));
        next[key] = tags;
        out.set(id, tags);
      } catch (e) {
        if (!(await alive(root))) throw new Error('The card was taken out.');
        out.set(id, { sound: false });
      }
      step();
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return { tags: out, memory: next };
}

const alive = (root) => fs.access(path.join(root, 'System', 'slot')).then(() => true, () => false);

async function library(root, memory = {}, tell = () => {}) {
  const [cds, tales, carts, left] = await Promise.all([
    discs(root), books(root), games(root), kept(root),
  ]);
  const ids = [...cds, ...tales].flatMap((d) => d.files);
  let done = 0;
  tell({ done, all: ids.length });
  const read = await tagged(root, ids, memory, () => tell({ done: ++done, all: ids.length }));
  const tags = (id) => read.tags.get(id) || {};

  const songs = [];
  const sorted = (files) => {
    if (!N.trusted(files.map(tags))) return files;
    const key = (f) => (tags(f).disc || 1) * 100000 + tags(f).number;
    return [...files].sort((a, b) => key(a) - key(b));
  };
  const first = (files, key) => files.map((f) => tags(f)[key]).find(Boolean);
  const whole = (files) => files.reduce((n, f) => n + (tags(f).secs || 0), 0);

  for (const d of cds) {
    d.files = d.loose ? d.files : sorted(d.files);
    d.title = d.loose ? 'Singles' : first(d.files, 'album') || d.name;
    d.artist = d.loose ? '' : first(d.files, 'albumArtist') || first(d.files, 'artist') || '';
    d.secs = whole(d.files);
    for (const id of d.files) {
      const t = tags(id);
      const near = d.art && d.art[base(id)];
      songs.push({
        id,
        title: t.title || N.titleFrom(base(id)),
        artist: t.artist || '',
        album: t.album || '',
        by: N.filedUnder(t) || 'Unknown Artist',
        secs: t.secs || 0,
        sound: t.sound !== false,
        disc: d.id,
        art: near ? `${d.id}/${near}` : null,
      });
    }
    delete d.art;
  }
  for (const b of tales) {
    b.files = sorted(b.files);
    const lone = b.files.length === 1 && tags(b.files[0]).title;
    b.title = first(b.files, 'album') || lone || b.name;
    b.artist = first(b.files, 'albumArtist') || first(b.files, 'artist') || '';
    b.secs = whole(b.files);
    b.parts = b.files.map((id) => ({
      id, title: tags(id).title || N.titleFrom(base(id)), secs: tags(id).secs || 0,
    }));
    const at = left.get(b.id.slice('Audiobooks/'.length));
    if (at) {
      const here = b.files.findIndex((f) => f === `Audiobooks/${at.file}`);
      if (here >= 0) {
        // The time kept is from the start of a chapter, which for a book of one
        // file is not known here.
        const before = whole(b.files.slice(0, here));
        b.left = { speed: at.speed };
        if (b.files.length > 1 && b.secs) b.left.part = (before + at.ms / 1000) / b.secs;
      }
    }
  }
  return {
    library: {
      discs: cds,
      songs,
      playlists: await playlists(root, songs.map((s) => s.id)),
      books: tales,
      games: carts,
    },
    memory: read.memory,
  };
}

module.exports = {
  SONGS, SOUND, ART, PLATFORMS, TOPS, DEPTH, library, playlists, places, parse, pictures, beside,
  list, real, base, parent, isArt, alive, stampOf,
};
