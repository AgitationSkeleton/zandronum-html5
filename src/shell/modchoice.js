// A Recommended mod over a multiplayer game, for the setups that run Zandronum's server in the page:
// Local multiplayer (screens-local.js), LAN / Bluetooth hosting (screens-lan.js) and online rooms
// (lobby/rooms.js). The rows (Mod, Brutal Doom's Version and Doom Metal music, LIMEWAR's and the
// deathmatch Extras) and the files in Singleplayer's load order, downloaded first if need be (asked,
// as in Singleplayer).
//
//   const mc = modChoice(X)      X: screens.js's mod helpers (modList, modParts, ask, extraToggle, withOn, lwFor, dmFor)
//   mc.modsFor(game)             the mods a game takes
//   mc.current(L, game)          the chosen one (L.mod), or null
//   mc.rows(L, set, game)        menu rows; set({ mod }) keeps the choice
//   mc.withMaps(L, game)         the game with the levels offered: a mod's own (modMaps), or the game's
//                                and those a mod adds (Brutal Doom's deathmatch levels in deathmatch)
//   mc.mapOptions(L, game)       those levels for a dropdown: [map, "MAP01 - Entryway", { head }?]
//   mc.prepare(L, game, then)    then({ base, game, files: [{ engine } | { file } | { sha1, name }], prof })
//                                game: the one to start (the shareware with a mod: Freedoom: Phase 1
//                                with doom1.wad over it, as Singleplayer plays it)
//                                prof: the mod's own config (profile, for its keys), as Singleplayer passes it
//
// The shareware takes the modifier mods too: Zandronum refuses add-ons with the shareware as the IWAD,
// so Freedoom: Phase 1 is the IWAD and doom1.wad goes on top of it (its levels, art and sounds win),
// both bundled with the page: every player loads the same bytes (main.js app.startGame, overShareware).

import { iwadById } from './catalog.js';
import { gameNames, mapLabel } from './mapnames.js';

export const DM_MODES = new Set(['dm', 'tdm', 'lms']);
/** Mods heavy enough to warn about when a device runs several engines. */
export const BIG_MODS = new Set(['brutal', 'd4v', 'psxtc', 'bd64']);

/** A level list without title or ending maps: a TITLEMAP (the PSX Doom TC's, Brutal Doom 64's) is never a level to pick. */
export const playable = (maps) => maps.filter((m) => !/^TITLEMAP$/i.test(m));
/** A mod's own levels for a mode (mods.json 'maps'), or null when it plays the game's: in deathmatch
 *  modes only its deathmatch levels (Brutal Doom 64's Deathmatch episode) when it has a set of them,
 *  else its campaign (the PSX Doom TC's MAP01-MAP90). */
export function modMaps(m, mode) {
  if (!m?.maps) return null;
  return playable((DM_MODES.has(mode) && m.maps.deathmatch ? m.maps.deathmatch : m.maps.campaign) || []);
}

/** A mod's level names: its chosen release's (m from modParts), else any of its releases'. */
export function modNames(m, base = m) {
  const all = [...(base?.versions || []).map((v) => v.mapNames), base?.mapNames, m?.mapNames];
  return Object.assign({}, ...all.filter(Boolean));
}

/** A game's level names (mapnames.js), the player's own IWAD by its game; lib: keys a joiner lacks by the map's format. */
export function namesFor(key, g, map) {
  return gameNames(key, g) || (String(key).startsWith('lib:') ? gameNames('', { id: /^E\dM\d$/.test(map) ? 'doom' : 'doom2' }) : null);
}

export function modChoice(X) {
  const gameId = (game) => game.g.game || game.g.id;
  // The modifiers (Brutal Doom, D4V) over any game of a format they run on, the shareware too; the PSX
  // Doom TC and Brutal Doom 64 over Freedoom: Phase 2 or Doom II ('games'). (MM8BDM, a game of its
  // own, is left to servers.)
  const modsFor = (game) => X.modList().filter((m) => (m.play === 'modifier' && (!m.bases || m.bases.includes(game.g.format)) && (!m.games || m.games.includes(gameId(game))))
    || (m.play === 'title' && !m.iwad && game.key !== 'limewar' && !game.own && (m.games || []).includes(gameId(game))));
  const current = (L, game) => modsFor(game).find((m) => m.id === L.mod) || null;
  const release = (base) => (base ? X.modParts(base, { levels: false }).m : null);
  // the levels a mod adds to the game's (Brutal Doom's Brutal Deathmatch): in deathmatch modes, on the
  // games of a format they were made for, not LIMEWAR or a player's own PWAD (their levels are theirs)
  const added = (m, L, game) => {
    const a = m?.addMaps;
    if (!a || !DM_MODES.has(L.mode) || game.key === 'limewar' || game.own || (a.bases && !a.bases.includes(game.g.format))) return [];
    return a.deathmatch || [];
  };
  const mapsOf = (L, game) => {
    const m = release(current(L, game));
    return modMaps(m, L.mode) || [...playable(game.maps), ...added(m, L, game).filter((x) => !game.maps.includes(x))];
  };
  const withMaps = (L, game) => ({ ...game, maps: mapsOf(L, game) });

  const mapOptions = (L, game) => {
    const base = current(L, game), m = release(base);
    const own = modMaps(m, L.mode);
    const names = { ...(own ? {} : namesFor(game.key, game.g, game.maps[0]) || {}), ...modNames(m, base) };
    // headings in the list: a mod's episodes (the PSX Doom TC's Ultimate Doom, Doom II, Master
    // Levels, TNT, Plutonia), or the game's levels and then those a mod adds
    const heads = {};
    if (own && !(DM_MODES.has(L.mode) && m.maps.deathmatch)) for (const [title, first] of m.maps.episodes || []) heads[first] = title;
    const more = own ? [] : added(m, L, game);
    if (more.length) { heads[playable(game.maps)[0]] = game.label.replace(/\s+by Vio$/, ''); heads[more[0]] = m.addMaps.title || m.title; }
    return mapsOf(L, game).map((x) => (heads[x] ? [x, mapLabel(x, names), { head: heads[x] }] : [x, mapLabel(x, names)]));
  };

  // The game a setup starts: the shareware with a mod is Freedoom: Phase 1 with doom1.wad over it.
  const playGame = (L, game) => {
    if (game.g.id !== 'doom1' || !current(L, game)) return game;
    return { ...game, g: iwadById('freedoom1'), files: [{ file: 'doom1.wad' }, ...game.files], overShareware: true };
  };

  const rows = (L, set, game) => {
    const base = current(L, game);
    const parts = base && X.modParts(base, { levels: false });
    const prof = parts?.prof || {};
    const extras = [...(game.key === 'limewar' ? X.lwFor(prof) : []), ...(DM_MODES.has(L.mode) ? X.dmFor(prof) : [])];
    return [
      { type: 'choice', label: 'Mod', options: [['none', 'None'], ...modsFor(game).map((m) => [m.id, m.title])], get: () => (base ? base.id : 'none'), set: (v) => set({ mod: v }) },
      ...(parts ? [...parts.version(), ...parts.toggles()] : []),
      ...extras.map(X.extraToggle),
    ];
  };

  const prepare = (L, game, then) => {
    const base = current(L, game);
    const dm = DM_MODES.has(L.mode);
    const g = playGame(L, game);
    // (Singleplayer's load orders: LIMEWAR, its Extras, then the mod over it; the shareware first, under
    // the mod; else the mod, then the player's own WAD, whose levels win; the deathmatch extras last)
    const finish = (engine, mod, extras, prof) => X.withOn(game.key === 'limewar' ? X.lwFor(prof) : [], (lw) => X.withOn(dm ? X.dmFor(prof) : [], (dmx) => {
      const files = game.key === 'limewar' ? [...engine, ...game.files, ...lw, ...mod, ...extras, ...dmx]
        : g.overShareware ? [...g.files, ...engine, ...mod, ...extras, ...dmx]
          : [...engine, ...mod, ...extras, ...game.files, ...dmx];
      then({ base, game: g, files, prof });
    }));
    if (!base) return finish([], [], [], {});
    const p = X.modParts(base, { levels: false });
    return p.have(() => p.withExtras((f) => finish(f.engine, f.mod, f.extras, p.prof)));
  };

  return { modsFor, current, withMaps, mapOptions, rows, prepare, playGame };
}
