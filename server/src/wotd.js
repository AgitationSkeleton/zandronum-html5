// GET /wads/wotd: today's Wad of the Day for the page, as ShareDoom's server has it (its
// server/src/wads.js): Simon Howard's daily SLIGE megawad (public domain), the zip as soulsphere.org
// has it. soulsphere.org sends no CORS headers, so the page fetches it through here. Not a proxy:
// one fixed address, on one host, redirects followed only on that host; at most 16 MB; kept in the
// Cloudflare cache a quarter of an hour (a new one each day), 10 fetches a minute per address
// otherwise.

import { json, cors, clientIp, ipKey, allowedOrigin } from './http.js';

const WOTD_URL = 'https://soulsphere.org/hacks/slige/megawad.zip';
const HOSTS = new Set(['soulsphere.org']);
const MAX = 16 * 1024 * 1024;
const TTL = 15 * 60;
const UA = 'Zandronum-HTML5-server (Wad of the Day fetcher for the browser game)';

const buckets = new Map();
function limited(request, max) {
  const key = ipKey(clientIp(request)), now = Date.now();
  let b = buckets.get(key);
  if (!b || now > b.reset) { b = { n: 0, reset: now + 60000 }; buckets.set(key, b); }
  if (buckets.size > 5000) for (const [k, v] of buckets) if (now > v.reset) buckets.delete(k);
  return ++b.n > max;
}

const allowed = (url) => { try { const u = new URL(url); return u.protocol === 'https:' && HOSTS.has(u.host); } catch { return false; } };

async function upstream(url) {
  for (let hops = 0; hops < 4; hops++) {
    if (!allowed(url)) return null;
    const r = await fetch(url, { redirect: 'manual', headers: { 'User-Agent': UA } });
    if (r.status >= 300 && r.status < 400 && r.headers.get('Location')) { url = new URL(r.headers.get('Location'), url).href; continue; }
    if (!r.ok || Number(r.headers.get('Content-Length') || 0) > MAX) return null;
    return r;
  }
  return null;
}

async function readCapped(r, max) {
  const reader = (r.body || new Response('').body).getReader();
  const parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.byteLength > max) { reader.cancel().catch(() => {}); throw new Error('too big'); }
    n += value.byteLength;
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.byteLength; }
  return out;
}

const reply = (env, request, bytes) => new Response(bytes, {
  headers: cors(env, request, { 'Content-Type': 'application/zip', 'Content-Length': String(bytes.length),
    'Content-Disposition': 'attachment; filename="megawad.zip"', 'Cache-Control': 'no-store', 'Access-Control-Expose-Headers': 'Content-Length' }),
});

export async function wotdFile(request, env) {
  if (!allowedOrigin(env, request.headers.get('Origin'))) return json(env, request, { error: 'origin' }, 403);
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const key = new Request('https://zandronum-html5-cache.invalid/wads/wotd');
  const hit = cache && await cache.match(key);
  if (hit) return reply(env, request, new Uint8Array(await hit.arrayBuffer()));
  if (limited(request, 10)) return json(env, request, { error: 'rate', message: 'Too many downloads: try again in a minute.' }, 429);
  let r;
  try { r = await upstream(env.WOTD_URL || WOTD_URL); } catch { r = null; }
  let bytes = null;
  if (r) { try { bytes = await readCapped(r, MAX); } catch { bytes = null; } }
  if (!bytes || bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    return json(env, request, { error: 'upstream', message: 'The Wad of the Day cannot be fetched right now. Try again later.' }, 502);
  }
  if (cache) {
    try { await cache.put(key, new Response(bytes, { headers: { 'Content-Type': 'application/zip', 'Cache-Control': `public, max-age=${TTL}` } })); } catch { /* best effort */ }
  }
  return reply(env, request, bytes);
}
