// The player's own files: IWADs, PWADs, PK3s and DeHackEd patches uploaded from their computer, kept
// in the browser (IndexedDB) so they are there next time. Zandronum reads PK3s itself; this only
// sorts files (IWAD or add-on, which game) and stores them.
//
//   library.ready()                 resolves once the store is open
//   library.list({ kind })          [{ sha1, name, kind: 'iwad'|'pwad'|'pk3'|'deh', game, title, size, maps, mod? }]
//   library.add(File)               store one (same contents twice: one copy); resolves the entry
//   library.addBytes(bytes, name, extra)   the same from bytes (a Recommended mod's file: extra { mod })
//   library.get(sha1)               its bytes
//   library.remove(sha1)
//   library.pickFile()              the browser's file picker, then add; resolves the entry or null
//   library.onChange                Set of callbacks
//   wotd.fetch()                    today's Wad of the Day (replacing the last); resolves its entry

import { Wad } from '../wad/wad.js';
import { sha1 } from './sha1.js';
import { isZip as zipped, unpack } from './zip.js';
import { serverRoot } from '../mods/server.js';

const DB = 'zandronum-html5-wads';
const MAX = 1024 * 1024 * 1024;           // (a big mod pk3 is a few hundred MB)
const metas = new Map();
const onChange = new Set();
const changed = () => { for (const f of onChange) f(); };

let db = null;
const open = () => new Promise((resolve, reject) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('files'); r.result.createObjectStore('meta', { keyPath: 'sha1' }); };
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
function tx(stores, mode, fn) {
  const t = db.transaction(stores, mode);
  const out = fn(...stores.map((s) => t.objectStore(s)));
  return new Promise((resolve, reject) => { t.oncomplete = () => resolve(out); t.onerror = () => reject(t.error); t.onabort = () => reject(t.error); });
}

const readyP = (async () => {
  try {
    db = await open();
    for (const m of await tx(['meta'], 'readonly', (s) => req(s.getAll())).then((r) => r)) metas.set(m.sha1, m);
  } catch (e) { console.warn('WAD library unavailable', e); }
})();

const userError = (text) => Object.assign(new Error(text), { text });

// Which game a WAD's levels and lumps say (for the IWAD list and for choosing an IWAD to run an add-on on).
const MAP = /^(E\dM\d|MAP\d\d)$/;
function sortWad(bytes, name) {
  const w = new Wad(bytes, name);
  const names = w.lumps.map((l) => l.name);
  const has = (n) => names.includes(n);
  const maps = [...new Set(names.filter((n) => MAP.test(n)))];
  const iwad = String.fromCharCode(...bytes.subarray(0, 4)) === 'IWAD';
  let game = null;
  if (has('FREEDOOM')) game = maps.some((m) => m.startsWith('MAP')) ? (has('FREEDM') || /freedm/i.test(name) ? 'freedm' : 'freedoom2') : 'freedoom1';
  else if (has('M_HTIC') || has('TITLE') && has('E1M1') && !has('TITLEPIC')) game = 'heretic';
  else if (has('MAPINFO') && has('MAP01') && has('BEHAVIOR')) game = iwad ? 'hexen' : null;
  else if (maps.some((m) => m.startsWith('MAP'))) game = 'doom2';
  else if (maps.length) game = maps.every((m) => m.startsWith('E1')) && iwad ? 'doom1' : 'doom';
  return { kind: iwad ? 'iwad' : 'pwad', game, maps };
}

const isZip = (b) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;

export const library = {
  ready: () => readyP,
  onChange,
  list({ kind = null } = {}) {
    return [...metas.values()].filter((m) => !kind || m.kind === kind).sort((a, b) => a.title.localeCompare(b.title));
  },
  has: (hash) => metas.has(hash),
  entry: (hash) => metas.get(hash) || null,
  async get(hash) {
    await readyP;
    const b = await tx(['files'], 'readonly', (f) => req(f.get(hash))).then((r) => r);
    if (!b) throw userError('That file is no longer in the library.');
    if (b instanceof Blob) return new Uint8Array(await b.arrayBuffer());
    return b instanceof Uint8Array ? b : new Uint8Array(b);
  },
  async add(file) {
    if (file.size > MAX) throw userError('This file is too big.');
    return library.addBytes(new Uint8Array(await file.arrayBuffer()), file.name);
  },
  /** Bytes under a file name; extra: more fields for the entry (a Recommended mod's: { mod: id }). */
  async addBytes(bytes, fileName, extra = {}) {
    await readyP;
    if (!db) throw userError('This browser cannot store files. Private mode?');
    const name = fileName.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64) || 'file.wad';
    let info;
    if (/\.(deh|bex)$/i.test(name)) info = { kind: 'deh', game: null, maps: [] };
    else if (isZip(bytes)) info = { kind: 'pk3', game: null, maps: [] };
    else if (bytes.length >= 12 && /^[IP]WAD$/.test(String.fromCharCode(...bytes.subarray(0, 4)))) info = sortWad(bytes, name);
    else throw userError(`${fileName}: not a WAD, PK3 or DeHackEd file.`);
    const hash = await sha1(bytes);
    const meta = { sha1: hash, name, title: name.replace(/\.(wad|pk3|pk7|zip|deh|bex)$/i, ''), size: bytes.length, added: Date.now(), ...info, ...extra };
    // (as a Blob: Chrome refuses one byte array of more than about 128 MB in a value, e.g. MM8BDM's pk3)
    const blob = new Blob([bytes]);
    await tx(['files', 'meta'], 'readwrite', (f, m) => { if (!metas.has(hash)) f.put(blob, hash); m.put(meta); });
    metas.set(hash, meta);
    navigator.storage?.persist?.().catch(() => {});
    changed();
    return meta;
  },
  async remove(hash) {
    await readyP;
    await tx(['files', 'meta'], 'readwrite', (f, m) => { f.delete(hash); m.delete(hash); });
    metas.delete(hash);
    changed();
  },
  pickFile() {
    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.wad,.pk3,.pk7,.zip,.deh,.bex';
      input.style.display = 'none';
      input.addEventListener('change', () => {
        const f = input.files?.[0];
        input.remove();
        if (!f) { resolve(null); return; }
        library.add(f).then(resolve, reject);
      });
      document.body.append(input);
      input.click();
    });
  },
};

// ---- the Wad of the Day ---------------------------------------------------------------------

/**
 * Simon Howard's daily SLIGE megawad (soulsphere.org/hacks/slige/, public domain): 32 new levels for
 * Doom II every day, through the server (GET /wads/wotd), as ShareDoom has it. Fetched again each
 * time it is picked; the new one replaces the last in the library (entry.wotd: not in Your WADs).
 */
const WOTD_MAX = 16 * 1024 * 1024;
export const wotd = {
  /** The current one in the library, or null. */
  current: () => library.list().find((e) => e.wotd) || null,
  async fetch() {
    await readyP;
    let r;
    try { r = await fetch(`${serverRoot()}/wads/wotd`); } catch { throw userError('Could not reach the server.'); }
    if (!r.ok) {
      let msg = r.status === 429 ? 'Too many downloads at once: try again in a minute.' : `The server answered ${r.status}.`;
      try { const j = await r.json(); if (j.message) msg = j.message; } catch { /* not json */ }
      throw userError(msg);
    }
    const raw = new Uint8Array(await r.arrayBuffer());
    if (raw.length > WOTD_MAX) throw userError('The file is too big.');
    let wad = raw, texts = [];
    if (zipped(raw)) {
      let u;
      try { u = await unpack(raw); } catch (e) { throw userError(e.message || String(e)); }
      const f = u.files.find((x) => /\.wad$/i.test(x.name));
      if (!f) throw userError('Today\'s Wad of the Day has no WAD in it.');
      wad = f.bytes; texts = u.texts;
    }
    if (!(wad.length >= 12 && String.fromCharCode(...wad.subarray(0, 4)) === 'PWAD')) throw userError('Today\'s Wad of the Day is not a WAD.');
    const info = sortWad(wad, 'megawad.wad');
    if (!info.maps.length) throw userError('Today\'s Wad of the Day has no levels.');
    const text = texts.map((t) => t.text).join('\n');
    const field = (k) => (new RegExp(`^\\s*${k}\\s*:\\s*(.+)$`, 'mi').exec(text)?.[1] || '').trim();
    const hash = await sha1(wad);
    for (const m of [...metas.values()]) if (m.wotd && m.sha1 !== hash) await library.remove(m.sha1);
    return library.addBytes(wad, 'megawad.wad', { wotd: true, title: field('Title').slice(0, 40) || 'Wad of the Day',
      author: field('Author').slice(0, 40) || 'Simon Howard (SLIGE)' });
  },
};
