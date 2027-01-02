// Multiplayer's online rooms (docs/research/rooms.md): Host a game (a room with a code), Find game
// (the room list), Join by code and invite links (?join=CODE), and the room's lobby (lobby.js).
// ShareDoom's and ShareQuake's rooms, on Zandronum's own netcode: the host's page runs Zandronum's
// server and plays on it (app.startLanHost, as a LAN host), everyone else joins it as an ordinary
// client over the room's socket (app.startOnline with link). The room server only carries the
// datagrams (server/src/room.js, src/net/netroom.js).
//
// Only curated content: the games bundled with the page, the player's own Doom / Doom II (every
// joiner needs theirs), the Recommended mods with their releases and extras. A joiner's page
// downloads the catalogue files it lacks (asked first) when the game starts.
//
// After a game, everyone is back in the lobby: the room stays until its last member leaves. If the
// host leaves, the game ends (it ran on their page) and the next member hosts the room.

import { makeRoom, listRooms, roomInfo, openRoom, cleanCode, validCode, inviteLink, REASON_TEXT } from '../../net/netroom.js';
import { SERVER_ADDR } from '../../net/local.js';
import { settings } from '../settings.js';
import { SKILLS } from '../catalog.js';
import { clone } from '../theme.js';
import { modChoice, BIG_MODS, modMaps, modNames, namesFor } from '../modchoice.js';
import { mapLabel } from '../mapnames.js';
import { localAvailable } from '../screens-local.js';
import { hostGames, describeFiles, fileSources, fileCheck } from './gamefiles.js';
import { lobbyScreen, ACCESS } from './lobby.js';
import { draft, setDraft, roomSettings, roomRules, MODE_NAME, MODES, isDm, LIMITS, RULES, choiceMode } from './roomgame.js';

const P = (text, extra = {}) => ({ type: 'para', text, ...extra });
const GAP = { type: 'gap' };
const mb = (n) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;
const SHORT = { cooperative: 'COOP', survival: 'SURV', deathmatch: 'DM', teamplay: 'TDM', duel: 'DUEL', terminator: 'TERM', lastmanstanding: 'LMS',
  teamlms: 'TLMS', possession: 'POSS', teampossession: 'TPOS', invasion: 'INV', ctf: 'CTF', oneflagctf: '1CTF', skulltag: 'ST', domination: 'DOM' };
const ERRORS = {
  files: 'The room refused the game\'s files.', 'not ready': 'Not everyone is ready.', 'in game': 'A game is already under way.',
  'no late joining': 'The host does not let players join a game under way.', server: 'The room server had a problem.',
};

export function roomScreens(app, S, X) {
  const mc = modChoice(X);
  let cur = null;                // the room this page is in: { conn, ui }
  const render = () => app.menu.render();
  const inLobby = () => !!app.menu.screen?.roomLobby;
  const games = () => hostGames(X, { own: false });
  const gameOf = () => { const g = games(); return g.find((x) => x.key === draft.key) || g.find((x) => x.key === 'freedm') || g[0]; };
  // a room's level by name ("MAP61 - Attack"), for everyone: the mod's names, else the game's (a
  // player's own Doom or Doom II by the map's format when this page lacks it)
  const roomMapLabel = (s) => {
    const base = X.modList().find((m) => m.id === s.mod) || null;
    const own = base && modMaps(base, choiceMode(s.mode));
    const names = { ...(own ? {} : namesFor(s.game, games().find((x) => x.key === s.game)?.g, s.map) || {}), ...modNames(base) };
    return mapLabel(s.map, names);
  };

  // (the page going: a room hosted here would wait for its host, so everyone is told at once)
  addEventListener('pagehide', (e) => { if (cur && !e.persisted) cur.conn.leave(); });

  // the address shows the room's invite link while in it
  const setUrl = (code) => { try { history.replaceState(null, '', code ? inviteLink(code) : (() => { const u = new URL(location.href); u.searchParams.delete('join'); return u.href; })()); } catch { /* */ } };

  // ---- into a room, out of it ---------------------------------------------------------------------
  function connect(code, opts) {
    const held = [];
    const box = { c: null };
    return openRoom(code, {
      name: settings.playerName, ...opts,
      onEvent: (e) => { if (box.c) handle(box.c, e); else held.push(e); },
    }).then((conn) => {
      const c = { conn, ui: { chatDraft: '', status: '', progress: '', playing: false, pending: null, copied: false, password: '', sent: '' } };
      box.c = c;
      if (cur && cur.conn !== conn) cur.conn.leave();
      cur = c;
      setUrl(conn.code);
      app.menu.reset(S.main());
      app.menu.push(S.multiplayer());
      app.menu.push(lobby(c));
      for (const e of held.splice(0)) handle(c, e);
      return c;
    });
  }

  function leave() {
    const c = cur;
    cur = null;
    setUrl(null);
    if (c) c.conn.leave();
    while (app.menu.stack.length > 1 && app.menu.stack.some((s) => s.roomLobby)) app.menu.stack.pop();
    app.menu.render();
  }

  function handle(c, e) {
    if (cur !== c) return;
    const { conn, ui } = c;
    switch (e.type) {
      case 'start':
        if (!conn.isHost) play(c, e.start);
        break;
      case 'ended': {
        ui.pending = null;
        if (conn.isHost && e.reason !== 'host-left') break;
        const text = e.reason === 'host-left' ? 'The host left. The game is over.' : 'The host ended the game.';
        if (ui.playing) { app.quitToTitle(text); return; }
        ui.status = text;        // (back already: the game's connection went first)
        break;
      }
      case 'host':
        if (e.member === conn.you) ui.status = '';
        break;
      case 'error': {
        const text = ERRORS[e.reason] || `The room said: ${e.reason}`;
        if (conn.isHost && ui.playing && ['files', 'not ready', 'in game'].includes(e.reason)) { app.quitToTitle(text); return; }
        ui.status = text;
        break;
      }
      case 'resuming': ui.status = 'Connection lost: reconnecting...'; break;
      case 'resumed': ui.status = ''; break;
      case 'closed': {
        cur = null;
        setUrl(null);
        if (ui.playing) { app.quitToTitle(e.text); return; }
        app.menu.reset(S.main());
        app.menu.push(S.multiplayer());
        app.menu.push({ title: 'Room', items: [P(e.text, { center: true })] });
        return;
      }
      default:
    }
    if (inLobby()) render();
  }

  // A game ended on this page (main.js backToTitle): back to the room's lobby, the room kept.
  app.roomBack = (error) => {
    const c = cur;
    if (!c) return false;
    const { conn, ui } = c;
    if (ui.playing) {
      ui.playing = false;
      if (conn.isHost) { conn.onDatagram = null; if (conn.room?.inGame) conn.ended(); }
      else if (conn.room?.inGame && conn.me?.playing) conn.leaveGame();
    }
    ui.status = error || '';
    ui.progress = '';
    app.menu.push(S.multiplayer());
    app.menu.push(lobby(c));
    return true;
  };

  // ---- playing --------------------------------------------------------------------------------
  // A joiner: the game's files (those the page lacks fetched first, asked), then into the host's server.
  async function play(c, start, agreed = false) {
    const { conn, ui } = c;
    if (ui.playing || ui.fetching || !start?.files) return;
    const check = fileCheck(start.files);
    try { await check.check(); } catch (e) { ui.status = e.message || String(e); render(); return; }
    if (cur !== c) return;
    const need = check.need();
    if (need.length) {
      ui.status = `You need ${need.join(', ')}: add ${need.length > 1 ? 'them' : 'it'} in Settings > WADs.`;
      conn.leaveGame();
      if (inLobby()) render();
      return;
    }
    if (check.toFetch().length && !agreed) {
      ui.pending = { start, size: check.size() };
      if (inLobby()) render();
      return;
    }
    ui.pending = null;
    ui.status = '';
    if (check.toFetch().length) {
      ui.fetching = true;
      try {
        await check.download((t) => { ui.progress = t; if (inLobby()) render(); });
      } catch (e) {
        ui.fetching = false; ui.progress = ''; ui.status = e.text || e.message || String(e); render(); return;
      }
      ui.fetching = false;
      ui.progress = '';
      if (cur !== c || !conn.room?.inGame) { render(); return; }
    }
    ui.playing = true;
    const { iwad, files } = check.sources();
    app.startOnline({ addr: SERVER_ADDR, name: conn.room.name }, { iwad, files, link: { socket: conn.gameSocket() } });
  }

  const joinLabel = (c) => (c.ui.pending ? `Download and join (${mb(c.ui.pending.size)})` : 'Join game');
  function joinGame(c) {
    if (c.ui.pending) return play(c, c.ui.pending.start, true);
    c.ui.status = '';
    c.conn.joinGame();
  }

  function startProblem(c) {
    const r = c.conn.room;
    if (!r) return 'Connecting...';
    if (r.readyUp && r.members.some((m) => !m.host && m.connected && !m.ready)) return 'Waiting for everyone to be ready.';
    return null;
  }

  // The host: the game's files (downloaded first if need be, asked), then Zandronum's server on this
  // page with this player as its seat; the room lets everyone in once it is up.
  function start(c) {
    const { conn, ui } = c;
    if (startProblem(c) || ui.playing) return;
    const game = gameOf();
    const L = { ...draft, mode: choiceMode(draft.mode) };
    // (game: the one to start; the shareware with a mod is Freedoom: Phase 1 with doom1.wad over it)
    mc.prepare(L, game, async ({ base, files, prof, game: g }) => {
      if (cur !== c) return;
      const s = roomSettings(X, game, mc);
      sync(c, true);
      let desc;
      try { desc = await describeFiles(g, base, files, X, { mode: s.mode, map: s.map }); } catch (e) { ui.status = e.message || String(e); render(); return; }
      ui.status = '';
      ui.playing = true;
      conn.onDatagram = (addr, bytes) => app.lanSession?.deliver(addr, bytes);
      const iwad = g.g.sha1 ? { sha1: g.g.sha1, name: g.g.file } : { bundled: g.g.file };
      const bots = Math.max(0, Math.min(s.bots, s.maxPlayers - conn.room.members.filter((m) => m.connected).length));
      app.startLanHost({
        iwad, files: fileSources(files), rules: [...roomRules(s), '+sv_hostname', conn.room.name], bots,
        maxClients: Math.min(64, s.maxPlayers + 4), profile: prof?.profile || null, room: conn,
        onStarted: () => { if (cur === c) conn.start(desc); },
      });
    });
  }

  function copyLink(c) {
    const url = inviteLink(c.conn.code);
    const done = () => { c.ui.copied = true; render(); setTimeout(() => { c.ui.copied = false; if (inLobby()) render(); }, 2000); };
    try { navigator.clipboard.writeText(url).then(done, () => { c.ui.status = url; render(); }); } catch { c.ui.status = url; render(); }
  }

  function kick(c, m) {
    app.menu.push({ title: 'Kick', items: [
      P(`Ask ${m.name} to leave the room?`, { center: true }),
      { type: 'action', label: 'Kick', run: () => { c.conn.kick(m.id); app.menu.pop(); } },
      { type: 'action', label: 'Cancel', run: () => app.menu.pop() },
    ] });
  }

  // The host's settings go to the room whenever they change.
  function sync(c, force = false) {
    if (!c.conn.isHost || c.conn.room?.inGame) return;
    const msg = { settings: roomSettings(X, gameOf(), mc), name: draft.name || `${settings.playerName}'s game`, readyUp: draft.readyUp, late: draft.late };
    const said = JSON.stringify(msg);
    if (said === c.ui.sent && !force) return;
    c.ui.sent = said;
    c.conn.settings(msg);
  }

  // ---- the settings box ---------------------------------------------------------------------------
  function settingItems(c, room) {
    if (!c.conn.isHost) return readonlyItems(room);
    const family = app.theme()?.name === 'doom' ? 'doom' : 'freedoom';
    const set = (patch) => { setDraft(patch); sync(c); };
    const dd = (label, options, get, setv, extra = {}) => ({ type: 'dropdown', label, options, get, set: setv, ...extra });
    const gs = games();
    const game = gameOf();
    const L = { ...draft, mode: choiceMode(draft.mode) };
    const maps = mc.withMaps(L, game).maps;
    const lim = LIMITS(draft.mode);
    const num = (label, key, values, zero = 'None', fmt = String) => dd(label, values.map((v) => [v, v ? fmt(v) : zero]), () => draft[key], (v) => set({ [key]: v }));
    const items = [
      dd('Game', gs.map((x) => [x.key, x.label]), () => game.key, (v) => {
        const ng = gs.find((x) => x.key === v);
        set({ key: v, map: ng.maps[0], ...(ng.deathmatch && !isDm(draft.mode) ? { mode: 'deathmatch' } : {}) });
      }),
      ...mc.rows(L, (p) => set(p), game).map((it) => (it.type === 'choice' ? { ...it, type: 'dropdown', set: (v) => { it.set(v); sync(c); } } : it.type === 'toggle' ? { ...it, set: (v) => { it.set(v); sync(c); } } : it)),
      dd('Map', mc.mapOptions(L, game), () => (maps.includes(draft.map) ? draft.map : maps[0]), (v) => set({ map: v })),
      dd('Mode', MODES.map((m) => [m, MODE_NAME[m]]), () => draft.mode, (v) => set({ mode: v })),
      dd('Skill', SKILLS.map((sk, i) => [i, sk[family]]), () => draft.skill, (v) => set({ skill: v })),
    ];
    if (lim.fraglimit) items.push(num('Frag limit', 'fraglimit', [0, 5, 10, 15, 20, 30, 50, 100]));
    items.push(num('Time limit', 'timelimit', [0, 5, 10, 15, 20, 30, 60], 'None', (v) => `${v} min`));
    if (lim.pointlimit) items.push(num('Point limit', 'pointlimit', [0, 1, 3, 5, 10, 20, 50]));
    if (lim.duellimit) items.push(num('Duel limit', 'duellimit', [0, 1, 3, 5, 10]));
    if (lim.winlimit) items.push(num('Win limit', 'winlimit', [0, 1, 3, 5, 10]));
    if (lim.maxLives) items.push(num('Lives', 'maxLives', [0, 1, 2, 3, 5, 10], 'Unlimited'));
    if (lim.maxTeams) {
      items.push(dd('Teams', [2, 3, 4].map((n) => [n, String(n)]), () => draft.maxTeams, (v) => set({ maxTeams: v })));
      items.push(dd('Team damage', [[0, 'Off'], [0.25, '25%'], [0.5, '50%'], [1, 'Full']], () => draft.teamDamage, (v) => set({ teamDamage: v })));
    }
    if (!isDm(draft.mode)) items.push(dd('Lose on death', [['none', 'Nothing'], ['weapons', 'Weapons'], ['all', 'Everything']], () => draft.coopLose, (v) => set({ coopLose: v })));
    items.push(
      dd('Max players', Array.from({ length: 15 }, (_, i) => [i + 2, String(i + 2)]), () => draft.maxPlayers, (v) => set({ maxPlayers: v, bots: Math.min(draft.bots, v - 1) })),
      dd('Bots', Array.from({ length: draft.maxPlayers }, (_, v) => [v, v ? String(v) : 'None']), () => Math.min(draft.bots, draft.maxPlayers - 1), (v) => set({ bots: v })),
    );
    if (draft.bots) items.push(dd('Bot skill', [[0, 'Very easy'], [1, 'Easy'], [2, 'Normal'], [3, 'Hard'], [4, 'Nightmare']], () => draft.botSkill, (v) => set({ botSkill: v })));
    items.push(
      { type: 'toggle', label: 'Monsters', get: () => !draft.flags.noMonsters, set: (v) => set({ flags: { ...draft.flags, noMonsters: !v } }) },
      { type: 'action', label: 'Rules...', run: () => app.menu.push(rulesScreen(c)) },
      { type: 'heading', label: 'Room', left: true },
      { type: 'text', label: 'Name', max: 32, get: () => draft.name || `${settings.playerName}'s game`, set: (v) => set({ name: String(v).trim().slice(0, 32) }) },
      dd('Privacy', ACCESS, () => room.access, (v) => { setDraft({ access: v }); if (v !== 'password') c.conn.access(v); else if (c.ui.password) c.conn.access(v, c.ui.password); else render(); }, { id: 'room-privacy' }),
    );
    if (room.access === 'password' || draft.access === 'password') {
      items.push({ type: 'text', label: 'Password', max: 16, placeholder: 'None', get: () => c.ui.password, set: (v) => { c.ui.password = String(v).slice(0, 16); if (c.ui.password) c.conn.access('password', c.ui.password); } });
    }
    items.push(
      dd('Start', [[true, 'Everyone ready'], [false, "Host's call"]], () => draft.readyUp, (v) => set({ readyUp: v })),
      dd('Late joiners', [[true, 'Yes'], [false, 'No']], () => draft.late, (v) => set({ late: v })),
    );
    const base = mc.current(L, game);
    if (base && BIG_MODS.has(base.id) && !localAvailable()) items.push(P('Hosting runs two engines here: big mods may be slow.', { color: 'gray' }));
    if (draft.maxPlayers > 8 && !localAvailable()) items.push(P('More than 8 players need a fast connection and device.', { color: 'gray' }));
    sync(c);
    return items;
  }

  function readonlyItems(room) {
    const s = room.settings;
    const ro = (label, text) => ({ type: 'dropdown', label, options: [[0, String(text)]], get: () => 0, set() {}, readonly: true });
    const lim = LIMITS(s.mode);
    const items = [ro('Game', s.title), ro('Mod', s.modTitle || 'None'), ro('Map', roomMapLabel(s)), ro('Mode', MODE_NAME[s.mode] || s.mode),
      ro('Skill', (SKILLS[s.skill] || SKILLS[2]).doom)];
    if (lim.fraglimit) items.push(ro('Frag limit', s.fraglimit || 'None'));
    items.push(ro('Time limit', s.timelimit ? `${s.timelimit} min` : 'None'));
    if (lim.pointlimit) items.push(ro('Point limit', s.pointlimit || 'None'));
    if (lim.duellimit) items.push(ro('Duel limit', s.duellimit || 'None'));
    if (lim.winlimit) items.push(ro('Win limit', s.winlimit || 'None'));
    if (lim.maxLives) items.push(ro('Lives', s.maxLives || 'Unlimited'));
    if (lim.maxTeams) items.push(ro('Teams', s.maxTeams));
    items.push(ro('Max players', s.maxPlayers), ro('Bots', s.bots || 'None'), ro('Monsters', s.flags?.noMonsters ? 'Off' : 'On'),
      { type: 'heading', label: 'Room', left: true },
      ro('Start', room.readyUp ? 'Everyone ready' : "Host's call"), ro('Late joiners', room.late ? 'Yes' : 'No'));
    return items;
  }

  // Every rule a host may switch (dmflags and friends), on one screen by category: a box per category
  // in two columns (Items and Game, Players and Monsters); on a phone one category at a time, picked
  // at the top (Left / Right, or a tap), each fitting the screen.
  const rulesLayout = () => {
    const S = Math.floor(Math.min(innerWidth / 470, innerHeight / 290));
    return S >= 2 ? { name: 'rules2', S: Math.min(4, S) } : { name: 'rules1', S: 2 };
  };
  let rulesPage = RULES[0][0];
  const rulesScreen = (c) => ({
    title: 'Rules',
    layout: () => rulesLayout().name,
    scale: () => rulesLayout().S,
    panels: () => {
      const toggle = ([k, label]) => ({ type: 'toggle', label, get: () => !!draft.flags[k], set: (v) => { setDraft({ flags: { ...draft.flags, [k]: v } }); if (cur === c) sync(c); } });
      const box = ([head, list]) => ({ id: 'rules-' + head.toLowerCase(), title: head, items: list.map(toggle) });
      // (the menu adds Back to the button row)
      if (rulesLayout().name === 'rules2') return [...RULES.map(box), { id: 'buttons', row: true, items: [] }];
      const page = RULES.find(([head]) => head === rulesPage) || RULES[0];
      return [
        { id: 'buttons', row: true, items: [{ type: 'choice', label: 'Rules', options: RULES.map(([head]) => [head, head]), get: () => page[0], set: (v) => { rulesPage = v; render(); } }] },
        box(page),
      ];
    },
  });

  // one lobby screen per room (its actions bound to it)
  function lobby(c) {
    return lobbyScreen({
      app, get conn() { return c.conn; }, ui: c.ui,
      settingItems: (room) => settingItems(c, room), mapLabel: roomMapLabel,
      start: () => start(c), startProblem: () => startProblem(c),
      ready: (on) => c.conn.ready(on), joinGame: () => joinGame(c), joinLabel: () => joinLabel(c),
      leave: () => leave(), copyLink: () => copyLink(c), kick: (m) => kick(c, m),
    });
  }

  // ---- hosting, joining -----------------------------------------------------------------------------
  const busy = (title, text) => {
    const st = { text, error: '' };
    const screen = { title, items: () => [P(st.error || st.text, { center: true, color: st.error ? 'red' : null })] };
    app.menu.push(screen);
    return { screen, fail: (e) => { st.error = e; if (app.menu.screen === screen) render(); } };
  };

  S.roomHost = () => {
    const b = busy('Host a Game', 'Making a room...');
    const game = gameOf();
    const access = draft.access === 'password' ? 'public' : draft.access;     // (the password is never kept: set it in the room)
    makeRoom({ name: draft.name || `${settings.playerName}'s game`, access, settings: roomSettings(X, game, mc), readyUp: draft.readyUp, late: draft.late })
      .then(({ code, hostToken }) => connect(code, { token: hostToken }))
      .catch((e) => b.fail(e.message || String(e)));
  };

  /** Join a room by its code (from Find game, Join by code or an invite link). */
  S.roomJoin = async (code, { password = null, screen = null } = {}) => {
    code = cleanCode(code);
    if (!validCode(code)) { screen?.fail?.('A room code has 6 letters and digits.'); return; }
    const b = screen || busy('Join', `Joining room ${code}...`);
    try {
      if (password === null) {
        const info = await roomInfo(code);
        if (info.access === 'password') { if (app.menu.screen === b.screen) app.menu.pop(); app.menu.push(S.roomPassword(code, info)); return; }
      }
      await connect(code, { password: password || '' });
    } catch (e) {
      if (e.reason === 'password' && password !== null) { b.fail(REASON_TEXT.password); return; }
      b.fail(e.message || String(e));
    }
  };

  S.roomPassword = (code, info = {}) => {
    const st = { password: '', error: '', busy: false };
    const screen = {
      title: 'Password',
      items: () => [
        P(info.name || `Room ${code}`, { center: true }),
        { type: 'text', label: 'Password', max: 16, password: true, get: () => st.password, set: (v) => { st.password = String(v); } },
        st.busy ? P('Joining...', { center: true }) : { type: 'action', label: 'Join', run: go },
        ...(st.error ? [P(st.error, { center: true, color: 'red' })] : []),
      ],
    };
    function go() {
      st.busy = true; st.error = ''; render();
      S.roomJoin(code, { password: st.password, screen: { screen, fail: (e) => { st.busy = false; st.error = e; render(); } } });
    }
    return screen;
  };

  S.roomCode = () => {
    const st = { code: '', error: '', busy: false };
    const screen = {
      title: 'Join by Code',
      items: () => [
        { type: 'text', label: 'Code', max: 6, get: () => st.code, set: (v) => { st.code = cleanCode(v); }, submit: (v) => { st.code = cleanCode(v); go(); } },
        st.busy ? P('Joining...', { center: true }) : { type: 'action', label: 'Join', run: go },
        P(st.error || 'The host\'s room code, or open their invite link.', { center: true, color: st.error ? 'red' : 'gray' }),
      ],
    };
    function go() {
      st.busy = true; st.error = ''; render();
      S.roomJoin(st.code, { screen: { screen, fail: (e) => { st.busy = false; st.error = e; render(); } } });
    }
    return screen;
  };

  // The room list: a search, a code and Join, Refresh; a Doom box per room.
  S.roomFind = () => {
    const st = { rooms: null, error: '', search: '', code: '', status: '' };
    const refresh = async () => {
      st.rooms = null; st.error = ''; render();
      try { st.rooms = await listRooms(); } catch (e) { st.error = e.message || String(e); }
      if (app.menu.screen === screen) render();
    };
    const narrow = () => innerWidth < 640;
    const matches = (r) => {
      const q = st.search.trim().toLowerCase();
      return !q || [r.name, r.hostName, r.game?.title, r.game?.mod, MODE_NAME[r.game?.mode], r.game?.map].some((s) => s && String(s).toLowerCase().includes(q));
    };
    const joinCode = () => S.roomJoin(st.code, { screen: { screen, fail: (e) => { st.status = e; render(); } } });
    const screen = {
      title: 'Find Game',
      roomFind: true,
      layout: () => (narrow() ? 'find find1' : 'find'),
      scale: () => (narrow() ? 2 : Math.max(2, Math.min(4, Math.floor(Math.min(innerWidth / 470, innerHeight / 300))))),
      panels: () => {
        const list = (st.rooms || []).filter(matches);
        return [
          { id: 'controls', row: true, items: [
            { type: 'text', label: 'Search', max: 24, live: true, placeholder: 'Name, game, map', get: () => st.search, set: (v) => { st.search = v; render(); } },
            { type: 'text', label: 'Code', max: 6, get: () => st.code, set: (v) => { st.code = cleanCode(v); }, submit: (v) => { st.code = cleanCode(v); joinCode(); } },
            { type: 'action', label: 'Join', run: joinCode },
            { type: 'action', label: 'Refresh', run: refresh },
          ] },
          { id: 'rooms', items: [
            ...(st.rooms === null ? [P(st.error || 'Looking for rooms...', { color: st.error ? 'red' : 'gray', center: true })] : []),
            ...(st.rooms && !st.rooms.length ? [P('No open rooms right now. Host one!', { color: 'gray', center: true })] : []),
            ...(st.rooms?.length && !list.length ? [P('No rooms match.', { color: 'gray', center: true })] : []),
            ...list.map(card),
            ...(st.status ? [P(st.status, { color: 'red', center: true })] : []),
          ] },
        ];
      },
    };
    function card(r) {
      const full = r.players >= r.maxPlayers;
      return {
        type: 'custom', cls: 'room-row', label: r.name, room: r.code, full,
        run: () => (full ? (st.status = 'That room is full.', render()) : r.access === 'password' ? app.menu.push(S.roomPassword(r.code, r)) : S.roomJoin(r.code, { password: '' })),
        render: ({ t, S: sc, sel }) => {
          const txt = (s, color) => clone(t.smallText(String(s).toUpperCase(), { color }), sc);
          const el = document.createElement('div');
          el.className = 'roomcard' + (sel ? ' sel' : '') + (full ? ' full' : '');
          el.dataset.code = r.code;
          const th = document.createElement('div');
          th.className = 'thumb';
          th.style.display = 'flex'; th.style.alignItems = 'center'; th.style.justifyContent = 'center';
          th.append(clone(t.smallText(SHORT[r.game?.mode] || 'DM', { color: 'gold' }), sc * 1.5));
          const mid = document.createElement('div');
          mid.className = 'rtext';
          const line = (s, color) => { const d = document.createElement('div'); d.append(txt(s, color)); return d; };
          mid.append(line(r.name, sel ? 'white' : null), line(`${MODE_NAME[r.game?.mode] || ''} - ${[r.game?.title, r.game?.mod].filter(Boolean).join(' + ')}`, 'gold'),
            line(`${r.game?.map || ''}  ${r.hostName ? 'by ' + r.hostName : ''}`, 'gray'));
          const side = document.createElement('div');
          side.className = 'rside';
          const count = document.createElement('div');
          count.className = 'rcount';
          count.append(txt(`${r.players}/${r.maxPlayers}`, full ? 'red' : 'white'));
          const tags = document.createElement('div');
          tags.className = 'rtags';
          if (r.inGame) tags.append(txt('In game', 'gold'));
          if (r.bots) tags.append(txt(`${r.bots} bot${r.bots > 1 ? 's' : ''}`, 'gray'));
          if (r.access === 'password') tags.append(txt('Password', 'gray'));
          side.append(count, tags);
          el.append(th, mid, side);
          return el;
        },
      };
    }
    refresh();
    return screen;
  };

  /** The Multiplayer screen's rooms: Host a game, Find game, Join by code. */
  S.roomItems = () => [
    { type: 'action', label: 'Host a game', run: () => S.roomHost() },
    { type: 'action', label: 'Find game', run: () => app.menu.push(S.roomFind()) },
    { type: 'action', label: 'Join by code', run: () => app.menu.push(S.roomCode()) },
  ];

  /** An invite link (?join=CODE): straight to that room. */
  S.inviteFromUrl = () => {
    const code = cleanCode(new URLSearchParams(location.search).get('join') || '');
    if (!validCode(code)) return;
    app.menu.push(S.multiplayer());
    S.roomJoin(code);
  };

  S.room = () => cur;
  return S;
}

