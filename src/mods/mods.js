// The Recommended mods (mods.json): Brutal Doom, the PSX Doom TC, MM8BDM. Their files are not ours
// to rehost: our server passes them through from their host (server/src/index.js) and the page keeps
// them in the browser's WAD library (marked with the mod's id), downloaded once.
//
//   mods.list()                  resolves the mods (mods.json)
//   mods.missing(mod)            the mod's files not in the library yet (with their sizes)
//   mods.fetch(mod, onProgress)  download what is missing; onProgress(done, total) in bytes
//   mods.files(mod)              the library entries, in load order (all present)

import { library } from '../wads/library.js';
import { serverRoot } from './server.js';
import { fileUrl } from '../offline/files.js';

let listP = null;

export const mods = {
  list() {
    if (!listP) listP = fetch(fileUrl(new URL('./mods.json', import.meta.url))).then((r) => r.json());
    return listP.then((j) => j.mods);
  },
  /** The deathmatch games' optional add-ons (mods.json deathmatch.extras: skins, the Quake 3 announcer). */
  deathmatchExtras() {
    mods.list();
    return listP.then((j) => j.deathmatch?.extras || []);
  },
  /** LIMEWAR's own optional add-ons (mods.json limewar.extras). */
  limewarExtras() {
    mods.list();
    return listP.then((j) => j.limewar?.extras || []);
  },
  // (a Recommended mod's file, whichever mod or release fetched it: a file two releases share, Brutal
  // Doom 64's music, is stored once under the last one's id, and the other release must still find it)
  entry(mod, f) {
    const same = (e) => e.mod && e.name.toLowerCase() === f.name.toLowerCase() && e.size === f.size;
    const list = library.list();
    return list.find((e) => e.mod === mod.id && same(e)) || list.find(same) || null;
  },
  // (a file the page ships, bundled: never missing, loaded from wads/)
  missing(mod) { return mod.files.filter((f) => !f.bundled && !mods.entry(mod, f)); },
  files(mod) { return mod.files.map((f) => (f.bundled ? { file: f.name } : mods.entry(mod, f))); },
  async fetch(mod, onProgress = () => {}) {
    await library.ready();
    const todo = mods.missing(mod);
    const total = todo.reduce((n, f) => n + f.size, 0);
    let done = 0;
    for (const f of todo) {
      const out = new Uint8Array(f.size);
      let at = 0;
      // [mobile] a dropped connection (a phone between networks) picks up where it stopped: Range
      for (let tries = 0; at < f.size; tries++) {
        let r;
        try {
          r = await fetch(`${serverRoot()}/mods/${encodeURIComponent(f.name)}`, at ? { headers: { Range: `bytes=${at}-` } } : {});
        } catch {
          if (at && tries < 5) { await new Promise((ok) => setTimeout(ok, 2000)); continue; }
          throw Object.assign(new Error('Could not reach the server.'), { text: 'Could not reach the server.' });
        }
        if (!r.ok) {
          let msg = `The server answered ${r.status}.`;
          try { msg = (await r.json()).message || msg; } catch { /* not json */ }
          throw Object.assign(new Error(msg), { text: msg });
        }
        if (at && r.status !== 206) at = 0;          // (the whole file again: the server ignored the Range)
        try {
          const reader = r.body.getReader();
          for (;;) {
            const { done: end, value } = await reader.read();
            if (end) break;
            if (at + value.length > out.length) throw Object.assign(new Error('The download was bigger than expected.'), { text: 'The download was bigger than expected.' });
            out.set(value, at);
            at += value.length;
            onProgress(done + at, total);
          }
        } catch (e) {
          if (e.text || tries >= 5) throw e.text ? e : Object.assign(new Error('The download stopped. Try again.'), { text: 'The download stopped. Try again.' });
          await new Promise((ok) => setTimeout(ok, 2000));
          continue;
        }
        if (at !== f.size && tries >= 5) throw Object.assign(new Error('The download stopped early. Try again.'), { text: 'The download stopped early. Try again.' });
      }
      await library.addBytes(out, f.name, { mod: mod.id });
      done += f.size;
    }
  },
};
