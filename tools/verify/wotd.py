"""The Wad of the Day (Singleplayer > Wad of the Day, as ShareDoom's), headless.

    python tools/verify/wotd.py

Today's megawad is fetched once from soulsphere.org (public domain; skipped when offline), or from a
local `wrangler dev` of server/ with ZANDRONUM_WOTD_UPSTREAM=http://127.0.0.1:<port>/wads/wotd, and
served to the page in place of the server's /wads/wotd route, beside the /mods/ route's stand-in
(the mod files from work/mods-cache/, as in mods.py: never rehosted). Checks:
- Singleplayer has Wad of the Day just above Your WADs; picking it fetches the WAD;
- its screen: the title, "by ..., on Freedoom: Phase 2", Play, Mod (None, Brutal Doom, Doom 4
  Vanilla), the "Check back daily" line; Brutal Doom's Version and Doom Metal music only with Brutal
  Doom chosen (Doom 4 Vanilla: nothing more, not its PSX Doom Maps);
- it is in the library once, not in Your WADs or Manage WADs;
- Play starts MAP01 on Freedoom: Phase 2 with the megawad: plain, with Brutal Doom (Latest with the
  Doom Metal music; v20b), and with Doom 4 Vanilla (the megawad loaded last);
- with a Doom II in the library (a stand-in: Freedoom: Phase 2 with its FREEDOOM lump renamed, never
  id's data) it is played on that, and a game starts on it.
Static server on ZANDRONUM_WOTD_PORT (default 9031; the stand-in on the port after it). The browser
profile is a fresh one. Headless only.
"""
import functools, http.server, os, sys, threading, time, urllib.request
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from mods import Quiet, CACHE, ROOT  # noqa: E402
from browser import launch, new_page  # noqa: E402

PORT = int(os.environ.get('ZANDRONUM_WOTD_PORT', '9031'))
MPORT = PORT + 1
UPSTREAM = os.environ.get('ZANDRONUM_WOTD_UPSTREAM', 'https://soulsphere.org/hacks/slige/megawad.zip')
NEED = ['brutalv21.pk3', 'brutalv20b_r.pk3', 'doommetalmodified.wad', 'd4v_v3.2.1.wad']
fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


# Singleplayer > Wad of the Day, picked as a player would; the screen it ends on
PICK = '''async () => {
  __shell.menu.reset(__shell.S.main()); __shell.menu.push(__shell.S.singleplayer());
  const sp = __shell.menu.items.map((i) => i.label || null);
  const row = __shell.menu.items.find((i) => i.label === 'Wad of the Day');
  if (!row) return { sp };
  row.run();
  const t0 = Date.now();
  while (Date.now() - t0 < 30000 && (__shell.menu.screen.title !== 'Wad of the Day' || __shell.menu.items.some((i) => /Fetching/.test(i.text || ''))))
    await new Promise((r) => setTimeout(r, 200));
  const L = await import('/src/wads/library.js');
  const lib = L.library.list().filter((e) => e.wotd).map((e) => ({ sha1: e.sha1, title: e.title, author: e.author, maps: e.maps.length, kind: e.kind }));
  __shell.menu.push(__shell.S.addons()); const yours = __shell.menu.items.map((i) => i.label || i.text || ''); __shell.menu.pop();
  __shell.menu.push(__shell.S.wads()); const manage = __shell.menu.items.map((i) => i.label || i.text || ''); __shell.menu.pop();
  return { sp, lib, yours, manage }; }'''

# the Wad of the Day screen's items with the Mod choice at a value
ITEMS = '''async (mod) => {
  const S = await import('/src/shell/settings.js'); S.update({ wotdMod: mod }); __shell.menu.render();
  return __shell.menu.items.map((i) => ({ type: i.type, label: i.label || null, text: i.text || null, options: i.options ? i.options.map((o) => o[1]) : null,
    value: i.get ? i.get() : null })); }'''

# Play on the Wad of the Day screen, then through what follows (downloads, class, skill) to a game
PLAY = '''async (steps) => {
  const old = __shell.engine;
  const find = async (label, ms = 300000) => { const t0 = Date.now(); let it;
    while (!(it = __shell.menu.items.find((i) => i.type === 'action' && i.label.startsWith(label))) && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 200));
    return it; };
  for (const s of ['Play', ...steps]) {
    const it = s === 'SKILL' ? (await (async () => { const t0 = Date.now();
        while (!/Skill/.test(__shell.menu.screen?.title || '') && Date.now() - t0 < 300000) await new Promise((r) => setTimeout(r, 200));
        return __shell.menu.items.filter((i) => i.type === 'action')[2]; })()) : await find(s);
    if (!it) return { error: 'no ' + s, screen: __shell.menu.screen?.title, items: __shell.menu.items.map((i) => i.label || i.text) };
    it.run();
    await new Promise((r) => setTimeout(r, 300));
  }
  const t0 = Date.now();
  while (Date.now() - t0 < 180000) {
    const e = __shell.engine;
    if (e && e !== old && e.log.some((l) => /^MAP01 - /.test(l))) break;
    if (__shell.state === 'title' && Date.now() - t0 > 3000) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  await new Promise((r) => setTimeout(r, 2000));
  const e = __shell.engine;
  if (!e || e === old) return { error: 'no engine', screen: __shell.menu.screen?.title, text: (__shell.menu.items || []).map((i) => i.text || i.label).join(' | '), lastLog: (window.__lastEngineLog || []).slice(-12) };
  const adds = e.log.filter((l) => /adding/.test(l)).map((l) => l.replace(/^.*adding\\s+/, '').split(',')[0].split('/').pop());
  // (D4V's replacements for other mods' monsters and a newer flag name are warnings on the desktop 3.2.1 too: mods.py)
  const bad = e.log.filter((l, i) => /Script error|Execution could not continue|Unknown actor|Unknown class/.test(l)
    && !(e.log[i + 1] || '').startsWith('Replaced type ') && !l.startsWith("Unknown class name 'SF_"));
  // (files only: not the WADs inside a pk3, "brutalv21.pk3:testmap.wad")
  return { adds: adds.filter((a) => !a.includes(':')), map01: e.log.some((l) => /^MAP01 - /.test(l)), iwad: __shell.lastIwad?.name, bad: bad.slice(0, 3) }; }'''

QUIT = "__shell.engine && __shell.engine.command('quit')"


def main():
    if not all(os.path.exists(os.path.join(CACHE, f)) for f in NEED):
        print('SKIP: fill work/mods-cache first (see mods.py)')
        return
    try:
        headers = {'User-Agent': 'Zandronum HTML5 test'}
        if '127.0.0.1' in UPSTREAM or 'localhost' in UPSTREAM:
            headers['Origin'] = f'http://127.0.0.1:{PORT}'
        day = urllib.request.urlopen(urllib.request.Request(UPSTREAM, headers=headers), timeout=60).read()
    except Exception as e:
        print('SKIP: no Wad of the Day from', UPSTREAM, e)
        return
    print(f'the Wad of the Day: {len(day)} bytes from {UPSTREAM}')
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    asked = []

    class Stand(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            asked.append(self.path)
            if self.path == '/wads/wotd':
                body = day
            else:
                path = os.path.join(CACHE, self.path.rsplit('/', 1)[1])
                body = None if not self.path.startswith('/mods/') or not os.path.exists(path) else path
            if body is None:
                self.send_response(404)
                self.send_header('Access-Control-Allow-Origin', '*')
                self.end_headers()
                return
            self.send_response(200)
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Content-Length', str(len(body) if isinstance(body, bytes) else os.path.getsize(body)))
            self.end_headers()
            if isinstance(body, bytes):
                self.wfile.write(body)
                return
            with open(body, 'rb') as f:
                while chunk := f.read(1 << 20):
                    self.wfile.write(chunk)

        def log_message(self, *a):
            pass
    stand = http.server.ThreadingHTTPServer(('127.0.0.1', MPORT), Stand)
    threading.Thread(target=stand.serve_forever, daemon=True).start()

    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': 960, 'height': 600})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(f'http://127.0.0.1:{PORT}/index.html?server=http://127.0.0.1:{MPORT}')
        try:
            page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=60000)
        except Exception:
            print('the page did not start:', errors[:3])
            raise
        page.wait_for_function("(async () => (await (await import('/src/mods/mods.js')).mods.list()).length)()", timeout=30000)
        time.sleep(1)

        r = page.evaluate(PICK)
        sp = r['sp']
        i = sp.index('Wad of the Day') if 'Wad of the Day' in sp else -1
        check('Singleplayer: Wad of the Day just above Your WADs', i >= 0 and sp[i + 1] == 'Your WADs', sp)
        check('picking it fetches the WAD (once)', asked.count('/wads/wotd') == 1, asked)
        lib = r.get('lib') or []
        check('one Wad of the Day in the library, a PWAD of 32 levels, its title and author from its text file',
              len(lib) == 1 and lib[0]['kind'] == 'pwad' and lib[0]['maps'] == 32 and lib[0]['title'] != 'Wad of the Day' and lib[0]['author'], lib)
        check('not in Your WADs or Manage WADs', lib and not any(lib[0]['title'][:20] in x for x in r['yours'] + r['manage']), (r.get('yours'), r.get('manage')))

        none = page.evaluate(ITEMS, 'none')
        acts = lambda its: [x['label'] for x in its if x['type'] in ('action', 'choice', 'toggle') and x['label'] != 'Back']
        texts = [x['text'] for x in none if x['type'] == 'para']
        check('the screen: its title, by its author on Freedoom: Phase 2, Play, Mod, the "Check back daily" line',
              lib and texts[0] == lib[0]['title'] and texts[1] == f"by {lib[0]['author']}, on Freedoom: Phase 2"
              and acts(none) == ['Play', 'Mod'] and texts[-1] == 'Check back daily for a fresh SLIGE-generated Megawad from soulsphere.org!', (texts, acts(none)))
        mod = next((x for x in none if x['label'] == 'Mod'), {})
        check('Mod offers None, Brutal Doom and Doom 4 Vanilla', mod.get('options') == ['None', 'Brutal Doom', 'Doom 4 Vanilla'], mod.get('options'))
        bd = page.evaluate(ITEMS, 'brutal')
        check('with Brutal Doom: its Version (Latest, Brutal v20b) and Doom Metal music too',
              acts(bd) == ['Play', 'Mod', 'Version', 'Doom Metal music'] and next(x for x in bd if x['label'] == 'Version')['options'] == ['Latest', 'Brutal v20b'], acts(bd))
        d4 = page.evaluate(ITEMS, 'd4v')
        check('with Doom 4 Vanilla: nothing more (not its PSX Doom Maps)', acts(d4) == ['Play', 'Mod'], acts(d4))

        # plain
        page.evaluate(ITEMS, 'none')
        g = page.evaluate(PLAY, ['SKILL'])
        check('Play: MAP01 on Freedoom: Phase 2 with the megawad', g.get('map01') and g.get('iwad', '').startswith('freedoom2') and g.get('adds', [])[-1:] == ['megawad.wad'], g)
        page.evaluate(QUIT); page.wait_for_function("__shell.state === 'title'", timeout=15000)

        # Brutal Doom (Latest) with the Doom Metal music
        page.evaluate(PICK)
        page.evaluate('''async () => { const S = await import('/src/shell/settings.js');
          S.update({ wotdMod: 'brutal', modVersions: {}, modExtras: { doommetal: true } }); __shell.menu.render(); }''')
        g = page.evaluate(PLAY, ['Download', 'Download', 'Normal (Rifle Start)', 'SKILL'])
        adds = g.get('adds', [])
        check('with Brutal Doom and the Doom Metal music: both downloaded (asked), MAP01 with the megawad last',
              g.get('map01') and adds[-3:] == ['brutalv21.pk3', 'doommetalmodified.wad', 'megawad.wad']
              and '/mods/brutalv21.pk3' in asked and '/mods/doommetalmodified.wad' in asked, (adds[-4:], g.get('error'), g.get('items') or g.get('text')))
        check('with Brutal Doom: no script errors', not g.get('bad'), g.get('bad'))
        bind = page.evaluate('''async () => { const e = __shell.engine, n = e.log.length; e.command('bind q');
          await new Promise((r) => setTimeout(r, 400)); return e.log.slice(n).join(' | '); }''')
        check('with Brutal Doom: its own binds (Q kicks)', 'kickem' in bind, bind)
        page.evaluate(QUIT); page.wait_for_function("__shell.state === 'title'", timeout=15000)

        # Brutal Doom v20b, no Doom Metal
        page.evaluate(PICK)
        page.evaluate('''async () => { const S = await import('/src/shell/settings.js');
          S.update({ wotdMod: 'brutal', modExtras: {} }); __shell.menu.render();
          __shell.menu.items.find((i) => i.label === 'Version').set('v20b'); __shell.menu.render(); }''')
        g = page.evaluate(PLAY, ['Download', 'Modern', 'SKILL'])
        adds = g.get('adds', [])
        check('Brutal Doom v20b chosen on the screen: that release, MAP01 with the megawad last, no Doom Metal',
              g.get('map01') and adds[-2:] == ['brutalv20b_r.pk3', 'megawad.wad'] and 'doommetalmodified.wad' not in adds, (adds[-3:], g.get('error'), g.get('items') or g.get('text')))
        page.evaluate(QUIT); page.wait_for_function("__shell.state === 'title'", timeout=15000)

        # Doom 4 Vanilla
        page.evaluate(PICK)
        page.evaluate('''async () => { const S = await import('/src/shell/settings.js');
          S.update({ wotdMod: 'd4v', modVersions: {}, modExtras: { psxmaps: true } }); __shell.menu.render(); }''')
        g = page.evaluate(PLAY, ['Download', 'SKILL'])
        adds = g.get('adds', [])
        check('with Doom 4 Vanilla: downloaded (asked), MAP01 with the megawad last (its levels over D4V\'s MAP07), no PSX Doom Maps',
              g.get('map01') and adds[-2:] == ['d4v_v3.2.1.wad', 'megawad.wad'] and 'skulltag_actors.pk3' in adds and not any('psxdoom' in a for a in adds),
              (adds[-4:], g.get('error'), g.get('items') or g.get('text')))
        check('with Doom 4 Vanilla: no script errors', not g.get('bad'), g.get('bad'))
        page.evaluate(QUIT); page.wait_for_function("__shell.state === 'title'", timeout=15000)

        # a Doom II in the library (a stand-in made from Freedoom: Phase 2): the game is played on it
        page.evaluate('''async () => {
          const bytes = new Uint8Array(await (await fetch('/wads/freedoom2.wad')).arrayBuffer());
          const dv = new DataView(bytes.buffer), n = dv.getInt32(4, true), d = dv.getInt32(8, true);
          for (let i = 0; i < n; i++) { const o = d + 16 * i + 8;
            if (String.fromCharCode(...bytes.subarray(o, o + 8)).replace(/\\0+$/, '') === 'FREEDOOM') bytes.set([0x58], o); }
          const L = await import('/src/wads/library.js'); await L.library.addBytes(bytes, 'doom2.wad');
          const S = await import('/src/shell/settings.js'); S.update({ wotdMod: 'none', modExtras: {} }); }''')
        page.evaluate(PICK)
        texts = [x['text'] for x in page.evaluate(ITEMS, 'none') if x['type'] == 'para']
        check('with a Doom II in the library: on Doom II (your copy)', texts[1].endswith('on Doom II (your copy)'), texts[1])
        g = page.evaluate(PLAY, ['SKILL'])
        check('Play: MAP01 on that Doom II with the megawad', g.get('map01') and g.get('iwad', '').lower() == 'doom2.wad' and g.get('adds', [])[-1:] == ['megawad.wad'], g)
        page.evaluate(QUIT); page.wait_for_function("__shell.state === 'title'", timeout=15000)

        check('the WAD was fetched once a pick', asked.count('/wads/wotd') == 5, asked.count('/wads/wotd'))
        lib = page.evaluate("(async () => (await import('/src/wads/library.js')).library.list().filter((e) => e.wotd).length)()")
        check('still one Wad of the Day in the library', lib == 1, lib)
        check('no page errors', not errors, errors[:3])
        b.close()
    web.shutdown()
    stand.shutdown()
    print('wotd: ALL PASS' if not fails else f'wotd: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
