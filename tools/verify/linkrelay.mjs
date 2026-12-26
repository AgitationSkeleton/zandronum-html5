// A stand-in for the apps' native connections in tests (docs/LINK.md): every test page's fake
// native layer (fakelink.js) talks to this over a WebSocket, and this plays the network between
// them: hosts and their adverts, scanning (found / lost), connections and their bytes, for kinds
// lan and bt alike (bt hosts are found without an advert, as Bluetooth's are, so the page asks).
//     node tools/verify/linkrelay.mjs <port> [--real]
// Messages are JSON; data is base64. (ShareDoom's, with a small WebSocket server of its own: no
// packages needed.)

import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const port = Number(process.argv[2] || 8939);
// --real: each page's LAN calls go to its own client/link.js (the desktop app's LAN code: TCP and
// UDP beacons on 127.0.0.1), not to the stand-in here; Bluetooth stays the stand-in's.
const REAL = process.argv.includes('--real') ? createRequire(import.meta.url)('../../client/link.js') : null;
const REAL_UDP = Number(process.env.LINK_UDP_PORT || 26381);
const pages = new Map();            // id -> page
const conns = new Map();            // conn -> {page, peer (conn)}
let nextConn = 1000000;        // (apart from client/link.js's own numbers, with --real)

// ---- a minimal WebSocket server (text messages; what the test pages send) ----------------------
function wsAccept(req, socket, onOpen) {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);
  const listeners = { message: [], close: [] };
  let buf = Buffer.alloc(0), parts = [], closed = false;
  const ws = {
    on(t, f) { listeners[t].push(f); },
    send(text) {
      if (closed) return;
      const p = Buffer.from(text, 'utf8');
      const head = p.length < 126 ? Buffer.from([0x81, p.length])
        : p.length < 65536 ? Buffer.from([0x81, 126, p.length >> 8, p.length & 255])
          : (() => { const h = Buffer.alloc(10); h[0] = 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(p.length), 2); return h; })();
      socket.write(Buffer.concat([head, p]));
    },
  };
  const end = () => { if (closed) return; closed = true; for (const f of listeners.close) f(); socket.destroy(); };
  socket.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = buf[0] & 0x80, op = buf[0] & 15, masked = buf[1] & 0x80;
      let n = buf[1] & 127, at = 2;
      if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); at = 4; } else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); at = 10; }
      const mask = masked ? buf.subarray(at, at + 4) : null;
      if (masked) at += 4;
      if (buf.length < at + n) return;
      const p = Buffer.from(buf.subarray(at, at + n));
      if (mask) for (let i = 0; i < p.length; i++) p[i] ^= mask[i & 3];
      buf = buf.subarray(at + n);
      if (op === 8) { end(); return; }
      if (op === 9) { socket.write(Buffer.concat([Buffer.from([0x8a, p.length]), p])); continue; }
      if (op === 1 || op === 2 || op === 0) {
        parts.push(p);
        if (fin) { const m = Buffer.concat(parts).toString('utf8'); parts = []; for (const f of listeners.message) f(m); }
      }
    }
  });
  socket.on('close', end);
  socket.on('error', end);
  onOpen(ws);
}

const emit = (pg, ev) => { try { pg.ws.send(JSON.stringify({ ev })); } catch { /* gone */ } };
const hostsOf = (kind) => [...pages.values()].filter((p) => p.hosting.has(kind));
const found = (to, host, kind) => {
  const h = host.hosting.get(kind);
  emit(to, { type: 'found', kind, target: host.id, name: host.id, ...(kind === 'lan' && h.advert ? { advert: h.advert } : {}) });
};
const toScanners = (kind, f) => { for (const p of pages.values()) if (p.scanning.has(kind)) f(p); };

function closeConn(c, error) {
  const a = conns.get(c);
  if (!a) return;
  conns.delete(c);
  const b = conns.get(a.peer);
  conns.delete(a.peer);
  emit(a.page, { type: 'close', conn: c, ...(error ? { error } : {}) });
  if (b) emit(b.page, { type: 'close', conn: a.peer, ...(error ? { error } : {}) });
}

function page(ws, id) {
  const pg = { id, ws, hosting: new Map(), scanning: new Set() };
  pages.set(id, pg);
  const own = new Set();              // (--real: conns of this page's own link.js)
  if (REAL) {
    pg.real = REAL.createLink({
      udpPort: REAL_UDP, bindHost: '127.0.0.1', beaconExtra: ['127.0.0.1'],
      emit: (ev) => {
        if (ev.type === 'conn') own.add(ev.conn);
        emit(pg, ev.type === 'data' ? { ...ev, data: Buffer.from(ev.data).toString('base64') } : ev);
      },
    });
  }
  ws.on('message', async (raw) => {
    let m;
    try { m = JSON.parse(String(raw)); } catch { return; }
    const reply = (r) => { try { ws.send(JSON.stringify({ re: m.re, r })); } catch { /* gone */ } };
    const { kind } = m;
    if (REAL && (kind === 'lan' || ((m.op === 'send' || m.op === 'close') && own.has(m.conn)))) {
      const args = m.op === 'send' ? { conn: m.conn, data: new Uint8Array(Buffer.from(m.data, 'base64')) } : m;
      const r = await pg.real[m.op](args);
      if (m.op === 'connect' && r?.ok) own.add(r.conn);
      return reply(r);
    }
    if (REAL && m.op === 'caps') return reply({ ...(await pg.real.caps()), lan: true, bt: true });
    switch (m.op) {
      case 'caps': return reply({ lan: true, bt: true });
      case 'hostStart':
        pg.hosting.set(kind, { name: m.name, advert: '' });
        toScanners(kind, (p) => found(p, pg, kind));
        return reply({ ok: true });
      case 'hostAdvert': {
        const h = pg.hosting.get(kind);
        if (h) { h.advert = m.advert; if (kind === 'lan') toScanners(kind, (p) => found(p, pg, kind)); }
        return reply({ ok: true });
      }
      case 'hostStop':
        pg.hosting.delete(kind);
        toScanners(kind, (p) => emit(p, { type: 'lost', kind, target: pg.id }));
        for (const [c, a] of [...conns]) if (a.page === pg && a.host === kind) closeConn(c);
        return reply({ ok: true });
      case 'scanStart':
        pg.scanning.add(kind);
        for (const h of hostsOf(kind)) found(pg, h, kind);
        return reply({ ok: true });
      case 'scanStop':
        pg.scanning.delete(kind);
        return reply({ ok: true });
      case 'connect': {
        const host = pages.get(m.target);
        if (!host || !host.hosting.has(kind)) return reply({ ok: false, error: 'No such host.' });
        const a = nextConn++, b = nextConn++;
        conns.set(a, { page: pg, peer: b });
        conns.set(b, { page: host, peer: a, host: kind });
        emit(host, { type: 'conn', kind, conn: b, peer: pg.id });
        return reply({ ok: true, conn: a });
      }
      case 'send': {
        const a = conns.get(m.conn);
        const b = a && conns.get(a.peer);
        if (b) emit(b.page, { type: 'data', conn: a.peer, data: m.data });
        return reply({ ok: !!b });
      }
      case 'close':
        closeConn(m.conn);
        return reply({ ok: true });
      default: return reply({ ok: false, error: 'unknown' });
    }
  });
  ws.on('close', () => {
    pages.delete(id);
    pg.real?.shutdown();
    for (const [c, a] of [...conns]) if (a.page === pg) closeConn(c, 'gone');
    for (const kind of pg.hosting.keys()) toScanners(kind, (p) => emit(p, { type: 'lost', kind, target: pg.id }));
  });
}

const srv = http.createServer((req, res) => { res.writeHead(404); res.end(); });
srv.on('upgrade', (req, socket) => {
  const id = new URL(req.url, 'http://x').searchParams.get('id') || 'page' + Math.random().toString(16).slice(2, 8);
  wsAccept(req, socket, (ws) => page(ws, id));
});
srv.listen(port, '127.0.0.1', () => console.log('linkrelay on', port));
