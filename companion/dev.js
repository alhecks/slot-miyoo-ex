'use strict';
// The window in a browser, for working on it: `node dev.js <card> [files...]`.
// Not part of the app. Only this PC can reach it, and only its own page.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Api, CALLS } = require('./core/api');

const [card, ...pick] = process.argv.slice(2);
const port = Number(process.env.PORT || 4173);
const api = new Api(path.join(os.tmpdir(), 'slot-companion-dev'), { cards: async () => (fs.existsSync(path.join(card, 'System', 'slot')) ? [card] : []) });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const BRIDGE = `window.slot = {
  async call(name, args) {
    const pack = (k, v) => (v instanceof Uint8Array ? { $b: btoa(Array.from(v, (c) => String.fromCharCode(c)).join('')) } : v);
    const r = await fetch('/call/' + name, { method: 'POST', headers: { 'x-slot': '1' }, body: JSON.stringify(args || {}, pack) });
    if (r.headers.get('content-type') === 'application/octet-stream') return new Uint8Array(await r.arrayBuffer());
    const out = await r.json();
    if (out.error) throw new Error(out.error);
    return out.ok;
  },
  choose: async () => ${JSON.stringify(pick)},
  pathOf: () => null,
};`;

http.createServer(async (req, res) => {
  const send = (code, type, body) => res.writeHead(code, { 'content-type': type }).end(body);
  const url = new URL(req.url, 'http://x');
  if (req.method === 'POST' && url.pathname.startsWith('/call/')) {
    const name = url.pathname.slice(6);
    if (!CALLS.includes(name) || !req.headers['x-slot']) return send(404, 'text/plain', '');
    let body = '';
    for await (const c of req) body += c;
    try {
      const out = await api[name](JSON.parse(body, (k, v) => (v && v.$b ? Buffer.from(v.$b, 'base64') : v)));
      if (Buffer.isBuffer(out)) return send(200, 'application/octet-stream', out);
      return send(200, 'application/json', JSON.stringify({ ok: out ?? null }));
    } catch (e) {
      return send(200, 'application/json', JSON.stringify({ error: e.message }));
    }
  }
  if (url.pathname === '/bridge.js') return send(200, TYPES['.js'], BRIDGE);
  const file = path.join(__dirname, 'ui', path.basename(url.pathname) || 'index.html');
  if (!fs.existsSync(file)) return send(404, 'text/plain', '');
  let body = fs.readFileSync(file);
  if (file.endsWith('.html')) body = String(body).replace('<script src="app.js">', '<script src="bridge.js"></script>\n<script src="app.js">');
  return send(200, TYPES[path.extname(file)], body);
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));
