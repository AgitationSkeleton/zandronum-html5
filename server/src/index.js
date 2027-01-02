// Zandronum HTML5's server (a Cloudflare Worker). For now: the Recommended mods' files, passed
// through from their host for the game's pages (the hosts send no CORS headers). Never an open
// proxy: only the files listed in src/mods/mods.json, from the hosts named here. Nothing is kept
// (the files may not be redistributed: they stream through).
//
//   GET /mods/<file name>     the file (Range requests pass through)
//   GET /wads/wotd            today's Wad of the Day (soulsphere.org's daily SLIGE megawad, a zip: wotd.js)
//   POST /rooms, GET /rooms/<CODE>[/ws]   online rooms: make one; its info; a member's WebSocket (room.js)
//   GET /lobbies[?q=]         the room list (lobby.js)
//   GET /health
//
// On the website's own domain (SITE_HOST, zandronum.viosarcade.xyz) it serves the website instead:
// the GitHub Pages site, proxied (site.js).

import mods from '../../src/mods/mods.json';
import { json, cors, preflight, allowedOrigin } from './http.js';
import { handleSite } from './site.js';
import { wotdFile } from './wotd.js';
import { handleRooms } from './room.js';
import { handleLobbies } from './lobby.js';

export { Room } from './room.js';
export { Lobby } from './lobby.js';

const HOSTS = { tspg: (name) => `https://allfearthesentinel.com/zandronum/download.php?file=${encodeURIComponent(name)}` };
const FILES = new Map([...mods.mods, mods.limewar || {}, mods.deathmatch || {}].flatMap((m) => [...(m.files || []), ...(m.versions || []).flatMap((v) => v.files), ...(m.extras || []).flatMap((x) => x.files)])
  .map((f) => [f.name.toLowerCase(), f]));
const UA = 'Zandronum-HTML5-server (mod fetcher for the browser game)';

// Requests a minute per address (best effort, per isolate): a mod is a handful of requests.
const PER_MINUTE = 30;
const buckets = new Map();
function limited(ip) {
  const now = Date.now(), b = buckets.get(ip) || { t: now, n: 0 };
  if (now - b.t > 60000) { b.t = now; b.n = 0; }
  b.n++;
  buckets.set(ip, b);
  if (buckets.size > 5000) for (const [k, v] of buckets) if (now - v.t > 60000) buckets.delete(k);
  return b.n > PER_MINUTE;
}

async function modFile(request, env, name) {
  const f = FILES.get(name.toLowerCase());
  if (!f) return json(env, request, { error: 'not found', message: 'Not a listed mod file.' }, 404);
  if (!allowedOrigin(env, request.headers.get('Origin'))) return json(env, request, { error: 'origin' }, 403);
  if (limited(request.headers.get('CF-Connecting-IP') || 'local')) return json(env, request, { error: 'rate', message: 'Too many downloads: try again in a minute.' }, 429);
  const headers = { 'User-Agent': UA };
  const range = request.headers.get('Range');
  if (range && /^bytes=\d{1,12}-\d{0,12}$/.test(range)) headers.Range = range;
  let up;
  try { up = await fetch(HOSTS[f.source](f.name), { headers, redirect: 'follow' }); } catch { up = null; }
  if (!up || !(up.ok || up.status === 206)) return json(env, request, { error: 'upstream', message: 'The mod\'s host has no copy right now. Try again later.' }, 502);
  const len = Number(up.headers.get('Content-Length') || 0);
  if (!range && len && len !== f.size) return json(env, request, { error: 'changed', message: 'The host\'s file is not the expected one.' }, 502);
  const pass = {};
  for (const h of ['Content-Length', 'Content-Range', 'Accept-Ranges']) if (up.headers.get(h)) pass[h] = up.headers.get(h);
  return new Response(up.body, {
    status: up.status === 206 ? 206 : 200,
    headers: cors(env, request, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range', ...pass }),
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // the website's own domain: the site (site.js), nothing else
    if (env.SITE_HOST && url.hostname === env.SITE_HOST) return handleSite(request, env, url);
    if (request.method === 'OPTIONS') return preflight(env, request);
    try {
      if (url.pathname === '/rooms' || url.pathname.startsWith('/rooms/')) return await handleRooms(request, env, url);
      if (url.pathname === '/lobbies') return await handleLobbies(request, env);
    } catch (e) {
      // (what went wrong stays in the server's own log: no internals in a reply)
      console.error(e);
      return json(env, request, { error: 'server' }, 500);
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return json(env, request, { error: 'method' }, 405);
    if (url.pathname === '/health') return json(env, request, { ok: true });
    if (url.pathname === '/wads/wotd') return wotdFile(request, env);
    if (url.pathname.startsWith('/mods/')) {
      let name;
      try { name = decodeURIComponent(url.pathname.slice(6)); } catch { return json(env, request, { error: 'path' }, 400); }
      return modFile(request, env, name);
    }
    return json(env, request, { error: 'not found' }, 404);
  },
};
