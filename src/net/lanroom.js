// Zandronum HTML5: the room of a LAN or Bluetooth game (docs/LINK.md, "The room").
//
// The host's page runs it (link.js startHosting hands it the joiners' connections); everyone else
// joins it with joinRoom(). It is only a lobby and a pipe: the game is Zandronum's own, an in-page
// server (src/net/local.js) that the host plays on as a seat and every joiner joins as an ordinary
// client (src/net/online.js connect() with joinRoom's gameSocket()). Each joiner has a virtual
// address (10.77.1.n:10667): the server's datagrams to it go down the joiner's room socket, and
// what the joiner sends comes up it into the server.
//
// One WebSocket per joiner, path /room:
//   text, JSON:  joiner -> host  { t: 'hello', v: 1, name, password }   { t: 'chat', text }
//                host -> joiner  { t: 'welcome', id, room }   { t: 'state', room }   { t: 'start' }
//                                { t: 'chat', from, text }    { t: 'bye', reason }  (then it closes)
//   binary:      Zandronum datagrams, both ways (once welcomed; to the server only once started)
// room = { name, host, players: [{ id, name, host? }], max, password (bool), started, game }
// bye reasons: password, full, started (no late joining), host-left, closed.
// GET /info answers the room (the same object) without joining, for the joiner's file check.
//
// The advert (LAN beacon, Bluetooth INFO; at most 1200 bytes): { v: 1, code, name, host, players
// (count), max, password, started, game }, game { title, mod, iwad: { name, md5?, s }, pwads: [{
// name, md5, s, id? }], mode, map }: s is where a file comes from, 'b' bundled with the page, 'c'
// a catalog mod (fetched through our server), 'o' the host's own (never sent: the joiner needs it).

import { openLinkSocket, closeRemote } from './link.js';
import { SERVER_ADDR } from './local.js';

export const MAX_ADVERT = 1200;
export const BYE = {
  password: 'Wrong password.', full: 'The game is full.', started: 'The game has started.',
  'host-left': 'The host left.', closed: 'The game closed.',
};
const cleanName = (s, d) => String(s ?? '').replace(/[\\"\x00-\x1f]/g, '').trim().slice(0, 24) || d;

/** The room's end of one joiner's socket: WebSocket-like for link.js's Host. */
class End {
  constructor(onData, onGone) {
    this.readyState = 1;
    this.listeners = { message: [], close: [] };
    this.queue = [];                 // (what the room said before anyone listened)
    this.onData = onData;
    this.onGone = onGone;
  }
  addEventListener(t, f) {
    (this.listeners[t] ||= []).push(f);
    if (t === 'message') for (const d of this.queue.splice(0)) this.dispatch('message', { data: d });
  }
  removeEventListener(t, f) { const l = this.listeners[t]; const i = l ? l.indexOf(f) : -1; if (i >= 0) l.splice(i, 1); }
  dispatch(t, ev) { for (const f of [...(this.listeners[t] || [])]) { try { f({ type: t, ...ev }); } catch (e) { console.error(e); } } }
  /** the room -> the joiner */
  say(data) {
    if (this.readyState !== 1) return;
    if (!this.listeners.message.length) this.queue.push(data); else this.dispatch('message', { data });
  }
  /** the room ends it */
  shut(code = 1000, reason = '') {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatch('close', { code, reason });
  }
  // the joiner's side (link.js Host calls these)
  send(data) { if (this.readyState === 1) this.onData(data); }
  close(code = 1000, reason = '') {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onGone();
    this.dispatch('close', { code, reason });
  }
}

/**
 * The host's room. opts: { name, hostName, password, max, game, late (late joiners welcome; default
 * true), onChange(room), onChat({ from, text }), onDatagram(addr, bytes), setAdvert(advert) }.
 * -> the server link.js wants (request, open, stop) plus start(), datagram(addr, bytes) (the game
 * server's to a joiner), chat(text), room() and peers().
 */
export function createRoom(opts) {
  const { password = '', max = 8, game = {}, late = true } = opts;
  const name = cleanName(opts.name, 'Zandronum game');
  const hostName = cleanName(opts.hostName, 'Host');
  const code = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
  const peers = new Map();           // id -> { id, name, end, addr, joined }
  const byAddr = new Map();          // addr -> peer
  let nextId = 1, nextHost = 1, started = false, stopped = false;

  const players = () => [{ id: 0, name: hostName, host: true }, ...[...peers.values()].filter((p) => p.joined).map((p) => ({ id: p.id, name: p.name }))];
  const room = () => ({ name, host: hostName, players: players(), max, password: !!password, started, game });
  const text = (end, m) => end.say(JSON.stringify(m));
  const toAll = (m) => { for (const p of peers.values()) if (p.joined) text(p.end, m); };

  const advert = () => {
    if (stopped) return null;
    const a = { code, name, host: hostName, players: players().length, max, password: !!password, started, game };
    if (JSON.stringify({ ...a, v: 1 }).length <= MAX_ADVERT) return a;
    // (too long for a beacon: the file list is in GET /info anyway)
    const g = { title: game.title, mod: game.mod, mode: game.mode, map: game.map, iwad: { name: game.iwad?.name } };
    return { ...a, game: g };
  };
  const changed = () => {
    if (stopped) return;
    toAll({ t: 'state', room: room() });
    try { opts.setAdvert?.(advert()); } catch (e) { console.error(e); }
    try { opts.onChange?.(room()); } catch (e) { console.error(e); }
  };
  // a free virtual address for a joiner (10.77.1.1-250; seats of local.js are 10.77.0.x)
  const freeAddr = () => {
    for (let k = 0; k < 250; k++) {
      const n = ((nextHost - 1 + k) % 250) + 1;
      const a = `10.77.1.${n}:10667`;
      if (!byAddr.has(a)) { nextHost = (n % 250) + 1; return a; }
    }
    return null;
  };

  function fromPeer(p, data) {
    if (typeof data !== 'string') {
      if (p.joined && started && !stopped) opts.onDatagram?.(p.addr, data instanceof Uint8Array ? data : new Uint8Array(data));
      return;
    }
    let m = null;
    try { m = JSON.parse(data); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (!p.joined) {
      if (m.t !== 'hello' || m.v !== 1) return;
      const bye = (reason) => { text(p.end, { t: 'bye', reason }); p.end.shut(1000, reason); peers.delete(p.id); };
      if (password && String(m.password ?? '') !== password) return bye('password');
      if (players().length >= max) return bye('full');
      if (started && !late) return bye('started');
      const addr = freeAddr();
      if (!addr) return bye('full');
      p.name = cleanName(m.name, `Player ${p.id + 1}`);
      p.addr = addr;
      p.joined = true;
      byAddr.set(addr, p);
      text(p.end, { t: 'welcome', id: p.id, room: room() });
      changed();
      return;
    }
    if (m.t === 'chat') {
      const t = String(m.text ?? '').replace(/[\x00-\x1f]/g, '').slice(0, 120);
      if (!t) return;
      toAll({ t: 'chat', from: p.name, text: t });
      opts.onChat?.({ from: p.name, text: t });
    }
  }

  function gone(p) {
    if (!peers.delete(p.id)) return;
    if (p.addr) byAddr.delete(p.addr);
    if (p.joined) changed();
  }

  // (the advert from the start: link.js sends it once hosting is up)
  try { opts.setAdvert?.(advert()); } catch (e) { console.error(e); }

  return {
    code,
    async request({ method, path }) {
      if (method === 'GET' && path === '/info' && !stopped) return { status: 200, body: JSON.stringify(room()) };
      return { status: 404, body: '{"error":"not found"}' };
    },
    async open({ path }) {
      if (stopped || path !== '/room') return { socket: null };
      const p = { id: nextId++, name: '', addr: null, joined: false, end: null };
      p.end = new End((d) => fromPeer(p, d), () => gone(p));
      peers.set(p.id, p);
      return { socket: p.end, protocol: '' };
    },
    /** Everyone in the lobby goes into the game (late joiners straight in). */
    start() {
      if (started || stopped) return;
      started = true;
      toAll({ t: 'start' });
      changed();
    },
    /** The game server's datagram to a joiner's address. */
    datagram(addr, bytes) {
      const p = byAddr.get(addr);
      if (p && started) p.end.say(bytes.slice());
    },
    chat(t) {
      t = String(t ?? '').replace(/[\x00-\x1f]/g, '').slice(0, 120);
      if (t) toAll({ t: 'chat', from: hostName, text: t });
    },
    room,
    peers: () => [...peers.values()].filter((p) => p.joined).map((p) => ({ id: p.id, name: p.name, addr: p.addr })),
    advert,
    stop(reason = 'closed') {
      if (stopped) return;
      for (const p of peers.values()) { text(p.end, { t: 'bye', reason }); p.end.shut(1000, reason); }
      stopped = true;
      peers.clear();
      byAddr.clear();
    },
  };
}

/**
 * Join the room at a link:// address (scanRooms' room.server). Resolves once welcomed with a
 * connection: { room, you, chat: [], gameSocket(), say(text), leave() }; rejects with the host's
 * reason (err.reason: password, full...) or a lost connection. onEvent(e): 'state', 'start',
 * 'chat' { from, text }, 'bye' { reason, text }, 'lost'.
 */
export function joinRoom(url, { name = '', password = '', kind = 'lan', onEvent = () => {} } = {}) {
  const emit = (type, extra = {}) => { try { onEvent({ type, ...extra }); } catch (e) { console.error(e); } };
  const ws = openLinkSocket(url + '/room');
  ws.binaryType = 'arraybuffer';
  let welcomed = false, bye = null, game = null;
  const conn = {
    room: null, you: null, chat: [], left: false, url,
    say(t) { if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'chat', text: String(t).slice(0, 120) })); },
    leave() {
      if (conn.left) return;
      conn.left = true;
      try { ws.close(1000, 'left'); } catch { /* closed */ }
      closeRemote(url);
    },
    /** For online.js connect(): RelaySocket's shape, the room's socket underneath (the host's server is SERVER_ADDR). */
    gameSocket() {
      game = {
        transport: kind, link: true, onPacket: null, onControl: null, onClose: null, onState: null,
        received: 0,                 // (datagrams from the host's server: tests)
        async open() { return game; },
        send(addr, bytes) {
          if (ws.readyState !== 1) return false;
          ws.send(bytes.slice());
          return true;
        },
        close() { conn.leave(); },
      };
      return game;
    },
  };
  return new Promise((resolve, reject) => {
    const fail = (e) => { if (!welcomed) { welcomed = null; reject(e); } };
    const timer = setTimeout(() => { fail(new Error('No answer.')); try { ws.close(); } catch { /* */ } }, 15000);
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', v: 1, name, password }));
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') {
        if (welcomed && game) { game.received++; game.onPacket?.(SERVER_ADDR, new Uint8Array(e.data)); }
        return;
      }
      let m = null;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m?.t === 'welcome' && welcomed === false) {
        clearTimeout(timer);
        welcomed = true;
        conn.room = m.room;
        conn.you = m.id;
        resolve(conn);
      } else if (m?.t === 'state' && welcomed) {
        conn.room = m.room;
        emit('state');
      } else if (m?.t === 'start' && welcomed) {
        if (conn.room) conn.room.started = true;
        emit('start');
      } else if (m?.t === 'chat' && welcomed) {
        const c = { from: String(m.from || ''), text: String(m.text || '') };
        conn.chat.push(c);
        if (conn.chat.length > 50) conn.chat.shift();
        emit('chat', c);
      } else if (m?.t === 'bye') {
        bye = String(m.reason || 'closed');
        const t = BYE[bye] || 'The game closed.';
        if (!welcomed) { clearTimeout(timer); fail(Object.assign(new Error(t), { reason: bye })); } else emit('bye', { reason: bye, text: t });
      }
    };
    ws.onclose = () => {
      clearTimeout(timer);
      if (!welcomed) { fail(new Error(bye ? BYE[bye] || 'The game closed.' : 'Could not reach the game.')); closeRemote(url); return; }
      if (welcomed === true && !conn.left && !bye) emit('lost');
      game?.onClose?.();
    };
  });
}
