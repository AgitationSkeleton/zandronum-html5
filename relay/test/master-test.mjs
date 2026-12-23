// The relay's open-list mode and unlisted servers, all on this machine:  node relay/test/master-test.mjs
//
// - "masterServers": true: a server on the (fake, local) master server's list may be reached; a
//   port the master does not list is still denied, and config servers still work
// - "unlisted": true on a config entry is passed on in GET /servers (the page hides it)

import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { huffDecode } from '../zandronum-proto.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RELAY = path.join(HERE, '..', 'zandronum-relay.mjs');
const TMP = path.join(HERE, '..', '..', 'work', 'relay-master-test');
fs.mkdirSync(TMP, { recursive: true });
const PORT = 8896, GAME = 10793, LISTED = 10794, MASTER = 10795;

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

const getJson = (p) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port: PORT, path: p }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } }); }).on('error', reject);
});

// a fake master server: one list part, one server block (127.0.0.1, port LISTED)
const master = dgram.createSocket('udp4');
let masterAsked = 0;
master.on('message', (m, r) => {
  const d = huffDecode(m);
  if (!d || d.length < 6) return;
  masterAsked++;
  const b = Buffer.alloc(4 + 1 + 1 + 1 + 4 + 2 + 1 + 1);
  let p = 0;
  b.writeInt32LE(6, p); p += 4;          // BEGINSERVERLISTPART
  b[p++] = 0;                            // part 0
  b[p++] = 8;                            // SERVERBLOCK
  b[p++] = 1;                            // one port at this IP
  for (const x of [127, 0, 0, 1]) b[p++] = x;
  b.writeUInt16LE(LISTED, p); p += 2;
  b[p++] = 0;                            // end of blocks
  b[p++] = 2;                            // ENDSERVERLIST
  master.send(Buffer.concat([Buffer.from([0xff]), b]), r.port, r.address);
});
master.bind(MASTER, '127.0.0.1');

const config = path.join(TMP, 'servers.json');
fs.writeFileSync(config, JSON.stringify({ master: `127.0.0.1:${MASTER}`, masterServers: true, servers: [
  { addr: `127.0.0.1:${GAME}`, note: 'hidden one', unlisted: true },
] }));
const game = listener(GAME, true), listed = listener(LISTED, true), stray = listener(LISTED + 10, false);
const relay = spawn(process.execPath, [RELAY, '--host', '127.0.0.1', '--port', String(PORT), '--config', config, '--poll', '3600'], { stdio: ['ignore', 'pipe', 'pipe'] });
let relayLog = '';
relay.stdout.on('data', (d) => { relayLog += d; });
relay.stderr.on('data', (d) => { relayLog += d; });
await sleep(1200);
for (const s of [game, listed, stray]) s.got.length = 0;

try {
  console.log('== the master\'s list');
  check('the relay asked the master for its list', masterAsked >= 1);
  const c = await wsConnect();
  check('WebSocket opens', c.status === 101);
  wsSend(c, `127.0.0.1:${LISTED}`, raw(0, ...Buffer.from('3.2.1\0')));
  wsSend(c, `127.0.0.1:${GAME}`, raw(0, ...Buffer.from('3.2.1\0')));
  wsSend(c, `127.0.0.1:${LISTED + 10}`, raw(0, ...Buffer.from('3.2.1\0')));
  await sleep(300);
  check('a server on the master\'s list is reached', listed.got.length === 1);
  check('a config server is reached', game.got.length === 1);
  check('a port nobody lists is denied', stray.got.length === 0 && controls(c).some((m) => m.error === 'denied'));
  wsSend(c, `127.0.0.1:${LISTED}`, raw(199, 0, 0, 0));
  await sleep(200);
  check('the command filter still applies to master servers', listed.got.length === 1 && controls(c).some((m) => m.error === 'filtered'));
  c.sock.destroy();

  console.log('== unlisted');
  const j = await getJson('/servers');
  const hidden = j.servers.find((s) => s.addr === `127.0.0.1:${GAME}`);
  check('an unlisted config server is in /servers, marked unlisted', !!hidden && hidden.unlisted === true);
  check('master servers that never answered a query are left out', !j.servers.some((s) => s.addr === `127.0.0.1:${LISTED}`));
} finally {
  relay.kill();
  for (const s of [master, game, listed, stray]) s.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log(relayLog); process.exit(1); }
