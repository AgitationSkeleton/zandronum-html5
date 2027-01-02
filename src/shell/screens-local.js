// Local multiplayer (splitscreen): its setup screen, modelled on ShareDoom's S.splitscreen. Each
// player is an engine of their own, all clients of a Zandronum server in the page (src/net/local.js,
// app.startLocal in main.js). Computers only for now (every player is a whole engine).

import { settings, update, LOCAL_DEVICES, LOCAL_MODES } from './settings.js';
import { SKILLS } from './catalog.js';
import { GamepadInput } from '../input/gamepad.js';
import { clone } from './theme.js';
import { modChoice, BIG_MODS } from './modchoice.js';
import { LIMEWAR_MAPS } from './mapnames.js';

const P = (text, extra = {}) => ({ type: 'para', text, ...extra });

/** A computer with room for several engines: not a phone or tablet, not a small-memory device. */
export const localAvailable = () =>
  !(matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches)
  && !(navigator.deviceMemory && navigator.deviceMemory < 4);

// Zandronum's player colours (userinfo "color"), by name
export const COLORS = [['00 c0 00', 'Green'], ['c0 00 00', 'Red'], ['30 50 ff', 'Blue'], ['e0 c0 00', 'Yellow'],
  ['ff 80 00', 'Orange'], ['a0 00 e0', 'Purple'], ['00 c0 c0', 'Cyan'], ['e0 e0 e0', 'White']];

// Zandronum's two standard teams by number (changeteam takes the number; a mod's teams keep their order)
export const TEAMS = [['auto', 'Auto'], [0, 'Blue'], [1, 'Red']];
/** The console command that takes a seat from the spectators into the game on its team. */
export const joinCommand = (team) => (team === 0 || team === 1 ? `zh_jointeam ${team}` : 'join');

export const MODE_LABEL = { coop: 'Co-op', dm: 'Deathmatch', tdm: 'Team DM', survival: 'Survival', lms: 'Last Man Standing' };

/** Why a setup cannot start, or null. */
export function localProblem(setup) {
  const d = setup.devices.slice(0, setup.players);
  // (touch is shared: every touch player has their own controls in their own view)
  if (d.find((x, i) => x !== 'touch' && d.indexOf(x) !== i)) return 'Two players have the same controller. Give every player their own.';
  return null;
}

/**
 * The games a local match can be played on (games from screens.js: IWADs and the player's own,
 * LIMEWAR on FreeDM): [{ key, label, g, files, map, deathmatch, maps }].
 */
export function localGames(iwadGames) {
  const maps = (g) => (g.format === 'ExMy'
    ? [1, 2, 3, 4].filter((e) => g.episodes.some((x) => x.episode === e)).flatMap((e) => Array.from({ length: 9 }, (_, i) => `E${e}M${i + 1}`))
    : Array.from({ length: 32 }, (_, i) => `MAP${String(i + 1).padStart(2, '0')}`));
  const out = iwadGames.filter((g) => !['heretic', 'hexen'].includes(g.game)).map((g) => ({ key: g.id, label: g.title, g, files: [], maps: maps(g), deathmatch: !!g.skirmish }));
  const freedm = iwadGames.find((g) => g.id === 'freedm');
  if (freedm) out.push({ key: 'limewar', label: 'LIMEWAR  by Vio', g: freedm, files: [{ file: 'limewar_zandro_v1.wad' }],
    maps: LIMEWAR_MAPS, deathmatch: true });      // (every level it has: LIME01-LIME11, LIME31, LIME33, LIME34)
  return out;
}

export function localScreens(app, S, iwadGames, X) {
  const mc = modChoice(X);              // (a Recommended mod over the game: Brutal Doom, D4V, the PSX Doom TC)
  const set = (patch) => update({ local: { ...settings.local, ...patch } });
  const at = (key, i, v) => { const a = [...settings.local[key]]; a[i] = v; set({ [key]: a }); };
  const padLabel = (k) => `Gamepad ${k + 1}${GamepadInput.pads().some((p) => p.index === k) ? '' : ' (none)'}`;
  const deviceLabel = (d) => (d === 'kbd' ? 'Keyboard + mouse' : d === 'touch' ? 'Touch screen' : padLabel(+d.slice(3)));
  // (Touch screen: on a computer with one, e.g. a touch laptop or a tablet with a keyboard)
  const devices = (i) => LOCAL_DEVICES.filter((d) => d !== 'touch' || navigator.maxTouchPoints > 0 || settings.local.devices[i] === 'touch');

  // ShareDoom's lobby, cut back: the players on the left (a bar each, opened to change it), the
  // game on the right, Start and Back below the players
  const layoutOf = () => {
    const s = Math.floor(Math.min(innerWidth / 440, innerHeight / 230));
    return innerWidth >= 720 ? { name: 'local2', S: Math.max(2, Math.min(4, s)) } : { name: 'local1', S: 2 };
  };
  // the boxes' widths inside their frames, in Doom pixels, for wrapping the notes (style.css .layout-local2:
  // min(96vw, 470) wide, the players 1 part and the game 1.25, frames and padding 2 x 9)
  const innerOf = (lay, id) => {
    if (lay.name !== 'local2') return undefined;
    const w = Math.min((innerWidth * 0.96) / lay.S, 470) - 3;
    return Math.floor((id === 'players' ? w : w * 1.25) / 2.25) - 20;
  };
  const hex = (c, k = 1) => '#' + c.split(' ').map((x) => Math.round(parseInt(x, 16) * k).toString(16).padStart(2, '0')).join('');
  const teamName = (t) => TEAMS.find(([v]) => v === t)?.[1] || 'Auto';

  function playerBar(t, S, sel, i) {
    const L = settings.local;
    const bar = document.createElement('div');
    bar.className = 'pslot human' + (sel ? ' sel' : '');
    bar.style.setProperty('--pc', hex(L.colors[i], 0.85));
    bar.style.setProperty('--pd', hex(L.colors[i], 0.35));
    bar.style.minHeight = 'auto';
    const txt = (v, color) => clone(t.smallText(String(v).toUpperCase(), { color }), S);
    const num = document.createElement('div');
    num.className = 'face';
    num.style.width = num.style.height = `calc(var(--s) * 18px)`;
    num.append(clone(t.bigText(String(i + 1)), S));
    const info = document.createElement('div');
    info.className = 'pinfo';
    const top = document.createElement('div');
    top.className = 'pname';
    top.append(txt(L.names[i] || `Player ${i + 1}`, 'white'));
    const tags = document.createElement('div');
    tags.className = 'ptags';
    tags.append(txt(deviceLabel(L.devices[i]), 'gold'));
    if (L.mode === 'tdm') tags.append(txt(teamName(L.teams[i]), L.teams[i] === 0 ? 'blue' : L.teams[i] === 1 ? 'red' : 'gray'));
    info.append(top, tags);
    bar.append(num, info);
    return bar;
  }

  // one player's own settings
  S.localPlayer = (i) => ({
    title: `Player ${i + 1}`,
    items: () => [
      { type: 'choice', label: 'Controller', options: devices(i).map((d) => [d, deviceLabel(d)]), get: () => settings.local.devices[i], set: (v) => at('devices', i, v) },
      { type: 'text', label: 'Name', max: 24, get: () => settings.local.names[i], set: (v) => at('names', i, v) },
      { type: 'choice', label: 'Colour', options: COLORS, get: () => settings.local.colors[i], set: (v) => at('colors', i, v) },
      // (in team games, here or on a server: Auto lets the server balance the teams)
      { type: 'choice', label: 'Team', options: TEAMS, get: () => settings.local.teams[i], set: (v) => at('teams', i, v) },
    ],
  });

  S.local = () => ({
    title: 'Local Multiplayer',
    layout: () => layoutOf().name,
    scale: () => layoutOf().S,
    panels: () => {
      const L = settings.local;
      const games = localGames(iwadGames());
      const game = games.find((x) => x.key === L.game) || games[0];
      // (the levels offered: a mod's own, Brutal Doom 64's, in deathmatch only its deathmatch ones; never a TITLEMAP)
      const gm = mc.withMaps(L, game);
      const family = app.theme()?.name === 'doom' ? 'doom' : 'freedoom';
      const players = [
        { type: 'choice', label: 'Players', options: [[2, '2'], [3, '3'], [4, '4']], get: () => settings.local.players, set: (v) => set({ players: v }) },
        ...Array.from({ length: L.players }, (_, i) => ({ type: 'custom', cls: 'pslot-row',
          run: () => app.menu.push(S.localPlayer(i)), render: ({ t, S: sc, sel }) => playerBar(t, sc, sel, i) })),
      ];
      const game_ = [
        { type: 'choice', label: 'Game', options: games.map((x) => [x.key, x.label]), get: () => game.key,
          set: (v) => { const ng = games.find((x) => x.key === v); set({ game: v, map: ng.maps[0], mode: ng.deathmatch ? 'dm' : settings.local.mode }); } },
        ...mc.rows(L, set, game),
        { type: 'dropdown', label: 'Map', options: mc.mapOptions(L, game), get: () => (gm.maps.includes(L.map) ? L.map : gm.maps[0]), set: (v) => set({ map: v }) },
        { type: 'choice', label: 'Mode', options: LOCAL_MODES.map((m) => [m, MODE_LABEL[m]]), get: () => settings.local.mode, set: (v) => set({ mode: v }) },
        { type: 'choice', label: 'Skill', options: SKILLS.map((sk, i) => [i, sk[family]]), get: () => settings.local.skill, set: (v) => set({ skill: v }) },
        { type: 'toggle', label: 'Monsters', get: () => settings.local.monsters, set: (v) => set({ monsters: v }) },
      ];
      if (L.mode !== 'coop' && L.mode !== 'survival') {
        game_.push({ type: 'choice', label: 'Frag limit', options: [0, 5, 10, 15, 20, 30, 50].map((v) => [v, v ? String(v) : 'None']),
          get: () => settings.local.fraglimit, set: (v) => set({ fraglimit: v }) });
      }
      game_.push(
        { type: 'choice', label: 'Time limit', options: [0, 5, 10, 15, 20, 30, 60].map((v) => [v, v ? `${v} min` : 'None']),
          get: () => settings.local.timelimit, set: (v) => set({ timelimit: v }) },
        { type: 'choice', label: 'Bots', options: Array.from({ length: 9 }, (_, v) => [v, v ? String(v) : 'None']), get: () => settings.local.bots, set: (v) => set({ bots: v }) },
      );
      if (L.bots) {
        game_.push({ type: 'choice', label: 'Bot skill', options: [[0, 'Very easy'], [1, 'Easy'], [2, 'Normal'], [3, 'Hard'], [4, 'Nightmare']],
          get: () => settings.local.botskill, set: (v) => set({ botskill: v }) });
      }
      if (L.players === 2) {
        game_.push({ type: 'choice', label: 'Views', options: [[false, 'Top and bottom'], [true, 'Side by side']], get: () => settings.local.side, set: (v) => set({ side: v }) });
      }
      game_.push({ type: 'choice', label: 'Sound', options: [['all', 'All players'], ['p1', 'Player 1']], get: () => settings.local.sound, set: (v) => set({ sound: v }) });
      const buttons = [
        { type: 'action', label: 'Start', run: () => {
          const problem = localProblem(settings.local);
          if (problem) return app.menu.push({ title: 'Local Multiplayer', items: [P(problem, { center: true })] });
          // (the mod's files, downloaded first if need be, in Singleplayer's order; its own config for player 1)
          // (the shareware with a mod: Freedoom: Phase 1 with doom1.wad over it, modchoice.js)
          mc.prepare(settings.local, game, ({ files, prof, game: g }) => app.startLocal({ ...localStart(settings.local, mc.withMaps(settings.local, g)), game: { ...g, files }, profile: prof.profile || null }));
        } },
        { type: 'action', label: 'Back', run: () => app.menu.pop() },
      ];
      const big = mc.current(L, game) && BIG_MODS.has(mc.current(L, game).id);
      if (big && L.players > 2) players.push(P(`${L.players} players with a big mod need a fast computer.`, { color: 'gray' }));
      else if (L.players === 4) players.push(P('4 players need a fast computer.', { color: 'gray' }));
      const lay = layoutOf();
      return [
        { id: 'players', inner: innerOf(lay, 'players'), items: players },
        { id: 'buttons', row: true, items: buttons },
        { id: 'settings', title: 'Game', inner: innerOf(lay, 'settings'), items: game_ },
      ];
    },
  });
  return S;
}

/** The server's rules and the seats for app.startLocal, from a setup (settings.local). */
export function localStart(L, game) {
  const n = L.players;
  const map = game.maps.includes(L.map) ? L.map : game.maps[0];
  const mode = { coop: ['+cooperative', '1'], dm: ['+deathmatch', '1'], tdm: ['+teamplay', '1'], survival: ['+survival', '1'], lms: ['+lastmanstanding', '1'] }[L.mode] || [];
  const rules = [...mode, '+skill', String(L.skill), '+fraglimit', String(L.mode === 'coop' || L.mode === 'survival' ? 0 : L.fraglimit),
    '+timelimit', String(L.timelimit), '+botskill', String(L.botskill), '+sv_noexit', L.mode === 'coop' || L.mode === 'survival' ? '0' : '1',
    ...(L.monsters ? [] : ['+dmflags', '4096']), '+map', map];
  return {
    game, rules, bots: L.bots, side: n === 2 && L.side, sound: L.sound,
    seats: Array.from({ length: n }, (_, i) => ({ device: L.devices[i], name: L.names[i] || `Player ${i + 1}`, color: L.colors[i], team: L.teams[i] })),
  };
}
