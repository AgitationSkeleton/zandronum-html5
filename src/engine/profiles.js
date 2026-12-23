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
// When the game saves, the profile ini is split again: bind changes stay the mod's; the mod's own
// settings (its CVARINFO cvars, listed in mods.json) stay the mod's, out of the main ini (Zandronum
// refuses a mod's CVARINFO cvars when the ini already defines them); every other setting changed here
// goes back to the main ini (a volume changed in Brutal Doom is the player's volume).
//
//   composeProfile(mainText, stored, claim) -> profile ini text
//   splitProfile(mainText, profileText, before, stored, own) -> { main: new main ini text, stored: new overrides }
// stored: { binds: { section: { key: command|'' } }, own: { section: { key: value } } }

const isBindSection = (name) => /\.(Bindings|DoubleBindings|AutomapBindings)$/i.test(name);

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

/** The profile ini for a start: the main ini, the mod's claimed keys freed, the stored overrides on top. */
export function composeProfile(mainText, stored, claim = []) {
  const st = { binds: clone(stored?.binds), own: clone(stored?.own) };
  const secs = parseIni(mainText);
  const claimed = new Set(claim.map((k) => k.toLowerCase()));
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
export function splitProfile(mainText, profileText, before, stored, own = []) {
  const main = parseIni(mainText), prof = toMap(parseIni(profileText)), was = toMap(parseIni(before));
  const mainMap = toMap(main);
  const mine = new Set(own.map((k) => k.toLowerCase()));
  const st = { binds: clone(stored?.binds), own: clone(stored?.own) };
  const mainByName = new Map(main.map((s) => [s.name, s]));
  const fresh = !main.length;                  // (no main ini yet: this game's settings start it)
  for (const [name, keys] of prof) {
    if (isBindSection(name)) {
      // the binds as they are now in the mod, against the main ini's: the differences are the mod's
      const m = mainMap.get(name) || new Map();
      const out = {};
      if (!fresh) {
        for (const [lk, [k, v]] of keys) if (m.get(lk)?.[1] !== v) out[k] = v;
        for (const [lk, [k]] of m) if (!keys.has(lk)) out[k] = '';
      } else for (const [, [k, v]] of keys) out[k] = v;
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
