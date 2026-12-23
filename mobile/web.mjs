// The game's files for the Android app (mobile/www/, which Capacitor puts in
// the app): the published site, build/site/ (tools/build_site.py: the shell,
// the built engine, the WADs), without the service worker, which the app does
// not use (it has its files already). (The launcher icons are committed:
// tools/make_app_icons.py --android.)
// Never the Recommended mods: the app fetches them through the server, as the site does.
//
//   node web.mjs        (npm run web; npm run sync also copies them into android/)

import { cpSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, basename } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const site = join(here, '..', 'build', 'site');
const www = join(here, 'www');
if (!existsSync(join(site, 'index.html')) || !existsSync(join(site, 'dist', 'engine', 'zandronum.wasm'))) {
  console.error('build/site is missing: run tools/build_site.py (after building the engine) first');
  process.exit(1);
}
rmSync(www, { recursive: true, force: true });
mkdirSync(www, { recursive: true });
cpSync(site, www, { recursive: true, filter: (src) => basename(src) !== 'sw.js' });
console.log('mobile/www: build/site (without sw.js)');
