'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain } = require('electron');
const { execFile } = require('child_process');
const path = require('path');
const { pathToFileURL } = require('url');
const { Api, CALLS, exists } = require('./core/api');

const PAGE = path.join(__dirname, 'ui', 'index.html');
let win = null;
let api = null;

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

/// Only our own page may ask for anything.
const handle = (name, run) =>
  ipcMain.handle(name, (e, ...args) => {
    if (e.senderFrame?.url !== pathToFileURL(PAGE).href) throw new Error('Not allowed.');
    return run(...args);
  });

const CHOOSE = {
  files: { title: 'Add files', properties: ['openFile', 'multiSelections'] },
  folders: { title: 'Add folders', properties: ['openDirectory', 'multiSelections'] },
  card: { title: 'Choose the card', properties: ['openDirectory'] },
};

/// As Explorer's own Eject does it, which waits for Windows to finish writing.
async function eject(root) {
  if (root !== api.root || !/^[A-Z]:\\$/i.test(root)) throw new Error('That card cannot be ejected from here.');
  if (api.busy) throw new Error(`Still ${api.busy}. Wait for that to finish first.`);
  const script = `(New-Object -ComObject Shell.Application).Namespace(17).ParseName('${root.slice(0, 2)}').InvokeVerb('Eject'); Start-Sleep 4`;
  await new Promise((done) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true }, done);
  });
  for (let i = 0; i < 12; i++) {
    if (!(await exists(root))) {
      api.root = null;
      return;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('Windows is still using the card. Close anything that has it open and try again.');
}

function open() {
  win = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 820,
    minHeight: 560,
    backgroundColor: '#1c1917',
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('will-prevent-unload', (e) => {
    const leave = dialog.showMessageBoxSync(win, {
      type: 'question', message: 'Close without saving?', detail: 'Your changes to the playlist have not been saved to the card.',
      buttons: ['Go back', 'Discard changes'], defaultId: 0, cancelId: 0,
    });
    if (leave === 1) e.preventDefault();
  });
  win.on('close', (e) => {
    if (!api.busy) return;
    e.preventDefault();
    dialog.showMessageBox(win, { type: 'info', message: `Still ${api.busy}.`, detail: 'Wait for that to finish, or stop it, before closing.' });
  });
  win.on('closed', () => { win = null; });
  win.loadFile(PAGE);
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  api = new Api(app.getPath('userData'));
  handle('call', (name, args) => {
    if (!CALLS.includes(name)) throw new Error('Not allowed.');
    return api[name](args || {});
  });
  handle('choose', async (kind) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, CHOOSE[kind]);
    return canceled ? [] : filePaths;
  });
  handle('eject', eject);
  open();
});
app.on('window-all-closed', () => app.quit());
