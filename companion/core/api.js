'use strict';
// Everything the window can ask for. The window only ever names things by their
// place on the card, and files on the PC only by way of a dialog or a drop.

const fs = require('fs/promises');
const path = require('path');
const C = require('./card');
const F = require('./files');
const { tagsOf } = require('./tags');

const exists = (p) => fs.access(p).then(() => true, () => false);

async function findCards() {
  if (process.platform !== 'win32') return [];
  const letters = [...'DEFGHIJKLMNOPQRSTUVWXYZ'].map((l) => `${l}:\\`);
  const has = await Promise.all(letters.map((l) => C.alive(l)));
  return letters.filter((_, i) => has[i]);
}

class Api {
  /// `data` is a folder on the PC for what is remembered between runs.
  constructor(data, { cards = findCards } = {}) {
    this.data = data;
    this.cards = cards;
    this.root = null;
    this.lib = null;
    this.busy = null;
    this.job = null;
    this.reading = null;
    this.plans = new Map();
  }

  get attic() {
    return path.join(this.data, 'Replaced');
  }

  /// One change to the card at a time.
  async alone(what, run) {
    if (!this.root) throw new Error('There is no card.');
    if (this.busy) throw new Error(`Still ${this.busy}. Wait for that to finish first.`);
    this.busy = what;
    try {
      return await run();
    } catch (e) {
      if (!(await C.alive(this.root))) throw new Error('The card was taken out.');
      if (e.code === 'ENOSPC') throw new Error('The card is full.');
      if (e.code === 'EROFS' || e.code === 'EPERM') {
        throw new Error('Windows would not change the card. Is it locked or write-protected?');
      }
      throw e;
    } finally {
      this.busy = null;
    }
  }

  async status() {
    if (this.root && !(await C.alive(this.root))) {
      this.root = null;
      this.lib = null;
    }
    const cards = this.root ? [this.root] : await this.cards();
    return {
      root: this.root,
      cards,
      space: this.root ? await F.space(this.root).catch(() => null) : null,
      busy: this.busy,
    };
  }

  async open({ root }) {
    if (this.busy) throw new Error(`Still ${this.busy}. Wait for that to finish first.`);
    if (!(await C.alive(root))) {
      throw new Error('That is not a Slot card: there is no Slot on it.');
    }
    this.root = path.resolve(root);
    this.lib = null;
    return this.status();
  }

  async library() {
    if (!this.root) throw new Error('There is no card.');
    const file = path.join(this.data, 'tags.json');
    const kept = await fs.readFile(file, 'utf8').then(JSON.parse, () => ({}));
    const old = kept.version === 1 ? kept.tags : {};
    try {
      const { library, memory } = await C.library(this.root, old, (p) => (this.reading = p));
      this.lib = library;
      await fs.mkdir(this.data, { recursive: true });
      await fs.writeFile(file, JSON.stringify({ version: 1, tags: memory }));
      return library;
    } finally {
      this.reading = null;
    }
  }

  async progress() {
    return { reading: this.reading, job: this.job };
  }

  /// The bytes of a picture: one on the card, or the one inside a song.
  async art({ id, inside }) {
    const file = C.real(this.root, id);
    if (!inside) return fs.readFile(file);
    const { art } = await tagsOf(file, true);
    return art || null;
  }

  async savePlaylist(what) {
    return this.alone('saving a playlist', async () => {
      const id = await F.savePlaylist(this.root, what, this.attic);
      const all = await C.playlists(this.root, this.lib.songs.map((s) => s.id));
      this.lib.playlists = all;
      return { id, playlists: all };
    });
  }

  async setArt({ what, bytes }) {
    return this.alone('saving a picture', () =>
      F.setArt(this.root, what, Buffer.from(bytes), this.attic));
  }

  /// Only what the library last said is there, so a name cannot be made up.
  async remove({ kind, id }) {
    return this.alone('removing something', async () => {
      const of = { disc: 'discs', book: 'books', game: 'games', playlist: 'playlists', song: 'songs' };
      const it = this.lib[of[kind]].find((x) => x.id === id);
      if (!it) throw new Error('That is not on the card any more.');
      if (kind === 'disc' || kind === 'book') {
        await F.removeFiles(this.root, it.files, it.loose ? [] : it.pictures, this.attic);
      } else if (kind === 'song') {
        await F.removeFiles(this.root, [id], it.art ? [it.art] : [], this.attic);
      } else if (kind === 'game') {
        await F.drop(this.root, id, null);
        if (it.label) await F.drop(this.root, it.label, this.attic);
      } else {
        await F.drop(this.root, id, this.attic);
        if (it.art) await F.drop(this.root, it.art, this.attic);
      }
    });
  }

  async plan({ sources, section, name }) {
    if (!this.root) throw new Error('There is no card.');
    const plan = await F.plan(this.root, sources, section, name);
    if (plan.needsName && !name) {
      const songs = plan.items.filter((i) => /^Audiobooks\/[^/]+\//.test(i.to));
      const tags = await tagsOf(songs[0].from).catch(() => ({}));
      const guess = tags.album || path.basename(path.dirname(songs[0].from));
      return this.plan({ sources, section, name: guess || 'New book' });
    }
    const key = String(Date.now()) + Math.random();
    this.plans.clear();
    this.plans.set(key, plan);
    const count = (s) => plan.items.filter((i) => i.state === s).length;
    return {
      key,
      needsName: plan.needsName,
      name: plan.name,
      bytes: plan.bytes,
      free: plan.free,
      fits: plan.fits,
      fresh: plan.items.filter((i) => i.state === 'new').map((i) => i.to),
      there: count('there') + count('twice'),
      other: plan.items.filter((i) => i.state === 'other').map((i) => i.to),
      big: plan.items.filter((i) => i.state === 'big').map((i) => i.to),
      left: plan.left,
    };
  }

  /// Returns at once; `progress` says how it is going.
  async start({ key }) {
    const plan = this.plans.get(key);
    if (!plan) throw new Error('Choose the files again.');
    if (!plan.fits) throw new Error('There is not enough room on the card.');
    if (this.busy) throw new Error(`Still ${this.busy}. Wait for that to finish first.`);
    this.plans.clear();
    const todo = plan.items.filter((i) => i.state === 'new');
    const job = { files: todo.length, at: 0, name: '', done: 0, bytes: plan.bytes * 2, stop: false, over: false, error: null };
    this.job = job;
    this.alone('copying', async () => {
      for (const it of todo) {
        job.name = C.base(it.to);
        await F.copy(it.from, C.real(this.root, it.to), (n) => (job.done += n), () => job.stop);
        job.at++;
      }
    }).catch((e) => {
      job.error = e instanceof F.Cancelled ? 'stopped' : e.message;
    }).finally(() => {
      job.over = true;
    });
  }

  async stop() {
    if (this.job) this.job.stop = true;
  }

  async idle() {
    return !this.busy;
  }
}

/// What the window may call, and nothing else.
const CALLS = [
  'status', 'open', 'library', 'progress', 'art', 'savePlaylist', 'setArt', 'remove', 'plan',
  'start', 'stop',
];

module.exports = { Api, CALLS, findCards, exists };
