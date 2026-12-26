// Multiplayer > LAN and Bluetooth: games on the local network or between nearby devices, in the apps
// (docs/LINK.md). The host's page runs the room (src/net/lanroom.js) and Zandronum's own server
// (src/net/local.js, app.startLanHost); joiners find the room (src/net/link.js scanRooms) and join
// the server as ordinary clients over the room's socket (app.startOnline with link). ShareDoom's
// LAN and Bluetooth menus, with Zandronum's games: the IWADs, LIMEWAR and the player's own WADs, the
// Recommended mods (Brutal Doom with its version and Doom Metal music, D4V, the PSX Doom TC).
//
// Files: the host names every file it loads (name, MD5, where it comes from). Joiners load the same
// ones: bundled with the page, or a catalog mod fetched through our server as for a server's PWADs.
// A file of the host's own is never sent: the joiner is told which one they need.

import { linkCaps, startHosting, stopHosting, hosting, scanRooms, linkFetch } from '../net/link.js';
import { createRoom, joinRoom } from '../net/lanroom.js';
import { SERVER_ADDR } from '../net/local.js';
import { filesFor } from '../net/online.js';
import { haveFor, catalogFiles, md5Of } from './screens-online.js';
import { localGames, localStart, localAvailable, MODE_LABEL } from './screens-local.js';
import { settings, update, LOCAL_MODES } from './settings.js';
import { SKILLS } from './catalog.js';
import { library } from '../wads/library.js';
import { mods } from '../mods/mods.js';
import { RELEASES } from '../offline/native.js';

const P = (text, extra = {}) => ({ type: 'para', text, ...extra });
const H = (label) => ({ type: 'heading', label, left: true });
const GAP = { type: 'gap' };
const mb = (n) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;
const KIND_NAME = { lan: 'LAN', bt: 'Bluetooth' };
const DM_MODES = new Set(['dm', 'tdm', 'lms']);
const BIG_MODS = new Set(['brutal', 'd4v', 'psxtc']);

let password = '';      // the host's room password (never saved)
let lan = null;         // the game this page is in: { kind, host: true, room, stop, setup } | { kind, host: false, conn }

/** "Deathmatch, FreeDM + Brutal Doom, MAP01" */
export const gameLine = (g) => (g ? [MODE_LABEL[g.mode] || g.mode, [g.title, g.mod].filter(Boolean).join(' + '), g.map].filter(Boolean).join(', ') : '');

export function lanScreens(app, S, X) {
  const render = () => app.menu.render();
  const set = (patch) => update({ lan: { ...settings.lan, ...patch } });
  const caps = { known: false, web: false, lan: false, bt: false, btWhy: '' };
  const checkCaps = () => linkCaps().then((c) => { Object.assign(caps, { web: false }, c, { known: true }); render(); });
  const BT_NOTE = () => (/Android/i.test(navigator.userAgent) ? 'Nearby devices find your game once you allow it.'
    : 'Pair the devices first, or keep Bluetooth settings open while others look.');

  // (a game hosted here lives in this page: everyone is told when it goes)
  addEventListener('pagehide', () => { if (hosting()) stopHosting(); });

  /** Out of the LAN or Bluetooth game: a hosted room closes for everyone; a joined one is left. */
  function endLan() {
    const l = lan;
    lan = null;
    app.lanEnd = null;
    if (!l) return;
    if (l.host) l.stop?.();
    else l.conn?.leave();
  }

  S.lan = (kind) => {
    checkCaps();
    return {
      title: KIND_NAME[kind],
      items: () => {
        if (!caps.known) return [P('...', { center: true, color: 'gray' })];
        if (caps.web) {
          return [
            P(`${KIND_NAME[kind]} games need the Zandronum HTML5 app (Windows, macOS, Linux, Android).`, { center: true, color: 'gray' }),
            { type: 'action', label: 'Get the app', run: () => window.open(RELEASES, '_blank', 'noopener') },
          ];
        }
        if (!caps[kind]) return [P(kind === 'bt' ? caps.btWhy || 'Bluetooth is not available here.' : 'The local network is not available here.', { center: true, color: 'gray' })];
        return [
          { type: 'action', label: 'Host a game', run: () => app.menu.push(S.lanHost(kind)) },
          { type: 'action', label: 'Find game', run: () => app.menu.push(S.lanFind(kind)) },
          P(kind === 'lan' ? 'Everyone on the same Wi-Fi or network.' : 'Devices within Bluetooth range.', { center: true, color: 'gray' }),
        ];
      },
    };
  };

  // ---- hosting ------------------------------------------------------------------------------

  // The games: Local multiplayer's (the IWADs, the player's own IWADs, LIMEWAR) and the player's own
  // PWADs and PK3s, each on the IWAD it fits (their own Doom or Doom II first, else Freedoom).
  const lanGames = () => {
    const iw = X.iwadGames();
    const out = localGames(iw);
    for (const e of library.list().filter((x) => !x.mod && !x.wotd && (x.kind === 'pwad' || x.kind === 'pk3'))) {
      const exmy = e.maps?.some((m) => m.startsWith('E')), fmt = exmy ? 'ExMy' : 'MAPxx';
      const fits = iw.filter((g) => g.id !== 'doom1' && !['heretic', 'hexen'].includes(g.game) && g.format === fmt);
      const base = fits.find((g) => g.sha1 && g.game === (exmy ? 'doom' : 'doom2')) || fits.find((g) => g.id === (exmy ? 'freedoom1' : 'freedoom2')) || fits[0];
      if (!base) continue;
      const maps = e.maps?.length ? [...e.maps].sort() : localGames([base])[0].maps;
      out.push({ key: 'own:' + e.sha1, label: e.title.slice(0, 28), g: base, files: [{ sha1: e.sha1, name: e.name }], maps, own: true, deathmatch: false });
    }
    return out;
  };
  // The Recommended mods a game takes: Brutal Doom and D4V over anything but the shareware; the PSX
  // Doom TC over Freedoom: Phase 2 or Doom II. (MM8BDM, a game of its own, is left to servers.)
  const modsFor = (game) => (game.g.id === 'doom1' ? [] : X.modList().filter((m) => m.play === 'modifier'
    || (m.play === 'title' && !m.iwad && game.key !== 'limewar' && !game.own && (m.games || []).includes(game.g.game || game.g.id))));
  const current = () => {
    const games = lanGames();
    const game = games.find((x) => x.key === settings.lan.game) || games.find((x) => x.key === 'freedm') || games[0];
    const base = modsFor(game).find((m) => m.id === settings.lan.mod) || null;
    return { games, game, base };
  };

  S.lanHost = (kind) => {
    const st = { status: '', busy: false };
    return {
      title: `Host a ${KIND_NAME[kind]} Game`,
      page: true,
      items: () => {
        const L = settings.lan, { games, game, base } = current();
        const family = app.theme()?.name === 'doom' ? 'doom' : 'freedoom';
        const parts = base && X.modParts(base, { levels: false });
        const prof = parts?.prof || {};
        const extras = [...(game.key === 'limewar' ? X.lwFor(prof) : []), ...(DM_MODES.has(L.mode) ? X.dmFor(prof) : [])];
        const items = [
          { type: 'text', label: 'Room name', max: 24, get: () => L.name || `${settings.playerName}'s game`, set: (v) => set({ name: String(v).trim() }) },
          { type: 'text', label: 'Password', max: 16, placeholder: 'None', get: () => password, set: (v) => { password = String(v).replace(/[\x00-\x1f]/g, '').slice(0, 16); } },
          { type: 'choice', label: 'Max players', options: [2, 3, 4, 5, 6, 7, 8].map((n) => [n, String(n)]), get: () => settings.lan.max, set: (v) => set({ max: v }) },
          GAP,
          { type: 'dropdown', label: 'Game', options: games.map((x) => [x.key, x.label]), get: () => game.key,
            set: (v) => { const ng = games.find((x) => x.key === v); set({ game: v, map: ng.maps[0], ...(ng.deathmatch ? { mode: 'dm' } : {}) }); } },
          { type: 'choice', label: 'Mod', options: [['none', 'None'], ...modsFor(game).map((m) => [m.id, m.title])], get: () => (base ? base.id : 'none'), set: (v) => set({ mod: v }) },
          ...(parts ? [...parts.version(), ...parts.toggles()] : []),
          ...extras.map(X.extraToggle),
          { type: 'dropdown', label: 'Map', options: game.maps.map((m) => [m, m]), get: () => (game.maps.includes(L.map) ? L.map : game.maps[0]), set: (v) => set({ map: v }) },
          { type: 'choice', label: 'Mode', options: LOCAL_MODES.map((m) => [m, MODE_LABEL[m]]), get: () => settings.lan.mode, set: (v) => set({ mode: v }) },
          { type: 'choice', label: 'Skill', options: SKILLS.map((sk, i) => [i, sk[family]]), get: () => settings.lan.skill, set: (v) => set({ skill: v }) },
          { type: 'toggle', label: 'Monsters', get: () => settings.lan.monsters, set: (v) => set({ monsters: v }) },
        ];
        if (L.mode !== 'coop' && L.mode !== 'survival') {
          items.push({ type: 'choice', label: 'Frag limit', options: [0, 5, 10, 15, 20, 30, 50].map((v) => [v, v ? String(v) : 'None']),
            get: () => settings.lan.fraglimit, set: (v) => set({ fraglimit: v }) });
        }
        items.push(
          { type: 'choice', label: 'Time limit', options: [0, 5, 10, 15, 20, 30, 60].map((v) => [v, v ? `${v} min` : 'None']),
            get: () => settings.lan.timelimit, set: (v) => set({ timelimit: v }) },
          { type: 'choice', label: 'Bots', options: Array.from({ length: 9 }, (_, v) => [v, v ? String(v) : 'None']), get: () => settings.lan.bots, set: (v) => set({ bots: v }) },
        );
        if (L.bots) {
          items.push({ type: 'choice', label: 'Bot skill', options: [[0, 'Very easy'], [1, 'Easy'], [2, 'Normal'], [3, 'Hard'], [4, 'Nightmare']],
            get: () => settings.lan.botskill, set: (v) => set({ botskill: v }) });
        }
        items.push(GAP, st.busy ? P('Starting...', { center: true }) : { type: 'action', label: 'Host', run: () => host(kind, st) });
        if (st.status) items.push(P(st.status, { center: true, color: 'red' }));
        else if (kind === 'bt') items.push(P(BT_NOTE(), { center: true, color: 'gray' }));
        // (a phone runs the server and its own game: two engines)
        if (base && BIG_MODS.has(base.id) && !localAvailable()) items.push(P('Hosting runs two engines here: big mods may be slow.', { center: true, color: 'gray' }));
        return items;
      },
    };
  };

  // The game's files, downloaded first if need be (asked, as in Singleplayer), in load order:
  // then({ game, base, files: [{ engine } | { bundled } | { sha1, name }] }).
  function prepare(then) {
    const { game, base } = current();
    const dm = DM_MODES.has(settings.lan.mode);
    const src = (f) => (f.engine ? { engine: f.engine } : f.file ? { bundled: f.file } : { sha1: f.sha1, name: f.name });
    // (Singleplayer's load orders: LIMEWAR, its Extras, then the mod over it; else the mod, then the
    // player's own WAD, whose levels win; the deathmatch extras last)
    const finish = (engine, mod, extras, prof) => X.withOn(game.key === 'limewar' ? X.lwFor(prof) : [], (lw) => X.withOn(dm ? X.dmFor(prof) : [], (dmx) => {
      const files = game.key === 'limewar' ? [...engine, ...game.files, ...lw, ...mod, ...extras, ...dmx] : [...engine, ...mod, ...extras, ...game.files, ...dmx];
      then({ game, base, files: files.map(src) });
    }));
    if (!base) return finish([], [], [], {});
    const p = X.modParts(base, { levels: false });
    return p.have(() => p.withExtras((f) => finish(f.engine, f.mod, f.extras, p.prof)));
  }

  function host(kind, st) {
    prepare(async ({ game, base, files }) => {
      st.busy = true; st.status = ''; render();
      try {
        const L = settings.lan;
        const catalog = await catalogFiles();
        const iwad = game.g.sha1 ? { sha1: game.g.sha1, name: game.g.file } : { bundled: game.g.file };
        const describe = async (s) => {
          const e = s.sha1 && library.entry(s.sha1);
          return { name: s.engine || s.bundled || s.name, md5: await md5Of(s, catalog), s: s.sha1 ? (e?.mod ? 'c' : 'o') : 'b', ...(e?.mod ? { id: e.mod } : {}) };
        };
        const map = game.maps.includes(L.map) ? L.map : game.maps[0];
        const m = base && X.modParts(base, { levels: false }).m;
        const advert = {
          title: game.label.replace(/\s+by Vio$/, ''), mod: m ? [m.title, m.version].filter(Boolean).join(' ') : '',
          iwad: { name: game.g.file, s: game.g.sha1 ? 'o' : 'b' }, pwads: await Promise.all(files.map(describe)), mode: L.mode, map,
        };
        const name = L.name || `${settings.playerName}'s game`;
        const rules = [...localStart({ ...settings.local, ...L, map, players: 1 }, game).rules, '+sv_hostname', name];
        let room = null;
        const chat = [];
        const stop = await startHosting(kind, (setAdvert) => (room = createRoom({
          name, hostName: settings.playerName, password, max: L.max, game: advert, setAdvert,
          onChange: () => { if (app.menu.screen?.lanLobby) render(); },
          onChat: (c) => { chat.push(c); if (chat.length > 50) chat.shift(); if (app.menu.screen?.lanLobby) render(); },
          onDatagram: (addr, bytes) => app.lanSession?.deliver(addr, bytes),
        })));
        endLan();
        lan = { kind, host: true, room, stop, chat, setup: { iwad, files, rules, bots: L.bots, maxClients: Math.min(64, L.max + 8) } };
        app.lanEnd = endLan;
        st.busy = false;
        app.menu.push(S.lanLobby());
      } catch (e) {
        console.error(e);
        st.busy = false;
        st.status = e.message || String(e);
        render();
      }
    });
  }

  // The lobby: who is in, the game, Start (the host) or waiting, and Leave.
  S.lanLobby = () => ({
    title: lan ? `${KIND_NAME[lan.kind]} Game` : 'Game',
    page: true,
    lanLobby: true,
    onBack: () => endLan(),
    items: () => {
      const r = lan ? (lan.host ? lan.room.room() : lan.conn.room) : null;
      if (!r) return [P('The game closed.', { center: true }), { type: 'action', label: 'Leave', run: () => app.menu.pop() }];
      const chat = lan.host ? lan.chat : lan.conn.chat;
      return [
        P(r.name, { center: true }),
        P(gameLine(r.game), { center: true, color: 'gray' }),
        GAP,
        H(`Players ${r.players.length}/${r.max}`),
        { type: 'info', lines: r.players.map((p) => p.name + (p.host ? '  (host)' : '')) },
        ...(chat.length ? [{ type: 'info', lines: chat.slice(-4).map((c) => `${c.from}: ${c.text}`), color: 'gray' }] : []),
        { type: 'text', label: 'Chat', max: 80, get: () => '', set: () => {}, submit: (t) => say(t) },
        GAP,
        lan.host ? { type: 'action', label: 'Start', run: () => startHost() }
          : P(r.started ? 'Joining the game...' : 'Waiting for the host to start.', { center: true, color: 'gray' }),
        { type: 'action', label: 'Leave', run: () => app.menu.pop() },
      ];
    },
  });

  function say(t) {
    t = String(t || '').trim();
    if (!t || !lan) return;
    if (lan.host) { lan.room.chat(t); lan.chat.push({ from: settings.playerName, text: t }); render(); } else lan.conn.say(t);
  }

  function startHost() {
    const l = lan;
    if (!l?.host) return;
    app.startLanHost({ ...l.setup, room: l.room, onStarted: () => { if (lan === l) l.room.start(); } });
  }

  // ---- finding and joining ------------------------------------------------------------------

  S.lanFind = (kind) => {
    const st = { rooms: [], error: '', waited: false, stop: null };
    const screen = {
      title: `Find a ${KIND_NAME[kind]} Game`,
      page: true,
      onBack: () => end(),
      items: () => {
        if (st.error) return [P(st.error, { center: true, color: 'red' })];
        const rows = st.rooms.flatMap((r) => [
          { type: 'action', label: String(r.name || 'Game').slice(0, 40), value: `${r.password ? 'locked  ' : ''}${r.players ?? '?'}/${r.max ?? '?'}`,
            run: () => app.menu.push(S.lanRoom(r, kind, end)) },
          P([r.host, gameLine(r.game), r.started ? 'in game' : ''].filter(Boolean).join(', '), { color: 'gray' }),
        ]);
        return [
          ...rows,
          ...(rows.length ? [] : [P(st.waited ? 'No games found.' : 'Looking for games...', { center: true, color: 'gray' })]),
          GAP,
          { type: 'text', label: 'Player name', max: 24, get: () => settings.playerName, set: (v) => update({ playerName: String(v).trim().slice(0, 24) }) },
        ];
      },
    };
    const show = () => { if (app.menu.stack.includes(screen)) render(); };
    st.stop = scanRooms(kind, (rooms) => { st.rooms = rooms; show(); });
    st.stop.catch((e) => { st.error = e.message || String(e); st.stop = null; show(); });
    setTimeout(() => { st.waited = true; show(); }, kind === 'bt' ? 12000 : 3000);
    // keep: the address of a room being joined (Bluetooth: its connection stays open)
    function end(keep) { st.stop?.then((f) => f(keep)).catch(() => {}); st.stop = null; }
    return screen;
  };

  // A room: its game, the files the player has, a password if it has one, and Join.
  S.lanRoom = (r, kind, endScan) => {
    const v = { info: null, files: null, catalog: [], have: [], error: '', password: '', busy: '' };
    const check = async () => {
      const res = await linkFetch(r.server + '/info');
      if (!res.ok) throw new Error('The game is gone.');
      v.info = await res.json();
      const g = v.info.game || {};
      v.catalog = await catalogFiles();
      v.have = await haveFor({ pwads: g.pwads || [] }, v.catalog);
      v.files = filesFor({ iwad: g.iwad?.name, pwads: (g.pwads || []).map((p) => ({ name: p.name, md5: p.md5, s: p.s })) }, v.have);
      render();
    };
    check().catch((e) => { v.error = e.message || String(e); render(); });
    const fetchable = (md5) => md5 && v.catalog.find((c) => c.md5 && c.md5.toLowerCase() === md5.toLowerCase());
    const iwadFetch = () => (v.files && !v.files.iwad.match && v.info.game.iwad?.md5 ? fetchable(v.info.game.iwad.md5) : null);
    const toFetch = () => (v.files ? [...v.files.pwads.filter((p) => !p.match && fetchable(p.md5)).map((p) => fetchable(p.md5)), ...(iwadFetch() ? [iwadFetch()] : [])] : []);
    return {
      title: String(r.name || 'Game').slice(0, 24),
      page: true,
      items: () => {
        const info = v.info || r;
        const items = [
          P(`${info.host || r.host || ''}: ${gameLine(info.game)}`, { center: true, color: 'gray' }),
          P(`${(info.players?.length ?? info.players) || 0}/${info.max} players${info.started ? ', in game' : ''}`, { center: true, color: 'gray' }),
          GAP,
        ];
        if (v.error && !v.files) return [...items, P(v.error, { center: true, color: 'red' })];
        const f = v.files;
        if (!f) return [...items, P('Checking your files...', { center: true, color: 'gray' })];
        const row = (label, value, valueColor) => ({ type: 'action', label, value, valueColor, disabled: true, run() {} });
        const g = v.info.game;
        items.push(H('Files'));
        items.push(row(g.iwad.name, f.iwad.match ? 'Yours' : f.iwad.substitute ? f.iwad.substitute.name : iwadFetch() ? mb(iwadFetch().size) : 'Missing',
          f.iwad.match ? null : f.iwad.substitute ? 'gray' : iwadFetch() ? 'gold' : 'red'));
        for (const p of f.pwads) {
          items.push(p.match ? row(p.name, p.match.builtin ? 'Built in' : p.match.src?.bundled ? 'Included' : 'Yours')
            : fetchable(p.md5) ? row(p.name, mb(fetchable(p.md5).size), 'gold') : row(p.name, 'Missing', 'red'));
        }
        // (the host's own files never travel: the player must have the same one)
        const need = f.pwads.filter((p) => !p.match && !fetchable(p.md5)).map((p) => p.name);
        if (!f.iwad.match && !f.iwad.substitute && !iwadFetch()) need.unshift(g.iwad.name);
        items.push(GAP);
        if (need.length) {
          items.push(P(`You need ${need.join(', ')}: the host's own file${need.length > 1 ? 's' : ''}. Add ${need.length > 1 ? 'them' : 'it'} in Settings > WADs.`, { center: true, color: 'red' }));
          return items;
        }
        if (info.password) items.push({ type: 'text', label: 'Password', max: 16, get: () => v.password, set: (x) => { v.password = String(x); } });
        if (v.busy) items.push(P(v.busy, { center: true }));
        else items.push({ type: 'action', label: toFetch().length ? 'Download and join' : 'Join', run: () => join() });
        if (v.error) items.push(P(v.error, { center: true, color: 'red' }));
        return items;
      },
    };

    async function join() {
      v.error = '';
      try {
        for (const c of toFetch()) {
          v.busy = `Downloading ${c.name}...`; render();
          await mods.fetch({ id: c.owner.id, files: [c] }, (done, total) => {
            const t = `Downloading ${c.name}: ${Math.floor((100 * done) / total)}%`;
            if (t !== v.busy) { v.busy = t; render(); }
          });
        }
        if (toFetch().length || v.files.pwads.some((p) => !p.match)) await check();
        v.busy = 'Joining...'; render();
        const f = v.files;
        const iwad = (f.iwad.match || f.iwad.substitute).src;
        const files = f.pwads.map((p) => (p.match.builtin ? { engine: p.name } : p.match.src));
        let playing = false;
        const play = (conn) => {
          if (playing || lan?.conn !== conn) return;
          playing = true;
          app.startOnline({ addr: SERVER_ADDR, name: conn.room.name }, { iwad, files, link: { socket: conn.gameSocket() } });
        };
        const conn = await joinRoom(r.server, {
          name: settings.playerName, password: v.password, kind,
          onEvent: (e) => {
            if (lan?.conn !== conn) return;
            if (e.type === 'start') play(conn);
            else if (e.type === 'bye') app.quitToTitle(e.text);
            else if (e.type === 'lost') app.quitToTitle('Lost the connection to the host.');
            else if (app.menu.screen?.lanLobby) render();
          },
        });
        endScan(r.server);
        endLan();
        lan = { kind, host: false, conn };
        app.lanEnd = endLan;
        v.busy = '';
        if (conn.room.started) play(conn);
        else app.menu.push(S.lanLobby());
      } catch (e) {
        v.busy = '';
        v.error = e.text || e.message || String(e);
        render();
      }
    }
  };

  return S;
}
