// What an online room may play: only the curated content (docs/research/rooms.md, section 1.4).
// The games bundled with the page, the player's own Doom / Doom II as the IWAD (never sent: every
// joiner needs theirs), and the Recommended mods of src/mods/mods.json with their releases and
// extras. No uploaded PWADs, nothing passed between players.
//
//   cleanSettings(s, old)  a room's game settings from the host, every value range-checked
//   cleanFiles(f)          the file list a game loads (the host's page names it at Start), checked
//                          against the catalogue; null if anything in it is not curated
//   MODES, DM_MODES        Zandronum's game modes a room offers

import mods from '../../src/mods/mods.json';

// every catalogue file by name (as index.js serves them through /mods/), with its MD5 where known
const CATALOG = new Map([...mods.mods, mods.limewar || {}, mods.deathmatch || {}]
  .flatMap((m) => [...(m.files || []), ...(m.versions || []).flatMap((v) => v.files), ...(m.extras || []).flatMap((x) => x.files)])
  .map((f) => [f.name.toLowerCase(), f]));
// the page's own files (wads/) and the engine's built-in ones (doom1.wad: loaded over Freedoom: Phase 1
// when the shareware is played with a mod, src/shell/modchoice.js)
const BUNDLED = new Map([
  ['limewar_zandro_v1.wad', null], ['limewar_extras_v2.pk3', '09ddbaf77da1f4dd54e74dd93d2ee97a'], ['doom1.wad', 'f0cefca49926d00903cf57551d901abe'],
  ['skulltag_actors.pk3', 'af1e54fafe0e5ae7f71d7001f2ace95d'],
]);
const BUNDLED_IWADS = new Set(['doom1.wad', 'freedoom1.wad', 'freedoom2.wad', 'freedm.wad']);
// the Recommended mods a room may play (a mod that is its own game, MM8BDM, is left to servers)
const MODS = new Map(mods.mods.filter((m) => !m.iwad).map((m) => [m.id, m]));

export const MODES = ['cooperative', 'survival', 'invasion', 'deathmatch', 'teamplay', 'duel', 'terminator', 'lastmanstanding',
  'teamlms', 'possession', 'teampossession', 'ctf', 'oneflagctf', 'skulltag', 'domination'];
/** The modes that play a game's campaign (the others are deathmatch modes: a mod's deathmatch levels). */
export const COOP_MODES = new Set(['cooperative', 'survival', 'invasion']);
export const isDm = (mode) => !COOP_MODES.has(mode);

export const FLAGS = ['weaponsStay', 'itemsRespawn', 'superRespawn', 'noMonsters', 'fastMonsters', 'monstersRespawn', 'infiniteAmmo',
  'forceRespawn', 'noExit', 'sameLevel', 'spawnFarthest', 'noJump', 'noCrouch', 'noFreelook', 'noHealth', 'noArmor',
  'weaponDrop', 'doubleAmmo', 'degeneration', 'barrelsRespawn', 'noRespawnInvul', 'shotgunStart', 'keepFrags', 'loseFrag',
  'sameSpawnSpot', 'killMonsters', 'shareKeys', 'unblockAllies', 'noRocketJump', 'noMedals', 'awardDamage',
  'instagib', 'buckshot', 'fastWeapons', 'lowGravity'];

export const DEFAULT_SETTINGS = Object.freeze({
  game: 'freedm', title: 'FreeDM', mod: 'none', modTitle: '', map: 'MAP01', mode: 'deathmatch', skill: 2,
  maxPlayers: 8, bots: 0, botSkill: 2, fraglimit: 20, timelimit: 10, pointlimit: 0, duellimit: 0, winlimit: 0,
  maxLives: 0, maxTeams: 2, coopLose: 'none', forceRespawnTime: 0, respawnDelay: 0, teamDamage: 0,
  flags: { weaponsStay: true, itemsRespawn: true },
});

const GAME_RE = /^(doom1|freedoom1|freedoom2|freedm|limewar|lib:[0-9a-f]{40})$/;
const MAP_RE = /^[A-Z0-9_]{1,8}$/;
const TEXT_RE = /[\u0000-\u001f\u007f-\u009f<>&"\\]/g;
const text = (v, n) => (typeof v === 'string' ? v.replace(TEXT_RE, '').replace(/\s+/g, ' ').trim().slice(0, n) : undefined);
const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : undefined);
const pick = (v, d) => (v === undefined ? d : v);

/** A mod's own levels for a mode (mods.json 'maps'), never a TITLEMAP; null: the game's. In deathmatch
 *  modes its deathmatch set when it has one (Brutal Doom 64's), else its campaign (the PSX Doom TC's). */
function modMaps(m, mode) {
  if (!m?.maps) return null;
  return ((isDm(mode) && m.maps.deathmatch ? m.maps.deathmatch : m.maps.campaign) || []).filter((x) => !/^TITLEMAP$/i.test(x));
}

/**
 * The host's settings over the room's old ones: every value checked, anything else left as it was.
 * A level must be one the game offers for the mode: a mod's own (in deathmatch modes its deathmatch
 * ones only), never a TITLEMAP.
 */
export function cleanSettings(s, old = DEFAULT_SETTINGS) {
  const o = { ...DEFAULT_SETTINGS, ...old, flags: { ...(old.flags || {}) } };
  if (!s || typeof s !== 'object') return o;
  if (GAME_RE.test(String(s.game))) o.game = s.game;
  o.title = pick(text(s.title, 40), o.title) || 'Game';
  if (s.mod === 'none' || MODS.has(s.mod)) o.mod = s.mod;
  o.modTitle = o.mod === 'none' ? '' : pick(text(s.modTitle, 48), o.modTitle) || MODS.get(o.mod)?.title || '';
  if (MODES.includes(s.mode)) o.mode = s.mode;
  if (typeof s.map === 'string' && MAP_RE.test(s.map) && !/^TITLEMAP$/.test(s.map)) o.map = s.map;
  const own = modMaps(MODS.get(o.mod), o.mode);
  if (own && own.length && !own.includes(o.map)) o.map = own[0];
  if (/^TITLEMAP$/.test(o.map)) o.map = 'MAP01';
  o.skill = pick(int(s.skill, 0, 6), o.skill);
  o.maxPlayers = pick(int(s.maxPlayers, 2, 16), o.maxPlayers);
  o.bots = Math.min(pick(int(s.bots, 0, 15), o.bots), o.maxPlayers - 1);
  o.botSkill = pick(int(s.botSkill, 0, 4), o.botSkill);
  o.fraglimit = pick(int(s.fraglimit, 0, 500), o.fraglimit);
  o.timelimit = pick(int(s.timelimit, 0, 120), o.timelimit);
  o.pointlimit = pick(int(s.pointlimit, 0, 500), o.pointlimit);
  o.duellimit = pick(int(s.duellimit, 0, 50), o.duellimit);
  o.winlimit = pick(int(s.winlimit, 0, 50), o.winlimit);
  o.maxLives = pick(int(s.maxLives, 0, 50), o.maxLives);
  o.maxTeams = pick(int(s.maxTeams, 2, 4), o.maxTeams);
  if (['none', 'weapons', 'all'].includes(s.coopLose)) o.coopLose = s.coopLose;
  o.forceRespawnTime = pick(int(s.forceRespawnTime, 0, 60), o.forceRespawnTime);
  o.respawnDelay = pick(int(s.respawnDelay, 0, 30), o.respawnDelay);
  if ([0, 0.25, 0.5, 1].includes(s.teamDamage)) o.teamDamage = s.teamDamage;
  if (s.flags && typeof s.flags === 'object') {
    for (const k of FLAGS) if (typeof s.flags[k] === 'boolean') o.flags[k] = s.flags[k];
  }
  for (const k of Object.keys(o.flags)) if (!FLAGS.includes(k) || !o.flags[k]) delete o.flags[k];
  return o;
}

const FILE_RE = /^[A-Za-z0-9_.+-]{1,64}$/;
const MD5_RE = /^[0-9a-f]{32}$/;

/**
 * The files of a game as the host's page loads them (the LAN advert's shape: iwad { name, s, md5? },
 * pwads [{ name, md5, s, id? }], s 'b' bundled with the page, 'c' a catalogue file, 'o' the
 * player's own, only ever the IWAD). Null if any file is not curated.
 */
export function cleanFiles(f) {
  if (!f || typeof f !== 'object' || !f.iwad || !Array.isArray(f.pwads) || f.pwads.length > 16) return null;
  const iname = String(f.iwad.name || '').toLowerCase();
  let iwad;
  if (BUNDLED_IWADS.has(iname)) iwad = { name: iname, s: 'b' };
  else if (f.iwad.s === 'o' && FILE_RE.test(iname) && /\.wad$/.test(iname)) iwad = { name: iname, s: 'o' };
  else return null;
  if (typeof f.iwad.md5 === 'string' && MD5_RE.test(f.iwad.md5)) iwad.md5 = f.iwad.md5;
  const pwads = [];
  for (const p of f.pwads) {
    if (!p || typeof p !== 'object' || !FILE_RE.test(String(p.name || ''))) return null;
    const lc = p.name.toLowerCase();
    const md5 = typeof p.md5 === 'string' && MD5_RE.test(p.md5.toLowerCase()) ? p.md5.toLowerCase() : null;
    if (p.s === 'c') {
      const c = CATALOG.get(lc);
      if (!c || c.bundled || (c.md5 && md5 && c.md5 !== md5)) return null;
      pwads.push({ name: c.name, md5: md5 || c.md5 || null, s: 'c', ...(typeof p.id === 'string' && /^[a-z0-9]{1,48}$/.test(p.id) ? { id: p.id } : {}) });
    } else if (p.s === 'b') {
      if (!BUNDLED.has(lc)) return null;
      const known = BUNDLED.get(lc);
      if (known && md5 && known !== md5) return null;
      pwads.push({ name: lc, md5: md5 || known, s: 'b' });
    } else {
      return null;           // (a file of the host's own never goes online)
    }
  }
  return { iwad, pwads, title: text(f.title, 40) || '', mod: text(f.mod, 48) || '', mode: MODES.includes(f.mode) ? f.mode : '', map: typeof f.map === 'string' && MAP_RE.test(f.map) ? f.map : '' };
}
