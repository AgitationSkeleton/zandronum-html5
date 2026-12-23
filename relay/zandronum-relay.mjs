#!/usr/bin/env node
// Zandronum HTML5's relay: browsers cannot send UDP, so each browser opens a WebSocket here and
// the relay carries its Zandronum datagrams to the allow-listed game servers over UDP and back.
// Node 18+, no npm packages (the WebSocket server, RFC 6455, is below). Modelled on ShareDoom's
// relay/chocolate-relay.mjs; see relay/README.md.
//
//   node relay/zandronum-relay.mjs [options]          (--help)
//
// Every WebSocket gets its own UDP socket, so a server sees one ordinary client per browser, with
// the relay's IP and that socket's port.
//
// Frames (binary WebSocket messages, both ways), as ShareDoom's:
//   [n: u8][address: n bytes ASCII "host:port"][UDP payload]
//   Browser -> relay: send the payload to that address. Relay -> browser: a datagram from that
//   address, tagged with the address text the browser used. n = 0: a control message, JSON text:
//     relay -> browser  {"hello":{"maxPayload":8448,"session":"<token>","resumed":false}}   (on connect)
//                       {"error":"denied"|"rate"|"size"|"resolve"|"filtered","addr":"host:port"}
//
// Session resume (phones between Wi-Fi and mobile data): a WebSocket that drops without a close
// frame leaves its UDP socket here for --resume seconds (default 20). A new WebSocket to
// /?resume=<token> (the hello's session) gets that same socket back, so the game server never
// notices; its hello says "resumed":true (else it is a new session, "resumed":false). Datagrams
// that arrive meanwhile are kept (a few) and delivered on resume. A close frame ends it at once.
//
// HTTP: GET /servers -> JSON { now, relay, servers: [ ... ] } (the allow-listed servers, queried
//   by the relay itself every --poll seconds; see serverList()). GET /health -> "ok".
//
// Never an open proxy: destinations are only the servers in the config file (servers.json next
// to this file, or --config), plus, with "masterServers": true there, the servers the Zandronum
// master server lists. Datagrams must be Zandronum client commands (zandronum-proto.mjs
// clientCommand: no RCON, no launcher queries, no junk that would get the relay's IP ignored).

import http from 'node:http';
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  huffDecode, masterQuery, parseMasterPart, launcherQuery, parseServerInfo, Segments, SERVER_LAUNCHER,
  clientCommand, CLCC_ATTEMPTCONNECTION, CLC_QUIT, GAMEMODES, plainName, MASTER_DEFAULT,
} from './zandronum-proto.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSION = 'zandronum-relay 1';

// ---- options ---------------------------------------------------------------------------------
const DEFAULTS = {
  port: 8791,
  host: '0.0.0.0',
  config: path.join(HERE, 'servers.json'),
  poll: 20,                               // seconds between server queries (servers answer an IP once per 10 s)
  masterPoll: 300,                        // seconds between master list queries (0: never)
  origins: ['https://zandronum.viosarcade.xyz', 'https://doom.viosarcade.xyz', 'http://localhost:*', 'http://127.0.0.1:*', 'https://localhost', 'https://localhost:*', 'app://game'],
  allowNoOrigin: false,
  maxConns: 64,
  maxPerIp: 8,
  idle: 120,
  resume: 20,                             // seconds a dropped WebSocket's UDP socket waits for a resume
  pps: 200,                               // datagrams per second per connection to servers (burst x2)
  bps: 200000,                            // bytes per second per connection to servers (burst x2)
  trustProxy: false,
  verbose: false,
};
// Huffman's 0xFF + MAX_UDP_PACKET (8192), with room (multiplayer.md §4.3)
const MAX_PACKET = 8448;
const MAX_FRAME = 1 + 255 + MAX_PACKET;
const MAX_QUEUED = 8 << 20;               // bytes waiting for a browser: past half, datagrams dropped; past this, cut off

function parseArgs(argv) {
  const o = structuredClone(DEFAULTS);
  const list = (v) => String(v).split(',').map((s) => s.trim()).filter(Boolean);
  if (process.env.RELAY_PORT) o.port = Number(process.env.RELAY_PORT);
  if (process.env.RELAY_ORIGINS) o.origins = list(process.env.RELAY_ORIGINS);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => argv[++i];
    switch (a) {
      case '--port': o.port = Number(v()); break;
      case '--host': o.host = v(); break;
      case '--config': o.config = path.resolve(v()); break;
      case '--poll': o.poll = Number(v()); break;
      case '--master-poll': o.masterPoll = Number(v()); break;
      case '--origins': o.origins = list(v()); break;
      case '--add-origin': o.origins.push(...list(v())); break;
      case '--allow-no-origin': o.allowNoOrigin = true; break;
      case '--max-conns': o.maxConns = Number(v()); break;
      case '--max-per-ip': o.maxPerIp = Number(v()); break;
      case '--idle': o.idle = Number(v()); break;
      case '--resume': o.resume = Number(v()); break;
      case '--pps': o.pps = Number(v()); break;
      case '--bps': o.bps = Number(v()); break;
      case '--trust-proxy': o.trustProxy = true; break;
      case '--verbose': case '-v': o.verbose = true; break;
      case '--help': case '-h': console.log(HELP); process.exit(0); break;
      default: console.error(`unknown option ${a} (--help)`); process.exit(2);
    }
  }
  return o;
}

const HELP = `Zandronum HTML5 relay (WebSocket <-> UDP), ${VERSION}
  --port N            HTTP/WebSocket port (default 8791; env RELAY_PORT)
  --host ADDR         listen address (default 0.0.0.0; 127.0.0.1 behind cloudflared)
  --config FILE       the allow-listed servers (default servers.json next to this file;
                      copy servers.example.json to start)
  --poll S            seconds between server queries (default 20, at least 11)
  --master-poll S     seconds between master list queries (default 300, 0 = never)
  --origins O,...     allowed page origins (* matches a port); env RELAY_ORIGINS
  --add-origin O,...  more allowed origins
  --allow-no-origin   accept clients that send no Origin (not browsers; tests)
  --max-conns N       total WebSockets (default 64)
  --max-per-ip N      WebSockets per client IP (default 8: a few browser players from one place, splitscreen)
  --idle S            close after S seconds without a frame (default 120)
  --resume S          keep a dropped WebSocket's UDP socket S seconds for a resume (default 20, 0 = never)
  --pps N / --bps N   per-connection datagram / byte rate to servers (defaults 200 / 200000, burst x2)
  --trust-proxy       client IP from CF-Connecting-IP / X-Forwarded-For, from loopback peers only (cloudflared)
  --verbose           log every connection
Real player addresses (README.md): ZAN_RELAY_SECRET (env) or realip.secret next to the config.`;

const opt = parseArgs(process.argv.slice(2));
opt.poll = Math.max(11, opt.poll);
const log = (...a) => console.log(new Date().toISOString(), ...a);
const debug = (...a) => { if (opt.verbose) log(...a); };

// ---- the config file -------------------------------------------------------------------------
// { "master": "master.zandronum.com:15300",
//   "servers": [ { "addr": "host:port", "via": "lan-ip:port" (optional: where the relay sends),
//                  "realIpPort": N (optional: README "Real player addresses"), "note": "...",
//                  "unlisted": true (optional: reachable, but marked so the page does not list it) } ],
//   "masterServers": true (optional: every server on the master's list may be reached too),
//   "bannedIps": [ "1.2.3.4", ... ] }
let config = { master: MASTER_DEFAULT, servers: [], bannedIps: [], masterServers: false };
const MAX_MASTER_SERVERS = 1000;
let secret = null;
function loadConfig() {
  try {
    const c = JSON.parse(fs.readFileSync(opt.config, 'utf8'));
    config = { master: c.master ?? MASTER_DEFAULT, servers: Array.isArray(c.servers) ? c.servers : [], bannedIps: Array.isArray(c.bannedIps) ? c.bannedIps : [],
      masterServers: c.masterServers === true };
    log(`config ${opt.config}: ${config.servers.length} servers${config.masterServers ? ', and the master\'s list' : ''}`);
  } catch (e) {
    log(`config ${opt.config}: ${e.message}`);
  }
  secret = process.env.ZAN_RELAY_SECRET || null;
  const sf = path.join(path.dirname(opt.config), 'realip.secret');
  if (!secret && fs.existsSync(sf)) secret = fs.readFileSync(sf, 'utf8').trim() || null;
}
loadConfig();
// (edit the file and send SIGHUP, or restart)
process.on('SIGHUP', () => { loadConfig(); refresh().catch(() => {}); });

// ---- addresses -------------------------------------------------------------------------------
function splitAddr(s) {
  const m = /^\[?([^\]]+?)\]?:(\d{1,5})$/.exec(String(s || '').trim());
  if (!m) return null;
  const port = Number(m[2]);
  if (port < 1 || port > 65535) return null;
  return { host: m[1].toLowerCase(), port };
}
const keyOf = (ip, port) => `${ip}:${port}`;
const splitKey = (k) => ({ ip: k.slice(0, k.lastIndexOf(':')), port: Number(k.slice(k.lastIndexOf(':') + 1)) });

const dnsCache = new Map();
async function resolve(host) {
  if (net.isIPv4(host)) return host;
  const c = dnsCache.get(host);
  if (c && Date.now() - c.at < (c.ip ? 300000 : 30000)) {
    if (!c.ip) throw new Error('unresolved');
    return c.ip;
  }
  let ip = null;
  try { ip = (await dns.lookup(host, { family: 4 })).address; } finally { dnsCache.set(host, { ip, at: Date.now() }); }
  return ip;
}

// The allow-list, resolved: "ip:port" a browser may name -> the server entry
//   { addr (the config's text), key ("ip:port"), send ("ip:port" the relay sends to: via, or key),
//     names (Set of host names that are this server), realIpPort }
// sendKeys: "ip:port" the relay sends to -> the entry (replies come from there)
let targets = new Map();
let sendKeys = new Map();
let nameOk = new Set();      // host names in the config: only these are ever looked up for a browser
let masterKey = '';

async function refresh() {
  const t = new Map(), s = new Map(), names = new Set();
  for (const e of config.servers) {
    const a = splitAddr(e.addr);
    if (!a) { log('bad server address in config:', e.addr); continue; }
    if (!net.isIPv4(a.host)) names.add(a.host);
    let ip;
    try { ip = await resolve(a.host); } catch (err) { debug('resolve failed', e.addr); continue; }
    const via = e.via ? splitAddr(e.via) : null;
    let send = keyOf(ip, a.port);
    if (via) { try { send = keyOf(await resolve(via.host), via.port); } catch (err) { debug('resolve failed', e.via); } }
    const entry = { addr: e.addr, key: keyOf(ip, a.port), send, realIpPort: Number(e.realIpPort) || 0, note: e.note || '', unlisted: e.unlisted === true };
    t.set(entry.key, entry);
    s.set(send, entry);
  }
  // the master's list (masterServers): plain "ip:port" entries after the config's own
  if (config.masterServers && config.master) {
    for (const k of masterListed) {
      if (t.size >= config.servers.length + MAX_MASTER_SERVERS) break;
      if (t.has(k) || s.has(k)) continue;
      const entry = { addr: k, key: k, send: k, realIpPort: 0, note: '', unlisted: false, fromMaster: true };
      t.set(k, entry);
      s.set(k, entry);
    }
  }
  targets = t; sendKeys = s; nameOk = names;
  if (config.master) {
    const m = splitAddr(config.master);
    try { masterKey = m ? keyOf(await resolve(m.host), m.port) : ''; } catch (e) { masterKey = ''; }
  } else masterKey = '';
}

// ---- polling: the servers' info, the master list -------------------------------------------
const info = new Map();        // entry.key -> { ...parseServerInfo, ping, lastSeen, error }
const pending = new Map();     // send key -> { at, segs }
let masterListed = new Set();  // "ip:port" on the master's latest list
let masterAt = 0, masterParts = null;

const pollSock = dgram.createSocket('udp4');
pollSock.on('error', (e) => log('poll socket error', e.message));
pollSock.on('message', (msg, rinfo) => {
  const k = keyOf(rinfo.address, rinfo.port);
  if (k === masterKey) { masterReply(msg); return; }
  const entry = sendKeys.get(k), p = pending.get(k);
  if (!entry || !p) return;
  const d = huffDecode(msg);
  if (!d || d.length < 4) return;
  const code = new DataView(d.buffer, d.byteOffset, d.byteLength).getInt32(0, true);
  let s = null;
  if (code === SERVER_LAUNCHER.SEGMENTED) {
    const body = p.segs.feed(d);
    if (body) s = parseServerInfo(body, true);
  } else s = parseServerInfo(d);
  if (!s) return;
  pending.delete(k);
  const old = info.get(entry.key) || {};
  if (s.error) { info.set(entry.key, { ...old, error: s.error, lastTry: Date.now() }); return; }
  info.set(entry.key, { ...s, ping: Date.now() - p.at, lastSeen: Date.now(), lastTry: Date.now(), error: null });
});

function pollServers() {
  let i = 0;
  // spread over most of a poll period (a long master list), at most 50 ms apart
  const gap = Math.max(5, Math.min(50, Math.floor(opt.poll * 800 / Math.max(1, targets.size))));
  for (const entry of targets.values()) {
    const { ip, port } = splitKey(entry.send);
    setTimeout(() => {
      const t = Date.now();
      pending.set(entry.send, { at: t, segs: new Segments() });
      pollSock.send(launcherQuery(t & 0x7fffffff), port, ip);
    }, gap * i++);
  }
  for (const [k, p] of pending) if (Date.now() - p.at > 10000) pending.delete(k);
}

function masterReply(msg) {
  if (!masterParts || Date.now() - masterAt > 10000) return;
  const part = parseMasterPart(msg);
  if (!part) return;
  if (part.code !== 6) { debug('master answered', part.code); masterParts = null; return; }
  masterParts.parts.set(part.part, part.servers);
  if (part.last) masterParts.total = part.part + 1;
  if (masterParts.total && masterParts.parts.size >= masterParts.total) {
    masterListed = new Set([...masterParts.parts.values()].flat());
    debug(`master lists ${masterListed.size} servers`);
    masterParts = null;
    if (config.masterServers) refresh().catch(() => {});
  }
}

function pollMaster() {
  if (!masterKey) return;
  const { ip, port } = splitKey(masterKey);
  masterAt = Date.now();
  masterParts = { parts: new Map(), total: 0 };
  pollSock.send(masterQuery(), port, ip);
}

/** The page's server list: the allow-listed servers, in config order, then (masterServers) the
 * master's servers that answer. */
function serverList() {
  const now = Date.now();
  const servers = [];
  const byAddr = new Map([...targets.values()].map((t) => [t.addr, t]));
  const fromMaster = [...targets.values()].filter((t) => t.fromMaster);
  for (const e of [...config.servers, ...fromMaster]) {
    const entry = byAddr.get(e.addr);
    const s = entry && info.get(entry.key);
    const up = !!(s && s.lastSeen && now - s.lastSeen < opt.poll * 3000 + 5000);
    if (e.fromMaster && !up) continue;
    const players = up ? s.players || [] : [];
    servers.push({
      addr: e.addr, note: e.note || '', online: up, error: s?.error || null,
      ...(e.unlisted === true ? { unlisted: true } : {}),
      listed: entry ? masterListed.has(entry.key) : false,
      name: up ? plainName(s.name || '') : null, rawName: up ? s.name : null, url: up ? s.url || '' : '',
      map: up ? s.map : null, iwad: up ? s.iwad : null,
      pwads: up ? s.pwads || [] : [], deh: up ? s.deh || [] : [],
      mode: up && s.mode != null ? GAMEMODES[s.mode] || String(s.mode) : null,
      modeName: up ? s.modeName || null : null, modeShort: up ? s.modeShort || null : null,
      instagib: up ? !!s.instagib : false, buckshot: up ? !!s.buckshot : false,
      skill: up ? s.skill : null, botSkill: up ? s.botSkill : null,
      limits: up ? { frag: s.fragLimit, time: s.timeLimit, timeLeft: s.timeLeft ?? null, duel: s.duelLimit, point: s.pointLimit, win: s.winLimit } : null,
      players: players.map((p) => ({ name: p.name, score: p.score, ping: p.ping, spectator: p.spectator, bot: p.bot, team: p.team ?? null, minutes: p.minutes })),
      numPlayers: players.length, humans: players.filter((p) => !p.bot).length, bots: players.filter((p) => p.bot).length,
      spectators: players.filter((p) => p.spectator).length,
      maxClients: up ? s.maxClients : null, maxPlayers: up ? s.maxPlayers : null,
      password: up ? !!s.password : false, joinPassword: up ? !!s.joinPassword : false,
      version: up ? String(s.version || '').split(' ')[0] : null, versionFull: up ? s.version : null,
      testing: up ? !!s.testing : false, country: up ? s.country || null : null,
      ping: up ? s.ping : null, lastSeen: s?.lastSeen || null,
    });
  }
  return { now, relay: VERSION, servers };
}

// ---- real player addresses (README.md "Real player addresses") ------------------------------
// When a server's entry has realIpPort and the relay has a secret, the relay tells that server,
// from the player's own relay socket, who the player really is: a datagram to the server's host
// on realIpPort (NOT its game port: a release server would ignore the relay's whole IP for 10 s on
// a datagram it does not know). Release servers listen on no such port, so nothing changes there;
// a patched server pairs (relay IP, source port) with the player's address.
//   "ZHRIP1"  u8 family (4|6)  4|16 bytes address  u32 unix time (big-endian)  16 bytes HMAC-SHA256(secret, all before)
function realIpNotice(clientIp) {
  const fam = net.isIPv4(clientIp) ? 4 : net.isIPv6(clientIp) ? 6 : 0;
  if (!fam || !secret) return null;
  const addr = fam === 4 ? Buffer.from(clientIp.split('.').map(Number)) : ipv6Bytes(clientIp);
  const head = Buffer.concat([Buffer.from('ZHRIP1'), Buffer.from([fam]), addr, Buffer.alloc(4)]);
  head.writeUInt32BE(Math.floor(Date.now() / 1000) >>> 0, head.length - 4);
  const mac = crypto.createHmac('sha256', secret).update(head).digest().subarray(0, 16);
  return Buffer.concat([head, mac]);
}
function ipv6Bytes(ip) {
  const [h, t = ''] = ip.split('::');
  const hs = h ? h.split(':') : [], ts = t ? t.split(':') : [];
  const all = [...hs, ...Array(Math.max(0, 8 - hs.length - ts.length)).fill('0'), ...ts];
  const b = Buffer.alloc(16);
  all.slice(0, 8).forEach((x, i) => b.writeUInt16BE(parseInt(x, 16) || 0, 2 * i));
  return b;
}

// ---- origins ---------------------------------------------------------------------------------
function originOk(origin) {
  if (!origin) return opt.allowNoOrigin;
  return opt.origins.some((o) => {
    if (o === '*') return true;
    if (o.endsWith(':*')) return origin.startsWith(o.slice(0, -1)) && /^\d+$/.test(origin.slice(o.length - 1));
    return origin === o;
  });
}

// ---- HTTP ------------------------------------------------------------------------------------
const httpServer = http.createServer({ headersTimeout: 10000, requestTimeout: 15000, connectionsCheckingInterval: 2000, maxHeaderSize: 8192 }, (req, res) => {
  const origin = req.headers.origin;
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (origin && originOk(origin)) { headers['Access-Control-Allow-Origin'] = origin; headers.Vary = 'Origin'; }
  const p = (req.url || '/').split('?')[0];
  if (req.method === 'OPTIONS') { res.writeHead(204, { ...headers, 'Access-Control-Allow-Methods': 'GET' }); res.end(); return; }
  if (req.method === 'GET' && p === '/servers') {
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(serverList()));
    return;
  }
  if (req.method === 'GET' && p === '/health') {
    res.writeHead(200, { ...headers, 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }
  res.writeHead(404, { ...headers, 'Content-Type': 'text/plain' });
  res.end('not found');
});

// ---- WebSocket (RFC 6455) --------------------------------------------------------------------
const conns = new Set();
const perIp = new Map();
const sessions = new Map();         // resume token -> Conn (parked ones wait here for a new WebSocket)
let nextId = 1;

const isLoopback = (a) => /^(127\.|::1$|::ffff:127\.)/.test(String(a || ''));
function plainIp(ip) {
  ip = String(ip || '?').trim();
  return ip.startsWith('::ffff:') && net.isIPv4(ip.slice(7)) ? ip.slice(7) : ip;
}
/** The per-IP cap's key: an IPv4 address, or an IPv6 /64. */
function ipKey(ip) {
  ip = plainIp(ip);
  if (!net.isIPv6(ip)) return ip;
  const b = ipv6Bytes(ip);
  return [0, 2, 4, 6].map((i) => b.readUInt16BE(i).toString(16)).join(':') + '::/64';
}
function clientIp(req) {
  const peer = req.socket.remoteAddress || '?';
  if (opt.trustProxy && isLoopback(peer)) {
    const h = String(req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0]).trim();
    if (net.isIP(h)) return plainIp(h);
  }
  return plainIp(peer);
}

httpServer.on('upgrade', (req, socket) => {
  socket.on('error', () => socket.destroy());
  const refuse = (code, text) => socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  const ip = clientIp(req), key = ipKey(ip);
  const [p, query = ''] = (req.url || '/').split('?');
  if (p !== '/' && p !== '/ws') return refuse(404, 'Not Found');
  if (String(req.headers.upgrade).toLowerCase() !== 'websocket' || !req.headers['sec-websocket-key']) return refuse(400, 'Bad Request');
  if (!originOk(req.headers.origin)) { debug('origin refused', req.headers.origin); return refuse(403, 'Forbidden'); }
  if (config.bannedIps.includes(ip)) { log('banned client refused', ip); return refuse(403, 'Forbidden'); }
  // a dropped session taken up again (its token: 128 random bits; the address may have changed)
  const token = new URLSearchParams(query).get('resume');
  const parked = token && sessions.get(token);
  if ((perIp.get(key) || 0) >= opt.maxPerIp || (!parked && conns.size >= opt.maxConns)) return refuse(503, 'Busy');
  const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);
  if (parked && parked.parked) parked.resume(socket, ip, key);
  else new Conn(socket, ip, key);
});

class Conn {
  constructor(socket, ip, key) {
    this.id = nextId++;
    this.token = crypto.randomBytes(16).toString('hex');
    sessions.set(this.token, this);
    this.held = [];                // datagrams for the browser while its WebSocket is gone (parked)
    this.names = new Map();        // send key -> Set of address texts the browser used
    this.sentTo = new Set();       // send keys this connection has sent to (replies only from those)
    this.realIpAt = new Map();     // entry.key -> when the last real-address notice went
    this.tokens = { p: opt.pps * 2, b: opt.bps * 2, at: Date.now() };
    this.lastFrame = Date.now();
    this.closed = false;
    conns.add(this);
    this.udp = dgram.createSocket('udp4');
    this.udp.on('message', (msg, rinfo) => this.fromUdp(msg, rinfo));
    this.udp.on('error', (e) => { debug('udp error', e.message); this.close(1011); });
    this.udp.bind(0);
    this.timer = setInterval(() => this.tick(), 10000);
    this.attach(socket, ip, key, false);
    debug(`+ #${this.id} ${ip} (${conns.size})`);
  }

  /** A WebSocket for this session: the first, or a resumed one. */
  attach(socket, ip, key, resumed) {
    this.socket = socket;
    this.ip = ip;
    this.key = key;
    this.buf = Buffer.alloc(0);
    this.frag = null;
    this.parked = false;
    this.lastFrame = Date.now();
    perIp.set(key, (perIp.get(key) || 0) + 1);
    socket.on('data', (d) => { if (this.socket === socket) this.data(d); });
    for (const ev of ['end', 'close', 'error']) socket.on(ev, () => { if (this.socket === socket) this.lost(); });
    this.control({ hello: { maxPayload: MAX_PACKET, relay: VERSION, session: this.token, resumed } });
    if (resumed) for (const f of this.held.splice(0)) this.sendFrame(0x2, f);
  }

  resume(socket, ip, key) {
    clearTimeout(this.parkTimer);
    log(`#${this.id} resumed from ${ip}`);
    this.attach(socket, ip, key, true);
  }

  /** The WebSocket dropped without a close frame: keep the UDP socket a while for a resume. */
  lost() {
    if (this.gone || this.parked) return;
    if (this.closed || !opt.resume) { this.cleanup(); return; }
    this.parked = true;
    this.unsocket();
    debug(`~ #${this.id} parked`);
    this.parkTimer = setTimeout(() => { if (this.parked) this.cleanup(); }, opt.resume * 1000);
  }

  /** Let go of the current WebSocket (the session may live on). */
  unsocket() {
    const s = this.socket;
    if (!s) return;
    this.socket = null;
    const n = (perIp.get(this.key) || 1) - 1;
    if (n > 0) perIp.set(this.key, n); else perIp.delete(this.key);
    try { s.destroy(); } catch (e) { /* gone */ }
  }

  tick() {
    if (this.parked) return;
    if (Date.now() - this.lastFrame > opt.idle * 1000) { this.close(1000); return; }
    this.sendFrame(0x9, Buffer.alloc(0));
  }

  data(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    if (this.buf.length > MAX_FRAME * 4) { this.close(1009); return; }
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = b[0] & 0x80, op = b[0] & 0x0f, masked = b[1] & 0x80;
      let len = b[1] & 0x7f, p = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); p = 4; }
      else if (len === 127) { this.close(1009); return; }
      if (!masked || (b[0] & 0x70)) { this.close(1002); return; }
      if (op >= 0x8 && (!fin || len > 125)) { this.close(1002); return; }
      if (len > MAX_FRAME) { this.close(1009); return; }
      if (b.length < p + 4 + len) return;
      const mask = b.subarray(p, p + 4);
      const payload = Buffer.from(b.subarray(p + 4, p + 4 + len));
      for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
      this.buf = b.subarray(p + 4 + len);
      this.lastFrame = Date.now();
      if (op === 0x8) { this.close(1000); return; }
      if (op === 0x9) { if (this.rateOk(0)) this.sendFrame(0xA, payload); continue; }
      if (op === 0xA) continue;
      if (op === 0x1 || op === 0x2 || op === 0x0) {
        if ((op === 0x0) !== !!this.frag) { this.close(1002); return; }
        const msg = op === 0x0 ? Buffer.concat([this.frag.msg, payload]) : payload;
        const text = op === 0x0 ? this.frag.text : op === 0x1;
        if (msg.length > MAX_FRAME) { this.close(1009); return; }
        if (!fin) { this.frag = { msg, text }; continue; }
        this.frag = null;
        if (!text) this.fromBrowser(msg).catch((e) => debug('send failed', e.message));
        continue;
      }
      this.close(1003);
      return;
    }
  }

  control(obj) {
    this.sendFrame(0x2, Buffer.concat([Buffer.from([0]), Buffer.from(JSON.stringify(obj))]));
  }

  rateOk(bytes) {
    const t = this.tokens, now = Date.now(), dt = (now - t.at) / 1000;
    t.at = now;
    t.p = Math.min(opt.pps * 2, t.p + dt * opt.pps);
    t.b = Math.min(opt.bps * 2, t.b + dt * opt.bps);
    if (t.p < 1 || t.b < bytes) return false;
    t.p -= 1; t.b -= bytes;
    return true;
  }

  async fromBrowser(msg) {
    if (msg.length < 1) return;
    const n = msg[0];
    if (!n || msg.length < 1 + n) return;
    const text = msg.toString('latin1', 1, 1 + n);
    const payload = msg.subarray(1 + n);
    if (!payload.length || payload.length > MAX_PACKET) { this.control({ error: 'size', addr: text }); return; }
    if (!this.rateOk(payload.length)) { if (!this.rateWarned) this.control({ error: 'rate', addr: text }); this.rateWarned = true; return; }
    this.rateWarned = false;
    const a = splitAddr(text);
    if (!a) { this.control({ error: 'resolve', addr: text }); return; }
    if (!net.isIPv4(a.host) && !nameOk.has(a.host)) { this.control({ error: 'denied', addr: text }); return; }
    let ip;
    try { ip = await resolve(a.host); } catch (e) { this.control({ error: 'resolve', addr: text }); return; }
    const entry = targets.get(keyOf(ip, a.port));
    if (!entry) { this.control({ error: 'denied', addr: text }); return; }
    const cmd = clientCommand(payload, info.get(entry.key)?.version || null);
    if (cmd < 0) { this.control({ error: 'filtered', addr: text }); debug(`#${this.id} filtered a datagram to ${entry.addr}`); return; }
    if (cmd === CLCC_ATTEMPTCONNECTION && !this.sentTo.has(entry.send)) log(`#${this.id} ${this.ip} connects to ${entry.addr}`);
    if (cmd === CLC_QUIT) debug(`#${this.id} ${this.ip} leaves ${entry.addr}`);
    if (!this.names.has(entry.send)) this.names.set(entry.send, new Set());
    const names = this.names.get(entry.send);
    if (!names.has(text) && names.size < 8) names.add(text);
    this.sentTo.add(entry.send);
    if (this.closed || this.parked) return;
    const to = splitKey(entry.send);
    this.maybeRealIp(entry, to.ip);
    this.udp.send(payload, to.port, to.ip);
  }

  maybeRealIp(entry, ip) {
    if (!entry.realIpPort || !secret) return;
    const last = this.realIpAt.get(entry.key) || 0;
    if (Date.now() - last < 30000) return;
    const notice = realIpNotice(this.ip);
    if (!notice) return;
    this.realIpAt.set(entry.key, Date.now());
    this.udp.send(notice, entry.realIpPort, ip);
  }

  fromUdp(msg, rinfo) {
    const k = keyOf(rinfo.address, rinfo.port);
    if (!this.sentTo.has(k) || msg.length > MAX_PACKET) return;
    if (this.socket && this.socket.writableLength > MAX_QUEUED / 2) return;
    for (const text of this.names.get(k) || []) {
      const name = Buffer.from(text, 'latin1');
      const f = Buffer.concat([Buffer.from([name.length]), name, msg]);
      if (this.parked) { if (this.held.length < 64) this.held.push(f); } else this.sendFrame(0x2, f);
    }
  }

  sendFrame(op, payload) {
    if (this.closed || !this.socket) return;
    if (this.socket.writableLength > MAX_QUEUED) { this.cleanup(); return; }
    const len = payload.length;
    const head = len < 126 ? Buffer.from([0x80 | op, len]) : Buffer.from([0x80 | op, 126, len >> 8, len & 255]);
    this.socket.write(Buffer.concat([head, payload]));
  }

  close(code) {
    if (this.closed) return;
    const p = Buffer.alloc(2);
    p.writeUInt16BE(code, 0);
    this.sendFrame(0x8, p);
    this.closed = true;
    this.socket?.end();
    this.cleanup();
  }

  cleanup() {
    if (this.gone) return;
    this.gone = true;
    this.closed = true;
    this.parked = false;
    clearInterval(this.timer);
    clearTimeout(this.parkTimer);
    try { this.udp.close(); } catch (e) { /* closed */ }
    conns.delete(this);
    sessions.delete(this.token);
    this.unsocket();
    debug(`- #${this.id} ${this.ip} (${conns.size})`);
  }
}

// ---- start -----------------------------------------------------------------------------------
httpServer.listen(opt.port, opt.host, () => {
  log(`${VERSION} on ${opt.host}:${opt.port}; ${config.servers.length} servers; master ${config.master || 'none'}; real addresses ${secret ? 'on' : 'off'}`);
});
pollSock.bind(0, async () => {
  await refresh().catch((e) => log('refresh failed', e.message));
  pollServers();
  pollMaster();
  setInterval(() => { refresh().then(pollServers).catch((e) => log('poll failed', e.message)); }, opt.poll * 1000);
  if (opt.masterPoll > 0) setInterval(pollMaster, opt.masterPoll * 1000);
});
const stop = () => { for (const c of conns) c.close(1001); httpServer.close(); pollSock.close(); setTimeout(() => process.exit(0), 200); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
