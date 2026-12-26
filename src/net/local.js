// Zandronum HTML5: local multiplayer (splitscreen) on one page.
//
// Zandronum has one console player per engine, so each local player is an engine instance of its
// own, and all of them are clients of a Zandronum server running in the same page (the engine's
// -host). Their datagrams never leave the page: this hub carries them between the instances
// (virtual addresses, no loss, no latency), shaped like online.js so the shell has one path.
//
//   import { startLocal, SERVER_ADDR } from './src/net/local.js';
//   const s = await startLocal({ iwad, files, serverArgs, seats: [{ host, name, args, persist, engine }], onEvent })
//     iwad { name, bytes }, files [{ name, bytes }]   the game, for the server and every seat
//     serverArgs     the server's rules and map: ['+map', 'MAP01', '+deathmatch', '1', ...]
//     seats[i]       { host | canvas, name, args?, engine?: more Engine.start options (config, persist, input...) }
//     configFrom     the seat whose settings files the later seats start from (default 0; null: none)
//     onEvent(e)     'server' (up), 'seat' { i, state } (connecting / connected / lost), 'ready'
//                    (every seat in the game), 'exit' { who: 'server' | i, code, message }
//     peers          players on other devices (a LAN or Bluetooth game, src/net/lanroom.js):
//                    { send(addr, bytes) } gets the server's datagrams to any address that is not a
//                    seat's; s.deliver(addr, bytes) hands the server theirs
//     maxClients     the server's room for clients (default: the seats + 8)
//   s.server, s.engines[i]   the Engines;  s.close()  stops everything (safe twice)
//   s.join(i)                the seat leaves the spectators (Zandronum seats a newcomer as one)
//
// Addresses: the server is 10.77.0.1:10666, seat i 10.77.0.(2+i):10667. The server is an
// ordinary Zandronum server (rules, bots, every game mode); the seats are ordinary clients
// (prediction, client-side scripts and HUDs per player), so each view is entirely its own.

import { Engine } from '../engine/engine.js';

export const SERVER_ADDR = '10.77.0.1:10666';
export const seatAddr = (i) => `10.77.0.${2 + i}:10667`;

// What every local server gets on top of the caller's rules: no master server, no LAN broadcast,
// no per-address limit (all seats share one), room for every seat.
const SERVER_BASE = ['+sv_updatemaster', '0', '+sv_broadcast', '0', '+sv_maxclientsperip', '0', '+sv_hostname', 'Local game'];

const CTS_ACTIVE = 5, NETSTATE_CLIENT = 2;

export async function startLocal({ iwad, files = [], serverArgs = [], seats, serverHost = null, configFrom = 0, onEvent = () => {}, onLog = null, peers = null, maxClients = 0 }) {
  const emit = (type, extra = {}) => { try { onEvent({ type, ...extra }); } catch (e) { console.error(e); } };
  const session = { server: null, engines: [], closed: false, states: seats.map(() => 'starting') };
  const deliver = (eng, from, bytes) => queueMicrotask(() => { if (!session.closed && eng?.running) eng.netDeliver(from, bytes); });
  const byAddr = new Map(seats.map((_, i) => [seatAddr(i), i]));

  // the server: no canvas of its own to show (it skips the video), on timers at the tic rate so
  // the game keeps time whatever the views do (hidden tab, slow frames)
  const shost = serverHost || Object.assign(document.createElement('div'), { hidden: true });
  if (!serverHost) document.body.append(shost);
  session.serverHost = serverHost ? null : shost;
  const clients = Math.min(64, maxClients || seats.length + 8);
  session.server = await Engine.start({
    host: shost, iwad, files, persist: false,
    args: ['-host', String(clients), ...SERVER_BASE, '+sv_maxclients', String(clients), ...serverArgs],
    net: {
      send: (addr, bytes) => {
        const i = byAddr.get(addr);
        if (i !== undefined) deliver(session.engines[i], SERVER_ADDR, bytes);
        else if (peers) { try { peers.send(addr, bytes.slice()); } catch (e) { console.warn(e); } }
      },
    },
    onLog: onLog && ((l) => onLog('server', l)),
    onExit: (code, message) => { emit('exit', { who: 'server', code, message }); },
  });
  session.server.mod._zhtml5_net_background(1);
  emit('server');

  for (let i = 0; i < seats.length; i++) {
    const s = seats[i];
    const opt = s.engine || {};
    // (seats after the first start from its settings: configFiles, never saving)
    const cfg = i > 0 && configFrom !== null && session.engines[configFrom] ? { configFiles: session.engines[configFrom].configFiles() } : {};
    session.engines[i] = await Engine.start({
      persist: false, ...cfg, ...opt, host: s.host, canvas: s.canvas, iwad, files,
      args: ['-connect', SERVER_ADDR, ...(s.name ? ['+name', s.name] : []), ...(s.args || []), ...(opt.args || [])],
      net: { send: (addr, bytes) => { if (addr === SERVER_ADDR) deliver(session.server, seatAddr(i), bytes); } },
      onLog: onLog && ((l) => onLog(i, l)),
      onExit: (code, message) => { emit('exit', { who: i, code, message }); },
    });
  }

  // seats' connection states, watched
  let ready = false;
  session.timer = setInterval(() => {
    if (session.closed) return;
    session.engines.forEach((e, i) => {
      const { net, conn } = e.netState();
      const st = net === NETSTATE_CLIENT && conn === CTS_ACTIVE ? 'connected' : net === NETSTATE_CLIENT ? 'connecting' : session.states[i] === 'connected' ? 'lost' : session.states[i];
      if (st !== session.states[i]) { session.states[i] = st; emit('seat', { i, state: st }); }
    });
    if (!ready && session.states.every((st) => st === 'connected')) { ready = true; emit('ready'); }
  }, 100);

  // (another device's datagram: in order, after what the page has queued already)
  session.deliver = (from, bytes) => deliver(session.server, from, bytes);
  session.addBots = (n) => { for (let k = 0; k < n; k++) session.server.command('addbot'); };
  session.join = (i) => session.engines[i]?.command('join');
  session.close = () => {
    if (session.closed) return;
    session.closed = true;
    clearInterval(session.timer);
    for (const e of session.engines) { try { e.stop(); } catch (err) { console.warn(err); } }
    try { session.server.stop(); } catch (err) { console.warn(err); }
    session.serverHost?.remove();
  };
  return session;
}
