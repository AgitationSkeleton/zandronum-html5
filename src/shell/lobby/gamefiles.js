// A hosted game's files, shared by LAN / Bluetooth games (screens-lan.js) and online rooms
// (lobby/rooms.js): the games a host may offer, the files the host loads described for the others
// (name, MD5, where each comes from), and a joiner's check of them (which they have, which the page
// can fetch, which they lack: the host's own files never travel).
//
//   hostGames(X, { own })        the games: Local multiplayer's (the IWADs, the player's own IWADs,
//                                LIMEWAR), and with own: true the player's own PWADs and PK3s
//   describeFiles(game, base, files, X, { mode, map })   -> { title, mod, iwad, pwads, mode, map }
//                                (files as modchoice.js prepare gives them, in load order)
//   fileSources(files)           those files as app.startOnline / startLanHost take them
//   fileCheck(g)                 a joiner's check of a described game (g: { iwad, pwads })

import { library } from '../../wads/library.js';
import { mods } from '../../mods/mods.js';
import { filesFor } from '../../net/online.js';
import { haveFor, catalogFiles, md5Of } from '../screens-online.js';
import { localGames } from '../screens-local.js';
import { playable } from '../modchoice.js';

const mb = (n) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;

export function hostGames(X, { own = true } = {}) {
  const iw = X.iwadGames();
  const out = localGames(iw);
  if (!own) return out;
  for (const e of library.list().filter((x) => !x.mod && !x.wotd && (x.kind === 'pwad' || x.kind === 'pk3'))) {
    const exmy = e.maps?.some((m) => m.startsWith('E')), fmt = exmy ? 'ExMy' : 'MAPxx';
    const fits = iw.filter((g) => g.id !== 'doom1' && !['heretic', 'hexen'].includes(g.game) && g.format === fmt);
    const base = fits.find((g) => g.sha1 && g.game === (exmy ? 'doom' : 'doom2')) || fits.find((g) => g.id === (exmy ? 'freedoom1' : 'freedoom2')) || fits[0];
    if (!base) continue;
    const maps = e.maps?.length ? playable([...e.maps].sort()) : localGames([base])[0].maps;      // (never a TITLEMAP)
    out.push({ key: 'own:' + e.sha1, label: e.title.slice(0, 28), g: base, files: [{ sha1: e.sha1, name: e.name }], maps, own: true, deathmatch: false });
  }
  return out;
}

/** modchoice.js prepare's files ({ engine } / { file } / { sha1, name }) as the game starts take them. */
export const fileSources = (files) => files.map((f) => (f.engine ? { engine: f.engine } : f.file ? { bundled: f.file } : f.bundled ? f : { sha1: f.sha1, name: f.name }));

/**
 * The host's game for the others: every file it loads by name and MD5, and where it comes from
 * (s: 'b' bundled with the page, 'c' a catalogue mod fetched through our server, 'o' the host's own).
 */
export async function describeFiles(game, base, files, X, { mode, map }) {
  const catalog = await catalogFiles();
  const describe = async (s) => {
    const e = s.sha1 && library.entry(s.sha1);
    return { name: s.engine || s.bundled || s.name, md5: await md5Of(s, catalog), s: s.sha1 ? (e?.mod ? 'c' : 'o') : 'b', ...(e?.mod ? { id: e.mod } : {}) };
  };
  const m = base && X.modParts(base, { levels: false }).m;
  return {
    title: game.label.replace(/\s+by Vio$/, ''), mod: m ? [m.title, m.version].filter(Boolean).join(' ') : '',
    iwad: { name: game.g.file, s: game.g.sha1 ? 'o' : 'b' }, pwads: await Promise.all(fileSources(files).map(describe)), mode, map,
  };
}

/**
 * A joiner's check of a game's files (g: { iwad: { name, md5? }, pwads: [{ name, md5, s }] }):
 * await c.check(), then c.rows(), c.need() (the names they lack and cannot fetch), c.toFetch(),
 * c.size() (bytes to fetch), c.download(progress(text)), c.sources() -> { iwad, files } for the game.
 */
export function fileCheck(g) {
  const c = { files: null, catalog: [], have: [] };
  c.check = async () => {
    c.catalog = await catalogFiles();
    c.have = await haveFor({ pwads: g.pwads || [] }, c.catalog);
    c.files = filesFor({ iwad: g.iwad?.name, pwads: (g.pwads || []).map((p) => ({ name: p.name, md5: p.md5, s: p.s })) }, c.have);
    return c;
  };
  const fetchable = (md5) => md5 && c.catalog.find((f) => f.md5 && f.md5.toLowerCase() === md5.toLowerCase());
  const iwadFetch = () => (c.files && !c.files.iwad.match && g.iwad?.md5 ? fetchable(g.iwad.md5) : null);
  c.fetchable = fetchable;
  c.toFetch = () => (c.files ? [...c.files.pwads.filter((p) => !p.match && fetchable(p.md5)).map((p) => fetchable(p.md5)), ...(iwadFetch() ? [iwadFetch()] : [])] : []);
  c.size = () => c.toFetch().reduce((n, f) => n + (f.size || 0), 0);
  c.need = () => {
    if (!c.files) return [];
    const need = c.files.pwads.filter((p) => !p.match && !fetchable(p.md5)).map((p) => p.name);
    if (!c.files.iwad.match && !c.files.iwad.substitute && !iwadFetch()) need.unshift(g.iwad.name);
    return need;
  };
  /** One row per file: its name, and what the player has (Yours, Included, a size to fetch, Missing). */
  c.rows = () => {
    const f = c.files;
    const row = (label, value, valueColor) => ({ type: 'action', label, value, valueColor, disabled: true, run() {} });
    const out = [row(g.iwad.name, f.iwad.match ? 'Yours' : f.iwad.substitute ? f.iwad.substitute.name : iwadFetch() ? mb(iwadFetch().size) : 'Missing',
      f.iwad.match ? null : f.iwad.substitute ? 'gray' : iwadFetch() ? 'gold' : 'red')];
    for (const p of f.pwads) {
      out.push(p.match ? row(p.name, p.match.builtin ? 'Built in' : p.match.src?.bundled ? 'Included' : 'Yours')
        : fetchable(p.md5) ? row(p.name, mb(fetchable(p.md5).size), 'gold') : row(p.name, 'Missing', 'red'));
    }
    return out;
  };
  c.download = async (progress = () => {}) => {
    const list = c.toFetch();
    for (const f of list) {
      progress(`Downloading ${f.name}...`);
      let last = '';
      await mods.fetch({ id: f.owner.id, files: [f] }, (done, total) => {
        const t = `Downloading ${f.name}: ${Math.floor((100 * done) / total)}%`;
        if (t !== last) { last = t; progress(t); }
      });
    }
    if (list.length || c.files.pwads.some((p) => !p.match)) await c.check();
  };
  c.sources = () => {
    const f = c.files;
    return { iwad: (f.iwad.match || f.iwad.substitute).src, files: f.pwads.map((p) => (p.match.builtin ? { engine: p.name } : p.match.src)) };
  };
  return c;
}
