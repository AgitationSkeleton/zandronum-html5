// The online rooms against a local server: `npm test` (node test/rooms.mjs) starts `wrangler dev` on
// a free port with fast timings (ROOM_TIMING=fast: every room timer a tenth as long) and its own
// storage, then: rooms are made and joined by code (the maker first, as the host), with passwords
// (and the limit on guessing them) and invite-only; the list shows the right ones, and never a room
// whose host is gone; settings are the host's and every value is checked (TITLEMAP never, Brutal Doom
// 64's deathmatch levels only in deathmatch); a file list that is not curated is refused; the game's
// datagrams go host <-> member with the peer byte rewritten, batches split, and nowhere else; a late
// joiner drops in; a dropped connection comes back with the same peer; a member gone silent is
// dropped; the host leaving ends the game and hands the room on; kicks ban; the rate limits.
//
//   SERVER=http://127.0.0.1:8811 node test/rooms.mjs   use a server already running (with the same vars)
//   WRANGLER_JS=path/to/wrangler/bin/wrangler.js      wrangler when not in node_modules
//   PORT=8811                                         the port for the started server

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PORT = Number(process.env.PORT || 8811);
const ORIGIN = 'http://127.0.0.1:9040';
let SERVER = process.env.SERVER;
let failures = 0;
const ok = (cond, what, info) => {
  if (!cond) failures++;
  console.log((cond ? 'PASS ' : 'FAIL ') + what + (!cond && info !== undefined ? `  (${JSON.stringify(info)})` : ''));
  return cond;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let wrangler = null;
const STATE = path.join(os.tmpdir(), `zh-rooms-${process.pid}`);
function stopWrangler() {
  if (!wrangler) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(wrangler.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else wrangler.kill();
  wrangler = null;
}
if (!SERVER) {
  const local = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  const js = existsSync(local) ? local : process.env.WRANGLER_JS;
  if (!js || !existsSync(js)) { console.error('wrangler not found: npm install here, or set WRANGLER_JS'); process.exit(2); }
  wrangler = spawn(process.execPath, [js, 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--show-interactive-dev-session=false',
    '--var', 'ROOM_TIMING:fast', '--var', 'ROOM_MAKE_MAX:40', '--persist-to', STATE], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = '';
  wrangler.stdout.on('data', (d) => { out += d; });
  wrangler.stderr.on('data', (d) => { out += d; });
  SERVER = `http://127.0.0.1:${PORT}`;
  let up = false;
  for (let i = 0; i < 120 && !up; i++) {
    await sleep(500);
    try { up = (await fetch(SERVER + '/health')).ok; } catch { /* not yet */ }
  }
  if (!up) { console.error('wrangler dev did not start:\n' + out.slice(-3000)); stopWrangler(); process.exit(2); }
}
const WS = SERVER.replace(/^http/, 'ws');

function person(code, name, extra = {}) {
  const p = { name, got: [], packets: [], room: null, you: null, peer: null, start: null, closed: null, token: extra.token || 'token-' + name + '-' + Math.random().toString(36).slice(2) };
  p.connect = () => {
    const ws = new WebSocket(`${WS}/rooms/${code}/ws`, { headers: { Origin: ORIGIN } });
    ws.binaryType = 'arraybuffer';
    p.ws = ws;
    p.closed = null;
    p.opened = new Promise((resolve, reject) => {
      ws.addEventListener('open', () => { ws.send(JSON.stringify({ type: 'hello', name, ...extra, token: p.token })); resolve(); });
      ws.addEventListener('error', reject);
    });
    ws.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string') { p.packets.push(new Uint8Array(ev.data)); return; }
      if (ev.data === 'pong') { p.pongs = (p.pongs || 0) + 1; return; }
      if (ev.data === 'hb') { p.hbs = (p.hbs || 0) + 1; if (extra.answer) ws.send('ping'); return; }
      const m = JSON.parse(ev.data);
      p.got.push(m);
      if (m.type === 'welcome') { p.you = m.you; p.peer = m.peer; p.room = m.room; }
      if (m.type === 'room') p.room = m.room;
      if (m.type === 'start') p.start = m;
    });
    ws.addEventListener('close', (ev) => { p.closed = ev.code || 1000; clearInterval(p.pinger); });
    // (as the pages do: a ping now and then, answered without waking the room; `mute` people never ping)
    clearInterval(p.pinger);
    if (!extra.mute) p.pinger = setInterval(() => { try { if (ws.readyState === 1) ws.send('ping'); } catch { /* */ } }, 700);
    return p;
  };
  p.send = (m) => p.ws.send(typeof m === 'string' ? m : JSON.stringify(m));
  p.bin = (b) => p.ws.send(new Uint8Array(b));
  p.until = async (fn, ms = 3000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(20); }
    return !!fn();
  };
  p.me = () => p.room?.members.find((m) => m.id === p.you);
  p.close = () => { clearInterval(p.pinger); try { p.ws.close(); } catch { /* */ } };
  return p.connect();
}

const make = async (body) => (await fetch(`${SERVER}/rooms`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify(body) })).json();
const listed = async (q = '') => (await (await fetch(`${SERVER}/lobbies${q ? '?q=' + encodeURIComponent(q) : ''}`)).json()).rooms;
const FILES = { iwad: { name: 'freedm.wad', s: 'b' }, pwads: [], title: 'FreeDM', mode: 'deathmatch', map: 'MAP01' };
const everyone = [];
const host = async (body, name = 'Ann') => {
  const made = await make(body);
  const h = person(made.code, name, { token: made.hostToken });
  everyone.push(h);
  await h.opened;
  await h.until(() => h.room);
  return { made, h };
};
const join = async (code, name, extra) => { const p = person(code, name, extra); everyone.push(p); await p.opened; await p.until(() => p.room || p.closed); return p; };

try {
  // ---- making and joining -------------------------------------------------------------------------
  const cors = await fetch(`${SERVER}/lobbies`, { headers: { Origin: 'http://localhost:5173' } });
  ok(cors.headers.get('access-control-allow-origin') === 'http://localhost:5173', 'CORS allows localhost pages');
  ok((await fetch(`${SERVER}/rooms`, { method: 'POST', headers: { Origin: 'https://evil.example' }, body: '{}' })).status === 403, 'other pages cannot make rooms');
  ok((await fetch(`${SERVER}/health`)).ok && (await fetch(`${SERVER}/mods/nothing.pk3`, { headers: { Origin: ORIGIN } })).status === 404, 'the old routes still answer (/health, /mods/)');

  const made0 = await make({ name: 'Early', access: 'public' });
  const early = await join(made0.code, 'Early bird');
  ok(early.closed === 4009, 'nobody comes in before the room\'s maker (4009)', early.closed);

  const { made, h: ann } = await host({ name: "Ann's game", access: 'public', settings: { game: 'freedm', title: 'FreeDM', mode: 'deathmatch', map: 'MAP07', bots: 2 } });
  ok(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/.test(made.code) && made.hostToken.length >= 12, 'a room is made: ' + made.code);
  ok(ann.room.host === ann.you && ann.peer >= 1, 'its maker is the host', ann.room);
  ok(ann.room.settings.map === 'MAP07' && ann.room.settings.bots === 2 && ann.room.settings.mode === 'deathmatch', 'with the settings it was made with', ann.room.settings);
  const bob = await join(made.code, 'Bob');
  ok(bob.you && bob.peer >= 1 && bob.peer !== ann.peer, 'a joiner by code gets a peer of their own: ' + bob.peer);
  ok(await ann.until(() => ann.room.members.length === 2 && ann.got.some((m) => m.type === 'notice' && /Bob joined/.test(m.text))), 'the host sees them join');
  const bob2 = await join(made.code, 'Bob');
  ok(bob2.room && bob2.me()?.name === 'Bob-2', 'names are made unique', bob2.me());
  bob2.send({ type: 'leave' });
  ok(await ann.until(() => ann.room.members.length === 2), 'leave: out of the room');

  // ---- settings -------------------------------------------------------------------------------------
  ann.send({ type: 'settings', name: 'Ann DM', settings: { map: 'MAP12', fraglimit: 30, flags: { instagib: true, bogus: true }, junk: 'x' } });
  ok(await bob.until(() => bob.room.name === 'Ann DM' && bob.room.settings.map === 'MAP12' && bob.room.settings.fraglimit === 30), 'the host changes the settings; everyone sees');
  ok(bob.room.settings.flags.instagib === true && !('bogus' in bob.room.settings.flags) && !('junk' in bob.room.settings), 'unknown fields are dropped', bob.room.settings);
  bob.send({ type: 'settings', settings: { map: 'MAP03' } });
  await sleep(300);
  ok(ann.room.settings.map === 'MAP12', 'only the host changes them');
  ann.send({ type: 'settings', settings: { map: 'TITLEMAP', maxPlayers: 99, bots: 40, skill: -1, mode: 'nonsense' } });
  await sleep(300);
  ok(ann.room.settings.map === 'MAP12' && ann.room.settings.maxPlayers === 8 && ann.room.settings.bots === 2 && ann.room.settings.mode === 'deathmatch',
    'out-of-range values and TITLEMAP are refused', ann.room.settings);
  ann.send({ type: 'settings', settings: { maxPlayers: 16, bots: 15 } });
  ok(await ann.until(() => ann.room.settings.maxPlayers === 16 && ann.room.settings.bots === 15), '16 players, 15 bots at most');
  ann.send({ type: 'settings', settings: { mod: 'bd64', title: 'Freedoom: Phase 2', game: 'freedoom2', mode: 'deathmatch', map: 'MAP01' } });
  ok(await ann.until(() => ann.room.settings.mod === 'bd64' && /^64DM/i.test(ann.room.settings.map)), 'Brutal Doom 64 in deathmatch: only its deathmatch levels', ann.room.settings.map);
  ann.send({ type: 'settings', settings: { mode: 'cooperative', map: '64DM01' } });
  ok(await ann.until(() => ann.room.settings.mode === 'cooperative' && !/^64DM|TITLEMAP/i.test(ann.room.settings.map)), 'and in co-op its campaign', ann.room.settings.map);
  // the PSX Doom TC: its levels go to MAP90, in deathmatch too (it has no deathmatch set); nothing past them
  ann.send({ type: 'settings', settings: { mod: 'psxtc', mode: 'deathmatch', map: 'MAP61' } });
  ok(await ann.until(() => ann.room.settings.mod === 'psxtc' && ann.room.settings.map === 'MAP61'), 'the PSX Doom TC: MAP61 (past MAP32), in deathmatch too', ann.room.settings.map);
  ann.send({ type: 'settings', settings: { map: 'MAP95' } });
  ok(await ann.until(() => ann.room.settings.map === 'MAP01'), '...but no level it lacks (MAP95)', ann.room.settings.map);
  ann.send({ type: 'settings', settings: { mod: 'brutal', mode: 'deathmatch', map: 'BDM04' } });
  ok(await ann.until(() => ann.room.settings.mod === 'brutal' && ann.room.settings.map === 'BDM04'), "Brutal Doom's own deathmatch levels (BDM04)", ann.room.settings.map);
  ann.send({ type: 'settings', settings: { mod: 'none', game: 'freedm', title: 'FreeDM', mode: 'deathmatch', map: 'MAP01', bots: 0, maxPlayers: 8 } });
  await ann.until(() => ann.room.settings.mod === 'none' && ann.room.settings.map === 'MAP01');
  bob.send({ type: 'ready', ready: true });
  ok(await ann.until(() => ann.room.members.find((m) => m.id === bob.you)?.ready), 'ready');
  ann.send({ type: 'settings', settings: { map: 'MAP02' } });
  ok(await ann.until(() => ann.room.settings.map === 'MAP02' && !ann.room.members.find((m) => m.id === bob.you)?.ready), 'a new game: ready again');

  // ---- chat ---------------------------------------------------------------------------------------
  bob.send({ type: 'chat', text: 'hello\u0007 there <b>' });
  ok(await ann.until(() => ann.got.some((m) => m.type === 'chat' && m.from === bob.you && m.name === 'Bob' && m.text === 'hello there <b>')), 'chat reaches everyone (control characters out)');
  for (let i = 0; i < 8; i++) bob.send({ type: 'chat', text: 'spam ' + i });
  await sleep(400);
  ok(ann.got.filter((m) => m.type === 'chat' && m.from === bob.you).length === 5, 'five lines in five seconds at most');

  // ---- the list -------------------------------------------------------------------------------------
  await sleep(1200);
  let entry = (await listed()).find((r) => r.code === made.code);
  ok(entry && entry.hostName === 'Ann' && entry.players === 2 && entry.maxPlayers === 8 && entry.game.title === 'FreeDM' && entry.game.map === 'MAP02' && entry.inGame === false,
    'the room list has it', entry);
  ok((await listed('ann freedm')).some((r) => r.code === made.code) && !(await listed('nothinglikethis')).some((r) => r.code === made.code), 'a search finds it by host and game');
  const info = await (await fetch(`${SERVER}/rooms/${made.code}`)).json();
  ok(info.exists && info.players === 2 && info.listed === true && !('passHash' in info) && !('hostToken' in info), 'a room answers for itself (no secrets)', info);
  ok((await fetch(`${SERVER}/rooms/ZZZZZZ`)).status === 404, 'no such room: 404');

  // ---- the game -------------------------------------------------------------------------------------
  ann.send({ type: 'start', files: { ...FILES, pwads: [{ name: 'my_own.wad', md5: 'ab'.repeat(16), s: 'o' }] } });
  ok(await ann.until(() => ann.got.some((m) => m.type === 'error' && m.reason === 'files')) && !ann.room.inGame, "a file of the host's own is refused");
  ann.send({ type: 'start', files: { ...FILES, pwads: [{ name: 'brutalv21.pk3', md5: 'ff'.repeat(16), s: 'c' }] } });
  ok(await ann.until(() => ann.got.filter((m) => m.type === 'error' && m.reason === 'files').length === 2), 'a catalogue file with the wrong MD5 is refused');
  // the shareware with a mod: Freedoom: Phase 1, the page's doom1.wad over it, then the mod (only the real doom1.wad)
  const SHAREWARE = { iwad: { name: 'freedoom1.wad', s: 'b' }, pwads: [{ name: 'doom1.wad', md5: 'f0cefca49926d00903cf57551d901abe', s: 'b' },
    { name: 'brutalv21.pk3', md5: '8f857cd9272ac60d7a3a3579ca771ef5', s: 'c', id: 'brutal' }], title: 'Doom Shareware', mode: 'cooperative', map: 'E1M1' };
  ann.send({ type: 'start', files: { ...SHAREWARE, pwads: [{ ...SHAREWARE.pwads[0], md5: 'ee'.repeat(16) }, SHAREWARE.pwads[1]] } });
  ok(await ann.until(() => ann.got.filter((m) => m.type === 'error' && m.reason === 'files').length === 3), 'a doom1.wad that is not the page\'s is refused');
  ann.send({ type: 'start', files: SHAREWARE });
  ok(await ann.until(() => ann.got.some((m) => m.type === 'error' && m.reason === 'not ready')) && ann.got.filter((m) => m.type === 'error' && m.reason === 'files').length === 3,
    "the shareware's files with a mod pass (Freedoom: Phase 1, doom1.wad, the mod); everyone ready first (readyUp)");
  bob.packets.length = 0;
  ann.bin([bob.peer, 1, 2, 3]);
  await sleep(200);
  ok(!bob.packets.length, 'no datagrams before the game');
  bob.send({ type: 'ready', ready: true });
  await ann.until(() => ann.room.members.find((m) => m.id === bob.you)?.ready);
  ann.send({ type: 'start', files: { ...FILES, pwads: [{ name: 'brutalv21.pk3', md5: '8f857cd9272ac60d7a3a3579ca771ef5', s: 'c', id: 'brutal' }, { name: 'limewar_extras_v2.pk3', s: 'b' }] } });
  ok(await bob.until(() => bob.start && !bob.start.dropin && bob.start.files?.pwads?.[0]?.name === 'brutalv21.pk3'), 'start: everyone gets the game and its curated files', bob.start);
  ok(await ann.until(() => ann.room.inGame && ann.got.some((m) => m.type === 'started')), 'the room is in game');
  ann.bin([bob.peer, 10, 20, 30]);
  ok(await bob.until(() => bob.packets.some((p) => p.length === 4 && p[0] === 0 && p[1] === 10 && p[3] === 30)), 'host -> member: [to][datagram] arrives as [0][datagram]');
  bob.bin([0, 7, 8, 9]);
  ok(await ann.until(() => ann.packets.some((p) => p[0] === bob.peer && p[1] === 7 && p[3] === 9)), 'member -> host: arrives with the member\'s peer in byte 0');
  bob.bin([ann.peer, 5, 5]);
  await sleep(200);
  ok(!ann.packets.some((p) => p[1] === 5), 'a member may only send to the host ([0])');
  const cat = await join(made.code, 'Cat');
  ok(await cat.until(() => cat.start && cat.start.dropin && cat.start.files?.pwads?.length === 2), 'a late joiner drops into the game', cat.start);
  // a batch: [0xFE][n]([to][len lo][len hi][bytes])*
  bob.packets.length = 0; cat.packets.length = 0;
  ann.bin([0xfe, 3, bob.peer, 2, 0, 41, 42, cat.peer, 3, 0, 51, 52, 53, bob.peer, 1, 0, 43]);
  ok(await bob.until(() => bob.packets.length === 2) && await cat.until(() => cat.packets.length === 1), 'a batch of one tic is split and forwarded', [bob.packets.length, cat.packets.length]);
  ok(bob.packets[0][0] === 0 && bob.packets[0][1] === 41 && bob.packets[0][2] === 42 && bob.packets[1][1] === 43 && cat.packets[0].length === 4 && cat.packets[0][3] === 53, 'each in order, whole');
  ann.bin([0xfe, 1, bob.peer, 0xff, 0x7f, 1]);
  await sleep(200);
  ok(bob.packets.length === 2, 'a batch with a bad length is dropped');
  // leaving the game, coming back to it
  cat.send({ type: 'leavegame' });
  await ann.until(() => !ann.room.members.find((m) => m.id === cat.you)?.playing);
  cat.packets.length = 0;
  ann.bin([cat.peer, 1]);
  await sleep(200);
  ok(!cat.packets.length, 'out of the game: no datagrams');
  cat.send({ type: 'joingame' });
  ok(await cat.until(() => cat.got.filter((m) => m.type === 'start').length === 2) && await ann.until(() => ann.room.members.find((m) => m.id === cat.you)?.playing), 'joingame: back into it');
  // a dropped connection comes back with the same peer
  const bobPeer = bob.peer;
  bob.ws.close();
  ok(await ann.until(() => ann.room.members.find((m) => m.id === bob.you)?.connected === false), 'a dropped connection: the member is kept, disconnected');
  bob.start = null;
  bob.connect();
  await bob.opened;
  ok(await bob.until(() => bob.peer === bobPeer && bob.start?.resumed), 'it comes back with the same token: the same peer, still in the game', [bob.peer, bobPeer, bob.start]);
  ann.bin([bob.peer, 99]);
  ok(await bob.until(() => bob.packets.some((p) => p[1] === 99)), 'and datagrams reach it again');

  // ---- rates ----------------------------------------------------------------------------------------
  ann.packets.length = 0;
  // (300 at once: however the second boundary splits them, one second gets more than 120)
  for (let i = 0; i < 300; i++) bob.bin([0, i & 0xff]);
  await sleep(500);
  ok(ann.packets.length <= 240 && ann.packets.length >= 60, 'a member\'s datagrams are limited (120 a second)', ann.packets.length);
  const dee = await join(made.code, 'Dee');
  await dee.until(() => dee.start);
  for (let i = 0; i < 1000; i++) dee.bin([0, 1]);
  ok(await dee.until(() => dee.closed === 4007, 3000), 'three times over closes the socket (4007)', dee.closed);

  // ---- ending ---------------------------------------------------------------------------------------
  ann.send({ type: 'ended' });
  ok(await bob.until(() => bob.got.some((m) => m.type === 'ended' && m.reason === 'host')) && await bob.until(() => bob.room.inGame === false), 'the host ends the game: everyone back in the lobby');
  bob.packets.length = 0;
  ann.bin([bob.peer, 1]);
  await sleep(200);
  ok(!bob.packets.length, 'and datagrams stop');

  // ---- the host leaving ----------------------------------------------------------------------------
  bob.send({ type: 'ready', ready: true });
  cat.send({ type: 'ready', ready: true });
  await ann.until(() => ann.room.members.filter((m) => m.ready).length >= 3);
  ann.send({ type: 'start', files: FILES });
  await bob.until(() => bob.room.inGame);
  ann.send({ type: 'leave' });
  ok(await bob.until(() => bob.got.some((m) => m.type === 'ended' && m.reason === 'host-left')), 'the host leaves: the game ends for the others (no host migration)');
  ok(await bob.until(() => bob.got.some((m) => m.type === 'host' && m.member === bob.you) && bob.room.host === bob.you && !bob.room.inGame), 'and the room stays, with the next member as its host');
  ok(bob.got.some((m) => m.type === 'notice' && /Ann left/.test(m.text)), 'everyone is told');

  // ---- kicks ----------------------------------------------------------------------------------------
  cat.send({ type: 'kick', member: bob.you });
  await sleep(200);
  ok(!bob.closed, 'only the host kicks');
  bob.send({ type: 'kick', member: cat.you });
  ok(await cat.until(() => cat.closed === 4003 && cat.got.some((m) => m.type === 'kicked')), 'the host kicks (4003)');
  const cat2 = await join(made.code, 'Cat', { token: cat.token });
  ok(cat2.closed === 4003, 'a kicked token is banned', cat2.closed);

  // ---- passwords and invites ------------------------------------------------------------------------
  const { made: pm, h: pat } = await host({ name: 'Locked', access: 'password', password: 'secret' }, 'Pat');
  const wrong = await join(pm.code, 'Wrong', { password: 'nope' });
  ok(wrong.closed === 4001 && wrong.got.some((m) => m.type === 'error' && m.reason === 'password'), 'a wrong password is refused (4001)', wrong.closed);
  const right = await join(pm.code, 'Right', { password: 'secret' });
  ok(right.room && !right.closed, 'the right one gets in');
  for (let i = 0; i < 4; i++) await join(pm.code, 'Guess' + i, { password: 'guess' + i });
  const slow = await join(pm.code, 'Guess5', { password: 'secret' });
  ok(slow.closed === 4007, 'five wrong guesses a minute from one address, then no more (4007)', slow.closed);
  await sleep(1200);
  entry = (await listed()).find((r) => r.code === pm.code);
  ok(entry && entry.access === 'password', 'a password room is listed as one');
  const { made: im } = await host({ name: 'Secret', access: 'invite' }, 'Ivy');
  await sleep(1200);
  ok(!(await listed()).some((r) => r.code === im.code), 'an invite room is never listed');
  const guest = await join(im.code, 'Guest');
  ok(guest.room && !guest.closed, 'but its code (the invite link) gets in');
  pat.send({ type: 'access', access: 'public' });
  const anyone = await join(pm.code, 'Anyone');
  ok(anyone.room && !anyone.closed, 'the host opens the room to everyone');

  // ---- full ------------------------------------------------------------------------------------------
  const { made: fm, h: fay } = await host({ name: 'Small', settings: { maxPlayers: 2 } }, 'Fay');
  const f1 = await join(fm.code, 'One');
  const f2 = await join(fm.code, 'Two');
  ok(f1.room && f2.closed === 4002, 'a full room says so (4002)', f2.closed);
  fay.send({ type: 'settings', settings: { maxPlayers: 16 } });
  await fay.until(() => fay.room.settings.maxPlayers === 16);
  const many = [];
  for (let i = 0; i < 14; i++) many.push(await join(fm.code, 'P' + i));
  const over = await join(fm.code, 'P14');
  ok(many.every((p) => p.room && !p.closed) && over.closed === 4002 && fay.room.members.length === 16, '16 in a room, and no more', [fay.room.members.length, over.closed]);
  for (const p of [f1, ...many]) p.send({ type: 'leave' });

  // ---- ghosts: a host gone silent, a host whose socket dropped ---------------------------------------
  const { made: gm, h: gus } = await host({ name: 'Ghost test' }, 'Gus');
  const gal = await join(gm.code, 'Gal');
  await sleep(1200);
  ok((await listed()).some((r) => r.code === gm.code), 'listed while its host is here');
  gus.ws.close();
  ok(await gal.until(() => gal.room.members.find((m) => m.id === gus.you)?.connected === false), 'the host\'s socket drops');
  await sleep(300);
  ok(!(await listed()).some((r) => r.code === gm.code), 'at once off the list (a room whose host is gone is never listed)');
  ok(await gal.until(() => gal.got.some((m) => m.type === 'host' && m.member === gal.you), 4000), 'after the host\'s grace, the next member hosts the room');
  await sleep(1200);
  ok((await listed()).some((r) => r.code === gm.code && r.hostName === 'Gal'), 'and it is listed again under them');
  // silence: a socket that stays open but says nothing (no pings) is dropped after SILENT_MS (5 s here)
  const sam = await join(gm.code, 'Sam', { mute: true });
  ok(await gal.until(() => gal.room.members.some((m) => m.id === sam.you)), 'Sam is in');
  ok(await gal.until(() => !gal.room.members.some((m) => m.id === sam.you), 12000), 'a member silent for SILENT_MS is dropped (pings keep the others in)');
  ok(gal.pongs > 0 && !gal.closed, 'pings are answered "pong"', gal.pongs);
  ok(sam.hbs > 0, 'a quiet member is asked ("hb") before being dropped', sam.hbs);
  // a page whose timers are throttled (a hidden tab) never pings by itself, but answers "hb": it stays
  const tab = await join(gm.code, 'Tab', { mute: true, answer: true });
  await sleep(8000);
  ok(gal.room.members.some((m) => m.id === tab.you) && !tab.closed && tab.hbs > 0, 'a member that only answers "hb" stays in', [tab.hbs, tab.closed]);
  tab.send({ type: 'leave' });
  // the last one gone: the room closes and leaves the list
  gal.send({ type: 'leave' });
  await sleep(500);
  ok((await fetch(`${SERVER}/rooms/${gm.code}`)).status === 404 && !(await listed()).some((r) => r.code === gm.code), 'the last one leaves: the room closes and is gone from the list');
  // a room nobody came into closes after EMPTY_MS (6 s here)
  await sleep(6500);
  ok((await fetch(`${SERVER}/rooms/${made0.code}`)).status === 404, 'a room nobody came into closes by itself');

  // ---- making rooms is limited per address --------------------------------------------------------
  let made429 = false;
  for (let i = 0; i < 45 && !made429; i++) {
    const r = await fetch(`${SERVER}/rooms`, { method: 'POST', headers: { Origin: ORIGIN }, body: '{}' });
    made429 = r.status === 429;
  }
  ok(made429, 'too many rooms from one address: 429');
} catch (e) {
  console.error(e);
  failures++;
} finally {
  for (const p of everyone) p.close();
  stopWrangler();
  try { rmSync(STATE, { recursive: true, force: true }); } catch { /* in use */ }
}
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
