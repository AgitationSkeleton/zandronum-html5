// Zandronum HTML5: online play, for the shell's Multiplayer screen.
//
// Browsers cannot send UDP. The engine's datagrams (engine/src/web/net_web.cpp) go over one
// WebSocket to our relay (relay/zandronum-relay.mjs), which owns one UDP socket per page and only
// talks to the allow-listed servers (the user's own). What reaches a server is byte for byte what
// the release Zandronum 3.2.1 sends; see docs/research/compat.md for what the shell must not do in
// an online game (no modified IWADs or extra WADs).
//
// API
//
//   import { RELAY_URL, listServers, filesFor, connectArgs, connect, FAIL } from './src/net/online.js';
//
//   RELAY_URL                    the relay: ?relay=ws://127.0.0.1:8791 on a local page, else RELAY_DEFAULT
//   await listServers({ signal })  -> [server] from the relay's GET /servers:
//       { addr, name, map, iwad, pwads: [{ name, md5, optional }], deh, mode ('deathmatch'...),
//         modeName, players: [{ name, score, ping, spectator, bot, team, minutes }], numPlayers,
//         humans, bots, spectators, maxClients, maxPlayers, password, joinPassword, version
//         ('3.2.1-r250804-2140'), compatible (a build of ours joins it: ENGINE_VERSIONS), build
//         ('3.2.1' | '3.3': the engine build that joins it, or null), online, ping, note, ... }
//   filesFor(server, have)       which files a server needs and which the player lacks.
//       have: [{ name, md5, ...anything }] the player's files (md5: src/net/md5.js md5(bytes)).
//       -> { iwad: { name, match, substitute }, pwads: [{ name, md5, optional, match }],
//            missing: [pwad...] (non-optional, no file with that MD5), ok: bool }
//       match is the entry of `have` with the right MD5 (PWADs) or name (IWAD; see compat.md for
//       whether freedoom2.wad will do: substitute names it when it may). skulltag_actors.pk3 is
//       the engine's own (match.builtin: pass { name: 'skulltag_actors.pk3' } in files, no bytes needed).
//   connectArgs(server, { password, joinPassword })  the engine arguments for joining (-connect ...)
//   const session = await connect({ host, server, iwad, files, password, joinPassword,
//                                   name, engineOptions, onEvent, relayUrl, direct })
//       direct: true in the apps: their own UDP straight to the server (direct.js), no relay
//       socket: a socket of RelaySocket's shape to use instead (a LAN or Bluetooth game's: lanroom.js
//       joinRoom().gameSocket(), whose `transport` is 'lan' or 'bt')
//       Starts the engine (src/engine/engine.js Engine.start: iwad { name, bytes } and files
//       [{ name, bytes }] exactly the release files, in the server's PWAD order) joined to the server.
//       session.engine    the Engine (stop() it to leave; session.close() does both)
//       session.close()   leave the server, stop the engine, close the relay socket
//       onEvent(e), e.type:
//         'relay'         the relay socket is open ({ direct }: or the app's own UDP)
//         'resuming', 'resumed'  the relay's WebSocket dropped and is being taken up again (the
//                         same UDP socket at the relay: the server sees nothing)
//         'connecting'    asking the server (resent every 3 s by the engine)
//         'authenticating'  the server answered; checking the level
//         'loading'       authenticated; receiving the game (snapshot)
//         'connected'     in the game (as a spectator until the player joins: the engine's own
//                         "join" key/menu, or engine.command('join'))
//         'disconnected'  { reason }  left or dropped after being connected (kicked, server gone,
//                         the player quit; reason: the engine's own message, may be '')
//         'failed'        { kind, message, files }  never got in. kind is one of FAIL:
//                         version, protocol, files, banned, full, password, ip, userinfo, relay,
//                         timeout, unknown. files (kind 'files'): { missing: [{ name, md5 }],
//                         incompatible: [{ name, md5, yours }], extra: [{ name, md5 }] } from the
//                         engine's own report.
//                         heard (kind 'timeout'): whether anything came back from the server at all
//         'exit'          { code, message }  the engine stopped by itself
//
// Notes
//   - One relay socket = one client to servers; all browsers share the relay's IP, so a server's
//     sv_maxclientsperip (default 2) counts every browser player together, and a failed connect
//     (wrong password, files) makes the server ignore the relay's IP for 10 s (sv_main.cpp).
//   - The page measures nothing itself: ping is the relay's (in /servers) plus the WebSocket's.

import { Engine, buildFor } from '../engine/engine.js';
import { DirectSocket, nativeUdp } from './direct.js';

/** The deployed relay (the user hosts it: relay/README.md). */
export const RELAY_DEFAULT = 'wss://zanrelay.viosarcade.xyz';   // (the deployed relay: relay/README.md)
/** What servers must run: the version token the relay reports (servers' first word). */
export const ENGINE_VERSION = '3.2.1-r250804-2140';
/** Every server version a build of ours joins (src/engine/engine.js buildFor): 3.2.1 and 3.3-alpha r260925-2352. */
export const ENGINE_VERSIONS = ['3.2.1-r250804-2140', '3.3-alpha-r260925-2352'];

const PARAMS = new URLSearchParams(globalThis.location?.search || '');
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(globalThis.location?.hostname || '');
/** ?relay= only on a local page (tests), never on the deployed site. */
export const RELAY_URL = (LOCAL && PARAMS.get('relay')) || RELAY_DEFAULT;
const httpOf = (ws) => ws.replace(/^ws/i, 'http').replace(/\/(ws)?$/, '');

export const FAIL = {
  VERSION: 'version', PROTOCOL: 'protocol', FILES: 'files', BANNED: 'banned', FULL: 'full', PASSWORD: 'password',
  IP: 'ip', USERINFO: 'userinfo', RELAY: 'relay', TIMEOUT: 'timeout', UNKNOWN: 'unknown',
};

// ---- the server list -----------------------------------------------------------------------

export async function listServers({ signal, relayUrl = RELAY_URL } = {}) {
  const r = await fetch(httpOf(relayUrl) + '/servers', { signal, cache: 'no-store' });
  if (!r.ok) throw new Error('relay ' + r.status);
  const j = await r.json();
  return (j.servers || []).map((s) => {
    const build = s.version ? buildFor(s.version) : null;
    return { ...s, build, compatible: !!s.online && !!build };
  });
}

// IWADs a server may name, and the free one Zandronum treats as the same for its checks
// (network.cpp: Freedoom's PLAYPAL, COLORMAP and DEHACKED count as Doom's), see compat.md.
const IWAD_SUBSTITUTES = { 'doom2.wad': 'freedoom2.wad', 'doom.wad': 'freedoom1.wad' };

// The engine's own files that servers may list as PWADs (src/engine/engine.js loads them by name;
// byte-identical to the 3.2.1 release's): no download needed.
export const BUILTIN = { 'skulltag_actors.pk3': 'af1e54fafe0e5ae7f71d7001f2ace95d' };

export function filesFor(server, have = []) {
  const lc = (s) => String(s || '').toLowerCase();
  have = [...have, ...Object.entries(BUILTIN).map(([name, md5]) => ({ name, md5, builtin: true }))];
  const iwadName = lc(server.iwad);
  const iwadMatch = have.find((h) => lc(h.name) === iwadName) || null;
  const sub = IWAD_SUBSTITUTES[iwadName];
  const subMatch = sub ? have.find((h) => lc(h.name) === sub) || null : null;
  const pwads = (server.pwads || []).map((p) => ({
    ...p,
    match: have.find((h) => h.md5 && p.md5 && lc(h.md5) === lc(p.md5)) || (!p.md5 && have.find((h) => lc(h.name) === lc(p.name))) || null,
  }));
  const missing = pwads.filter((p) => !p.optional && !p.match);
  return {
    iwad: { name: server.iwad, match: iwadMatch, substitute: !iwadMatch && subMatch ? subMatch : null },
    pwads, missing, ok: !!(iwadMatch || subMatch) && !missing.length,
  };
}

export function connectArgs(server, { password = '', joinPassword = '' } = {}) {
  const args = ['-connect', server.addr];
  if (password) args.push('+cl_password', password);
  if (joinPassword) args.push('+cl_joinpassword', joinPassword);
  return args;
}

// ---- the relay socket ------------------------------------------------------------------------

const enc = new TextEncoder();
const dec = new TextDecoder('latin1');

/**
 * One WebSocket to the relay = one UDP socket there = one client to servers. A WebSocket that drops
 * (a phone moving between Wi-Fi and mobile data) is reopened with the session's token for a while:
 * the relay gives back the same UDP socket, so the server never notices (relay/README.md).
 */
export class RelaySocket {
  constructor(url = RELAY_URL) {
    this.url = url;
    this.ws = null;
    this.session = null;       // the relay's token for this session (its hello)
    this.onPacket = null;      // (addr, bytes)
    this.onControl = null;     // (message object)
    this.onClose = null;       // gone for good
    this.onState = null;       // ('resuming' | 'resumed')
    this.resumeFor = 15000;    // ms to keep trying to resume a dropped session
  }

  open(timeout = 8000, url = this.url) {
    return new Promise((resolve, reject) => {
      let ws;
      try { ws = new WebSocket(url); } catch (e) { reject(e); return; }
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      let up = false;
      const timer = setTimeout(() => { reject(new Error('relay timeout')); try { ws.close(); } catch { /* */ } }, timeout);
      ws.onopen = () => { clearTimeout(timer); up = true; resolve(this); };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('relay unreachable')); };
      ws.onclose = () => { if (this.ws === ws && up) this.dropped(); };
      ws.onmessage = (e) => {
        if (this.ws !== ws) return;
        const b = new Uint8Array(e.data);
        if (!b.length) return;
        const n = b[0];
        if (n === 0) {
          let m = null;
          try { m = JSON.parse(dec.decode(b.subarray(1))); } catch { return; }
          if (m?.hello) {
            if (this.resuming && !m.hello.resumed) { this.gone(); return; }      // (too late: a new session is no use)
            if (m.hello.session) this.session = m.hello.session;
            if (this.resuming) { this.resuming = false; this.onState?.('resumed'); }
          }
          this.onControl?.(m);
          return;
        }
        this.onPacket?.(dec.decode(b.subarray(1, 1 + n)), b.subarray(1 + n));
      };
    });
  }

  /** The WebSocket dropped without our close: try to take the session up again. */
  async dropped() {
    if (this.closing || this.resuming) return;
    if (!this.session) { this.gone(); return; }
    this.resuming = true;
    this.onState?.('resuming');
    const until = Date.now() + this.resumeFor;
    while (!this.closing && this.resuming && Date.now() < until) {
      try {
        const u = new URL(this.url);
        u.searchParams.set('resume', this.session);
        await this.open(4000, u.href);
        return;                                // (its hello says whether the session came back)
      } catch {
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    if (this.resuming) this.gone();
  }

  gone() {
    if (this.closed) return;
    this.closed = true;
    this.resuming = false;
    try { this.ws?.close(); } catch { /* closed */ }
    this.ws = null;
    this.onClose?.();
  }

  send(addr, bytes) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    const a = enc.encode(addr);
    const out = new Uint8Array(1 + a.length + bytes.length);
    out[0] = a.length;
    out.set(a, 1);
    out.set(bytes, 1 + a.length);
    this.ws.send(out);
    return true;
  }

  close() {
    this.closing = true;
    try { this.ws?.close(); } catch { /* closed */ }
    this.ws = null;
  }
}

// ---- joining ---------------------------------------------------------------------------------

// The engine's own messages on a refused or ended connection (cl_main.cpp SVCC_ERROR, kicks)
const REASONS = [
  [/Incorrect password/i, FAIL.PASSWORD],
  [/Your version is different/i, FAIL.VERSION],
  [/protocol version is different/i, FAIL.PROTOCOL],
  [/banned/i, FAIL.BANNED],
  [/Server is full/i, FAIL.FULL],
  [/authentication failed/i, FAIL.FILES],
  [/Too many connections from your IP/i, FAIL.IP],
  [/rejected the userinfo/i, FAIL.USERINFO],
];
// (the engine prints colour codes: \x1c + a letter)
const plain = (s) => String(s).replace(/\x1c(\[[^\]]*\]|.)/g, '');

/** The file lists in the engine's "authentication failed" report. */
function fileReport(lines) {
  const out = { missing: [], incompatible: [], extra: [] };
  let into = null;
  for (const raw of lines) {
    const l = plain(raw).trim();
    if (/^Incompatible file/i.test(l)) into = 'incompatible';
    else if (/^Missing file/i.test(l)) into = 'missing';
    else if (/^Extra file/i.test(l)) into = 'extra';
    else if (into) {
      const m = /^(.+?) - ([0-9a-f]{32})(?: \| ([0-9a-f]{32}))?$/i.exec(l);
      if (!m) { into = null; continue; }
      out[into].push(into === 'incompatible' ? { name: m[1], md5: m[2], yours: m[3] } : { name: m[1], md5: m[2] });
    }
  }
  return out;
}

const CTS = { DISCONNECTED: 0, CONNECTING: 1, AUTHENTICATING: 2, REQUESTING: 3, RECEIVING: 4, ACTIVE: 5 };
const NETSTATE_CLIENT = 2;

export async function connect({ host, canvas, server, iwad, files = [], password = '', joinPassword = '', name = '',
  engineOptions = {}, onEvent = () => {}, relayUrl = RELAY_URL, timeout = 20000, direct = false, socket = null }) {
  // the apps (direct: true, and they have UDP: direct.js) go straight to the server; the website,
  // and an app told otherwise, through the relay (a LAN or Bluetooth game: its room's socket)
  const relay = socket || (direct && nativeUdp() ? new DirectSocket() : new RelaySocket(relayUrl));
  const lostText = socket ? 'The connection to the host closed.' : 'The relay connection closed.';
  const emit = (type, extra = {}) => { try { onEvent({ type, ...extra }); } catch (e) { console.error(e); } };
  await relay.open();
  emit('relay', { direct: !!relay.direct });
  relay.onState = (s) => emit(s);           // 'resuming' / 'resumed' (the relay's session after a drop)

  const log = [];
  let engine = null;
  const pending = [];               // datagrams that arrive before the engine is up
  let heard = false;                // (anything back from the server: a direct socket that hears nothing
                                    // is a network that drops our UDP, and the shell tries the relay)
  relay.onPacket = (addr, bytes) => { heard = true; if (engine) engine.netDeliver(addr, bytes); else if (pending.length < 256) pending.push([addr, bytes.slice()]); };

  // (the wait for an answer counts from the engine's first try, not from before it started: on a
  // phone, starting the engine with a big mod's files took most of the 20 s, and the join gave up
  // as soon as it began)
  let done = false, everIn = false, last = -1, startedAt = 0, timer = 0;
  const finish = (type, extra) => {
    if (done) return;
    done = true;
    clearInterval(timer);
    emit(type, extra);
  };
  relay.onControl = (m) => {
    if (m?.error && !everIn) finish('failed', { kind: FAIL.RELAY, message: `The relay refused: ${m.error}`, files: null });
  };
  relay.onClose = () => {
    if (done) return;
    if (everIn) finish('disconnected', { reason: lostText });
    else finish('failed', { kind: FAIL.RELAY, message: lostText, files: null });
  };

  const args = [...connectArgs(server, { password, joinPassword }), ...(name ? ['+name', name] : []), ...(engineOptions.args || [])];
  // the build the server runs (its version, from the server list): 3.3-alpha servers need ours
  const build = engineOptions.build || (server.version ? buildFor(server.version) : null) || '3.2.1';
  engine = await Engine.start({
    ...engineOptions, build, host, canvas, iwad, files, args,
    net: { send: (addr, bytes) => { try { return relay.send(addr, bytes); } catch (e) { console.warn(e); return false; } } },
    onLog: (l) => { log.push(l); if (log.length > 400) log.shift(); engineOptions.onLog?.(l); },
    onExit: (code, message) => { finish(everIn ? 'disconnected' : 'failed', everIn ? { reason: message } : { kind: FAIL.UNKNOWN, message, files: null }); emit('exit', { code, message }); engineOptions.onExit?.(code, message); },
  });
  for (const [a, b] of pending.splice(0)) engine.netDeliver(a, b);

  // The engine's connection state, watched: the transitions are the events.
  timer = setInterval(() => {
    if (done) return;
    const { net, conn } = engine.netState();
    if (net === NETSTATE_CLIENT && conn !== last) {
      last = conn;
      if (conn === CTS.CONNECTING) { startedAt ||= Date.now(); emit('connecting'); }
      else if (conn === CTS.AUTHENTICATING) emit('authenticating');
      else if (conn === CTS.REQUESTING || conn === CTS.RECEIVING) { if (!everIn) emit('loading'); }
      else if (conn === CTS.ACTIVE && !everIn) { everIn = true; emit('connected'); }
    }
    if (net !== NETSTATE_CLIENT || conn === CTS.DISCONNECTED) {
      // back to single player: the engine printed why
      const tail = log.slice(-60).map(plain);
      const text = tail.join('\n');
      const kind = (REASONS.find(([re]) => re.test(text)) || [null, FAIL.UNKNOWN])[1];
      const message = tail.filter((l) => REASONS.some(([re]) => re.test(l)) || /kicked|disconnect|shut down|timed out/i.test(l)).join('\n');
      if (everIn) finish('disconnected', { reason: message });
      else finish('failed', { kind, message, files: kind === FAIL.FILES ? fileReport(tail) : null });
      return;
    }
    if (!everIn && conn === CTS.CONNECTING && startedAt && Date.now() - startedAt > timeout) {
      finish('failed', { kind: FAIL.TIMEOUT, message: 'The server did not answer.', files: null, heard });
      engine.command('disconnect');
    }
  }, 100);

  return {
    engine, relay, transport: relay.transport || (relay.direct ? 'direct' : 'relay'),
    close() {
      done = true;
      clearInterval(timer);
      try { if (engine.running) engine.command('disconnect'); } catch { /* stopped */ }
      // (the disconnect datagram goes out before the socket closes)
      setTimeout(() => relay.close(), 200);
      engine.stop();
    },
  };
}
