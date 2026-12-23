// The relay's safety checks, against a local relay and a local UDP "server" (nothing leaves this
// machine):  node relay/test/relay-test.mjs
//
// - a page's datagram reaches an allow-listed server, and the reply comes back tagged
// - any other destination is denied (another port, another host, a host name not in the config)
// - only Zandronum client commands pass: RCON (CLRC_*), launcher queries (199), account login
//   (CLC_SRP_*), unknown bytes and malformed Huffman are filtered
// - Origin allow-list, per-IP cap, oversize datagrams, the real-address notice (with a secret)
// - session resume: a dropped WebSocket's UDP socket comes back with its token (the same port to
//   the server, datagrams held meanwhile delivered); a close frame or a wrong token: a new session

import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { huffEncode, huffDecode } from '../zandronum-proto.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RELAY = path.join(HERE, '..', 'zandronum-relay.mjs');
const TMP = path.join(HERE, '..', '..', 'work', 'relay-test');
fs.mkdirSync(TMP, { recursive: true });
const PORT = 8895, GAME = 10790, OTHER = 10791, REALIP = 10792;
const SECRET = 'test-secret-' + crypto.randomBytes(4).toString('hex');

let pass = 0, fail = 0;
const check = (what, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${what}${detail ? '  (' + detail + ')' : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// a UDP listener that records what arrives and echoes game datagrams
function listener(port, echo) {
  const s = dgram.createSocket('udp4');
  s.got = [];
  s.from = [];
  s.on('message', (m, r) => { s.got.push(m); s.from.push(r.port); if (echo) s.send(Buffer.concat([Buffer.from([0xff, 0x05]), m.subarray(1)]), r.port, r.address); });
  s.bind(port, '127.0.0.1');
  return s;
}

// a raw WebSocket client (masked frames), so the Origin header can be set
function wsConnect(origin = 'http://127.0.0.1:8000', path = '/') {
  return new Promise((resolve, reject) => {
    const sock = net.connect(PORT, '127.0.0.1');
    const key = crypto.randomBytes(16).toString('base64');
    let head = Buffer.alloc(0), open = false;
    const c = { msgs: [], sock, status: 0 };
    let buf = Buffer.alloc(0);
    sock.on('data', (d) => {
      if (!open) {
        head = Buffer.concat([head, d]);
        const i = head.indexOf('\r\n\r\n');
        if (i < 0) return;
        c.status = Number(/^HTTP\/1\.1 (\d+)/.exec(head.toString('latin1'))?.[1] || 0);
        if (c.status !== 101) { resolve(c); sock.destroy(); return; }
        open = true;
        buf = head.subarray(i + 4);
        resolve(c);
      } else buf = Buffer.concat([buf, d]);
      for (;;) {
        if (buf.length < 2) return;
        let len = buf[1] & 0x7f, p = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); p = 4; }
        if (buf.length < p + len) return;
        const op = buf[0] & 0x0f, payload = buf.subarray(p, p + len);
        buf = buf.subarray(p + len);
        if (op === 2) c.msgs.push(Buffer.from(payload));
      }
    });
    sock.on('error', reject);
    sock.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
      + `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n${origin ? `Origin: ${origin}\r\n` : ''}\r\n`);
  });
}
function wsSend(c, addr, payload) {
  const a = Buffer.from(addr, 'latin1');
  const msg = Buffer.concat([Buffer.from([a.length]), a, payload]);
  const mask = crypto.randomBytes(4);
  const len = msg.length;
  const head = len < 126 ? Buffer.from([0x82, 0x80 | len]) : Buffer.from([0x82, 0x80 | 126, len >> 8, len & 255]);
  const body = Buffer.from(msg);
  for (let i = 0; i < len; i++) body[i] ^= mask[i & 3];
  c.sock.write(Buffer.concat([head, mask, body]));
}
const controls = (c) => c.msgs.filter((m) => m[0] === 0).map((m) => JSON.parse(m.subarray(1).toString()));
const raw = (...bytes) => Buffer.from([0xff, ...bytes]);    // Huffman "not encoded"

const config = path.join(TMP, 'servers.json');
fs.writeFileSync(config, JSON.stringify({ master: '', servers: [
  { addr: `127.0.0.1:${GAME}` },
  { addr: `localhost:${OTHER}`, realIpPort: REALIP },
] }));
fs.writeFileSync(path.join(TMP, 'realip.secret'), SECRET);

const game = listener(GAME, true), other = listener(OTHER, false), realip = listener(REALIP, false);
const stray = listener(GAME + 10, false);
const relay = spawn(process.execPath, [RELAY, '--host', '127.0.0.1', '--port', String(PORT), '--config', config, '--max-per-ip', '3', '--poll', '3600'], { stdio: ['ignore', 'pipe', 'pipe'] });
let relayLog = '';
relay.stdout.on('data', (d) => { relayLog += d; });
relay.stderr.on('data', (d) => { relayLog += d; });
await sleep(800);
// (the relay's own launcher queries, from its polling socket, are not what is tested here)
for (const s of [game, other]) s.got.length = 0;

try {
  console.log('== forwarding');
  const c = await wsConnect();
  check('WebSocket opens', c.status === 101);
  await sleep(100);
  check('hello control message', controls(c).some((m) => m.hello?.maxPayload >= 8193));
  wsSend(c, `127.0.0.1:${GAME}`, raw(0, ...Buffer.from('3.2.1\0')));          // CLCC_ATTEMPTCONNECTION
  await sleep(200);
  check('a connect datagram reaches the server', game.got.length === 1 && game.got[0][1] === 0);
  const reply = c.msgs.find((m) => m[0] && m.subarray(1, 1 + m[0]).toString() === `127.0.0.1:${GAME}`);
  check('the reply comes back tagged with the address', !!reply);
  wsSend(c, `127.0.0.1:${GAME}`, raw(7, 1, 2, 3));                               // CLC_CLIENTMOVE
  // a Huffman-encoded datagram whose first byte decodes to a game command
  const enc = huffEncode(Buffer.from([7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
  check('test encoder round-trips', enc[0] !== 0xff && Buffer.from(huffDecode(enc)).equals(Buffer.from([7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])));
  wsSend(c, `127.0.0.1:${GAME}`, enc);
  await sleep(200);
  check('game commands pass (raw and Huffman-encoded)', game.got.length === 3, `${game.got.length}`);

  console.log('== destinations');
  const before = controls(c).length;
  wsSend(c, `127.0.0.1:${GAME + 10}`, raw(0));
  wsSend(c, `8.8.8.8:${GAME}`, raw(0));
  wsSend(c, `example.com:${GAME}`, raw(0));
  await sleep(300);
  const denied = controls(c).slice(before).filter((m) => m.error === 'denied').length;
  check('other port, other host, unknown host name: denied', denied === 3 && stray.got.length === 0, `${denied} denied`);
  wsSend(c, `localhost:${OTHER}`, raw(0, 0x41));
  await sleep(300);
  check('a host name in the config is allowed', other.got.length === 1);

  console.log('== filter');
  const n0 = game.got.length;
  const f0 = controls(c).filter((m) => m.error === 'filtered').length;
  wsSend(c, `127.0.0.1:${GAME}`, raw(52, 1));                     // CLRC_BEGINCONNECTION (RCON)
  wsSend(c, `127.0.0.1:${GAME}`, raw(53, 1));                     // CLRC_PASSWORD / CLC_SRP
  wsSend(c, `127.0.0.1:${GAME}`, raw(51, 1));                     // CLC_SRP_USER_REQUEST_LOGIN
  wsSend(c, `127.0.0.1:${GAME}`, raw(199, 0, 0, 0, 1, 0, 0, 0));  // launcher query
  wsSend(c, `127.0.0.1:${GAME}`, raw(205));                       // MASTER_SERVER_BANLIST
  wsSend(c, `127.0.0.1:${GAME}`, Buffer.from([9, 1, 2]));         // malformed Huffman header
  wsSend(c, `127.0.0.1:${GAME}`, raw());                          // empty
  await sleep(300);
  const filtered = controls(c).filter((m) => m.error === 'filtered').length - f0;
  check('RCON, SRP, launcher, master, malformed, empty: none reach the server', game.got.length === n0, `${game.got.length - n0} got through`);
  check('... and the page is told', filtered >= 6, `${filtered} filtered`);
  wsSend(c, `127.0.0.1:${GAME}`, Buffer.concat([raw(7), Buffer.alloc(8500)]));
  await sleep(200);
  check('oversize datagram refused', controls(c).some((m) => m.error === 'size') && game.got.length === n0);

  console.log('== real address notice');
  check('sent to realIpPort with a valid HMAC', realip.got.length === 1 && (() => {
    const m = realip.got[0];
    if (m.subarray(0, 6).toString() !== 'ZHRIP1' || m[6] !== 4) return false;
    const head = m.subarray(0, 6 + 1 + 4 + 4), mac = m.subarray(head.length);
    const ip = [...m.subarray(7, 11)].join('.');
    return ip === '127.0.0.1' && crypto.createHmac('sha256', SECRET).update(head).digest().subarray(0, 16).equals(mac);
  })(), `${realip.got.length} notices`);
  check('never sent to a game port', !game.got.some((m) => m.subarray(0, 6).toString() === 'ZHRIP1') && !other.got.some((m) => m.subarray(0, 6).toString() === 'ZHRIP1'));

  console.log('== admission');
  const bad = await wsConnect('https://evil.example');
  check('a foreign Origin is refused', bad.status === 403);
  const none = await wsConnect(null);
  check('no Origin is refused', none.status === 403);
  const more = [await wsConnect(), await wsConnect()];
  const capped = await wsConnect();
  check('per-IP cap (3)', more.every((x) => x.status === 101) && capped.status === 503, `${capped.status}`);
  for (const x of [c, ...more]) x.sock.destroy();
  await sleep(200);

  console.log('== resume');
  const s1 = await wsConnect();
  await sleep(100);
  const token = controls(s1).find((m) => m.hello)?.hello.session;
  check('the hello names a session', /^[0-9a-f]{32}$/.test(token || '') && controls(s1).find((m) => m.hello).hello.resumed === false);
  const g0 = game.got.length;
  wsSend(s1, `127.0.0.1:${GAME}`, raw(7, 9));
  await sleep(200);
  const port1 = game.from[game.from.length - 1];
  s1.sock.destroy();                                          // dropped: no close frame
  await sleep(300);
  game.send(raw(5, 0x42), port1, '127.0.0.1');               // the server goes on sending meanwhile
  await sleep(200);
  const s2 = await wsConnect('http://127.0.0.1:8000', `/?resume=${token}`);
  await sleep(200);
  const h2 = controls(s2).find((m) => m.hello)?.hello;
  check('a dropped session resumes with its token', s2.status === 101 && h2?.resumed === true && h2.session === token, JSON.stringify(h2));
  check('... the datagram sent meanwhile is delivered', s2.msgs.some((m) => m[0] && m.subarray(1 + m[0]).equals(raw(5, 0x42))));
  wsSend(s2, `127.0.0.1:${GAME}`, raw(7, 10));
  await sleep(200);
  check('... and the server sees the same client (UDP port)', game.got.length === g0 + 2 && game.from[game.from.length - 1] === port1, `${port1} -> ${game.from[game.from.length - 1]}`);
  // a close frame ends a session for good
  const mask = crypto.randomBytes(4);
  s2.sock.write(Buffer.concat([Buffer.from([0x88, 0x80]), mask]));
  await sleep(200);
  const s3 = await wsConnect('http://127.0.0.1:8000', `/?resume=${token}`);
  await sleep(100);
  check('after a close frame (or with a wrong token) it is a new session', controls(s3).find((m) => m.hello)?.hello.resumed === false);
  s3.sock.destroy();
  await sleep(200);

  console.log('== /servers');
  const r = await fetch(`http://127.0.0.1:${PORT}/servers`, { headers: { Origin: 'http://127.0.0.1:8000' } });
  const j = await r.json();
  check('/servers lists the allow-list with CORS', r.headers.get('access-control-allow-origin') === 'http://127.0.0.1:8000' && j.servers.length === 2);
} finally {
  relay.kill();
  for (const s of [game, other, realip, stray]) s.close();
}
console.log(`\n${pass}/${pass + fail} checks passed`);
if (fail) { console.log(relayLog.slice(-2000)); process.exitCode = 1; }
