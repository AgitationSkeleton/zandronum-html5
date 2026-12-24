// A mod's own config over the player's main one (as ShareQuake keeps Team Fortress's binds apart from
// Quake's): Brutal Doom brings key binds (KEYCONF defaultbind: Q kick, R reload, G grenade...) and
// settings of its own (bd_* cvars), which must neither be lost to the main config's keys nor leak into
// other games.
//
// The engine runs with -config <profile ini>, made fresh at every start:
//   - everything from the main ini (so controls, sound and the rest set anywhere apply here too);
//   - the binds the player changed while playing the mod, and the mod's own settings, on top;
//   - the keys the mod's defaultbind wants (`claim`) cleared first, unless the player bound them in
//     the mod: defaultbind only binds a free key, and the main config's binds would win otherwise.
//     A main ini without the game's binds (a fresh profile: none yet, or one only Brutal Doom made)
//     means the engine's stock binds (C_BindDefaults: G weapdrop, Q weapswap...), which it would set
//     itself before KEYCONF runs: so the profile gets them written out, less the claimed keys.
// When the game saves, the profile ini is split again: bind changes stay the mod's; the mod's own
// settings (its CVARINFO cvars, listed in mods.json) stay the mod's, out of the main ini (Zandronum
// refuses a mod's CVARINFO cvars when the ini already defines them); every other setting changed here
// goes back to the main ini (a volume changed in Brutal Doom is the player's volume).
//
//   composeProfile(mainText, stored, claim, game) -> profile ini text
//   splitProfile(mainText, profileText, before, stored, own, claim) -> { main: new main ini text, stored: new overrides }
// stored: { v, binds: { section: { key: command|'' } }, own: { section: { key: value } } }
// The binds kept are the differences from the main ini's (or, where it has none, the stock binds),
// and a claimed key the player set in the mod (even to the main ini's command). Stores without v
// (older pages) may hold the whole stock set, saved from a first run with no main ini: their binds
// equal to the main ini's (or stock) are echoes, not the player's, and are dropped.

const isBindSection = (name) => /\.(Bindings|DoubleBindings|AutomapBindings)$/i.test(name);
const STORE_VERSION = 2;

// The engine's stock binds (engine/src/c_bind.cpp: DefBindings, DefNonStrifeBindings for every game
// but Strife; DefAutomapBindings), keyed as the ini writes them (ConfigKeyName: [ ] = by name).
const DEF_BINDINGS = [
  ['`', 'toggleconsole'], ['1', 'slot 1'], ['2', 'slot 2'], ['3', 'slot 3'], ['4', 'slot 4'], ['5', 'slot 5'],
  ['6', 'slot 6'], ['7', 'slot 7'], ['8', 'slot 8'], ['9', 'slot 9'], ['0', 'slot 0'],
  ['LeftBracket', 'invprev'], ['RightBracket', 'invnext'], ['mwheelleft', 'invprev'], ['mwheelright', 'invnext'],
  ['\\', 'invuse'], ['-', 'sizedown'], ['Equals', 'sizeup'], ['ctrl', '+crouch'], ['alt', '+strafe'],
  ['shift', '+speed'], ['space', '+jump'], ['e', '+use'], ['rightarrow', '+right'], ['leftarrow', '+left'],
  ['uparrow', '+forward'], ['downarrow', '+back'], ['w', '+forward'], ['s', '+back'], ['a', '+moveleft'],
  ['d', '+moveright'], ['mouse1', '+attack'], ['mouse2', '+altattack'], ['mouse3', '+forward'], ['mouse4', '+speed'],
  ['capslock', 'toggle cl_run'], ['f1', 'menu_help'], ['f2', 'menu_save'], ['f3', 'menu_load'], ['f4', 'menu_options'],
  ['f5', 'menu_display'], ['f6', 'quicksave'], ['f7', 'menu_endgame'], ['f8', 'togglemessages'], ['f9', 'quickload'],
  ['f11', 'bumpgamma'], ['f10', 'menu_quit'], ['enter', 'togglemap'], ['pause', 'pause'], ['sysrq', 'screenshot'],
  ['y', 'messagemode'], ['t', 'messagemode2'], ['p', 'messagemode3'], ['tab', '+showscores'], ['f12', 'spynext'],
  ['mwheeldown', 'weapnext'], ['mwheelup', 'weapprev'], ['q', 'weapswap'], ['g', 'weapdrop'], ['r', '+reload'],
  ['u', 'taunt'], ['pgup', 'vote_yes'], ['pgdn', 'vote_no'],
  ['joy1', '+attack'], ['joy2', '+strafe'], ['joy3', '+speed'], ['joy4', '+use'],
  ['pad_a', '+use'], ['pad_y', '+jump'], ['rtrigger', '+attack'], ['ltrigger', '+altattack'], ['lshoulder', 'weapprev'],
  ['rshoulder', 'weapnext'], ['dpadleft', 'invprev'], ['dpadright', 'invnext'], ['dpaddown', 'invuse'],
  ['dpadup', 'togglemap'], ['pad_start', 'pause'], ['pad_back', 'menu_main'], ['lthumb', 'crouch'],
];
const DEF_AUTOMAP = [
  ['f', 'am_togglefollow'], ['g', 'am_togglegrid'], ['p', 'am_toggletexture'], ['m', 'am_setmark'], ['c', 'am_clearmarks'],
  ['0', 'am_gobig'], ['rightarrow', '+am_panright'], ['leftarrow', '+am_panleft'], ['uparrow', '+am_panup'],
  ['downarrow', '+am_pandown'], ['-', '+am_zoomout'], ['Equals', '+am_zoomin'], ['kp-', '+am_zoomout'], ['kp+', '+am_zoomin'],
  ['mwheelup', 'am_zoom 1.2'], ['mwheeldown', 'am_zoom -1.2'],
];

/** The engine's stock binds for a bind section ("Doom.Bindings"...): { key: command } (lower-case keys). */
export function stockBinds(section) {
  const list = /\.AutomapBindings$/i.test(section) ? DEF_AUTOMAP : /^[^.]+\.Bindings$/i.test(section) && !/^Strife\./i.test(section) ? DEF_BINDINGS : [];
  return Object.fromEntries(list.map(([k, v]) => [k.toLowerCase(), v]));
}
const stockEntries = (section) => Object.entries(stockBinds(section));

/** INI text -> [{ name, entries: [[key, value]] }] (order kept; lines before any section under ''). */
export function parseIni(text) {
  const out = [{ name: '', entries: [] }];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const sec = /^\[(.+)\]$/.exec(line);
    if (sec) { out.push({ name: sec[1], entries: [] }); continue; }
    const eq = line.indexOf('=');
    if (eq > 0) out[out.length - 1].entries.push([line.slice(0, eq), line.slice(eq + 1)]);
  }
  return out.filter((s) => s.name || s.entries.length);
}

export function writeIni(sections) {
  return sections.map((s) => (s.name ? `[${s.name}]\n` : '') + s.entries.map(([k, v]) => `${k}=${v}`).join('\n') + '\n').join('\n');
}

const toMap = (sections) => new Map(sections.map((s) => [s.name, new Map(s.entries.map(([k, v]) => [k.toLowerCase(), [k, v]]))]));
const clone = (o) => JSON.parse(JSON.stringify(o || {}));

/** The profile ini for a start: the main ini (its binds, or stock), the mod's claimed keys freed, the stored overrides on top. */
export function composeProfile(mainText, stored, claim = [], game = 'Doom') {
  const st = { binds: clone(stored?.binds), own: clone(stored?.own) };
  const secs = parseIni(mainText);
  const claimed = new Set(claim.map((k) => k.toLowerCase()));
  // the bind sections the engine would otherwise fill with its stock binds itself (after which the
  // mod's defaultbinds find the claimed keys taken): written out, so the claimed keys can be freed
  for (const name of new Set([`${game}.Bindings`, ...Object.keys(st.binds)])) {
    if (!isBindSection(name) || secs.some((s) => s.name.toLowerCase() === name.toLowerCase())) continue;
    const entries = stockEntries(name);
    if (entries.length) secs.push({ name, entries });
  }
  // an older page's store: binds equal to the main ini's (or stock) are echoes, not the player's
  if (!(stored?.v >= STORE_VERSION)) {
    const ref = toMap(secs);
    for (const [name, keys] of Object.entries(st.binds)) {
      const m = ref.get(name) || new Map();
      for (const [k, v] of Object.entries(keys)) if (v !== '' && m.get(k.toLowerCase())?.[1] === v) delete keys[k];
    }
  }
  for (const s of secs) {
    if (isBindSection(s.name) && /^[^.]+\.Bindings$/i.test(s.name)) {
      const mine = st.binds[s.name] || {};
      s.entries = s.entries.filter(([k]) => !claimed.has(k.toLowerCase()) || k.toLowerCase() in mine);
    }
  }
  const byName = new Map(secs.map((s) => [s.name, s]));
  const put = (name, key, value) => {
    let s = byName.get(name);
    if (!s) { s = { name, entries: [] }; secs.push(s); byName.set(name, s); }
    const i = s.entries.findIndex(([k]) => k.toLowerCase() === key.toLowerCase());
    if (value === null) { if (i >= 0) s.entries.splice(i, 1); return; }
    if (i >= 0) s.entries[i][1] = value; else s.entries.push([key, value]);
  };
  for (const [name, keys] of Object.entries(st.binds)) for (const [k, v] of Object.entries(keys)) put(name, k, v === '' ? null : v);
  for (const [name, keys] of Object.entries(st.own)) for (const [k, v] of Object.entries(keys)) put(name, k, v);
  return writeIni(secs);
}

/**
 * After a game: what of the profile ini is the mod's and what goes back to the main ini.
 * before: the profile text as composed at the start (to tell the player's changes from what was there).
 * own: the mod's own setting names (its CVARINFO cvars): always the mod's, never in the main ini.
 */
export function splitProfile(mainText, profileText, before, stored, own = [], claim = []) {
  const main = parseIni(mainText), prof = toMap(parseIni(profileText)), was = toMap(parseIni(before));
  const mainMap = toMap(main);
  const mine = new Set(own.map((k) => k.toLowerCase()));
  const claimed = new Set(claim.map((k) => k.toLowerCase()));
  const st = { v: STORE_VERSION, binds: clone(stored?.binds), own: clone(stored?.own) };
  const mainByName = new Map(main.map((s) => [s.name, s]));
  for (const [name, keys] of prof) {
    if (isBindSection(name)) {
      // the binds as they are now in the mod, against the main ini's (none there: the engine's stock
      // binds, which it uses then): the differences are the mod's
      const m = mainMap.get(name) || new Map(stockEntries(name).map(([k, v]) => [k, [k, v]]));
      const had = st.binds[name] || {}, hadKeys = new Set(Object.keys(had).map((k) => k.toLowerCase()));
      const w = was.get(name) || new Map();
      const out = {};
      for (const [lk, [k, v]] of keys) {
        // (a claimed key the player set in the mod stays theirs, even to the main ini's command)
        const chosen = /^[^.]+\.Bindings$/i.test(name) && claimed.has(lk) && (hadKeys.has(lk) || w.get(lk)?.[1] !== v);
        if (m.get(lk)?.[1] !== v || chosen) out[k] = v;
      }
      for (const [lk, [k]] of m) if (!keys.has(lk)) out[k] = '';
      st.binds[name] = out;
      continue;
    }
    for (const [lk, [k, v]] of keys) {
      if (mine.has(lk)) { (st.own[name] ||= {})[k] = v; continue; }     // the mod's own (bd_* ...)
      // anything else is the player's: back to the main ini when it changed here (or is new there)
      const inMain = mainMap.get(name)?.get(lk);
      if (inMain && was.get(name)?.get(lk)?.[1] === v) continue;
      let sec = mainByName.get(name);
      if (!sec) { sec = { name, entries: [] }; main.push(sec); mainByName.set(name, sec); }
      const e = sec.entries.find(([x]) => x.toLowerCase() === lk);
      if (e) e[1] = v; else sec.entries.push([k, v]);
    }
  }
  return { main: writeIni(main), stored: st };
}
