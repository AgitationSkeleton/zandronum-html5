"""Brutal Doom 64 (a Recommended mod, mods.json 'bd64'), headless: downloaded through a stand-in of our
server's /mods/ route (work/mods-cache: bd64game_v2.5.pk3, bd64maps_v2.5.pk3, bd64gamev2.pk3,
bd64mapsv2.pk3, bd64musicv2.pk3; fill it through a local `wrangler dev` of server/ as mods.py says; skipped if absent).

    "C:/Program Files/Python313/python.exe" tools/verify/bd64.py

Checks: Singleplayer lists it; its screen has the Version choice (Latest, the default, and BD64 v2.0),
the campaign on Freedoom: Phase 2 and a Deathmatch entry; the campaign downloads v2.5 (asked), starts
at its own title with no script errors and runs its own config (its keys: Q kicks); the deathmatch
skirmish offers only the Deathmatch episode's levels (64DM*: no campaign map, no TITLEMAP) and starts
64DM1 with three bots; v2.0 downloads and starts instead when chosen; Local multiplayer and LAN hosting
offer it as a Mod, with its deathmatch levels only in deathmatch modes and its campaign in co-op,
never a TITLEMAP (nor a player's own WAD's); a Local multiplayer deathmatch on 64DM1 starts with it.
"""
import functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import launch, new_page  # noqa: E402
from splitscreen import Quiet, FAKEPADS, ROOT  # noqa: E402

PORT = int(os.environ.get('ZANDRONUM_BD64_PORT', '8996'))
MODS_PORT = int(os.environ.get('ZANDRONUM_BD64_MODS_PORT', '9036'))
MODS = os.environ.get('ZANDRONUM_MODS', os.path.join(ROOT, 'work', 'mods-cache'))
LATEST = ['bd64game_v2.5.pk3', 'bd64maps_v2.5.pk3', 'bd64musicv2.pk3']   # (the campaign's music is its own file)
FIRST = ['bd64gamev2.pk3', 'bd64mapsv2.pk3']
fails = []
asked = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


class Mods(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        name = os.path.basename(self.path.split('?')[0])
        asked.append(name)
        path = os.path.join(MODS, name)
        if not self.path.startswith('/mods/') or not os.path.isfile(path):
            self.send_response(404); self.send_header('Access-Control-Allow-Origin', '*'); self.end_headers(); return
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Content-Length', str(os.path.getsize(path)))
        self.end_headers()
        with open(path, 'rb') as f:
            while chunk := f.read(1 << 20):
                self.wfile.write(chunk)

    def log_message(self, *a):
        pass


# Follow a label path from Singleplayer and report what the new engine did (mods.py's, shortened).
RUN = """async ([path, wait]) => {
  __shell.menu.reset(__shell.S.main());
  __shell.menu.push(__shell.S.singleplayer());
  const old = __shell.engine;
  for (const step of path) {
    const t0 = Date.now();
    let it;
    while (!(it = __shell.menu.items.find((i) => i.type === 'action' && i.label.startsWith(step))) && Date.now() - t0 < 300000)
      await new Promise((r) => setTimeout(r, 200));
    if (!it) return { error: 'no ' + step, labels: __shell.menu.items.map((i) => i.label || i.text), screen: __shell.menu.screen?.title };
    it.run();
    await new Promise((r) => setTimeout(r, 300));
  }
  const t0 = Date.now();
  while (Date.now() - t0 < 180000 && !(__shell.engine && __shell.engine !== old)) await new Promise((r) => setTimeout(r, 250));
  const e = __shell.engine;
  if (!e || e === old) return { error: 'no engine', screen: __shell.menu.screen?.title, text: (__shell.menu.items || []).map((i) => i.text || i.label).join(' | ') };
  const t1 = Date.now();
  while (Date.now() - t1 < wait) await new Promise((r) => setTimeout(r, 250));
  return { log: e.log.slice(), profile: e.profile ? e.profile.path : null };
}"""
BIND = '''async (k) => { const e = __shell.engine; const n = e.log.length; e.command('bind ' + k);
  await new Promise((r) => setTimeout(r, 400)); return e.log.slice(n).join(' | '); }'''
# a screen's rows: [label, value, option values]
ROWS = """() => { const sc = __shell.menu.screen; const items = typeof sc.panels === 'function' ? sc.panels().flatMap((p) => p.items) : __shell.menu.items;
  return items.filter((i) => i.label || i.text).map((i) => [i.label || i.text, i.get ? String(i.get()) : '', (i.options || []).map((o) => String(o[0]))]); }"""
LOCAL = """async ([key, patch, screen]) => {
  const S = await import('/src/shell/settings.js');
  S.update({ [key]: { ...S.settings[key], ...patch } });
  __shell.menu.reset(__shell.S.main());
  __shell.menu.push(__shell.S.multiplayer());
  __shell.menu.push(screen === 'lan' ? __shell.S.lanHost('lan') : __shell.S.local());
  await new Promise((r) => setTimeout(r, 300));
}"""
BAD = ('Script error', 'Execution could not continue', 'Unknown actor')


def row(rows, label):
    return next((r for r in rows if r[0] == label), None)


def main():
    if not all(os.path.isfile(os.path.join(MODS, f)) for f in LATEST):
        print('SKIP: no Brutal Doom 64 in', MODS)
        return
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    mods = http.server.ThreadingHTTPServer(('127.0.0.1', MODS_PORT), Mods)
    threading.Thread(target=mods.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as p:
            b = launch(p)
            page = new_page(b, viewport={'width': 1280, 'height': 720})
            page.add_init_script(path=FAKEPADS)
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(f'http://127.0.0.1:{PORT}/index.html?server=http://127.0.0.1:{MODS_PORT}')
            page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=120000)
            page.evaluate('__padConnect(0)')
            time.sleep(1)
            quit_ = lambda: (page.evaluate("__shell.engine && __shell.engine.command('quit')"), page.wait_for_function("__shell.state === 'title'", timeout=20000), time.sleep(1))

            sp = page.evaluate("__shell.menu.reset(__shell.S.main()), __shell.menu.push(__shell.S.singleplayer()), __shell.menu.items.map((i) => i.label).filter(Boolean)")
            check('Singleplayer: Recommended lists Brutal Doom 64', 'Brutal Doom 64' in sp, sp)
            page.evaluate("__shell.menu.items.find((i) => i.label === 'Brutal Doom 64').run()")
            rows = page.evaluate(ROWS)
            ver = row(rows, 'Version')
            check('its screen: a Version choice, Latest (the default) and BD64 v2.0', ver and ver[1] == 'latest' and ver[2] == ['latest', 'v2'], ver)
            labels = [r[0] for r in rows]
            check('...the campaign on Freedoom: Phase 2, and Deathmatch', 'Freedoom: Phase 2' in labels and 'Deathmatch' in labels, labels)

            # the campaign: downloaded (asked), its own title, its own config
            r = page.evaluate(RUN, [['Brutal Doom 64', 'Freedoom: Phase 2', 'Download'], 12000])
            log = r.get('log') or []
            adds = [l for l in log if 'adding' in l and '.pk3:' not in l]
            check('the campaign: v2.5 asked and downloaded once, both files loaded, at its own title (TITLEMAP)',
                  all(asked.count(f) == 1 for f in LATEST) and all(any(f in l for l in adds) for f in LATEST) and any(l.startswith('TITLEMAP') for l in log),
                  (asked, adds[-3:], [l for l in log if ' - ' in l][:3], r.get('error'), r.get('text')))
            bad = [l for l in log if any(k in l for k in BAD)]
            check('v2.5: no script errors', not bad, bad[:3])
            check('its own config (profile bd64)', r.get('profile') and 'bd64' in r['profile'], r.get('profile'))
            q = page.evaluate(BIND, 'q') if r.get('log') else ''
            check('its own binds (Q kicks)', 'kickem' in q, q)
            # the campaign's levels play their own music (bd64musicv2.pk3: MAPWD01-32, N64INTER),
            # not the title's carried on
            if r.get('log'):
                n0 = page.evaluate('__shell.engine.log.length')
                page.evaluate("__shell.engine.command('map MAP01')")
                time.sleep(6)
                after = page.evaluate(f'__shell.engine.log.slice({n0})')
                info = page.evaluate("(() => { const m = __shell.engine.mod; return m.UTF8ToString(m._zhtml5_music_info()); })()")
                miss = [l for l in after if 'not found' in l.lower() and 'music' in l.lower()]
                check('the campaign: MAP01 (Staging Area) plays its own music (MAPWD01, an MP3)', not miss and info.startswith('mp3'), (miss, info, [l for l in after if ' - ' in l][:2]))
            quit_()

            # the deathmatch skirmish: only the Deathmatch episode's levels, 64DM1 with three bots
            page.evaluate(RUN.replace('const t0 = Date.now();\n  while (Date.now() - t0 < 180000', 'return {};\n  const t0 = Date.now();\n  while (Date.now() - t0 < 180000'), [['Brutal Doom 64', 'Deathmatch', 'Classical'], 0])
            page.wait_for_function("__shell.menu.items.some((i) => i.label === 'Map')", timeout=30000)
            dm = row(page.evaluate(ROWS), 'Map')
            check('deathmatch: the Map choice lists only the Deathmatch episode (64DM*), no campaign map, no TITLEMAP',
                  dm and dm[2] and all(m.startswith('64DM') for m in dm[2]) and dm[1] == '64DM1', dm)
            old = page.evaluate('__shell.engine && __shell.engine.id')
            page.evaluate("__shell.menu.items.find((i) => i.label === 'Play').run()")
            page.wait_for_function("__shell.engine && __shell.state === 'game'", timeout=120000)
            time.sleep(25)
            log = page.evaluate('__shell.engine.log.slice()')
            bots = [l for l in log if 'entered the game' in l]
            check('deathmatch: 64DM1 (Simple Death) with three bots', any(l.startswith('64DM1 - ') for l in log) and len(bots) >= 3, ([l for l in log if ' - ' in l][-3:], bots))
            pc = page.evaluate(BIND.replace("'bind ' + k", "k"), 'playerclass')
            check('deathmatch: the class chosen in the shell', 'Classical' in pc, pc)
            quit_()

            # the first release, when chosen
            page.evaluate('''() => { __shell.menu.reset(__shell.S.main()); __shell.menu.push(__shell.S.singleplayer());
              __shell.menu.items.find((i) => i.label === 'Brutal Doom 64').run();
              __shell.menu.items.find((i) => i.label === 'Version').set('v2'); }''')
            if all(os.path.isfile(os.path.join(MODS, f)) for f in FIRST):
                r = page.evaluate(RUN, [['Brutal Doom 64', 'Freedoom: Phase 2', 'Download'], 12000])
                log = r.get('log') or []
                adds = [l for l in log if 'adding' in l and '.pk3:' not in l]
                check('version BD64 v2.0: its two files asked and loaded, not v2.5, at its title',
                      all(asked.count(f) == 1 for f in FIRST) and all(any(f in l for l in adds) for f in FIRST) and not any('v2.5' in l for l in adds) and any(l.startswith('TITLEMAP') for l in log),
                      (asked[-3:], adds[-3:], r.get('error'), r.get('text')))
                check('v2.0: its own config too', r.get('profile') and 'bd64' in r['profile'], r.get('profile'))
                quit_()
            else:
                print('SKIP BD64 v2.0: not in work/mods-cache')
            page.evaluate("(async () => (await import('/src/shell/settings.js')).update({ modVersions: {} }))()")

            # Local multiplayer and LAN hosting: the Mod, its levels by mode, never a TITLEMAP
            for key, screen in (('local', 'local'), ('lan', 'lan')):
                page.evaluate(LOCAL, [key, {'players': 2, 'devices': ['kbd', 'pad0', 'pad1', 'pad2'], 'game': 'freedoom2', 'mod': 'bd64', 'mode': 'dm', 'map': 'MAP01', 'bots': 0}, screen])
                rows = page.evaluate(ROWS)
                mod, mp = row(rows, 'Mod'), row(rows, 'Map')
                check(f'{screen}: Brutal Doom 64 is a Mod choice, with its Version', mod and 'bd64' in mod[2] and mod[1] == 'bd64' and row(rows, 'Version'), mod)
                check(f'{screen}, deathmatch: only its Deathmatch levels (64DM*), no TITLEMAP', mp and mp[2] and all(m.startswith('64DM') for m in mp[2]) and mp[1] == '64DM1', mp)
                page.evaluate(LOCAL, [key, {'mode': 'coop'}, screen])
                mp = row(page.evaluate(ROWS), 'Map')
                check(f'{screen}, co-op: its campaign MAP01-MAP32, no TITLEMAP, no deathmatch level', mp and mp[2] and mp[2][0] == 'MAP01' and len(mp[2]) == 32 and not any(m in ('TITLEMAP', 'MAP00') or m.startswith('64DM') for m in mp[2]), mp)
                page.evaluate(LOCAL, [key, {'mode': 'dm', 'mod': 'psxtc'}, screen])
                mp = row(page.evaluate(ROWS), 'Map')
                check(f'{screen}: the PSX Doom TC lists no TITLEMAP', mp and mp[2] and 'TITLEMAP' not in mp[2], mp)

            # a player's own WAD with a TITLEMAP: never a level to pick (LAN hosting's own-WAD games)
            page.evaluate("""async () => {
              const { library } = await import('/src/wads/library.js');
              const names = ['TITLEMAP', 'THINGS', 'LINEDEFS', 'SIDEDEFS', 'VERTEXES', 'SECTORS', 'MAP01', 'THINGS', 'LINEDEFS', 'SIDEDEFS', 'VERTEXES', 'SECTORS'];
              const b = new Uint8Array(12 + 16 * names.length); const dv = new DataView(b.buffer);
              b.set([80, 87, 65, 68]); dv.setInt32(4, names.length, true); dv.setInt32(8, 12, true);
              names.forEach((n, i) => { dv.setInt32(12 + 16 * i, 12, true); for (let k = 0; k < n.length; k++) b[20 + 16 * i + k] = n.charCodeAt(k); });
              await library.addBytes(b, 'titletest.wad');
            }""")
            own = page.evaluate("""async () => { const { library } = await import('/src/wads/library.js');
              const e = library.list().find((x) => x.name === 'titletest.wad'); return e ? { sha1: e.sha1, maps: e.maps } : null; }""")
            if own:
                page.evaluate(LOCAL, ['lan', {'game': 'own:' + own['sha1'], 'mod': 'none', 'mode': 'coop'}, 'lan'])
                mp = row(page.evaluate(ROWS), 'Map')
                check("LAN hosting, a player's own WAD with a TITLEMAP: not listed (MAP01 only)", mp and mp[2] == ['MAP01'], (own, mp))
                page.evaluate(f"import('/src/wads/library.js').then((m) => m.library.remove('{own['sha1']}'))")
            else:
                check("a player's own WAD with a TITLEMAP: added to the library", False, own)

            # a Local multiplayer deathmatch with it: the server and both seats on 64DM1, its own config
            page.evaluate(LOCAL, ['local', {'players': 2, 'devices': ['kbd', 'pad0', 'pad1', 'pad2'], 'game': 'freedoom2', 'mod': 'bd64', 'mode': 'dm', 'map': '64DM2', 'bots': 1, 'monsters': False}, 'local'])
            page.evaluate("__shell.menu.screen.panels().flatMap((p) => p.items).find((i) => i.label === 'Start').run()")
            # (in the game: connected and in the level; a bot may already have fragged one, so not health)
            ok = False
            for _ in range(600):
                st = page.evaluate("__shell.local && __shell.local.session ? [__shell.local.session.states, __shell.local.engines.map((e) => e.playerStatus().gamestate)] : null")
                if st and len(st[0]) == 2 and all(x == 'connected' for x in st[0]) and all(g == 0 for g in st[1]):
                    ok = True
                    break
                time.sleep(0.5)
            check('Local multiplayer with Brutal Doom 64: both players come up', ok, page.evaluate("[__shell.state, __shell.local && __shell.local.session && __shell.local.session.states, __shell.menu.items.map((i) => i.label || i.text).join(' | ').slice(0, 300)]"))
            if ok:
                time.sleep(8)
                srv = page.evaluate('__shell.local.session.server.log.slice()')
                seats = page.evaluate("__shell.local.engines.map((e) => e.log.join('\\n'))")
                check('...the server on 64DM2 with Brutal Doom 64 (v2.5) loaded, both seats too',
                      any('64DM2' in l and 'Dying Alone' in l for l in srv) and any('bd64game_v2.5.pk3' in l for l in srv) and all('bd64game_v2.5.pk3' in s for s in seats),
                      [l for l in srv if '64DM' in l or 'adding' in l][-4:])
                check('...both players and the bot in the game', sum('joined the game' in l for l in srv) >= 2 and any('entered the game' in l for l in srv), [l for l in srv if 'game' in l][-5:])
                prof = page.evaluate("__shell.local.engines.map((e) => e.profile ? e.profile.path : null)")
                check("...every seat on Brutal Doom 64's own config", all(p and 'bd64' in p for p in prof), prof)
            page.evaluate('__shell.quitToTitle()')
            time.sleep(1)
            check('no page errors', not errors, errors[:3])
            b.close()
    finally:
        web.shutdown()
        mods.shutdown()
    print('ALL PASS' if not fails else f'{len(fails)} FAILED: {fails}')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
