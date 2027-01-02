// An online room: the lobby where up to 16 players gather, and the pipe their Zandronum game runs
// through. One Durable Object per room, named by its code. ShareDoom's rooms (server/src/room.js)
// with ShareQuake's relay, on Zandronum's own netcode (docs/research/rooms.md):
//
// The game is Zandronum's. The host's page runs the server (src/net/local.js, as a LAN host does)
// and plays on it as a seat; everyone else joins it as an ordinary client. The room only carries
// their datagrams, as binary WebSocket messages on each member's one socket:
//   from the host:    [to peer][datagram]                      -> that member gets [0][datagram]
//                     [0xFE][n] n x ([to peer][len lo][len hi][datagram])   (one tic's, batched)
//   from the others:  [0][datagram]                            -> the host gets [their peer][datagram]
// A member's peer (1..250) is theirs for as long as they are in the room: a connection that drops
// and comes back (within the grace, with the same token) keeps it, so the host's server sees the same
// address (10.77.1.<peer>:10667) and Zandronum never notices. Datagrams flow only during a game, and
// only to and from members in it.
//
// JSON messages from the page:
//   hello {name, token, password}   first, always (the room's maker: the hostToken POST /rooms gave)
//   chat {text}  ready {ready}  rtt {rtt}  leave {}
//   joingame {}  leavegame {}       a member in the lobby during a game: into it; out of it
//   settings {name?, settings?, readyUp?, late?}  access {access, password}  kick {member}    (the host)
//   start {files}  ended {}                                                                    (the host)
// The text "ping" is answered "pong" without waking the room (the pages ping every 5 s). A member
// quiet for half of SILENT_MS is sent "hb", which a page answers with a ping: a page in a hidden tab
// (its timers run once a minute) stays in by answering, a socket nobody is behind does not.
// From the room:
//   welcome {you, peer, room}  room {room}  notice {text}  chat {from, name, text}
//   start {settings, files, dropin}   into the game: the host's server, over this socket
//   ended {reason}                    the game is over (reason: 'host' ended it, 'host-left')
//   host {member, name}               the host left: this member hosts the room now (no game: the
//                                     old host's server went with them; the new host may start one)
//   error {reason}  kicked {}  bye {reason}
// Close codes: 4001 password, 4002 full, 4003 kicked/banned, 4004 silent, 4005 replaced, 4007 rate
// (too many messages, or wrong passwords), 4008 no hello in time (or too many waiting), 4009 the
// room's host has not come in yet.
//
// Ghosts (rooms listed after everyone had gone) are what ShareDoom and ShareQuake learned about:
//   - the WebSocket Hibernation API: the room's state is in storage, every socket's member in its
//     attachment, so an object evicted while idle wakes whole;
//   - timers are one alarm (every ALARM_MS), never setInterval: members silent for SILENT_MS are
//     dropped (a tab killed, a laptop asleep: sockets that never closed), a host in a game after
//     HOST_SILENT_MS; dropped connections keep their place GRACE_MS (the host's HOST_GRACE_MS);
//     a room nobody came into closes after EMPTY_MS;
//   - the room is listed only while its host is connected (lobby.js also asks rooms it has not
//     heard from); closing tells the Lobby first.

import { DurableObject } from 'cloudflare:workers';
import { json, allowedOrigin, sha256Hex, cleanName, clientIp, ipKey, visible } from './http.js';
import { cleanSettings, cleanFiles, DEFAULT_SETTINGS } from './catalog.js';

const CODE_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;
const MAX_MEMBERS = 16;
const MAX_PEER = 250;
const BATCH = 0xfe;
const MAX_DATAGRAM = 8192;
const MAX_FRAME = 65536;
const MAX_JSON = 16384;
const CHAT_MAX = 120;
const JSON_PER_S = 20;
const FRAMES_PER_S = 120;          // a member's datagrams a second (Zandronum clients send 35, plus retries);
                                   // the host's: this per member in the game
const MAX_WAITING = 16;
const PASS_FAILS_IP = 5, PASS_FAILS_ROOM = 30, PASS_WINDOW_MS = 60000;
const MAX_BANNED = 64;
const ACCESS = ['public', 'password', 'invite'];

// Timings (ms). ROOM_TIMING=fast (tests only: wrangler dev --var) divides them all by 10.
const TIMING = {
  ALARM_MS: 5000, HELLO_MS: 10000, SILENT_MS: 50000, HOST_SILENT_MS: 15000, GRACE_MS: 20000,
  HOST_GRACE_MS: 15000, EMPTY_MS: 60000, HEARTBEAT_MS: 10000,
};
const timing = (env) => (env.ROOM_TIMING === 'fast' ? Object.fromEntries(Object.entries(TIMING).map(([k, v]) => [k, v / 10])) : TIMING);

export function newCode() {
  const b = crypto.getRandomValues(new Uint8Array(6));
  return [...b].map((x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
}
const randomId = (n = 8) => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
const lobbyOf = (env) => env.LOBBY.get(env.LOBBY.idFromName('global'));

/**
 * POST /rooms {name, access, password, settings, readyUp, late} -> {code, hostToken}
 * GET  /rooms/<CODE>      -> the room's public info (or 404)
 * GET  /rooms/<CODE>/ws   -> a member's WebSocket
 */
export async function handleRooms(request, env, url) {
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length === 1 && request.method === 'POST') {
    if (!allowedOrigin(env, request.headers.get('Origin'))) return json(env, request, { error: 'origin' }, 403);
    if (!(await lobbyOf(env).allowMake(ipKey(clientIp(request))))) return json(env, request, { error: 'rate', message: 'Too many rooms made: try again in a few minutes.' }, 429);
    let body = {};
    try { body = JSON.parse((await request.text()).slice(0, MAX_JSON)); } catch { /* defaults */ }
    for (let tries = 0; tries < 6; tries++) {
      const code = newCode();
      const res = await env.ROOM.get(env.ROOM.idFromName(code)).init(code, body && typeof body === 'object' ? body : {});
      if (res.ok) return json(env, request, { code, hostToken: res.hostToken });
    }
    return json(env, request, { error: 'busy' }, 503);
  }
  const code = String(parts[1] || '').toUpperCase();
  if (!CODE_RE.test(code)) return json(env, request, { error: 'not found' }, 404);
  const stub = env.ROOM.get(env.ROOM.idFromName(code));
  if (parts[2] === 'ws' && parts.length === 3) {
    if (request.headers.get('Upgrade') !== 'websocket') return json(env, request, { error: 'expected a WebSocket' }, 426);
    if (!allowedOrigin(env, request.headers.get('Origin'))) return new Response('origin', { status: 403 });
    return stub.fetch(request);
  }
  if (parts.length === 2 && (request.method === 'GET' || request.method === 'HEAD')) {
    const info = await stub.info();
    return json(env, request, info.exists ? info : { exists: false }, info.exists ? 200 : 404);
  }
  return json(env, request, { error: 'not found' }, 404);
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.T = timing(env);
    this.room = null;
    this.members = new Map();       // id -> member (see hello); its socket in this.sockets
    this.sockets = new Map();       // member id -> WebSocket
    this.passFails = new Map();     // address -> [times of wrong passwords] ('' : the whole room)
    this.rates = new Map();         // member id -> { s, json, frames } (this second's messages)
    // (pings are answered without waking the room; a member's last one counts as hearing from them)
    try { ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')); } catch { /* older runtime */ }
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get(['room', 'members']);
      this.room = saved.get('room') || null;
      const now = Date.now();
      for (const m of saved.get('members') || []) this.members.set(m.id, { ...m, heard: now });
      for (const ws of ctx.getWebSockets()) {
        const a = ws.deserializeAttachment() || {};
        if (a.id && this.members.has(a.id)) this.sockets.set(a.id, ws);
      }
      // (a member whose socket did not survive the eviction: disconnected, in their grace)
      for (const m of this.members.values()) if (m.connected && !this.sockets.has(m.id)) { m.connected = false; m.goneAt = now; }
      this.indexPeers();
    });
  }

  // ---- made by the Worker -----------------------------------------------------------------------
  async init(code, opts) {
    if (this.room) return { ok: false };
    const access = ACCESS.includes(opts.access) ? opts.access : 'public';
    const hostToken = randomId(24);
    this.room = {
      code,
      name: cleanName(opts.name, 32) || 'Zandronum game',
      access,
      passHash: access === 'password' && opts.password ? await sha256Hex(code + '|' + String(opts.password).slice(0, 64)) : null,
      hostToken,
      created: Date.now(),
      host: null,
      inGame: false,
      settings: cleanSettings(opts.settings, DEFAULT_SETTINGS),
      files: null,
      readyUp: opts.readyUp !== false,
      late: opts.late !== false,
      banned: [],
      nextPeer: 1,
      games: 0,
      version: 0,
      emptySince: Date.now(),
      lastTold: 0,
    };
    await this.save();
    await this.ctx.storage.setAlarm(Date.now() + this.T.ALARM_MS);
    return { ok: true, hostToken };
  }

  async info() {
    const r = this.room;
    if (!r) return { exists: false };
    const host = this.members.get(r.host);
    return {
      exists: true, code: r.code, name: r.name, access: r.access, inGame: r.inGame, hostName: host?.name || '',
      players: this.members.size, maxPlayers: r.settings.maxPlayers, bots: r.settings.bots, game: this.gameLine(),
      // (the Lobby lists a room only while this is true: its host is in it, connected)
      listed: !!(host && host.connected && r.access !== 'invite'),
    };
  }

  gameLine() {
    const s = this.room.settings;
    return { title: s.title, mod: s.modTitle, mode: s.mode, map: s.map };
  }

  // ---- storage ----------------------------------------------------------------------------------
  async save() {
    if (!this.room) return;
    const members = [...this.members.values()].map(({ chat, ...m }) => ({ ...m, chat: (chat || []).slice(-5) }));
    await this.ctx.storage.put({ room: this.room, members });
  }

  indexPeers() {
    this.byPeer = new Map([...this.members.values()].map((m) => [m.peer, m]));
  }

  // ---- connections ------------------------------------------------------------------------------
  async fetch(request) {
    if (!this.room) return new Response('no such room', { status: 404 });
    const pair = new WebSocketPair();
    const [client, ws] = Object.values(pair);
    const waiting = this.ctx.getWebSockets().filter((w) => (w.deserializeAttachment() || {}).pending).length;
    this.ctx.acceptWebSocket(ws);
    if (waiting >= MAX_WAITING) {
      ws.close(4008, 'busy');
      return new Response(null, { status: 101, webSocket: client });
    }
    ws.serializeAttachment({ pending: true, at: Date.now(), ip: ipKey(clientIp(request)) });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, data) {
    if (!this.room) { try { ws.close(4000, 'closed'); } catch { /* gone */ } return; }
    const a = ws.deserializeAttachment() || {};
    const mem = a.id ? this.members.get(a.id) : null;
    if (mem && this.sockets.get(mem.id) !== ws) return;           // (a replaced connection)
    if (typeof data !== 'string') {
      if (mem) this.frame(mem, ws, new Uint8Array(data));
      return;
    }
    if (data.length > MAX_JSON) return;
    if (mem) {
      mem.heard = Date.now();
      if (!this.allow(mem, ws, 'json')) return;
    } else if (!this.allowWaiting(ws, a)) return;
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (!m || typeof m !== 'object' || typeof m.type !== 'string') return;
    try {
      if (!mem) {
        if (m.type === 'hello') await this.hello(ws, a, m);
        else this.send(ws, { type: 'error', reason: 'hello first' });
        return;
      }
      await this.onMessage(mem, ws, m);
    } catch (e) {
      console.error(e);
      this.send(ws, { type: 'error', reason: 'server' });
    }
  }

  async webSocketClose(ws, code, reason) {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code, reason); } catch { /* closed */ }
    this.closed(ws);
  }

  async webSocketError(ws) { this.closed(ws); }

  closed(ws) {
    const a = ws.deserializeAttachment() || {};
    const mem = a.id ? this.members.get(a.id) : null;
    if (!mem || this.sockets.get(mem.id) !== ws || !this.room) return;
    this.sockets.delete(mem.id);
    mem.connected = false;
    mem.goneAt = Date.now();
    this.changed();
  }

  // Per-second budgets. JSON and a member's datagrams over theirs are dropped; three times over in a
  // second closes the socket (4007).
  allow(mem, ws, kind, n = 1) {
    const s = Math.floor(Date.now() / 1000);
    let r = this.rates.get(mem.id);
    if (!r || r.s !== s) { r = { s, json: 0, frames: 0 }; this.rates.set(mem.id, r); }
    r[kind] += n;
    const budget = kind === 'json' ? JSON_PER_S
      : mem.id === this.room.host ? FRAMES_PER_S * Math.max(1, [...this.members.values()].filter((x) => x.playing && x.id !== mem.id).length) : FRAMES_PER_S;
    if (r[kind] > budget * 3) { try { ws.close(4007, 'rate'); } catch { /* gone */ } return false; }
    return r[kind] <= budget;
  }

  allowWaiting(ws, a) {
    a.n = (a.n || 0) + 1;
    ws.serializeAttachment(a);
    if (a.n > 5) { try { ws.close(4007, 'rate'); } catch { /* gone */ } return false; }
    return true;
  }

  send(ws, m) {
    if (!ws) return;
    try { ws.send(JSON.stringify(m)); } catch { /* gone: its close will come */ }
  }

  broadcast(m, except = null) {
    const s = JSON.stringify(m);
    for (const [id, ws] of this.sockets) if (id !== except) try { ws.send(s); } catch { /* gone */ }
  }

  notice(text) { this.broadcast({ type: 'notice', text }); }

  // The room as the pages see it (no tokens, no password, no addresses).
  view() {
    const r = this.room;
    return {
      code: r.code, name: r.name, access: r.access, host: r.host, inGame: r.inGame, readyUp: r.readyUp, late: r.late,
      settings: r.settings, files: r.inGame ? r.files : null, maxPlayers: r.settings.maxPlayers, version: r.version,
      members: [...this.members.values()].sort((a, b) => (a.id === r.host ? -1 : b.id === r.host ? 1 : a.joined - b.joined)).map((m) => ({
        id: m.id, name: m.name, peer: m.peer, ready: m.id === r.host || !!m.ready, connected: !!m.connected,
        playing: !!m.playing, rtt: m.rtt || 0, host: m.id === r.host,
      })),
    };
  }

  changed() {
    if (!this.room) return;
    this.room.version++;
    this.indexPeers();
    this.broadcast({ type: 'room', room: this.view() });
    this.tellLobby();
    this.ctx.waitUntil(this.save());
  }

  // ---- hello ------------------------------------------------------------------------------------
  passFailures(key, add) {
    const now = Date.now();
    const times = (this.passFails.get(key) || []).filter((t) => now - t < PASS_WINDOW_MS);
    if (add) times.push(now);
    if (times.length) this.passFails.set(key, times); else this.passFails.delete(key);
    return times.length;
  }

  async hello(ws, a, m) {
    if (a.helloing) return;
    a.helloing = true;
    ws.serializeAttachment(a);
    const r = this.room;
    const token = String(m.token || '').slice(0, 64);
    if (token.length < 12) { a.helloing = false; ws.serializeAttachment(a); return this.send(ws, { type: 'error', reason: 'token' }); }
    if (r.banned.includes(token) || r.banned.includes('ip:' + a.ip)) {
      this.send(ws, { type: 'kicked' });
      return ws.close(4003, 'kicked');
    }
    let mem = [...this.members.values()].find((x) => x.token === token);
    let arrived = false;
    if (!mem) {
      const maker = token === r.hostToken && !r.host;
      if (!maker && !r.host) {
        this.send(ws, { type: 'error', reason: 'no host' });
        return ws.close(4009, 'no host');
      }
      if (!maker && r.passHash) {
        // guessing is slow: a few wrong passwords per address a minute, a few dozen for the room
        if (this.passFailures(a.ip) >= PASS_FAILS_IP || this.passFailures('') >= PASS_FAILS_ROOM) {
          this.send(ws, { type: 'error', reason: 'rate' });
          return ws.close(4007, 'rate');
        }
        if ((await sha256Hex(r.code + '|' + String(m.password || '').slice(0, 64))) !== r.passHash) {
          this.passFailures(a.ip, true);
          this.passFailures('', true);
          this.send(ws, { type: 'error', reason: 'password' });
          return ws.close(4001, 'password');
        }
      }
      if (this.room !== r) return;
      if (this.members.size >= Math.min(MAX_MEMBERS, r.settings.maxPlayers)) {
        this.send(ws, { type: 'error', reason: 'full' });
        return ws.close(4002, 'full');
      }
      let peer = r.nextPeer;
      for (let i = 0; i < MAX_PEER && this.byPeer.has(peer); i++) peer = (peer % MAX_PEER) + 1;
      r.nextPeer = (peer % MAX_PEER) + 1;
      arrived = true;
      mem = {
        id: randomId(), token, name: this.uniqueName(cleanName(m.name, 24) || 'Player'), peer, connected: false,
        ready: false, joined: Date.now(), playing: false, rtt: 0, ip: a.ip, chat: [],
      };
      this.members.set(mem.id, mem);
      if (maker) r.host = mem.id;
    } else {
      const old = this.sockets.get(mem.id);
      if (old && old !== ws) try { old.close(4005, 'replaced'); } catch { /* gone */ }
    }
    ws.serializeAttachment({ id: mem.id });
    this.sockets.set(mem.id, ws);
    mem.connected = true;
    mem.goneAt = 0;
    mem.heard = Date.now();
    r.emptySince = 0;
    this.send(ws, { type: 'welcome', you: mem.id, peer: mem.peer, room: this.view() });
    if (arrived && this.members.size > 1) this.notice(`${mem.name} joined`);
    if (r.inGame) {
      // a game under way: a newcomer drops in (if the host allows late joiners); one who comes back
      // to it after a dropped connection carries on
      if (arrived && r.late) { mem.playing = true; this.send(ws, this.startMessage(true)); }
      else if (!arrived && mem.playing && mem.id !== r.host) this.send(ws, this.startMessage(true, true));
    }
    this.changed();
  }

  uniqueName(name, self = null) {
    const taken = new Set([...this.members.values()].filter((x) => x !== self).map((x) => x.name.toLowerCase()));
    let n = name, i = 2;
    while (taken.has(n.toLowerCase())) n = `${name.slice(0, 20)}-${i++}`;
    return n;
  }

  startMessage(dropin, resumed = false) {
    const r = this.room;
    return { type: 'start', settings: r.settings, files: r.files, dropin: !!dropin, ...(resumed ? { resumed: true } : {}) };
  }

  // ---- messages ---------------------------------------------------------------------------------
  async onMessage(mem, ws, m) {
    const r = this.room;
    const host = mem.id === r.host;
    switch (m.type) {
      case 'rtt':
        mem.rtt = Math.max(0, Math.min(5000, Math.round(Number(m.rtt) || 0)));
        return;
      case 'chat': {
        const now = Date.now();
        mem.chat = (mem.chat || []).filter((t) => now - t < 5000);
        if (mem.chat.length >= 5) return;
        mem.chat.push(now);
        const text = visible(String(m.text || '')).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, CHAT_MAX);
        if (text) this.broadcast({ type: 'chat', from: mem.id, name: mem.name, text });
        return;
      }
      case 'ready':
        if (r.inGame || host) return;
        mem.ready = !!m.ready;
        return this.changed();
      case 'joingame':
        if (!r.inGame || host || mem.playing) return;
        if (!r.late && !mem.wasPlaying) return this.send(ws, { type: 'error', reason: 'no late joining' });
        mem.playing = true;
        this.send(ws, this.startMessage(true));
        return this.changed();
      case 'leavegame':
        if (!r.inGame || host || !mem.playing) return;
        mem.playing = false;
        mem.wasPlaying = true;
        return this.changed();
      case 'settings': {
        if (!host) return;
        let game = false;
        if (m.settings !== undefined && !r.inGame) {
          const s = cleanSettings(m.settings, r.settings);
          const was = JSON.stringify(r.settings);
          r.settings = s;
          game = JSON.stringify(s) !== was;
        }
        if (m.name !== undefined) r.name = cleanName(m.name, 32) || r.name;
        if (typeof m.readyUp === 'boolean') r.readyUp = m.readyUp;
        if (typeof m.late === 'boolean') r.late = m.late;
        // (a new game: everyone says again that they are ready for it)
        if (game) for (const x of this.members.values()) if (x.id !== r.host) x.ready = false;
        return this.changed();
      }
      case 'access':
        if (!host) return;
        if (ACCESS.includes(m.access)) r.access = m.access;
        if (r.access === 'password' && m.password) r.passHash = await sha256Hex(r.code + '|' + String(m.password).slice(0, 64));
        if (r.access !== 'password') r.passHash = null;
        return this.changed();
      case 'kick': {
        if (!host) return;
        const target = this.members.get(String(m.member));
        if (!target || target.id === mem.id) return;
        // banned by token and by address (a new token is free to make), unless the host shares that
        // address (a LAN party: the others there may still come)
        r.banned.push(target.token);
        if (target.ip && target.ip !== mem.ip) r.banned.push('ip:' + target.ip);
        if (r.banned.length > MAX_BANNED) r.banned.splice(0, r.banned.length - MAX_BANNED);
        this.send(this.sockets.get(target.id), { type: 'kicked' });
        return this.drop(target, 'kicked');
      }
      case 'start': {
        if (!host) return;
        if (r.inGame) return this.send(ws, { type: 'error', reason: 'in game' });
        const files = cleanFiles(m.files);
        if (!files) return this.send(ws, { type: 'error', reason: 'files' });
        const others = [...this.members.values()].filter((x) => x.id !== r.host && x.connected);
        if (r.readyUp && others.some((x) => !x.ready)) return this.send(ws, { type: 'error', reason: 'not ready' });
        r.inGame = true;
        r.files = files;
        r.games++;
        for (const x of this.members.values()) { x.playing = x.connected && x.id !== r.host; x.wasPlaying = x.playing; }
        this.broadcast(this.startMessage(false), r.host);
        this.send(ws, { type: 'started' });
        return this.changed();
      }
      case 'ended':
        if (!host) return;
        return this.endGame('host');
      case 'leave':
        return this.drop(mem, 'left');
      default:
    }
  }

  // ---- the game's datagrams -----------------------------------------------------------------------
  frame(mem, ws, bytes) {
    const r = this.room;
    if (!r.inGame || bytes.length < 2 || bytes.length > MAX_FRAME) return;
    mem.heard = Date.now();
    if (mem.id === r.host) {
      if (bytes[0] === BATCH) {
        const n = bytes[1];
        if (!this.allow(mem, ws, 'frames', n)) return;
        let off = 2;
        for (let i = 0; i < n && off + 3 <= bytes.length; i++) {
          const to = bytes[off], len = bytes[off + 1] | (bytes[off + 2] << 8);
          off += 3;
          if (len > MAX_DATAGRAM || off + len > bytes.length) return;
          this.forward(to, bytes.subarray(off, off + len));
          off += len;
        }
        return;
      }
      if (bytes.length > MAX_DATAGRAM + 1 || !this.allow(mem, ws, 'frames')) return;
      return this.forward(bytes[0], bytes.subarray(1));
    }
    if (!mem.playing || bytes[0] !== 0 || bytes.length > MAX_DATAGRAM + 1) return;
    if (!this.allow(mem, ws, 'frames')) return;
    const h = this.sockets.get(r.host);
    if (!h) return;
    bytes[0] = mem.peer;
    try { h.send(bytes); } catch { /* gone */ }
  }

  forward(peer, data) {
    const to = this.byPeer.get(peer);
    if (!to || !to.playing || to.id === this.room.host) return;
    const ws = this.sockets.get(to.id);
    if (!ws) return;
    const out = new Uint8Array(data.length + 1);
    out.set(data, 1);
    try { ws.send(out); } catch { /* gone */ }
  }

  // ---- leaving ----------------------------------------------------------------------------------
  drop(mem, why) {
    const r = this.room;
    if (!r || this.members.get(mem.id) !== mem) return;
    this.members.delete(mem.id);
    this.rates.delete(mem.id);
    const ws = this.sockets.get(mem.id);
    this.sockets.delete(mem.id);
    if (ws) try { ws.close(why === 'kicked' ? 4003 : 4000, why); } catch { /* gone */ }
    const said = why === 'kicked' ? ' was asked to leave' : ' left';
    if (!this.members.size) return this.close(why === 'gone' || why === 'silent' ? 'empty' : 'host-left');
    if (r.host === mem.id) {
      // no host migration: the game was on the host's page, so it ends; the room stays, with the
      // member who came next as its host (they may start a new game on their own page)
      if (r.inGame) this.endGame('host-left', true);
      const next = [...this.members.values()].sort((a, b) => (b.connected - a.connected) || a.joined - b.joined)[0];
      r.host = next.id;
      next.ready = true;
      this.notice(`${mem.name}${said}. ${next.name} is the host now.`);
      this.broadcast({ type: 'host', member: next.id, name: next.name });
    } else {
      this.notice(mem.name + said);
    }
    this.changed();
  }

  endGame(reason, quiet = false) {
    const r = this.room;
    if (!r.inGame) return;
    r.inGame = false;
    r.files = null;
    for (const m of this.members.values()) {
      m.playing = false;
      m.wasPlaying = false;
      if (m.id !== r.host) m.ready = false;
    }
    this.broadcast({ type: 'ended', reason });
    if (!quiet) this.changed();
  }

  close(reason) {
    const r = this.room;
    if (!r) return;
    for (const ws of this.ctx.getWebSockets()) {
      this.send(ws, { type: 'bye', reason });
      try { ws.close(4000, reason); } catch { /* gone */ }
    }
    this.members.clear();
    this.sockets.clear();
    this.tellLobby(true);
    this.room = null;
    this.ctx.waitUntil(this.ctx.storage.deleteAll().then(() => this.ctx.storage.deleteAlarm()).catch(() => {}));
  }

  // ---- the alarm: silence, graces, an empty room, the Lobby's heartbeat -----------------------------
  async alarm() {
    const r = this.room;
    if (!r) return;
    const T = this.T, now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() || {};
      if (a.pending && now - a.at > T.HELLO_MS) try { ws.close(4008, 'hello'); } catch { /* gone */ }
    }
    let dirty = false;
    for (const mem of [...this.members.values()]) {
      const ws = this.sockets.get(mem.id);
      const isHost = mem.id === r.host;
      if (mem.connected && ws) {
        let heard = mem.heard || mem.joined;
        try { const t = this.ctx.getWebSocketAutoResponseTimestamp(ws); if (t) heard = Math.max(heard, +t); } catch { /* none */ }
        mem.heard = heard;
        const quiet = isHost && r.inGame ? T.HOST_SILENT_MS : T.SILENT_MS;
        if (now - heard > quiet / 2) try { ws.send('hb'); } catch { /* gone */ }
        if (now - heard > quiet) {
          try { ws.close(4004, 'silent'); } catch { /* gone */ }
          this.sockets.delete(mem.id);
          mem.connected = false;
          mem.goneAt = now;
          dirty = true;
        }
      } else if (!mem.connected && now - (mem.goneAt || 0) > (isHost ? T.HOST_GRACE_MS : T.GRACE_MS)) {
        this.drop(mem, 'gone');
        if (!this.room) return;
        continue;
      }
    }
    if (dirty) this.changed();
    if (!this.members.size) {
      if (!r.emptySince) r.emptySince = now;
      if (now - r.emptySince > T.EMPTY_MS) return this.close('empty');
    }
    if (now - (r.lastTold || 0) >= T.HEARTBEAT_MS) this.tellLobby();
    await this.ctx.storage.setAlarm(Date.now() + T.ALARM_MS);
  }

  // ---- the Lobby's list ---------------------------------------------------------------------------
  tellLobby(closed = false) {
    const r = this.room;
    if (!r) return;
    const host = this.members.get(r.host);
    const listed = !closed && r.access !== 'invite' && host && host.connected;
    // (at most once a second, unless the room goes off the list: the alarm sends what waited)
    if (listed && this.wasListed && Date.now() - (r.lastTold || 0) < 1000) { r.lastTold = 0; return; }
    this.wasListed = listed;
    r.lastTold = Date.now();
    const entry = listed ? {
      code: r.code, name: r.name, hostName: host.name, access: r.access, inGame: r.inGame, late: r.late,
      game: this.gameLine(), players: this.members.size, maxPlayers: r.settings.maxPlayers, bots: r.settings.bots,
      hostRtt: host.rtt || 0, created: r.created,
    } : { code: r.code, closed: true };
    this.ctx.waitUntil(lobbyOf(this.env).update(entry).catch(() => {}));
  }
}
