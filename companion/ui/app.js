'use strict';
/* global slot */
// `slot.call(name, args)` is core/api.js, by way of preload.js.

const $ = (id) => document.getElementById(id);
const state = { tab: 'cds', lib: null, status: null, open: null, find: '', edit: null, picked: new Set() };
const TABS = [['cds', 'CDs'], ['songs', 'Songs'], ['playlists', 'Playlists'], ['books', 'Audiobooks'], ['games', 'Games']];

// ---- Small things

function h(tag, props = {}, ...kids) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name);
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else if (v != null && v !== false) el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter((x) => x != null && x !== false));
  return el;
}
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
function clock(secs) {
  const s = Math.round(secs);
  const two = (n) => String(n).padStart(2, '0');
  const [hr, m] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60)];
  return hr ? `${hr}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}
function long(secs) {
  const m = Math.round(secs / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} hr ${m % 60} min`;
}
function size(n) {
  for (const unit of ['bytes', 'KB', 'MB', 'GB']) {
    if (n < 1000 || unit === 'GB') return `${n < 10 && unit !== 'bytes' ? n.toFixed(1) : Math.round(n)} ${unit}`;
    n /= 1024;
  }
}
const has = (...texts) => texts.join(' ').toLowerCase().includes(state.find.toLowerCase().trim());

function toast(text, bad) {
  const el = h(bad ? 'div.toast.bad' : 'div.toast', {}, text);
  $('toasts').append(el);
  setTimeout(() => el.remove(), bad ? 9000 : 4000);
}
/// Says what went wrong instead of leaving a button that did nothing.
const tried = (run) => async (...a) => {
  try {
    return await run(...a);
  } catch (e) {
    toast(String(e.message || e).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''), true);
    await refresh();
  }
};

function ask(title, body, buttons) {
  return new Promise((done) => {
    const d = h('dialog', { 'aria-label': title, onclose: () => { d.remove(); done(d.answer); } });
    const end = (answer) => { d.answer = answer; d.close(); };
    d.append(h('div.body', {}, h('h2', {}, title), body, h('div.end', {}, buttons.map(([label, answer, kind]) =>
      h(`button${kind ? `.${kind}` : ''}`, { onclick: () => end(typeof answer === 'function' ? answer() : answer) }, label)))));
    d.end = end;
    document.body.append(d);
    d.showModal();
  });
}

// ---- Pictures

const arts = new Map();
const waiting = [];
let loading = 0;

function next() {
  while (loading < 3 && waiting.length) {
    const run = waiting.shift();
    loading++;
    run().finally(() => { loading--; next(); });
  }
}
/// A picture's URL, small enough to have hundreds of.
function artUrl(id, inside) {
  const key = `${inside ? 'in' : 'at'}:${id}`;
  if (!arts.has(key)) {
    arts.set(key, new Promise((done) => {
      waiting.push(async () => {
        try {
          const bytes = await slot.call('art', { id, inside });
          if (!bytes) return done(null);
          const bmp = await createImageBitmap(new Blob([bytes]));
          const by = Math.min(1, 520 / Math.max(bmp.width, bmp.height));
          const c = new OffscreenCanvas(Math.max(1, bmp.width * by), Math.max(1, bmp.height * by));
          const x = c.getContext('2d');
          x.imageSmoothingQuality = 'high';
          x.drawImage(bmp, 0, 0, c.width, c.height);
          bmp.close();
          done(URL.createObjectURL(await c.convertToBlob({ type: 'image/webp', quality: 0.9 })));
        } catch {
          done(null);
        }
      });
      next();
    }));
  }
  return arts.get(key);
}
async function forget() {
  const old = [...arts.values()];
  arts.clear();
  for (const u of old) u.then((url) => url && URL.revokeObjectURL(url));
}
async function firstOf(tries) {
  for (const [id, inside] of tries) {
    const url = id && (await artUrl(id, inside));
    if (url) return url;
  }
  return null;
}
const discOf = (song) => state.lib.discs.find((d) => d.id === song.disc);
const discArt = (d) => firstOf([...(d.loose ? [] : d.pictures.map((p) => [p])), ...d.files.slice(0, 3).map((f) => [f, true])]);
const songArt = (s) => (discOf(s).loose ? firstOf([[s.art], [s.id, true]]) : discArt(discOf(s)));
const bookArt = (b) => firstOf([...b.pictures.map((p) => [p]), ...b.files.slice(0, 2).map((f) => [f, true])]);

const COLOURS = ['#e0b15a', '#7fb3a6', '#d98a6c', '#9fb06a', '#a99bd0', '#86a9cf', '#d08fae'];
const seen = new IntersectionObserver((all) => {
  for (const e of all) {
    if (!e.isIntersecting) continue;
    seen.unobserve(e.target);
    e.target.load();
  }
}, { rootMargin: '300px' });

/// A picture that is only read once it is on screen, and a plain card until then.
function art(kind, title, get) {
  let n = 0;
  for (const c of title) n = (n * 31 + c.codePointAt(0)) >>> 0;
  const el = h(`div.art${kind ? `.${kind}` : ''}`);
  const blank = () => {
    el.style.background = COLOURS[n % COLOURS.length];
    el.replaceChildren(h('span.none', {}, title));
  };
  el.load = async () => {
    const got = await get();
    if (Array.isArray(got) && got.length === 4) el.replaceChildren(h('div.four', {}, got.map((src) => h('img', { src, alt: '' }))));
    else if (Array.isArray(got) ? got[0] : got) el.replaceChildren(h('img', { src: Array.isArray(got) ? got[0] : got, alt: '' }));
    else blank();
  };
  seen.observe(el);
  return el;
}
/// As slot makes one: its own picture, four covers, or the first.
async function playlistArt(p) {
  if (p.art) return artUrl(p.art);
  const from = new Set();
  const urls = [];
  for (const { id } of p.songs) {
    const s = id && state.lib.songs.find((x) => x.id === id);
    if (!s) continue;
    const key = discOf(s).loose ? s.id : s.disc;
    if (from.has(key)) continue;
    from.add(key);
    const url = await songArt(s);
    if (url) urls.push(url);
    if (urls.length === 4 || from.size === 12) break;
  }
  return urls.length === 4 ? urls : urls.slice(0, 1);
}

/// Choosing a picture and which part of it to use. Slot crops to the middle, so
/// it is cropped here, where it can be seen.
async function newArt(what, title) {
  const label = what.kind === 'label';
  const file = await new Promise((done) => {
    const i = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/bmp', onchange: () => done(i.files[0]), oncancel: () => done(null) });
    i.click();
  });
  if (file) await cropArt(what, title, file, label);
}
async function cropArt(what, title, file, label) {
  let bmp;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    throw new Error('That picture could not be opened.');
  }
  const [W, H] = label ? [1280, 661] : [800, 800];
  const c = h('canvas.crop', { width: W, height: H, tabIndex: 0, 'aria-label': 'Drag or use the arrow keys to move the picture' });
  const x = c.getContext('2d');
  const at = { zoom: 1, x: 0.5, y: 0.5 };
  const draw = () => {
    const by = Math.max(W / bmp.width, H / bmp.height) * at.zoom;
    const [w, t] = [bmp.width * by, bmp.height * by];
    x.fillStyle = '#000';
    x.fillRect(0, 0, W, H);
    x.imageSmoothingQuality = 'high';
    x.drawImage(bmp, (W - w) * at.x, (H - t) * at.y, w, t);
  };
  const move = (dx, dy) => {
    const by = Math.max(W / bmp.width, H / bmp.height) * at.zoom;
    const step = (v, d, room) => (room < 1 ? 0.5 : Math.min(1, Math.max(0, v - d / room)));
    at.x = step(at.x, dx, bmp.width * by - W);
    at.y = step(at.y, dy, bmp.height * by - H);
    draw();
  };
  c.onpointerdown = (e) => c.setPointerCapture(e.pointerId);
  c.onpointermove = (e) => e.buttons && move(e.movementX * W / c.clientWidth, e.movementY * H / c.clientHeight);
  c.onkeydown = (e) => {
    const by = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] }[e.key];
    if (by) { e.preventDefault(); move(...by); }
  };
  draw();
  const zoom = h('input', { type: 'range', min: 1, max: 4, step: 0.01, value: 1, oninput: () => { at.zoom = Number(zoom.value); draw(); } });
  const ok = await ask(`Picture for ${title}`, [c, h('label.field', {}, 'Zoom', zoom)], [['Cancel', false], ['Use this picture', true, 'main']]);
  bmp.close();
  if (!ok) return;
  const blob = await new Promise((done) => c.toBlob(done, label ? 'image/png' : 'image/jpeg', 0.9));
  await slot.call('setArt', { what, bytes: new Uint8Array(await blob.arrayBuffer()) });
  await forget();
  await load();
  toast('Picture saved to the card.');
}

// ---- Adding and removing

const SECTION = { cds: 'cds', songs: 'cds', playlists: 'cds', books: 'books', games: 'games' };

const add = tried(async (sources, name) => {
  if (!sources || !sources.length) return;
  const section = SECTION[state.tab];
  const p = await slot.call('plan', { sources, section, name });
  const more = (ids, n = 5) => [ids.slice(0, n).map((i) => h('li', {}, i)), ids.length > n && h('li', {}, `and ${ids.length - n} more`)];
  const field = p.needsName && h('input', { type: 'text', value: p.name });
  const body = [
    p.fresh.length
      ? h('p', {}, `${plural(p.fresh.length, 'file')}, ${size(p.bytes)}. The card has ${size(p.free)} free.`)
      : h('p', {}, 'There is nothing new here to add.'),
    p.needsName && h('label.field', {}, 'These files will be one audiobook, called', field),
    p.fresh.length > 0 && h('ul', {}, more(p.fresh)),
    !p.fits && h('p', {}, 'That is more than there is room for. Remove something first, or add less.'),
    p.there > 0 && h('p.soft', {}, `${plural(p.there, 'file is', 'files are')} on the card already.`),
    p.other.length > 0 && [h('p', {}, 'Left out, because a different file with the same name is on the card:'), h('ul', {}, more(p.other, 4))],
    p.big.length > 0 && [h('p', {}, 'Left out, because the card cannot hold a file over 4 GB:'), h('ul', {}, more(p.big, 4))],
    p.left.length > 0 && [h('p.soft', {}, 'Left out:'), h('ul', {}, more(p.left.map((l) => `${l.name}: ${l.why}`), 4))],
  ].flat(9);
  const can = p.fresh.length && p.fits;
  const ok = await ask('Add to the card', h('div.body', {}, body.filter(Boolean)), can ? [['Cancel', false], ['Add', () => (field ? field.value.trim() || p.name : true), 'main']] : [['Close', false]]);
  if (!ok) return;
  if (field && ok !== p.name) return addAs(sources, section, ok);
  await copying(p.key);
});
async function addAs(sources, section, name) {
  const p = await slot.call('plan', { sources, section, name });
  if (!p.fresh.length) throw new Error('A book with that name is on the card already.');
  await copying(p.key);
}

async function copying(key) {
  await slot.call('start', { key });
  const text = h('p.num', {}, 'Starting');
  const name = h('p.soft.cut', {}, ' ');
  const fill = h('i', { style: 'width:0' });
  const d = h('dialog', { 'aria-label': 'Copying' }, h('div.body', {}, h('h2', {}, 'Copying to the card'), h('div.meter', {}, fill), text, name, h('p.soft', {}, 'Each file is read back and checked. Keep the card in.'),
    h('div.end', {}, h('button', { onclick: (e) => { e.target.disabled = true; slot.call('stop'); } }, 'Stop'))));
  d.addEventListener('cancel', (e) => e.preventDefault());
  document.body.append(d);
  d.showModal();
  let job;
  do {
    await new Promise((r) => setTimeout(r, 200));
    job = (await slot.call('progress')).job;
    fill.style.width = `${job.bytes ? (100 * job.done) / job.bytes : 100}%`;
    text.textContent = `${Math.min(job.at + 1, job.files)} of ${plural(job.files, 'file')}`;
    name.textContent = job.name;
  } while (!job.over);
  d.close();
  d.remove();
  if (!job.error) toast(`${plural(job.files, 'file')} added and checked.`);
  else if (job.error === 'stopped') toast(`Stopped. ${plural(job.at, 'file was', 'files were')} added.`);
  else toast(`${job.error} ${plural(job.at, 'file was', 'files were')} added before that.`, true);
  await refresh(true);
}

async function addMenu() {
  const books = state.tab === 'books';
  const games = state.tab === 'games';
  const how = games
    ? 'Choose .gb, .gbc or .gba files. A .png with the same name becomes the label.'
    : books
      ? 'Choose a folder for each book, or its files. M4B, MP3, M4A and FLAC all work.'
      : 'Choose a folder for each CD. Songs chosen on their own go in Singles. FLAC and MP3 both work.';
  const kind = await ask('Add to the card', h('p.soft', {}, how), [['Cancel', null], ['Choose files', 'files'], ['Choose folders', 'folders', 'main']]);
  if (kind) await add(await slot.choose(kind));
}

const remove = (kind, id, title, text) => tried(async () => {
  const ok = await ask(`Remove ${title}?`, h('p', {}, text), [['Keep it', false], ['Remove from card', true, 'bad']]);
  if (!ok) return;
  await slot.call('remove', { kind, id });
  state.open = null;
  state.edit = null;
  await refresh(true);
  toast(`${title} was removed from the card.`);
});

async function toPlaylist(ids) {
  const field = h('input', { type: 'text', placeholder: 'New playlist name', 'aria-label': 'New playlist name' });
  const list = h('div.list', {}, state.lib.playlists.map((p) =>
    h('button.plain.cut', { onclick: (e) => e.target.closest('dialog').end(p) }, p.name)));
  const to = await ask(`Add ${plural(ids.length, 'song')} to a playlist`, [list, field], [['Cancel', null], ['Make new playlist', () => ({ name: field.value, songs: [] }), 'main']]);
  if (!to) return;
  const songs = [...to.songs, ...ids.map((id) => ({ id }))];
  const { playlists } = await slot.call('savePlaylist', { id: to.id, name: to.name, stamp: to.stamp, songs });
  state.lib.playlists = playlists;
  state.picked.clear();
  draw();
  toast(`Added ${plural(ids.length, 'song')} to ${to.name.trim()}.`);
}

// ---- Screens

const search = (what) => h('input', { type: 'search', placeholder: `Find ${what}`, 'aria-label': `Find ${what}`, value: state.find, oninput: (e) => { state.find = e.target.value; fill(); } });
const back = (label) => h('button.plain', { onclick: () => go({ open: null }) }, `‹ ${label}`);
const addButton = (label) => h('button.main', { onclick: tried(addMenu) }, label);
const nothing = (title, text, button) => h('div.empty', {}, h('h2', {}, title), h('p.soft', {}, text), button);
const noHits = () => h('p.soft', {}, `Nothing matches “${state.find.trim()}”.`);

/// The part of a screen that changes as you type, so the box keeps its focus.
let fill = () => {};
function filled(box, make) {
  fill = () => box.replaceChildren(...[make()].flat(9).filter(Boolean));
  fill();
  return box;
}
const tile = (kind, title, under, get, onclick) => h('button.tile', { onclick, title }, art(kind, title, get), h('span', {}, h('b.cut', {}, title), h('span.soft.cut', { style: 'display:block' }, under)));

const screens = {
  cds() {
    const { discs, songs } = state.lib;
    const d = state.open && discs.find((x) => x.id === state.open);
    if (d) {
      const mine = d.files.map((id) => songs.find((s) => s.id === id));
      return [h('div.bar', {}, back('CDs')), h('div.detail', {},
        h('aside', {}, art('case', d.title, () => discArt(d)),
          !d.loose && h('button', { onclick: tried(() => newArt({ kind: 'folder', id: d.id }, d.title)) }, 'Change cover'),
          h('button', { onclick: tried(() => toPlaylist(d.files)) }, 'Add to playlist'),
          !d.loose && h('button.bad', { onclick: remove('disc', d.id, d.title, `This deletes ${plural(d.files.length, 'song')} from the card, and it cannot be undone. Playlists will skip them.`) }, 'Remove from card')),
        h('section', {}, h('h1', {}, d.title), h('p.soft', {}, [d.artist, plural(d.files.length, 'song'), long(d.secs)].filter(Boolean).join(', ')),
          h('ol.list', {}, mine.map((s, i) => songRow(s, { n: i + 1, under: s.artist !== d.artist && s.artist, loose: d.loose })))))];
    }
    const order = [...discs].sort((a, b) => a.loose - b.loose);
    const shown = () => order.filter((x) => has(x.title, x.artist)).map((x) => tile('case', x.title, x.artist || plural(x.files.length, 'song'), () => discArt(x), () => go({ open: x.id })));
    return [h('div.bar', {}, h('h1', {}, 'CDs'), search('a CD'), addButton('Add CDs')),
      discs.length ? filled(h('div.grid'), () => (shown().length ? shown() : noHits())) : nothing('No CDs yet', 'Each folder of FLAC or MP3 files becomes one CD on the shelf.', addButton('Add CDs'))];
  },

  songs() {
    const { songs } = state.lib;
    const sorted = [...songs].sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
    const button = h('button', { onclick: tried(() => toPlaylist([...state.picked])) });
    const count = () => {
      button.disabled = !state.picked.size;
      button.textContent = state.picked.size ? `Add ${state.picked.size} to playlist` : 'Add to playlist';
    };
    count();
    const row = (s) => h('label.row', {}, h('input', { type: 'checkbox', checked: state.picked.has(s.id), onchange: (e) => { state.picked[e.target.checked ? 'add' : 'delete'](s.id); count(); } }),
      h('span.what', {}, h('span.cut', { style: 'display:block' }, s.title), h('small.cut', {}, [s.artist, s.album].filter(Boolean).join(', '))), !s.sound && h('span.soft', {}, 'will not play'), h('span.soft.num', {}, clock(s.secs)));
    return [h('div.bar', {}, h('h1', {}, 'Songs'), search('a song, artist or album'), button),
      songs.length ? filled(h('div.list'), () => { const hits = sorted.filter((s) => has(s.title, s.artist, s.album)); return hits.length ? hits.map(row) : noHits(); }) : nothing('No songs yet', 'Songs show up here once there is a CD or a single on the card.')];
  },

  playlists() {
    if (state.edit) return editor();
    const { playlists } = state.lib;
    const make = h('button.main', { onclick: () => edit({ id: null, name: '', songs: [] }) }, 'New playlist');
    if (!playlists.length) return [h('div.bar', {}, h('h1', {}, 'Playlists')), nothing('No playlists yet', 'A playlist can have any songs on the card in it, in any order.', make)];
    const shown = () => playlists.filter((p) => has(p.name)).map((p) => tile('case', p.name, plural(p.songs.length, 'song'), () => playlistArt(p), () => edit(p)));
    return [h('div.bar', {}, h('h1', {}, 'Playlists'), search('a playlist'), make),
      filled(h('div.grid'), () => (shown().length ? shown() : noHits()))];
  },

  books() {
    const { books } = state.lib;
    const b = state.open && books.find((x) => x.id === state.open);
    const place = (x) => (x.left ? [x.left.part != null && `${Math.floor(x.left.part * 100)}% in`, `${x.left.speed / 100}x`].filter(Boolean).join(', at ') : 'not started');
    if (b) {
      const what = { kind: b.folder ? 'folder' : 'beside', id: b.folder ? b.id : b.files[0] };
      return [h('div.bar', {}, back('Audiobooks')), h('div.detail', {},
        h('aside', {}, art('case', b.title, () => bookArt(b)), h('button', { onclick: tried(() => newArt(what, b.title)) }, 'Change cover'),
          h('button.bad', { onclick: remove('book', b.id, b.title, `This deletes ${plural(b.files.length, 'file')} from the card, and it cannot be undone.`) }, 'Remove from card')),
        h('section', {}, h('h1', {}, b.title), h('p.soft', {}, [b.artist, long(b.secs), place(b)].filter(Boolean).join(', ')),
          h('ol.list', {}, b.parts.map((p, i) => h('li.row', {}, h('span.n.num', {}, i + 1), h('span.what.cut', {}, p.title), h('span.soft.num', {}, clock(p.secs)))))))];
    }
    const shown = () => books.filter((x) => has(x.title, x.artist)).map((x) => tile('case', x.title, [x.artist, x.left ? place(x) : long(x.secs)].filter(Boolean).join(', '), () => bookArt(x), () => go({ open: x.id })));
    return [h('div.bar', {}, h('h1', {}, 'Audiobooks'), search('a book'), addButton('Add audiobooks')),
      books.length ? filled(h('div.grid'), () => (shown().length ? shown() : noHits())) : nothing('No audiobooks yet', 'A book can be one file or a folder of them.', addButton('Add audiobooks'))];
  },

  games() {
    const { games } = state.lib;
    const g = state.open && games.find((x) => x.id === state.open);
    const label = (x) => art('label', x.title, () => x.label && artUrl(x.label));
    if (g) {
      return [h('div.bar', {}, back('Games')), h('div.detail', {}, h('aside', {}, label(g), h('button', { onclick: tried(() => newArt({ kind: 'label', id: g.id }, g.title)) }, g.label ? 'Change label' : 'Add label'),
        h('button.bad', { onclick: remove('game', g.id, g.title, 'This deletes the game from the card, and it cannot be undone. Its saves stay, so it goes on from there if you add it again.') }, 'Remove from card')),
      h('section', {}, h('h1', {}, g.title), h('p.soft', {}, { GB: 'Game Boy', GBC: 'Game Boy Color', GBA: 'Game Boy Advance' }[g.platform])))];
    }
    const shown = () => games.filter((x) => has(x.title, x.platform)).map((x) => h('button.tile', { onclick: () => go({ open: x.id }), title: x.title }, label(x), h('span', {}, h('b.cut', {}, x.title), h('span.soft', {}, x.platform))));
    return [h('div.bar', {}, h('h1', {}, 'Games'), search('a game'), addButton('Add games')),
      games.length ? filled(h('div.grid.wide'), () => (shown().length ? shown() : noHits())) : nothing('No games yet', 'Add .gb, .gbc and .gba files.', addButton('Add games'))];
  },
};

function songRow(s, { n, under, loose }) {
  return h('li.row', {}, h('span.n.num', {}, n), h('span.what', {}, h('span.cut', { style: 'display:block' }, s.title), under && h('small.cut', {}, under)),
    !s.sound && h('span.soft', {}, 'will not play'), h('span.soft.num', {}, clock(s.secs)),
    loose && h('button.plain', { onclick: tried(() => newArt({ kind: 'beside', id: s.id }, s.title)) }, 'Cover'),
    loose && h('button.plain.bad', { onclick: remove('song', s.id, s.title, 'This deletes the song from the card, and it cannot be undone.') }, 'Remove'));
}

// ---- The playlist editor

function edit(p) {
  state.edit = { ...p, songs: p.songs.map((s) => ({ ...s })), was: JSON.stringify([p.name, p.songs]) };
  state.find = '';
  draw();
}
const dirty = () => state.edit && state.edit.was !== JSON.stringify([state.edit.name, state.edit.songs]);

function editor() {
  const e = state.edit;
  const byId = new Map(state.lib.songs.map((s) => [s.id, s]));
  const list = h('ol.list');
  const count = h('p.soft');
  const save = h('button.main', { onclick: tried(async () => {
    const { id, playlists } = await slot.call('savePlaylist', { id: e.id, name: e.name, songs: e.songs, stamp: e.stamp });
    state.lib.playlists = playlists;
    edit(playlists.find((p) => p.id === id));
    toast('Playlist saved to the card.');
  }) }, 'Save');
  let from = null;
  const shift = (a, b) => {
    if (b < 0 || b >= e.songs.length) return;
    e.songs.splice(b, 0, ...e.songs.splice(a, 1));
    mine();
  };
  const mine = () => {
    const known = e.songs.filter((s) => s.id).map((s) => byId.get(s.id));
    count.textContent = `${plural(e.songs.length, 'song')}, ${long(known.reduce((n, s) => n + s.secs, 0))}`;
    save.disabled = !dirty() || !e.name.trim();
    list.replaceChildren(...(e.songs.length ? e.songs.map((it, i) => {
      const s = it.id && byId.get(it.id);
      const title = s ? s.title : it.line.split(/[\\/]/).pop();
      const button = (text, name, go, off) => h('button.plain.icon', { title: name, 'aria-label': `${name}: ${title}`, disabled: !!off, onclick: go }, text);
      return h(s ? 'li.row' : 'li.row.lost', { draggable: true,
        ondragstart: (ev) => { from = i; ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', title); },
        ondragover: (ev) => { if (from != null) { ev.preventDefault(); ev.currentTarget.classList.add('over'); } },
        ondragleave: (ev) => ev.currentTarget.classList.remove('over'),
        ondrop: (ev) => { ev.preventDefault(); if (from != null) shift(from, i); from = null; },
        ondragend: () => { from = null; } },
      h('span.n.num', {}, i + 1), h('span.what', {}, h('span.cut', { style: 'display:block' }, title), h('small.cut', {}, s ? s.artist : 'not on the card, so Slot skips it')),
      button('↑', 'Move up', () => shift(i, i - 1), i === 0), button('↓', 'Move down', () => shift(i, i + 1), i === e.songs.length - 1),
      button('✕', 'Take out', () => { e.songs.splice(i, 1); mine(); }));
    }) : [h('p.soft', {}, 'Add songs from the list on the right.')]));
  };
  mine();
  const sorted = [...state.lib.songs].sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  const pick = filled(h('div.list'), () => {
    const hits = sorted.filter((s) => has(s.title, s.artist, s.album));
    return hits.length ? hits.map((s) => h('div.row', {}, h('span.what', {}, h('span.cut', { style: 'display:block' }, s.title), h('small.cut', {}, [s.artist, s.album].filter(Boolean).join(', '))),
      h('button.icon', { title: 'Add', 'aria-label': `Add ${s.title}`, onclick: () => { e.songs.push({ id: s.id }); mine(); } }, '+'))) : noHits();
  });
  const leave = async () => { if (await settled()) go({ open: null }); };
  return [h('div.bar', {}, h('button.plain', { onclick: leave }, '‹ Playlists'), h('span', { style: 'margin-right:auto' }),
    e.id && h('button.bad', { onclick: remove('playlist', e.id, e.name, 'This takes the playlist off the card. The songs in it stay.') }, 'Remove'),
    e.id && h('button', { onclick: tried(async () => { if (await settled()) { const p = state.lib.playlists.find((q) => q.id === e.id); edit(p); await newArt({ kind: 'beside', id: p.id }, p.name); } }) }, 'Change picture'), save),
  h('div.head', {}, art('case', e.name || 'New playlist', () => playlistArt(e)), h('div.title', {}, h('input', { type: 'text', value: e.name, placeholder: 'Playlist name', 'aria-label': 'Playlist name', oninput: (ev) => { e.name = ev.target.value; save.disabled = !dirty() || !e.name.trim(); } }), count)),
  h('div.two', {}, h('section.pane', {}, h('h2', {}, 'In this playlist'), list), h('section.pane', {}, h('h2', { style: 'margin-bottom:10px' }, 'On the card'), h('div', { style: 'display:grid' }, search('a song, artist or album')), pick))];
}

/// False when there are changes that should not be lost yet.
async function settled() {
  if (!dirty()) return true;
  const ok = await ask('Leave without saving?', h('p', {}, `Your changes to ${state.edit.name.trim() || 'this playlist'} have not been saved to the card.`), [['Go back', false], ['Discard changes', true, 'bad']]);
  return !!ok;
}

// ---- Putting it together

function go(to) {
  Object.assign(state, { find: '', edit: null }, to);
  draw();
  $('main').scrollTop = 0;
  $('main').focus();
}

function side() {
  const { lib, status } = state;
  const counts = lib && { cds: lib.discs.filter((d) => !d.loose).length, songs: lib.songs.length, playlists: lib.playlists.length, books: lib.books.length, games: lib.games.length };
  const sp = status && status.space;
  $('side').replaceChildren(h('div.name', {}, 'Slot Companion'),
    ...(lib ? TABS.map(([id, name]) => h('button.tab', { 'aria-current': state.tab === id ? 'page' : null, onclick: async () => { if (await settled()) { state.picked.clear(); go({ tab: id, open: null }); } } }, h('span', {}, name), h('span.num', {}, counts[id]))) : []),
    ...(lib && sp ? [h('div.card', {}, h('div.meter', {}, h('i', { style: `width:${100 * (1 - sp.free / sp.all)}%` })), h('span.soft.num', {}, `${size(sp.free)} free of ${size(sp.all)}`),
      slot.eject && h('button', { onclick: tried(eject) }, 'Eject card'))] : []));
}

async function eject() {
  if (!(await settled())) return;
  const { root } = state.status;
  await slot.eject(root);
  Object.assign(state, { lib: null, status: null, open: null, edit: null });
  toast('You can take the card out now.');
  await refresh();
}

function draw() {
  side();
  if (!state.lib) return;
  fill = () => {};
  $('main').replaceChildren(...screens[state.tab]().flat(9).filter(Boolean));
}

function noCard() {
  const { cards = [] } = state.status || {};
  const open = tried(async (root) => { state.status = await slot.call('open', { root }); await load(true); });
  $('main').replaceChildren(h('div.wait', {}, h('h1', {}, cards.length > 1 ? 'Which card?' : 'Put in your card'),
    h('p.soft', {}, cards.length > 1 ? 'More than one of them has Slot on it.' : 'Turn the Miyoo off, take its card out, and put it in this PC’s card reader.'),
    cards.length > 1 && cards.map((c) => h('button', { onclick: () => open(c) }, c)),
    h('button.plain', { onclick: tried(async () => { const [root] = (await slot.choose('card')) || []; if (root) await open(root); }) }, 'Choose the card yourself')));
}

async function load(show) {
  if (show) {
    const fillBar = h('i', { style: 'width:0' });
    const text = h('p.soft.num', {}, ' ');
    $('main').replaceChildren(h('div.wait', {}, h('h2', {}, 'Reading the card'), h('div.meter', {}, fillBar), text));
    const timer = setInterval(async () => {
      const { reading } = await slot.call('progress');
      if (!reading || !reading.all) return;
      fillBar.style.width = `${(100 * reading.done) / reading.all}%`;
      text.textContent = `${reading.done} of ${plural(reading.all, 'file')}. Later starts are much quicker.`;
    }, 250);
    try {
      state.lib = await slot.call('library');
    } finally {
      clearInterval(timer);
    }
  } else {
    state.lib = await slot.call('library');
  }
  state.status = await slot.call('status');
  if (state.edit && state.edit.id && !dirty()) {
    const p = state.lib.playlists.find((x) => x.id === state.edit.id);
    if (p) return edit(p);
  }
  draw();
}

let looking = false;
/// Notices a card coming and going. `again` reads it afresh.
async function refresh(again) {
  if (looking) return;
  looking = true;
  try {
    state.status = await slot.call('status');
    const { root, cards } = state.status;
    if (!root) {
      const had = state.lib;
      Object.assign(state, { lib: null, open: null, edit: null });
      side();
      if (had) document.querySelectorAll('dialog').forEach((d) => d.close());
      if (cards.length === 1) {
        state.status = await slot.call('open', { root: cards[0] });
        await forget();
        await load(true);
      } else if (had || again || !$('main').dataset.cards || $('main').dataset.cards !== String(cards)) {
        noCard();
      }
      $('main').dataset.cards = String(cards);
    } else if (again) {
      await load();
    } else {
      side();
    }
  } catch (e) {
    toast(String(e.message || e), true);
  } finally {
    looking = false;
  }
}

let over = 0;
const files = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
addEventListener('dragenter', (e) => { if (files(e) && state.lib) { over++; $('drop').hidden = false; } });
addEventListener('dragleave', (e) => { if (files(e) && --over <= 0) { over = 0; $('drop').hidden = true; } });
addEventListener('dragover', (e) => { if (files(e)) e.preventDefault(); });
addEventListener('drop', (e) => {
  if (!files(e)) return;
  e.preventDefault();
  over = 0;
  $('drop').hidden = true;
  if (state.lib && !document.querySelector('dialog')) add([...e.dataTransfer.files].map((f) => slot.pathOf(f)).filter(Boolean));
});
addEventListener('beforeunload', (e) => { if (dirty()) e.preventDefault(); });

refresh(true);
setInterval(() => { if (!document.hidden && !document.querySelector('dialog')) refresh(); }, 3000);
