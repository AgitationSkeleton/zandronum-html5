// An online room's game: the host's settings (Zandronum's cvars, docs/research/rooms.md section 4),
// kept between visits, turned into the room's settings (server/src/catalog.js checks them) and into
// the arguments of the host's Zandronum server.
//
//   draft                 the host's settings (this browser's, localStorage), edited in the lobby
//   setDraft(patch)       ...changed and kept
//   roomSettings(X, game, mc)  -> the room's settings (what the server and the others see)
//   roomRules(s)          -> the server's arguments for those settings (+map included)
//   MODE_NAME, MODES, isDm, isTeam, LIMITS(mode)

import { settings } from '../settings.js';

const KEY = 'zandronum-html5:room';

export const MODE_NAME = {
  cooperative: 'Co-op', survival: 'Survival', invasion: 'Invasion', deathmatch: 'Deathmatch', teamplay: 'Team DM', duel: 'Duel',
  terminator: 'Terminator', lastmanstanding: 'Last Man Standing', teamlms: 'Team LMS', possession: 'Possession',
  teampossession: 'Team Possession', ctf: 'CTF', oneflagctf: 'One-Flag CTF', skulltag: 'Skulltag', domination: 'Domination',
};
// (CTF, one-flag CTF, Skulltag and Domination need flags, skulls or points, and Invasion its spots: no
// game in the catalogue has them yet, so they are not offered)
export const MODES = ['cooperative', 'survival', 'deathmatch', 'teamplay', 'duel', 'terminator', 'lastmanstanding', 'teamlms', 'possession', 'teampossession'];
export const isDm = (mode) => !['cooperative', 'survival', 'invasion'].includes(mode);
export const isTeam = (mode) => ['teamplay', 'teamlms', 'teampossession', 'ctf', 'oneflagctf', 'skulltag', 'domination'].includes(mode);
/** The limits a mode uses. */
export const LIMITS = (mode) => ({
  fraglimit: ['deathmatch', 'teamplay', 'terminator'].includes(mode),
  timelimit: true,
  pointlimit: ['possession', 'teampossession', 'ctf', 'oneflagctf', 'skulltag', 'domination'].includes(mode),
  duellimit: mode === 'duel',
  winlimit: ['lastmanstanding', 'teamlms', 'possession'].includes(mode),
  maxLives: ['survival', 'lastmanstanding'].includes(mode),
  maxTeams: isTeam(mode),
});

// The rules a host may switch (dmflags, dmflags2, zadmflags, and a few cvars), by section
export const RULES = [
  ['Items', [['weaponsStay', 'Weapons stay'], ['itemsRespawn', 'Items respawn'], ['superRespawn', 'Super items respawn'], ['noHealth', 'No health'],
    ['noArmor', 'No armor'], ['doubleAmmo', 'Double ammo'], ['infiniteAmmo', 'Infinite ammo'], ['weaponDrop', 'Weapon drop'], ['barrelsRespawn', 'Barrels respawn']]],
  ['Monsters', [['noMonsters', 'No monsters'], ['fastMonsters', 'Fast monsters'], ['monstersRespawn', 'Monsters respawn'], ['killMonsters', 'Kill all to exit']]],
  ['Players', [['forceRespawn', 'Force respawn'], ['noRespawnInvul', 'No respawn protection'], ['shotgunStart', 'Shotgun start'], ['degeneration', 'Degeneration'],
    ['spawnFarthest', 'Spawn farthest'], ['sameSpawnSpot', 'Respawn where killed'], ['keepFrags', 'Keep frags'], ['loseFrag', 'Lose a frag when killed'],
    ['noJump', 'No jumping'], ['noCrouch', 'No crouching'], ['noFreelook', 'No freelook'], ['noRocketJump', 'No rocket jumping'], ['fastWeapons', 'Fast weapons'],
    ['lowGravity', 'Low gravity']]],
  ['Game', [['instagib', 'Instagib'], ['buckshot', 'Buckshot'], ['noExit', 'No exit'], ['sameLevel', 'Same level'], ['shareKeys', 'Share keys'],
    ['unblockAllies', 'Walk through allies'], ['noMedals', 'No medals'], ['awardDamage', 'Points for damage']]],
];
export const RULE_NAME = Object.fromEntries(RULES.flatMap(([, list]) => list));

const DF = { noHealth: 1, weaponsStay: 4, sameLevel: 64, spawnFarthest: 128, forceRespawn: 256, noArmor: 512, noExit: 1024, infiniteAmmo: 2048,
  noMonsters: 4096, monstersRespawn: 8192, itemsRespawn: 16384, fastMonsters: 32768, noJump: 65536, noFreelook: 1 << 18, superRespawn: 1 << 19, noCrouch: 1 << 22 };
const DF2 = { weaponDrop: 2, doubleAmmo: 64, degeneration: 128, barrelsRespawn: 512, noRespawnInvul: 1024, shotgunStart: 2048, sameSpawnSpot: 4096,
  keepFrags: 8192, loseFrag: 32768, killMonsters: 131072 };
const ZADF = { noMedals: 32, shareKeys: 64, noRocketJump: 512, awardDamage: 1024, unblockAllies: 16384 };
// DF_COOP_LOSE_*: weapons; all (inventory, keys, weapons, armor, powerups, ammo)
const COOP_LOSE = { none: 0, weapons: 1 << 26, all: (1 << 24) | (1 << 25) | (1 << 26) | (1 << 27) | (1 << 28) | (1 << 29) };

const DEFAULTS = {
  key: 'freedm', mod: 'none', map: 'MAP01', mode: 'deathmatch', skill: 2, maxPlayers: 8, bots: 0, botSkill: 2,
  fraglimit: 20, timelimit: 10, pointlimit: 0, duellimit: 0, winlimit: 0, maxLives: 0, maxTeams: 2, coopLose: 'none',
  forceRespawnTime: 0, respawnDelay: 0, teamDamage: 0, flags: { weaponsStay: true, itemsRespawn: true, noExit: true },
  name: '', access: 'public', readyUp: true, late: true,
};

function load() {
  let d = {};
  try { d = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* none */ }
  const o = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (d && typeof d[k] === typeof DEFAULTS[k]) o[k] = d[k];
  if (!MODES.includes(o.mode)) o.mode = DEFAULTS.mode;
  o.flags = Object.fromEntries(Object.entries(o.flags || {}).filter(([k, v]) => RULE_NAME[k] && v === true));
  if (!['public', 'password', 'invite'].includes(o.access)) o.access = 'public';
  return o;
}

export const draft = load();
export function setDraft(patch) {
  Object.assign(draft, patch);
  try { localStorage.setItem(KEY, JSON.stringify(draft)); } catch { /* full */ }
}

/** The mode as modchoice.js knows modes: deathmatch ones play a mod's deathmatch levels. */
export const choiceMode = (mode) => (isDm(mode) ? 'dm' : 'coop');

/**
 * The room's settings from the draft: the game (key, its title, the mod and its release's title)
 * and the level, checked against the levels the game offers for the mode (never a TITLEMAP).
 */
export function roomSettings(X, game, mc) {
  const L = { ...draft, mode: choiceMode(draft.mode) };
  const base = mc.current(L, game);
  const maps = mc.withMaps(L, game).maps;
  const m = base && X.modParts(base, { levels: false }).m;
  const { key, name, access, readyUp, late, ...rest } = draft;
  return {
    ...rest, game: game.key, title: game.label.replace(/\s+by Vio$/, ''), mod: base ? base.id : 'none',
    modTitle: m ? [m.title, m.version].filter(Boolean).join(' ') : '', map: maps.includes(draft.map) ? draft.map : maps[0],
    bots: Math.min(draft.bots, draft.maxPlayers - 1),
  };
}

/** The server's arguments for a room's settings (src/net/local.js adds its own base). */
export function roomRules(s) {
  const f = s.flags || {};
  const bits = (table) => Object.entries(table).reduce((n, [k, b]) => (f[k] ? n | b : n), 0);
  const lim = LIMITS(s.mode);
  const args = [
    `+${s.mode}`, '1', '+skill', String(s.skill), '+sv_maxplayers', String(s.maxPlayers), '+botskill', String(s.botSkill),
    '+fraglimit', String(lim.fraglimit ? s.fraglimit : 0), '+timelimit', String(s.timelimit),
    '+pointlimit', String(lim.pointlimit ? s.pointlimit : 0), '+duellimit', String(lim.duellimit ? s.duellimit : 0),
    '+winlimit', String(lim.winlimit ? s.winlimit : 0), '+sv_maxlives', String(lim.maxLives ? s.maxLives : 0),
    '+dmflags', String((bits(DF) | (isDm(s.mode) ? 0 : COOP_LOSE[s.coopLose] || 0)) >>> 0), '+dmflags2', String(bits(DF2)), '+zadmflags', String(bits(ZADF)),
    '+instagib', f.instagib ? '1' : '0', '+buckshot', f.buckshot ? '1' : '0', '+sv_fastweapons', f.fastWeapons ? '1' : '0',
    '+sv_gravity', f.lowGravity ? '400' : '800', '+sv_forcerespawntime', String(s.forceRespawnTime || 0), '+sv_respawndelaytime', String(s.respawnDelay || 0),
  ];
  if (lim.maxTeams) args.push('+sv_maxteams', String(s.maxTeams), '+teamdamage', String(s.teamDamage || 0));
  args.push('+map', s.map);
  return args;
}

/** "Deathmatch, FreeDM + Brutal Doom v21, MAP07" */
export const roomGameLine = (g) => (g ? [MODE_NAME[g.mode] || g.mode, [g.title, g.modTitle || g.mod].filter(Boolean).join(' + '), g.map].filter(Boolean).join(', ') : '');
/** The rules switched on, by name. */
export const rulesLine = (s) => Object.keys(s.flags || {}).filter((k) => s.flags[k] && RULE_NAME[k]).map((k) => RULE_NAME[k]).join(', ');

export const playerName = () => settings.playerName;
