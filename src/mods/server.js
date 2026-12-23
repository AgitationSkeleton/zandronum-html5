// The page's server (server/: a Cloudflare Worker, zandronumserver.viosarcade.xyz). A page on this
// machine may point elsewhere with ?server=URL (tests, a local `wrangler dev`).

const DEPLOYED = 'https://zandronumserver.viosarcade.xyz';

export function serverRoot() {
  const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  const q = local && new URLSearchParams(location.search).get('server');
  if (q && /^https?:\/\/[\w.-]+(:\d+)?$/.test(q)) return q;
  return DEPLOYED;
}
