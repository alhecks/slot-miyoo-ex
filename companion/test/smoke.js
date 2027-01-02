'use strict';
// The real app, on a made-up card: that the window, its bridge and the card
// reader all meet. `dev.js` and a browser cannot show that.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('../core/api');
const fake = require('./fake');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-'));
const card = path.join(dir, 'card');
fake.card(card);
fake.put(path.join(dir, 'pc'), { 'New/01.flac': fake.flac({ TITLE: 'First', ALBUM: 'New' }) });
app.setPath('userData', path.join(dir, 'data'));
const real = core.Api;
core.Api = class extends real { constructor(data) { super(data, { cards: async () => [card] }); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => { console.error('smoke: too slow'); app.exit(1); }, 60000);

require('../main');
app.whenReady().then(async () => {
  try {
    await wait(300);
    const page = BrowserWindow.getAllWindows()[0].webContents;
    page.on('console-message', (e) => console.log('page:', e.message));
    const run = (js) => page.executeJavaScript(`(async () => { ${js} })()`);
    for (let i = 0; (await run('return !!state.lib')) !== true; i++) { if (i > 50) throw new Error('the card was never read'); await wait(200); }
    await wait(1500);
    const shot = async (name) => fs.writeFileSync(`smoke-${name}.png`, (await page.capturePage()).toPNG());
    await shot('cds');
    const got = await run(`
      const src = ${JSON.stringify(path.join(dir, 'pc', 'New'))};
      const p = await slot.call('plan', { sources: [src], section: 'cds' });
      await slot.call('start', { key: p.key });
      let j; do { await new Promise((r) => setTimeout(r, 50)); j = (await slot.call('progress')).job; } while (!j.over);
      const art = await slot.call('art', { id: 'Labels/GBA/Emerald Cave.png' });
      const bad = await slot.call('attic').then(() => 'let in', () => 'kept out');
      const eject = await slot.eject(state.status.root).then(() => 'let in', () => 'kept out');
      await cropArt({ kind: 'folder', id: 'Music/New' }, 'New', new Blob([art]), false).catch(() => {}) || 0;
      return { error: j.error, art: art.length, bad, eject };
    `.replace('await cropArt', 'setTimeout(() => [...document.querySelectorAll("dialog button")].pop().click(), 800); await cropArt'));
    console.log(JSON.stringify(got));
    const ok = got.error === null && got.art > 100 && got.bad === 'kept out' && got.eject === 'kept out';
    const cover = fs.readFileSync(path.join(card, 'Music', 'New', 'cover.jpg'));
    await run('go({ tab: "playlists" }); edit(state.lib.playlists.find((p) => p.name === "Sunday"));');
    await wait(900);
    await shot('playlist');
    if (!ok || cover[0] !== 0xff) throw new Error('not all of it worked');
    console.log('smoke: ok');
    app.exit(0);
  } catch (e) {
    console.error('smoke:', e);
    app.exit(1);
  }
});
