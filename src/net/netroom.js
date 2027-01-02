// Zandronum HTML5: an online room (docs/research/rooms.md), over our server's room WebSocket
// (server/src/room.js). The same roles as a LAN room (src/net/lanroom.js), with the room server in
// place of the host's page as the middle:
//
//   - the host's page runs Zandronum's server (src/net/local.js, app.startLanHost) and plays on it;
//     the room gives it the joiners' datagrams (onDatagram(addr, bytes), each joiner at a virtual
//     address 10.77.1.<peer>:10667, as a LAN room numbers them) and takes the server's to them
//     (datagram(addr, bytes): one tic's are sent as one batch);
//   - everyone else's engine joins it as an ordinary client (src/net/online.js connect() with
//     gameSocket(), RelaySocket's shape; the server is SERVER_ADDR).
//
//   import { makeRoom, listRooms, roomInfo, openRoom, cleanCode, inviteLink } from './src/net/netroom.js';
//   await makeRoom({ name, access, password, settings, readyUp, late })  -> { code, hostToken }
//   await listRooms(q)                 -> the room list (GET /lobbies)
//   await roomInfo(code)               -> { exists, name, access, inGame, players, maxPlayers, game, ... }
//   const room = await openRoom(code, { name, password, token, onEvent })   resolves once welcomed;
//       rejects with err.reason: password, full, kicked, rate, no host, gone, unreachable
//     room.room / room.you / room.peer / room.isHost / room.me / room.chat (the log: { name, text, system })
//     room.say(text)  room.ready(on)  room.settings(patch)  room.access(access, password)  room.kick(id)
//     room.start(files)  room.ended()  room.joinGame()  room.leaveGame()  room.leave()
//     room.gameSocket()                the joiner's game pipe (for online.js connect)
//     room.datagram(addr, bytes)       the host's server to a joiner;  room.onDatagram = (addr, bytes) => ...
//     room.rtt                         this page to the room server, ms
//   onEvent(e): 'room' (the room changed), 'chat', 'notice', 'start' { start }, 'started', 'ended'
//     { reason }, 'host' { member }, 'error' { reason }, 'resuming', 'resumed', 'closed' { reason, text }
//
// A connection that drops is taken up again with the same token for a while (GRACE_MS): the room
// keeps the member's place and peer, so the host's server sees the same address and the game goes on.

import { serverRoot } from '../mods/server.js';
import { native, SITE } from '../offline/native.js';
import { SERVER_ADDR } from './local.js';

const CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;
const BATCH = 0xfe;
const PING_MS = 5000;
const RTT_MS = 15000;
const RESUME_MS = 14000;                     // (the room keeps a place 20 s, a host's 15 s)
const TOKEN_KEY = 'zandronum-html5:room-token:';

export const CLOSED = {
  4001: 'password', 4002: 'full', 4003: 'kicked', 4004: 'silent', 4005: 'replaced', 4007: 'rate', 4008: 'hello', 4009: 'no host',
};
export const REASON_TEXT = {
  password: 'Wrong password.', full: 'The room is full.', kicked: 'You were asked to leave.', rate: 'Too many tries. Wait a minute.',
  'no host': 'The room is not open yet. Try again.', gone: 'No room with that code.', unreachable: 'Could not reach the room server.',
  silent: 'Lost the connection to the room.', replaced: 'The room was opened in another tab.', 'host-left': 'The host left.',
  empty: 'The room closed.', closed: 'The room closed.', hello: 'The room did not answer.', lost: 'Lost the connection to the room.',
};

const LOCAL = /^(localhost|127\.0\.0\.1)$/.test(globalThis.location?.hostname || '');
/** The room server: our server (src/mods/server.js), or ?rooms=URL on a local page (tests). */
export function roomsRoot() {
  const q = LOCAL && new URLSearchParams(location.search).get('rooms');
  if (q && /^https?:\/\/[\w.-]+(:\d+)?$/.test(q)) return q;
  return serverRoot();
}

/** A code as typed: capitals, no look-alikes (0/O, 1/I/L), 6 characters. */
export function cleanCode(s) {
  return String(s || '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^23456789ABCDEFGHJKMNPQRSTUVWXYZ]/g, '').slice(0, 6);
}
export const validCode = (c) => CODE_RE.test(c);

/** The room's invite link: this page with ?join=CODE. */
// (in the apps the page's own address is app://game/ or https://localhost/, which nobody else can
// open: their links are the website's, which opens the room in a browser; the code works anywhere)
export function inviteLink(code) {
  const u = new URL(native() ? SITE : location.href);
  for (const k of [...u.searchParams.keys()]) if (!['relay', 'server', 'rooms'].includes(k) || !LOCAL) u.searchParams.delete(k);
  u.searchParams.set('join', code);
  u.hash = '';
  return u.href;
}

async function api(path, opts = {}) {
  let r;
  try { r = await fetch(roomsRoot() + path, { cache: 'no-store', ...opts }); } catch { throw Object.assign(new Error(REASON_TEXT.unreachable), { reason: 'unreachable' }); }
  let j = {};
  try { j = await r.json(); } catch { /* none */ }
  if (!r.ok) throw Object.assign(new Error(j.message || (r.status === 404 ? REASON_TEXT.gone : `The room server said ${r.status}.`)), { reason: r.status === 404 ? 'gone' : j.error || 'server', status: r.status });
  return j;
}

export async function makeRoom(opts) {
  const j = await api('/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts) });
  try { sessionStorage.setItem(TOKEN_KEY + j.code, j.hostToken); } catch { /* private mode */ }
  return j;
}
export const listRooms = async (q = '') => (await api('/lobbies' + (q ? '?q=' + encodeURIComponent(q) : ''))).rooms || [];
export const roomInfo = (code) => api('/rooms/' + code);

function tokenFor(code) {
  let t = null;
  try { t = sessionStorage.getItem(TOKEN_KEY + code); } catch { /* private mode */ }
  if (!t) {
    t = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    try { sessionStorage.setItem(TOKEN_KEY + code, t); } catch { /* private mode */ }
  }
  return t;
}

export function openRoom(code, { name = '', password = '', token = null, onEvent = () => {} } = {}) {
  const url = roomsRoot().replace(/^http/, 'ws') + '/rooms/' + code + '/ws';
  const emit = (type, extra = {}) => { try { onEvent({ type, ...extra }); } catch (e) { console.error(e); } };
  token = token || tokenFor(code);
  let ws = null, welcomed = false, left = false, resumeUntil = 0, pingAt = 0, pingTimer = 0, rttTimer = 0;
  let game = null;                   // the joiner's game socket (gameSocket())
  let queue = [];                    // the host's datagrams of this tic (datagram())
  const log = (entry) => { room.chat.push(entry); if (room.chat.length > 60) room.chat.shift(); };

  const room = {
    code, room: null, you: null, peer: null, chat: [], rtt: 0, onDatagram: null, closed: false,
    get isHost() { return !!room.room && room.room.host === room.you; },
    get me() { return room.room?.members.find((m) => m.id === room.you) || null; },
    send(m) { if (ws && ws.readyState === 1) { ws.send(JSON.stringify(m)); return true; } return false; },
    say(text) { text = String(text || '').trim().slice(0, 120); if (text) room.send({ type: 'chat', text }); },
    ready(on) { room.send({ type: 'ready', ready: !!on }); },
    settings(patch) { room.send({ type: 'settings', ...patch }); },
    access(access, pw = '') { room.send({ type: 'access', access, password: pw }); },
    kick(member) { room.send({ type: 'kick', member }); },
    start(files) { room.send({ type: 'start', files }); },
    ended() { room.send({ type: 'ended' }); },
    joinGame() { room.send({ type: 'joingame' }); },
    leaveGame() { room.send({ type: 'leavegame' }); },
    leave() {
      if (left) return;
      left = true;
      room.send({ type: 'leave' });
      shut();
      try { sessionStorage.removeItem(TOKEN_KEY + code); } catch { /* private mode */ }
      const w = ws;
      setTimeout(() => { try { w?.close(1000, 'left'); } catch { /* closed */ } }, 100);
    },

    /** The host: the game server's datagram to a joiner. One tic's go out as one message. */
    datagram(addr, bytes) {
      const m = /^10\.77\.1\.(\d{1,3}):/.exec(addr);
      if (!m || !ws || ws.readyState !== 1) return;
      if (!queue.length) queueMicrotask(flush);
      queue.push([+m[1], bytes.slice()]);
    },

    /** The joiner: online.js connect()'s socket (RelaySocket's shape), the room's socket underneath. */
    gameSocket() {
      game = {
        transport: 'room', link: true, onPacket: null, onControl: null, onClose: null, onState: null,
        received: 0,                 // (datagrams from the host's server: tests)
        async open() { return game; },
        send(addr, bytes) {
          if (!ws || ws.readyState !== 1) return false;
          const out = new Uint8Array(bytes.length + 1);
          out.set(bytes, 1);
          ws.send(out);
          return true;
        },
        // (the game is over for this page: the room stays)
        close() { if (game === this) game = null; },
      };
      return game;
    },
  };

  function flush() {
    const q = queue;
    queue = [];
    if (!ws || ws.readyState !== 1 || !q.length) return;
    if (q.length === 1) {
      const [to, b] = q[0];
      const out = new Uint8Array(b.length + 1);
      out[0] = to;
      out.set(b, 1);
      ws.send(out);
      return;
    }
    for (let i = 0; i < q.length; i += 255) {
      const part = q.slice(i, i + 255);
      const out = new Uint8Array(2 + part.reduce((n, [, b]) => n + 3 + b.length, 0));
      out[0] = BATCH;
      out[1] = part.length;
      let off = 2;
      for (const [to, b] of part) {
        out[off] = to; out[off + 1] = b.length & 0xff; out[off + 2] = b.length >> 8;
        out.set(b, off + 3);
        off += 3 + b.length;
      }
      ws.send(out);
    }
  }

  function shut() {
    room.closed = true;
    clearInterval(pingTimer);
    clearInterval(rttTimer);
    if (game) { const g = game; game = null; g.onClose?.(); }
  }

  function message(data) {
    if (typeof data !== 'string') {
      const b = new Uint8Array(data);
      if (b.length < 2) return;
      if (room.isHost) room.onDatagram?.(`10.77.1.${b[0]}:10667`, b.subarray(1));
      else if (game) { game.received++; game.onPacket?.(SERVER_ADDR, b.subarray(1)); }
      return;
    }
    if (data === 'hb') { try { ws.send('ping'); } catch { /* closed */ } return; }     // (the room asks: a hidden tab's timers are slow)
    if (data === 'pong') {
      if (pingAt) { room.rtt = Math.round(performance.now() - pingAt); pingAt = 0; }
      return;
    }
    let m = null;
    try { m = JSON.parse(data); } catch { return; }
    if (!m || typeof m.type !== 'string') return;
    switch (m.type) {
      case 'welcome':
        room.you = m.you;
        room.peer = m.peer;
        room.room = m.room;
        return;
      case 'room': room.room = m.room; return emit('room');
      case 'chat': log({ name: String(m.name || ''), text: String(m.text || ''), from: m.from }); return emit('chat');
      case 'notice': log({ name: '', text: String(m.text || ''), system: true }); return emit('notice', { text: m.text });
      case 'start': return emit('start', { start: m });
      case 'started': return emit('started');
      case 'ended':
        if (room.room) room.room.inGame = false;
        return emit('ended', { reason: m.reason });
      case 'host': return emit('host', { member: m.member, name: m.name });
      case 'error': return emit('error', { reason: m.reason });
      case 'kicked': room.kicked = true; return;
      case 'bye': room.bye = String(m.reason || 'closed'); return;
      default:
    }
  }

  function dial() {
    return new Promise((resolve, reject) => {
      let s;
      try { s = new WebSocket(url); } catch (e) { reject(Object.assign(new Error(REASON_TEXT.unreachable), { reason: 'unreachable' })); return; }
      s.binaryType = 'arraybuffer';
      ws = s;
      let said = false;
      const timer = setTimeout(() => { try { s.close(); } catch { /* */ } }, 10000);
      s.onopen = () => s.send(JSON.stringify({ type: 'hello', name, password, token }));
      s.onmessage = (e) => {
        if (ws !== s) return;
        message(e.data);
        if (!said && room.you && room.room) { said = true; clearTimeout(timer); resolve(); }
      };
      s.onclose = (e) => {
        clearTimeout(timer);
        if (ws !== s) return;
        const reason = room.kicked ? 'kicked' : room.bye || CLOSED[e.code] || null;
        if (!said) { reject(Object.assign(new Error(REASON_TEXT[reason] || REASON_TEXT.unreachable), { reason: reason || 'unreachable', code: e.code })); return; }
        dropped(reason);
      };
    });
  }

  // The socket closed after the welcome: for good (left, kicked, the room closed...), or dropped and
  // taken up again with the same token.
  async function dropped(reason) {
    if (left || room.closed) return;
    const final = reason && reason !== 'silent';
    if (final) { shut(); emit('closed', { reason, text: REASON_TEXT[reason] || REASON_TEXT.closed }); return; }
    resumeUntil = Date.now() + RESUME_MS;
    emit('resuming');
    game?.onState?.('resuming');
    while (!left && Date.now() < resumeUntil) {
      await new Promise((r) => setTimeout(r, 1000));
      if (left) return;
      try {
        await dial();
        emit('resumed');
        game?.onState?.('resumed');
        emit('room');
        return;
      } catch (e) {
        if (e.reason && !['unreachable', 'hello', 'silent'].includes(e.reason)) { shut(); emit('closed', { reason: e.reason, text: e.message }); return; }
      }
    }
    if (!left) { shut(); emit('closed', { reason: 'lost', text: REASON_TEXT.lost }); }
  }

  return dial().then(() => {
    welcomed = true;
    const ping = () => { if (ws && ws.readyState === 1) { pingAt = performance.now(); ws.send('ping'); } };
    ping();
    pingTimer = setInterval(ping, PING_MS);
    rttTimer = setInterval(() => { if (room.rtt) room.send({ type: 'rtt', rtt: room.rtt }); }, RTT_MS);
    return room;
  });
}
