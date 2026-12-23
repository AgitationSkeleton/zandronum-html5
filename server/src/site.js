// The website at zandronum.viosarcade.xyz (SITE_HOST): the repository's GitHub Pages site
// (SITE_ORIGIN, https://agitationskeleton.github.io/zandronum-html5), served through this Worker on
// its own custom domain. The site itself stays on Pages, built by .github/workflows/pages.yml; every
// address in it is relative, so it works under both.
//
// GitHub sends a project site on to the account's own domain when it has one, so redirects are
// followed here; only a folder's trailing-slash redirect goes back to the browser, so that relative
// addresses resolve. The Pages site must never be given a custom domain of its own: GitHub would
// then redirect to zandronum.viosarcade.xyz, which is this Worker, and loop.
//
// Headers come from Pages as they are (application/wasm for the engine, Pages' own caching); the
// service worker (sw.js) is at the root of this domain, so its scope is the whole site.

export async function handleSite(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  const origin = String(env.SITE_ORIGIN || '').replace(/\/$/, '');
  if (!origin) return new Response('no site', { status: 404 });
  const headers = { 'User-Agent': 'Zandronum HTML5 site' };
  const range = request.headers.get('Range');
  if (range && /^bytes=\d{1,12}-\d{0,12}$/.test(range)) headers.Range = range;
  let up;
  try {
    up = await fetch(origin + url.pathname + url.search, {
      method: request.method, headers, redirect: 'follow',
      cf: { cacheEverything: true, cacheTtl: 300 },
    });
  } catch {
    return new Response('The site is unreachable right now. Try again in a minute.', { status: 502, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  const final = new URL(up.url || origin + url.pathname);
  if (!url.pathname.endsWith('/') && final.pathname.endsWith(url.pathname + '/')) {
    return Response.redirect(new URL(url.pathname + '/' + url.search, url).href, 301);
  }
  const out = new Headers(up.headers);
  for (const h of ['set-cookie', 'x-github-request-id', 'x-proxy-cache', 'x-fastly-request-id', 'x-served-by', 'x-cache', 'x-cache-hits', 'x-timer', 'via']) out.delete(h);
  out.set('X-Content-Type-Options', 'nosniff');
  return new Response(up.body, { status: up.status, headers: out });
}
