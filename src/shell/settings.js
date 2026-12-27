// The shell's settings, kept in localStorage. The engine's own settings (controls, sound
// volumes, gameplay) live in its ini, which the engine keeps (src/engine/engine.js).

const KEY = 'zandronum-html5:settings';

export const THEMES = ['auto', 'doom', 'freedoom', 'freedm'];
export const TITLE_IWADS = ['doom1', 'freedoom1', 'freedoom2', 'freedm'];

export const DEFAULTS = Object.freeze({
  theme: 'auto',              // the shell's look: auto follows the last game
  titleIwad: 'doom1',         // the IWAD behind the title menu (Doom's look by default)
  doom1Overlay: true,         // Freedoom with the shareware's look (where the engine allows it)
  uiSounds: true,             // menu sounds
  playerName: 'Player',        // the name servers show (Zandronum's name, set when joining)
  renderer: 'auto',           // 'auto' (OpenGL with a real GPU, else software: src/engine/gpu.js), 'software' or 'opengl'
  fullscreenGames: true,      // a game goes full screen with the keyboard lock (Ctrl+W etc. reach it), where the browser has one
  sfxVolume: 8,               // menu sound volume, 0-15
  padType: 'auto',            // gamepad layout: auto (from its id), standard, or nintendo (buttons by their labels)
  // [pads] gamepads in games (src/input/gamepad.js; the buttons are Zandronum's own binds)
  padTurn: 5,                 // 1..10 turn speed (right stick)
  padLook: 5,                 // 1..10 look speed (right stick up/down)
  padDeadzone: 4,             // 0..10 -> 0..30% of the stick
  padLookStick: true,         // the right stick looks up and down
  padInvertY: false,
  padResetBinds: false,       // the next game writes the default gamepad buttons (zh_padbinds_reset)
  padHinted: false,           // the "Start opens the menu" hint was shown
  onlineSeats: 1,             // [split] players on this computer joining a server (each its own client)
  // [split] Local multiplayer's setup (screens-local.js)
  local: {
    players: 2, devices: ['kbd', 'pad0', 'pad1', 'pad2'], names: ['Player 1', 'Player 2', 'Player 3', 'Player 4'],
    colors: ['00 c0 00', 'c0 00 00', '30 50 ff', 'e0 c0 00'], teams: ['auto', 'auto', 'auto', 'auto'], game: 'freedm', mod: 'none', map: 'MAP01', mode: 'dm', skill: 2,
    monsters: true, fraglimit: 20, timelimit: 10, bots: 0, botskill: 2, side: false, sound: 'all',
  },
  // LAN and Bluetooth games: the host's settings (screens-lan.js; the password is never kept)
  lan: {
    name: '', max: 8, game: 'freedm', mod: 'none', map: 'MAP01', mode: 'dm', skill: 2, monsters: true,
    fraglimit: 20, timelimit: 10, bots: 0, botskill: 2,
  },
  lastGame: { iwad: null, episode: 0, skill: 2 },
  modExtras: {},              // a Recommended mod's optional add-ons switched on: { doommetal: true }
  modVersions: {},            // a Recommended mod's chosen release: { brutal: 'v20b' } (else its first, Latest)
  wotdMod: 'none',            // the Wad of the Day's mod: 'none', 'brutal' or 'd4v' (screens.js S.wotd)
});

const bool = (v, d) => (typeof v === 'boolean' ? v : d);
const clampInt = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, Math.round(+v))) : d);
const oneOf = (v, list, d) => (list.includes(v) ? v : d);

// [split] Local multiplayer: controllers, modes
export const LOCAL_DEVICES = ['kbd', 'pad0', 'pad1', 'pad2', 'pad3', 'touch'];
export const LOCAL_MODES = ['coop', 'dm', 'tdm', 'survival', 'lms'];
function validLocal(v, d) {
  const r = v && typeof v === 'object' ? v : {};
  const list = (a, ok, def) => def.map((x, i) => (Array.isArray(a) && ok(a[i]) ? a[i] : x));
  const name = (s) => typeof s === 'string' && /^[^\\"\x00-\x1f]{1,24}$/.test(s);
  return {
    players: clampInt(r.players, 2, 4, d.players),
    devices: list(r.devices, (x) => LOCAL_DEVICES.includes(x), d.devices),
    names: list(r.names, name, d.names),
    teams: list(r.teams, (x) => x === 'auto' || x === 0 || x === 1, d.teams),
    colors: list(r.colors, (x) => typeof x === 'string' && /^[0-9a-f]{2} [0-9a-f]{2} [0-9a-f]{2}$/i.test(x), d.colors),
    game: typeof r.game === 'string' && /^[\w:.-]{1,64}$/.test(r.game) ? r.game : d.game,
    mod: typeof r.mod === 'string' && /^[a-z0-9]{1,24}$/.test(r.mod) ? r.mod : d.mod,
    map: typeof r.map === 'string' && /^[A-Z0-9_]{1,8}$/.test(r.map) ? r.map : d.map,
    mode: oneOf(r.mode, LOCAL_MODES, d.mode),
    skill: clampInt(r.skill, 0, 4, d.skill),
    monsters: bool(r.monsters, d.monsters),
    fraglimit: clampInt(r.fraglimit, 0, 100, d.fraglimit),
    timelimit: clampInt(r.timelimit, 0, 60, d.timelimit),
    bots: clampInt(r.bots, 0, 8, d.bots),
    botskill: clampInt(r.botskill, 0, 4, d.botskill),
    side: bool(r.side, d.side),
    sound: oneOf(r.sound, ['all', 'p1'], d.sound),
  };
}

function validLan(v, d) {
  const r = v && typeof v === 'object' ? v : {};
  return {
    name: typeof r.name === 'string' ? r.name.replace(/[\\"\x00-\x1f]/g, '').slice(0, 24) : d.name,
    max: clampInt(r.max, 2, 8, d.max),
    game: typeof r.game === 'string' && /^[\w:.-]{1,64}$/.test(r.game) ? r.game : d.game,
    mod: typeof r.mod === 'string' && /^[a-z0-9]{1,24}$/.test(r.mod) ? r.mod : d.mod,
    map: typeof r.map === 'string' && /^[A-Z0-9_]{1,8}$/.test(r.map) ? r.map : d.map,
    mode: oneOf(r.mode, LOCAL_MODES, d.mode),
    skill: clampInt(r.skill, 0, 4, d.skill),
    monsters: bool(r.monsters, d.monsters),
    fraglimit: clampInt(r.fraglimit, 0, 100, d.fraglimit),
    timelimit: clampInt(r.timelimit, 0, 60, d.timelimit),
    bots: clampInt(r.bots, 0, 8, d.bots),
    botskill: clampInt(r.botskill, 0, 4, d.botskill),
  };
}

export function validate(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = DEFAULTS, lg = r.lastGame && typeof r.lastGame === 'object' ? r.lastGame : {};
  return {
    theme: oneOf(r.theme, THEMES, d.theme),
    titleIwad: oneOf(r.titleIwad, TITLE_IWADS, d.titleIwad),
    doom1Overlay: bool(r.doom1Overlay, d.doom1Overlay),
    uiSounds: bool(r.uiSounds, d.uiSounds),
    fullscreenGames: bool(r.fullscreenGames, d.fullscreenGames),
    renderer: oneOf(r.renderer, ['auto', 'software', 'opengl'], d.renderer),
    playerName: typeof r.playerName === 'string' && r.playerName.trim() ? r.playerName.trim().slice(0, 24) : d.playerName,
    sfxVolume: clampInt(r.sfxVolume, 0, 15, d.sfxVolume),
    padType: oneOf(r.padType, ['auto', 'standard', 'nintendo'], d.padType),
    padTurn: clampInt(r.padTurn, 1, 10, d.padTurn),
    padLook: clampInt(r.padLook, 1, 10, d.padLook),
    padDeadzone: clampInt(r.padDeadzone, 0, 10, d.padDeadzone),
    padLookStick: bool(r.padLookStick, d.padLookStick),
    padInvertY: bool(r.padInvertY, d.padInvertY),
    padResetBinds: bool(r.padResetBinds, d.padResetBinds),
    padHinted: bool(r.padHinted, d.padHinted),
    local: validLocal(r.local, d.local),
    onlineSeats: clampInt(r.onlineSeats, 1, 4, d.onlineSeats),
    lan: validLan(r.lan, d.lan),
    modVersions: Object.fromEntries(Object.entries(r.modVersions && typeof r.modVersions === 'object' ? r.modVersions : {})
      .filter(([k, v]) => /^[a-z0-9]{1,24}$/.test(k) && typeof v === 'string' && /^[a-z0-9]{1,24}$/.test(v)).slice(0, 16)),
    modExtras: Object.fromEntries(Object.entries(r.modExtras && typeof r.modExtras === 'object' ? r.modExtras : {})
      .filter(([k, v]) => /^[a-z0-9]{1,24}$/.test(k) && v === true).slice(0, 16)),
    wotdMod: oneOf(r.wotdMod, ['none', 'brutal', 'd4v'], d.wotdMod),
    lastGame: {
      iwad: typeof lg.iwad === 'string' ? lg.iwad : d.lastGame.iwad,
      episode: clampInt(lg.episode, 0, 9, 0),
      skill: clampInt(lg.skill, 0, 4, 2),
    },
  };
}

function load() {
  try { return validate(JSON.parse(localStorage.getItem(KEY) || '{}')); } catch { return validate({}); }
}

export const settings = load();
export const listeners = new Set();

export function update(patch) {
  Object.assign(settings, validate({ ...settings, ...patch }));
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* private mode */ }
  for (const f of listeners) f(settings);
}
