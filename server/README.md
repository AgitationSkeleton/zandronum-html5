# Zandronum HTML5 server

A Cloudflare Worker with two jobs:

- **The Recommended mods** (`zandronumserver.viosarcade.xyz`). Their hosts send no CORS headers, so
  the page fetches them through here: `GET /mods/<file name>` streams the file from its host
  (Range requests pass through). Only the files listed in `src/mods/mods.json` are served, from the
  hosts named in `src/index.js`, and nothing is stored: the mods may not be rehosted. `GET /health`
  answers `{"ok":true}`.
- **The Wad of the Day** (`GET /wads/wotd`, as ShareDoom's server has it): soulsphere.org's daily
  SLIGE megawad (public domain), the zip as it comes. One fixed address on one host (`src/wotd.js`),
  at most 16 MB, kept in the Cloudflare cache for 15 minutes, 10 fetches a minute per address.
- **The website** (`zandronum.viosarcade.xyz`). `src/site.js` serves the repository's GitHub Pages
  site (`SITE_ORIGIN`) on the Worker's own custom domain (`SITE_HOST`). GitHub sends project sites
  on to the account's own domain, so the Worker follows that redirect. Never give the Pages site a
  custom domain: GitHub would redirect to `zandronum.viosarcade.xyz`, which is this Worker.

`ALLOWED_ORIGINS` (`wrangler.jsonc`) lists the pages that may fetch mods and the Wad of the Day: the site, the Android app
(`https://localhost`), the desktop app (`app://game`) and `localhost` for tests.

```
cd server
npm ci
npx wrangler dev                 # http://127.0.0.1:8787
npx wrangler deploy              # both custom domains are in wrangler.jsonc's routes
```

A Worker custom domain creates its own DNS record: the name must not already have one (a CNAME to
GitHub Pages, for example) when it is first deployed.
