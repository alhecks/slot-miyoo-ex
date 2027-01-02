'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Api } = require('../core/api');
const C = require('../core/card');
const F = require('../core/files');
const N = require('../core/names');
const { tagsOf } = require('../core/tags');
const fake = require('./fake');

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

async function rig(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'card');
  fake.card(root);
  const api = new Api(path.join(dir, 'data'));
  await api.open({ root });
  const lib = await api.library();
  const on = (id) => path.join(root, ...id.split('/'));
  const src = (files) => { fake.put(path.join(dir, 'pc'), files); return (n) => path.join(dir, 'pc', ...n.split('/')); };
  const finish = async () => { while (!api.job.over) await new Promise((r) => setTimeout(r, 5)); return api.job; };
  const hidden = () => every(root).filter((f) => String(f).endsWith('.part'));
  return { dir, root, api, lib, on, src, finish, hidden };
}
const has = (p) => fs.existsSync(p);
const every = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  (e.isDirectory() ? every(path.join(dir, e.name)) : [path.join(dir, e.name)]));

test('names are what slot makes of them', () => {
  assert.deepEqual(['10 b', '9 a', '1 c'].sort(N.natural), ['1 c', '9 a', '10 b']);
  assert.equal(N.titleFrom('01 One.flac'), 'One');
  assert.equal(N.titleFrom('1.02 Two.flac'), 'Two');
  assert.equal(N.titleFrom('1999.flac'), '1999');
  assert.equal(N.withoutPart('Dune - Part 2'), 'dune');
  assert.equal(N.withoutPart('CD1'), '');
  assert.equal(N.withoutPart('Dune'), null);
  assert.equal(N.safe('AC/DC: Live?.'), 'AC_DC_ Live_');
  assert.equal(N.safe('...'), '_');
  assert.equal(N.safe('CON'), '_CON');
});

test('tags are read from every kind of file', async (t) => {
  const { src } = await rig(t);
  const art = fake.png(8, 8, [1, 2, 3]);
  const at = src({
    'a.flac': fake.flac({ TITLE: '夜', ARTIST: 'B', ALBUM: 'C', TRACKNUMBER: '03/9', secs: 61, art }),
    'b3.mp3': fake.mp3({ TIT2: 'Été', TPE1: 'B', TRCK: '4', frames: 1000, art }),
    'b4.mp3': fake.mp3({ version: 4, TIT2: '夜', TPOS: '2/2', frames: 1000 }),
    'c.m4b': fake.m4b({ nam: 'N', ART: 'A', secs: 90, art }),
    'd.mp3': Buffer.alloc(3000),
  });
  const a = await tagsOf(at('a.flac'), true);
  assert.deepEqual([a.title, a.number, Math.round(a.secs)], ['夜', 3, 61]);
  assert.ok(a.art.equals(art));
  const b = await tagsOf(at('b3.mp3'), true);
  assert.deepEqual([b.title, b.artist, b.number, Math.round(b.secs)], ['Été', 'B', 4, 26]);
  assert.ok(b.art.equals(art));
  const b4 = await tagsOf(at('b4.mp3'));
  assert.deepEqual([b4.title, b4.disc], ['夜', 2]);
  const c = await tagsOf(at('c.m4b'), true);
  assert.deepEqual([c.title, c.artist, c.secs], ['N', 'A', 90]);
  assert.ok(c.art.equals(art));
  assert.equal((await tagsOf(at('d.mp3'))).sound, false);
});

test('the card is read as slot reads it', async (t) => {
  const { lib } = await rig(t);
  assert.equal(lib.discs.length, 6);
  assert.equal(lib.songs.length, 17);
  const stray = lib.songs.find((s) => s.title === 'Stray');
  assert.deepEqual([stray.by, stray.art], ['Ada Vale', 'Music/Singles/Stray.png']);
  const sunday = lib.playlists.find((p) => p.name === 'Sunday');
  assert.deepEqual(sunday.songs, [
    { id: 'Music/Night Bus/01 Terminus.flac' },
    { line: '../Music/Gone/01 Lost.flac' },
    { id: 'Music/Field Notes/02 Hinge.flac' },
  ]);
  assert.equal(lib.playlists.find((p) => p.name === 'by hand').songs[0].id, 'Music/Paper Lanterns/01 Low Tide.flac');
  const climb = lib.books.find((b) => b.title === 'Climbing');
  assert.equal(climb.left.speed, 180);
  assert.ok(climb.left.part > 0.5 && climb.left.part < 0.52);
  const walk = lib.books.find((b) => b.title === 'The Long Walk');
  assert.deepEqual([walk.artist, walk.secs, walk.id], ['Ann Author', 36000, 'Audiobooks/Ann Author']);
  assert.equal(lib.games.length, 3);
});

test('a playlist keeps its order, its lost songs and its old self', async (t) => {
  const { api, lib, on, dir } = await rig(t);
  const p = lib.playlists.find((x) => x.name === 'Sunday');
  const songs = [...p.songs].reverse();
  const { id, playlists } = await api.savePlaylist({ ...p, songs });
  assert.equal(id, p.id);
  assert.equal(fs.readFileSync(on(id), 'utf8'), '#EXTM3U\n../Music/Field Notes/02 Hinge.flac\n../Music/Gone/01 Lost.flac\n../Music/Night Bus/01 Terminus.flac\n');
  assert.deepEqual(playlists.find((x) => x.id === id).songs, songs);
  const attic = every(path.join(dir, 'data', 'Replaced'));
  assert.ok(attic.some((f) => String(f).endsWith('Sunday.m3u8')));
  // Its stamp is an old one now.
  await assert.rejects(api.savePlaylist({ ...p, songs }), /has changed/);
});

test('a playlist is made, renamed with its picture, and never written over another', async (t) => {
  const { api, on } = await rig(t);
  const one = await api.savePlaylist({ name: 'Road: Trip', songs: [] });
  assert.equal(one.id, 'Playlists/Road_ Trip.m3u8');
  assert.ok(one.playlists.some((p) => p.name === 'Road: Trip'));
  const two = await api.savePlaylist({ name: 'sunday', songs: [] });
  assert.equal(two.id, 'Playlists/sunday 2.m3u8');
  await api.setArt({ what: { kind: 'beside', id: one.id }, bytes: JPEG });
  const p = one.playlists.find((x) => x.id === one.id);
  const three = await api.savePlaylist({ ...p, name: 'Home' });
  assert.equal(three.id, 'Playlists/Home.m3u8');
  assert.ok(has(on('Playlists/Home.jpg')) && !has(on('Playlists/Road_ Trip.jpg')) && !has(on(one.id)));
  const home = three.playlists.find((x) => x.id === three.id);
  const four = await api.savePlaylist({ ...home, name: 'HOME' });
  assert.ok(fs.readdirSync(on('Playlists')).includes('HOME.m3u8'), four.id);
  await assert.rejects(api.savePlaylist({ name: '  ', songs: [] }), /needs a name/);
});

test('new art is what slot will pick, and the old is kept on the PC', async (t) => {
  const { api, on, root, dir } = await rig(t);
  fs.writeFileSync(on('Music/Night Bus/Cover.png'), 'old');
  await api.setArt({ what: { kind: 'folder', id: 'Music/Night Bus' }, bytes: JPEG });
  const { files } = await C.list(root, 'Music/Night Bus');
  assert.deepEqual(C.pictures(files), ['cover.jpg']);
  assert.ok(every(path.join(dir, 'data', 'Replaced')).some((f) => String(f).endsWith('Cover.png')));
  await assert.rejects(api.setArt({ what: { kind: 'label', id: 'Games/GBA/Kart Night.gba' }, bytes: JPEG }), /format/);
  const to = await api.setArt({ what: { kind: 'label', id: 'Games/GBA/Kart Night.gba' }, bytes: fake.png(4, 4, [1, 1, 1]) });
  assert.equal(to, 'Labels/GBA/Kart Night.png');
});

test('files go where slot looks for them', async (t) => {
  const { api, src, on, finish, hidden } = await rig(t);
  const song = fake.flac({ TITLE: 'x' });
  const at = src({
    'Artist/Album/CD 1/01.flac': song, 'Artist/Album/CD 1/cover.jpg': JPEG,
    'Artist/Album/notes.txt': 'x', 'Artist/a/b/c/d.flac': song, 'Artist/._01.flac': 'x',
    'one.mp3': fake.mp3({}), 'Tale.m4b': fake.m4b({}), 'Tale.jpg': JPEG,
    'Roms/New.gba': Buffer.alloc(9), 'Roms/New.png': fake.png(2, 2, [0, 0, 0]),
  });
  const plan = await api.plan({ sources: ['Artist', 'one.mp3', 'Tale.m4b', 'Tale.jpg', 'Roms'].map(at), section: 'cds' });
  assert.deepEqual(plan.fresh.sort(), [
    'Audiobooks/Tale.jpg', 'Audiobooks/Tale.m4b', 'Games/GBA/New.gba', 'Labels/GBA/New.png',
    'Music/Artist/Album/CD 1/01.flac', 'Music/Artist/Album/CD 1/cover.jpg', 'Music/Singles/one.mp3',
  ]);
  assert.equal(plan.left.length, 2);
  await api.start({ key: plan.key });
  assert.equal((await finish()).error, null);
  assert.equal(api.job.done, api.job.bytes);
  assert.ok(fs.readFileSync(on('Music/Artist/Album/CD 1/01.flac')).equals(song));
  assert.deepEqual(hidden(), []);
  fs.writeFileSync(on('Music/.x.part'), '');
  assert.equal(hidden().length, 1, 'or the check above sees nothing');
  const again = await api.plan({ sources: [at('Artist')], section: 'cds' });
  assert.deepEqual([again.fresh.length, again.there], [0, 2]);
});

test('loose chapters become one book, named for its album', async (t) => {
  const { api, src } = await rig(t);
  const at = src({ 'b/1.mp3': fake.mp3({ TALB: 'The Hill: A Story' }), 'b/2.mp3': fake.mp3({}), 'b/c.jpg': JPEG });
  const plan = await api.plan({ sources: [at('b/1.mp3'), at('b/2.mp3'), at('b/c.jpg')], section: 'books' });
  assert.deepEqual(plan.fresh, ['1.mp3', '2.mp3', 'c.jpg'].map((f) => `Audiobooks/The Hill_ A Story/${f}`));
});

test('nothing on the card is written over, and nothing leaves it', async (t) => {
  const { api, src, root, on } = await rig(t);
  const at = src({ 'Night Bus/01 Terminus.flac': 'different' });
  const plan = await api.plan({ sources: [at('Night Bus')], section: 'cds' });
  assert.deepEqual([plan.fresh.length, plan.other.length], [0, 1]);
  await assert.rejects(api.plan({ sources: [on('Music/Night Bus')], section: 'cds' }), /already on the card/);
  for (const id of ['../x', 'Music/../../x', 'C:/x', 'System/slot', 'Music//x', 'Music\\..\\x']) {
    assert.throws(() => C.real(root, id), /Not a place/, id);
  }
});

test('a copy that is stopped leaves nothing behind', async (t) => {
  const { api, src, on, finish, hidden } = await rig(t);
  const at = src({ 'Big/01.flac': Buffer.alloc(30 * 1024 * 1024, 5) });
  const plan = await api.plan({ sources: [at('Big')], section: 'cds' });
  await api.start({ key: plan.key });
  await assert.rejects(api.savePlaylist({ name: 'x', songs: [] }), /Still copying/);
  await api.stop();
  assert.equal((await finish()).error, 'stopped');
  assert.ok(!has(on('Music/Big/01.flac')));
  assert.deepEqual(hidden(), []);
});

test('removing takes only what was asked for', async (t) => {
  const { api, on, dir } = await rig(t);
  await api.remove({ kind: 'disc', id: 'Music/Night Bus' });
  assert.ok(!has(on('Music/Night Bus')) && has(on('Music/Field Notes')));
  await api.remove({ kind: 'game', id: 'Games/GBA/Emerald Cave.gba' });
  assert.ok(!has(on('Labels/GBA/Emerald Cave.png')) && has(on('Saves/GBA/Emerald Cave.sav')));
  await api.remove({ kind: 'book', id: 'Audiobooks/Ann Author' });
  assert.ok(!has(on('Audiobooks/Ann Author')) && has(on('Audiobooks/Climbing')));
  await api.remove({ kind: 'song', id: 'Music/Singles/Stray.mp3' });
  assert.ok(!has(on('Music/Singles')) && has(on('Music')));
  await api.remove({ kind: 'playlist', id: 'Playlists/Sunday.m3u8' });
  assert.ok(every(path.join(dir, 'data', 'Replaced')).some((f) => String(f).endsWith('Sunday.m3u8')));
  await assert.rejects(api.remove({ kind: 'disc', id: 'Music/Nope' }), /not on the card/);
});

test('a folder with something else in it is left there', async (t) => {
  const { api, on } = await rig(t);
  fs.writeFileSync(on('Music/Night Bus/lyrics.txt'), 'mine');
  await api.remove({ kind: 'disc', id: 'Music/Night Bus' });
  assert.deepEqual(fs.readdirSync(on('Music/Night Bus')), ['lyrics.txt']);
});

test('tags are not read twice', async (t) => {
  const { api, on } = await rig(t);
  const file = on('Music/Night Bus/01 Terminus.flac');
  const s = fs.statSync(file);
  fs.writeFileSync(file, Buffer.alloc(s.size));
  fs.utimesSync(file, s.atime, s.mtime);
  assert.ok((await api.library()).songs.some((x) => x.title === 'Terminus'));
});

test('a card taken out is noticed', async (t) => {
  const { api, on } = await rig(t);
  fs.rmSync(on('System'), { recursive: true });
  await assert.rejects(api.savePlaylist({ id: 'Playlists/none.m3u8', name: 'x', songs: [] }), /taken out/);
  assert.equal((await api.status()).root, null);
});
