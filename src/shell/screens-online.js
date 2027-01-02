// Multiplayer: the relay's server list (src/net/online.js), a server's page (map, players, the files it
// needs and which the player has), and joining it. Online, the game gets exactly the release files the
// server checks (docs/research/compat.md): the IWAD as it is (or the free one Zandronum accepts in its
// place), the server's PWADs by MD5 in its order; never the Doom 1 look or the shell's generated WADs.

import { listServers, filesFor, RELAY_URL, BUILTIN } from '../net/online.js';
import { md5 } from '../net/md5.js';
import { IWADS } from './catalog.js';
import { settings, update } from './settings.js';
import { library } from '../wads/library.js';
import { wadBytes } from '../storage/wads.js';
import { mods } from '../mods/mods.js';
import { localAvailable } from './screens-local.js';

const P = (text, extra = {}) => ({ type: 'para', text, ...extra });
const H = (label) => ({ type: 'heading', label, left: true });
const GAP = { type: 'gap' };
const mb = (n) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;

// The page's own PWADs (shipped with it) that servers may run.
// (doom1.wad: an IWAD, and also the file a LAN game or room loads over Freedoom: Phase 1 when the
// shareware is played with a mod, modchoice.js)
const SHIPPED = ['limewar_zandro_v1.wad', 'limewar_extras_v2.pk3', 'doom1.wad'];

// MD5s of the player's files, worked out once (servers name PWADs by MD5).
const MD5_KEY = 'zandronum-html5:md5';
const md5s = (() => { try { return JSON.parse(localStorage.getItem(MD5_KEY) || '{}'); } catch { return {}; } })();
const saveMd5s = () => { try { localStorage.setItem(MD5_KEY, JSON.stringify(md5s)); } catch { /* full */ } };

/**
 * The player's files a server could use: [{ name, md5, src }] where src says where the bytes are
 * ({ bundled: file } or { sha1 } in the library). Only files named like the server's are hashed.
 */
export async function haveFor(server, catalog) {
  const want = new Set((server.pwads || []).map((p) => p.name.toLowerCase()));
  const out = IWADS.map((w) => ({ name: w.file, src: { bundled: w.file } }));
  for (const f of SHIPPED) {
    if (!want.has(f)) continue;
    // (keyed by size too: a new release may ship a changed file under the same name)
    const bytes = await wadBytes(f), key = `b:${f}:${bytes.length}`;
    if (!md5s[key]) { md5s[key] = md5(bytes); saveMd5s(); }
    out.push({ name: f, md5: md5s[key], src: { bundled: f } });
  }
  for (const e of library.list()) {
    if (e.kind === 'iwad') { out.push({ name: e.name.toLowerCase(), src: { sha1: e.sha1, name: e.name } }); continue; }
    if (!want.has(e.name.toLowerCase())) continue;
    let sum = md5s[e.sha1] || catalog.find((c) => c.name.toLowerCase() === e.name.toLowerCase() && c.size === e.size)?.md5;
    if (!sum) { sum = md5(await library.get(e.sha1)); md5s[e.sha1] = sum; saveMd5s(); }
    out.push({ name: e.name, md5: sum, src: { sha1: e.sha1, name: e.name } });
  }
  return out;
}

/**
 * A file's MD5 (LAN and Bluetooth games name every file the host loads by it): src as the shell
 * passes files ({ engine } / { bundled } / { sha1, name }), worked out once.
 */
export async function md5Of(src, catalog = null) {
  if (src.engine) return BUILTIN[src.engine.toLowerCase()] || null;
  if (src.bundled) {
    const bytes = await wadBytes(src.bundled), key = `b:${src.bundled}:${bytes.length}`;
    if (!md5s[key]) { md5s[key] = md5(bytes); saveMd5s(); }
    return md5s[key];
  }
  if (!md5s[src.sha1]) {
    const e = library.entry(src.sha1);
    const c = e && (catalog || await catalogFiles()).find((f) => f.name.toLowerCase() === e.name.toLowerCase() && f.size === e.size && f.md5);
    md5s[src.sha1] = c ? c.md5.toLowerCase() : md5(await library.get(src.sha1));
    saveMd5s();
  }
  return md5s[src.sha1];
}

// Every file the page can fetch (mods.json: mods, their releases and extras), with the mod it belongs to.
export async function catalogFiles() {
  const list = await mods.list();
  const lw = [...await mods.limewarExtras(), ...await mods.deathmatchExtras()];
  const out = [];
  const add = (owner, f) => out.push({ ...f, owner });
  for (const m of list) {
    for (const f of m.files || []) add(m, f);
    for (const v of m.versions || []) for (const f of v.files) add({ ...m, id: v === m.versions[0] ? m.id : m.id + v.id }, f);
    for (const x of m.extras || []) for (const f of x.files) add(x, f);
  }
  for (const x of lw) for (const f of x.files) add(x, f);
  return out.filter((f) => !f.bundled);           // (the page's own files are matched as SHIPPED)
}

export function onlineScreens(app) {
  const S = {};
  const pingOf = (s) => Math.max(1, Math.round((Number(s.ping) || 0) + st.rtt));
  const st = { servers: null, error: '', loading: false, rtt: 0 };   // rtt: this page to the relay, ms

  const load = () => {
    if (st.loading) return;
    st.loading = true; st.error = '';
    listServers().then(async (l) => {
      st.servers = l;
      // this page to the relay: a second small request on the warm connection (the first one also
      // paid for the connection's setup)
      try { const t0 = performance.now(); await fetch(RELAY_URL.replace(/^ws/i, 'http').replace(/\/$/, '') + '/health', { cache: 'no-store' }); st.rtt = Math.round(performance.now() - t0); } catch { /* keep the last */ }
    }, (e) => { st.error = e.message || String(e); })
      .finally(() => { st.loading = false; app.menu.render(); });
  };

  S.multiplayer = () => {
    load();
    return {
      title: 'Multiplayer',
      page: true,                // (the wide box: whole server names, players and ping on the right)
      items: () => {
        if (st.loading && !st.servers) return [P('Asking the servers...', { center: true })];
        if (st.error && !st.servers) {
          return [P('Server list unreachable.', { center: true }), P(st.error, { center: true, color: 'gray' }), GAP,
            { type: 'action', label: 'Try again', run: load }];
        }
        // (a server the relay marks unlisted is reachable but not shown: relay/README.md)
        const shown = (st.servers || []).filter((s) => !s.unlisted);
        return [
          ...shown.map((s) => ({
            type: 'action', label: s.name.slice(0, 64),
            // players and ping (the relay's to the server, plus this page's to the relay)
            value: s.online === false ? 'offline' : `${s.humans ?? s.numPlayers ?? 0}/${s.maxPlayers ?? '?'}  ${pingOf(s)} ms`,
            valueColor: s.compatible ? null : 'gray',
            run: () => app.menu.push(S.server(s)),
          })),
          ...(shown.length ? [] : [P('No servers online.', { center: true, color: 'gray' })]),
          GAP,
          { type: 'action', label: 'Refresh', run: load },
          { type: 'text', label: 'Player name', max: 24, get: () => settings.playerName, set: (v) => update({ playerName: String(v).trim().slice(0, 24) }) },
        ];
      },
    };
  };

  // A server: what runs there, who is on it, what the player needs, and Join.
  S.server = (s) => {
    const v = { files: null, catalog: [], error: '', password: '', busy: '', opt: {} };   // opt: optional PWAD -> wanted
    const check = async () => {
      v.catalog = await catalogFiles();
      v.have = await haveFor(s, v.catalog);
      v.files = filesFor(s, v.have);
      app.menu.render();
    };
    check().catch((e) => { v.error = e.message || String(e); app.menu.render(); });
    const fetchable = (p) => v.catalog.find((c) => c.md5 && p.md5 && c.md5.toLowerCase() === p.md5.toLowerCase());
    const wanted = (p) => (p.name in v.opt ? v.opt[p.name] : !!p.match);
    // what joining downloads: the missing files, and the optional ones switched on that the player lacks
    const toFetch = () => (v.files ? v.files.pwads.filter((p) => !p.match && fetchable(p) && (!p.optional || wanted(p))) : []);
    return {
      title: 'Server',
      page: true,
      items: () => {
        const f = v.files;
        const people = (s.players || []).filter((p) => !p.bot);
        const items = [
          P(s.name, { center: true }),
          P([s.modeName || s.mode, s.map, `${s.humans ?? s.numPlayers ?? 0}/${s.maxPlayers ?? '?'} players`, `${pingOf(s)} ms`].filter(Boolean).join(', '), { center: true, color: 'gray' }),
          ...(people.length ? [P(people.map((p) => p.name).join(', ').slice(0, 120), { center: true, color: 'gray' })] : []),
          ...(s.compatible ? [] : [P(`Needs Zandronum ${s.version || '?'}.`, { center: true, color: 'red' })]),
          GAP,
        ];
        if (v.error) return [...items, P(v.error, { center: true, color: 'red' })];
        if (!f) return [...items, P('Checking your files...', { center: true, color: 'gray' })];
        // one row per file: its name on the left, what the player has on the right (lined up with the
        // optional files' switches and the settings below)
        const row = (label, value, valueColor) => ({ type: 'action', label, value, valueColor, disabled: true, run() {} });
        items.push(H('Files'));
        items.push(row(s.iwad, f.iwad.match ? 'Yours' : f.iwad.substitute ? f.iwad.substitute.name : 'Missing',
          f.iwad.match ? null : f.iwad.substitute ? 'gray' : 'red'));
        for (const p of f.pwads) {
          if (p.optional && (p.match || fetchable(p))) {
            // an optional file: a switch (on if the player has it; else off, fetched on joining if switched on)
            items.push({ type: 'toggle', label: p.match ? p.name : `${p.name} (${mb(fetchable(p).size)})`,
              get: () => wanted(p), set: (x) => { v.opt[p.name] = !!x; } });
            continue;
          }
          if (p.optional) continue;                       // optional and unavailable: not needed
          items.push(p.match ? row(p.name, p.match.builtin ? 'Built in' : 'Yours')
            : fetchable(p) ? row(p.name, mb(fetchable(p).size), 'gold') : row(p.name, 'Missing', 'red'));
        }
        const unknown = f.missing.filter((p) => !fetchable(p));
        const canJoin = (f.iwad.match || f.iwad.substitute) && !unknown.length && s.compatible && s.online !== false;
        items.push(GAP);
        if (s.password) items.push({ type: 'text', label: 'Password', max: 32, password: true, get: () => v.password, set: (x) => { v.password = String(x); } });
        // [split] more players from this computer (computers only): each its own client, with the
        // controllers and names of Local multiplayer's setup
        if (canJoin && localAvailable()) {
          items.push({ type: 'choice', label: 'Players here', options: [[1, '1'], [2, '2'], [3, '3'], [4, '4']],
            get: () => settings.onlineSeats, set: (x) => update({ onlineSeats: x }) });
        }
        if (v.busy) items.push(P(v.busy, { center: true }));
        else if (canJoin) items.push({ type: 'action', label: toFetch().length ? 'Download and join' : 'Join', run: () => join() });
        else items.push(P(!(f.iwad.match || f.iwad.substitute) ? `Add ${s.iwad} in Settings > WADs.` : unknown.length ? 'Needs files not available here.' : 'Cannot join.', { center: true, color: 'gray' }));
        return items;
      },
    };

    async function join() {
      const f = v.files;
      try {
        // the files it needs that the page can fetch: once, like the Recommended mods
        for (const p of toFetch()) {
          const c = fetchable(p);
          v.busy = `Downloading ${p.name}...`; app.menu.render();
          await mods.fetch({ id: c.owner.id, files: [c] }, (done, total) => {
            const t = `Downloading ${p.name}: ${Math.floor((100 * done) / total)}%`;
            if (t !== v.busy) { v.busy = t; app.menu.render(); }
          });
        }
        if (toFetch().length) { await check(); }
        const g = v.files;
        const iwadSrc = (g.iwad.match || g.iwad.substitute).src;
        // the server's files in its order: every required one, and the optional ones switched on
        const files = g.pwads.filter((p) => p.match && (!p.optional || wanted(p))).map((p) => (p.match.builtin ? { engine: p.name } : p.match.src));
        v.busy = '';
        app.startOnline(s, { iwad: iwadSrc, files, password: v.password, seats: localAvailable() ? settings.onlineSeats : 1 });
      } catch (e) {
        v.busy = '';
        v.error = e.text || e.message || String(e);
        app.menu.render();
      }
    }
  };

  return S;
}

export { RELAY_URL };
