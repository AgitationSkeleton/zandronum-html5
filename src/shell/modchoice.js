// A Recommended mod over a multiplayer game, for the setups that run Zandronum's server in the page:
// Local multiplayer (screens-local.js) and LAN / Bluetooth hosting (screens-lan.js). The rows (Mod,
// Brutal Doom's Version and Doom Metal music, LIMEWAR's and the deathmatch Extras) and the files in
// Singleplayer's load order, downloaded first if need be (asked, as in Singleplayer).
//
//   const mc = modChoice(X)      X: screens.js's mod helpers (modList, modParts, ask, extraToggle, withOn, lwFor, dmFor)
//   mc.modsFor(game)             the mods a game takes
//   mc.current(L, game)          the chosen one (L.mod), or null
//   mc.rows(L, set, game)        menu rows; set({ mod }) keeps the choice
//   mc.withMaps(L, game)         the game with the levels offered: a mod's own (modMaps) or the game's
//   mc.prepare(L, game, then)    then({ base, files: [{ engine } | { file } | { sha1, name }], prof })
//                                prof: the mod's own config (profile, for its keys), as Singleplayer passes it

export const DM_MODES = new Set(['dm', 'tdm', 'lms']);
/** Mods heavy enough to warn about when a device runs several engines. */
export const BIG_MODS = new Set(['brutal', 'd4v', 'psxtc', 'bd64']);

/** A level list without title maps: a TITLEMAP (the PSX Doom TC's, Brutal Doom 64's) is never a level to pick. */
export const playable = (maps) => maps.filter((m) => !/^TITLEMAP$/i.test(m));
/** A mod's own levels for a mode (mods.json 'maps'), or null when it plays the game's: in deathmatch
 *  modes only its deathmatch levels (Brutal Doom 64's Deathmatch episode), else its campaign. */
export function modMaps(m, mode) {
  if (!m?.maps) return null;
  return playable((DM_MODES.has(mode) ? m.maps.deathmatch : m.maps.campaign) || []);
}

export function modChoice(X) {
  // Brutal Doom and D4V over anything but the shareware; the PSX Doom TC over Freedoom: Phase 2 or
  // Doom II. (MM8BDM, a game of its own, is left to servers.)
  const modsFor = (game) => (game.g.id === 'doom1' ? [] : X.modList().filter((m) => m.play === 'modifier'
    || (m.play === 'title' && !m.iwad && game.key !== 'limewar' && !game.own && (m.games || []).includes(game.g.game || game.g.id))));
  const current = (L, game) => modsFor(game).find((m) => m.id === L.mod) || null;
  const withMaps = (L, game) => ({ ...game, maps: modMaps(current(L, game), L.mode) || playable(game.maps) });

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
    // (Singleplayer's load orders: LIMEWAR, its Extras, then the mod over it; else the mod, then the
    // player's own WAD, whose levels win; the deathmatch extras last)
    const finish = (engine, mod, extras, prof) => X.withOn(game.key === 'limewar' ? X.lwFor(prof) : [], (lw) => X.withOn(dm ? X.dmFor(prof) : [], (dmx) => {
      const files = game.key === 'limewar' ? [...engine, ...game.files, ...lw, ...mod, ...extras, ...dmx] : [...engine, ...mod, ...extras, ...game.files, ...dmx];
      then({ base, files, prof });
    }));
    if (!base) return finish([], [], [], {});
    const p = X.modParts(base, { levels: false });
    return p.have(() => p.withExtras((f) => finish(f.engine, f.mod, f.extras, p.prof)));
  };

  return { modsFor, current, withMaps, rows, prepare };
}
