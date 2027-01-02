"""The multiplayer setup screens, headless: Local multiplayer, LAN hosting and the online room's
lobby (against a local `wrangler dev` of server/, as rooms.py), with a stand-in of our server's
/mods/ route serving work/mods-cache (as splitmods.py).

    "C:/Program Files/Python313/python.exe" tools/verify/mpsetup.py [--shots DIR] [--no-game] [--verbose]

Checks:
  - the shareware offers the modifier mods (Brutal Doom, D4V) in Local, LAN and rooms, never the
    Doom II-only ones (the PSX Doom TC, Brutal Doom 64); with one, the game is Freedoom: Phase 1 with
    doom1.wad over it (the host's file list: freedoom1.wad, doom1.wad bundled, then the mod), and a
    joiner's check of that list finds every file (nothing missing, nothing of the host's own);
  - the map dropdowns name their levels (E1M1 - Hangar, MAP01 - Hydroelectric Plant, LIMEWAR's,
    Brutal Doom 64's, the PSX Doom TC's MAP01-MAP90 with episode headings, Brutal Doom's deathmatch
    levels), the value still the map id, never a TITLEMAP or an ending map;
  - the room's read-only summary (a joiner) names the level; the room server takes a PSX TC map past
    MAP32 (MAP61);
  - nothing is cut ("..."): every choice shows its whole text, at 1280x720, 960x600 and 844x390;
  - the room's Rules fit on one screen, by category, at 1280x720 and 960x600 (no scrolling), and
    every rule is on the phone's screen too;
  - (unless --no-game) a Local game on the shareware with Brutal Doom: both seats join, and the
    server and both seats load the same files (freedoom1.wad, doom1.wad, brutalv21.pk3).
Screenshots of every screen at every size go to --shots (default work/shots-mpsetup).
"""
import argparse, functools, http.server, json, os, shutil, subprocess, sys, threading, time, urllib.request
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import launch  # noqa: E402
from rooms import Quiet, wait, WRANGLER, IN_LOBBY, ROOM  # noqa: E402
from splitmods import Mods  # noqa: E402
from splitscreen import wait_ready, FAKEPADS  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
PORT = int(os.environ.get('ZANDRONUM_MPSETUP_PORT', '9051'))
ROOMS = int(os.environ.get('ZANDRONUM_MPSETUP_ROOMS_PORT', '9052'))
MODS_PORT = int(os.environ.get('ZANDRONUM_MPSETUP_MODS_PORT', '9053'))
MODS = os.environ.get('ZANDRONUM_MODS', os.path.join(ROOT, 'work', 'mods-cache'))
STATE = os.path.join(ROOT, 'work', 'mpsetup-wrangler-state')
SIZES = [(1280, 720), (960, 600), (844, 390), (1830, 1300)]
fails = []


def ok(cond, what, info=''):
    print(('PASS ' if cond else 'FAIL ') + what + (f'  ({info})' if info != '' and not cond else ''), flush=True)
    if not cond:
        fails.append(what)
    return cond


# every item of the screen (panels or a list): label, value, options [[value, label]]
ITEMS = """() => __shell.menu.items.filter(Boolean).map((i) => ({ label: i.label || i.text || '', type: i.type,
  value: i.get ? i.get() : null, options: i.options || null }))"""
# the closed choices as drawn: what each shows, and whether it was cut
SHOWN = """() => [...document.querySelectorAll('#menu .item[data-i]')].map((el) => { const it = __shell.menu.items[+el.dataset.i];
  const v = el.querySelector('.val .vtext'); const l = el.querySelector('.lab canvas.ltext');
  if (!it || !it.options) return null; const o = it.options.find(([x]) => x === it.get());
  return { label: it.label, full: o ? String(o[1]).toUpperCase() : '?', shown: v ? v.dataset.text : null, cut: !!(v && v.dataset.cut) || !!(l && l.dataset.cut),
    fits: !v || v.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1 }; }).filter(Boolean)"""
FIT = """() => { const its = [...document.querySelectorAll('#menu .item[data-i]')];
  const scrolls = [...document.querySelectorAll('#menu .items')].filter((e) => e.scrollHeight > e.clientHeight + 1).length;
  const out = its.filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > innerHeight + 1 || r.right > innerWidth + 1 || r.top < 0 || r.left < 0; }).length;
  const rules = __shell.menu.items.filter((i) => i.type === 'toggle').length;
  const heads = __shell.menu.screen.panels ? __shell.menu.panels().map((p) => p.title).filter(Boolean) : [];
  return { scrolls, out, rules, heads, page: document.scrollingElement.scrollHeight > innerHeight + 1 }; }"""
CUT = "() => [...document.querySelectorAll('#menu canvas[data-cut]')].map((c) => c.dataset.text)"


def items(pg):
    return pg.evaluate(ITEMS)


def item(pg, label):
    return next((i for i in items(pg) if i['label'] == label), None)


def opts(pg, label):
    i = item(pg, label)
    return i['options'] if i and i['options'] else []


def set_item(pg, label, value):
    pg.evaluate("([l, v]) => __shell.menu.items.find((i) => i.label === l).set(v)", [label, value])
    pg.evaluate('__shell.menu.render()')
    time.sleep(0.1)


def local(pg, patch):
    pg.evaluate("""async (p) => { const S = await import('/src/shell/settings.js');
      S.update({ local: { ...S.settings.local, ...p } });
      __shell.menu.reset(__shell.S.main()); __shell.menu.push(__shell.S.multiplayer()); __shell.menu.push(__shell.S.local());
      await new Promise((r) => setTimeout(r, 200)); }""", patch)


def lan(pg, patch):
    pg.evaluate("""async (p) => { const S = await import('/src/shell/settings.js');
      S.update({ lan: { ...S.settings.lan, ...p } });
      __shell.menu.reset(__shell.S.main()); __shell.menu.push(__shell.S.multiplayer()); __shell.menu.push(__shell.S.lanHost('lan'));
      await new Promise((r) => setTimeout(r, 200)); }""", patch)


def draft(pg, d):
    pg.evaluate("(d) => import('/src/shell/lobby/roomgame.js').then((m) => m.setDraft(d))", d)
    pg.evaluate('__shell.menu.render()')
    time.sleep(0.2)


def no_cut(pg, where):
    """every closed choice shows its whole text; no label or value cut"""
    shown = pg.evaluate(SHOWN)
    bad = [s for s in shown if s['cut'] or (s['shown'] is not None and s['shown'] != s['full']) or not s['fits']]
    cut = pg.evaluate(CUT)
    return ok(not bad and not cut, f'{where}: nothing cut', (bad[:4], cut[:4]))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--shots', default=os.path.join(ROOT, 'work', 'shots-mpsetup'))
    ap.add_argument('--no-game', action='store_true')
    ap.add_argument('--verbose', action='store_true')
    a = ap.parse_args()
    if not WRANGLER:
        print('FAIL wrangler not found (npm ci in server/, or set WRANGLER_JS)')
        sys.exit(2)
    os.makedirs(a.shots, exist_ok=True)
    have_mods = os.path.isfile(os.path.join(MODS, 'brutalv21.pk3'))
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    mods = http.server.ThreadingHTTPServer(('127.0.0.1', MODS_PORT), Mods)
    threading.Thread(target=mods.serve_forever, daemon=True).start()
    shutil.rmtree(STATE, ignore_errors=True)
    wr = subprocess.Popen(['node', WRANGLER, 'dev', '--port', str(ROOMS), '--ip', '127.0.0.1', '--show-interactive-dev-session=false',
                           '--persist-to', STATE], cwd=os.path.join(ROOT, 'server'), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f'http://127.0.0.1:{PORT}/index.html?relay=ws://127.0.0.1:9&server=http://127.0.0.1:{MODS_PORT}&rooms=http://127.0.0.1:{ROOMS}'
    errors = []
    try:
        up = False
        for _ in range(120):
            try:
                with urllib.request.urlopen(f'http://127.0.0.1:{ROOMS}/health', timeout=2) as r:
                    up = r.status == 200
            except Exception:
                pass
            if up:
                break
            time.sleep(0.5)
        if not ok(up, 'the room server (wrangler dev) is up'):
            return
        with sync_playwright() as p:
            browser = launch(p)

            def page(name, size=(1280, 720)):
                ctx = browser.new_context(viewport={'width': size[0], 'height': size[1]})
                ctx.add_init_script(path=os.path.join(HERE, 'nolock.js'))
                ctx.add_init_script(path=FAKEPADS)
                pg = ctx.new_page()
                pg.on('pageerror', lambda e: errors.append(f'{name}: {e}'))
                if a.verbose:
                    pg.on('console', lambda m: print(f'   [{name}]', m.text[:220], flush=True))
                pg.goto(base)
                pg.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=240000)
                pg.evaluate("(n) => import('./src/shell/settings.js').then((m) => m.update({ playerName: n, fullscreenGames: false }))", name)
                pg.wait_for_function("__shell.menu && import('/src/mods/mods.js').then((m) => m.mods.list()).then((l) => l.length > 0)", timeout=30000)
                return pg

            def shot(pg, name):
                w, h = pg.viewport_size['width'], pg.viewport_size['height']
                time.sleep(0.3)
                pg.screenshot(path=os.path.join(a.shots, f'{name}-{w}x{h}.png'))

            A = page('Alpha')
            A.evaluate('__padConnect(0)')

            # ---- the shareware's mods ---------------------------------------------------------------------
            local(A, {'players': 2, 'devices': ['kbd', 'pad0', 'pad1', 'pad2'], 'game': 'doom1', 'mod': 'none', 'mode': 'coop', 'map': 'E1M1', 'bots': 0})
            mo = [o[0] for o in opts(A, 'Mod')]
            ok('brutal' in mo and 'd4v' in mo, 'Local: the shareware offers Brutal Doom and D4V', mo)
            ok('psxtc' not in mo and 'bd64' not in mo, '...never the Doom II-only PSX Doom TC or Brutal Doom 64', mo)
            lan(A, {'game': 'doom1', 'mod': 'none', 'mode': 'coop', 'map': 'E1M1'})
            mo = [o[0] for o in opts(A, 'Mod')]
            ok('brutal' in mo and 'd4v' in mo and 'psxtc' not in mo and 'bd64' not in mo, 'LAN: the shareware offers Brutal Doom and D4V (not the PSX TC, BD64)', mo)
            # the LAN host's files for the shareware with Brutal Doom: Freedoom: Phase 1, the shareware over it, then the mod
            desc = None
            if have_mods:
              try:
                desc = A.evaluate("""async () => {
              const S = await import('/src/shell/settings.js');
              S.update({ lan: { ...S.settings.lan, game: 'doom1', mod: 'brutal', mode: 'coop', map: 'E1M1' } });
              const gf = await import('/src/shell/lobby/gamefiles.js'); const mc = (await import('/src/shell/modchoice.js')).modChoice(__shell.X);
              const game = gf.hostGames(__shell.X).find((g) => g.key === 'doom1');
              const base = __shell.X.modList().find((m) => m.id === 'brutal'), rel = __shell.X.modParts(base, { levels: false }).m;
              const M = (await import('/src/mods/mods.js')).mods;
              if (M.missing(rel).length) await M.fetch(rel, () => {});       // (downloaded first: prepare would ask)
              const r = await new Promise((res) => mc.prepare(S.settings.lan, game, (x) => res(x)));
              const d = await gf.describeFiles(r.game, r.base, r.files, __shell.X, { mode: 'coop', map: 'E1M1' });
              const c = gf.fileCheck({ iwad: d.iwad, pwads: d.pwads }); await c.check();
              return { iwad: d.iwad, pwads: d.pwads.map((p) => [p.name, p.s]), need: c.need(), fetch: c.toFetch().map((f) => f.name), title: d.title };
            }""")
              except Exception as e:
                ok(False, "the host's files for the shareware with Brutal Doom", str(e)[:300])
            if desc:
                names = [p[0] for p in desc['pwads']]
                ok(desc['iwad']['name'] == 'freedoom1.wad' and names[:1] == ['doom1.wad'] and ['doom1.wad', 'b'] in desc['pwads'] and 'brutalv21.pk3' in names,
                   "the host's files: freedoom1.wad, doom1.wad (bundled) over it, then Brutal Doom", desc)
                ok(not desc['need'], "a joiner's check of them: nothing missing (every file bundled or fetched)", desc)

            # ---- map names -------------------------------------------------------------------------------
            def maps(game, mode='coop', mod='none', fn=local):
                fn(A, {'game': game, 'mode': mode, 'mod': mod, 'map': ''})
                return opts(A, 'Map')

            def named(o, mid):
                return next((x[1] for x in o if x[0] == mid), None)

            o = maps('doom1')
            ok(named(o, 'E1M1') == 'E1M1 - Hangar' and named(o, 'E1M9') == 'E1M9 - Military Base', 'the shareware: E1M1 - Hangar ... E1M9 - Military Base', o[:2])
            o = maps('doom1', mod='brutal')
            ok(named(o, 'E1M1') == 'E1M1 - Hangar', "...and with Brutal Doom (the shareware's levels over Freedoom's)", o[:2])
            o = maps('freedoom1')
            ok(named(o, 'E1M1') == 'E1M1 - Outer Prison' and named(o, 'E4M9') == 'E4M9 - Operations', "Freedoom: Phase 1: its own names (E1M1 - Outer Prison)", o[:2])
            o = maps('freedoom2')
            ok(named(o, 'MAP01') == 'MAP01 - Hydroelectric Plant' and named(o, 'MAP32') == 'MAP32 - Not Sure', 'Freedoom: Phase 2: MAP01 - Hydroelectric Plant', o[:2])
            o = maps('freedm', 'dm')
            ok(named(o, 'MAP01') == 'MAP01 - Tech Test', 'FreeDM: MAP01 - Tech Test', o[:2])
            o = maps('limewar', 'dm')
            ids = [x[0] for x in o]
            ok(named(o, 'LIME01') == 'LIME01 - Hangway' and all(m in ids for m in ['LIME10', 'LIME11', 'LIME31', 'LIME33', 'LIME34']),
               "LIMEWAR: all its levels, named (LIME01 - Hangway ... LIME34)", ids)
            if have_mods:
                o = maps('freedoom2', 'coop', 'bd64')
                ids = [x[0] for x in o]
                ok(named(o, 'MAP01') == 'MAP01 - Staging Area' and 'TITLEMAP' not in ids and 'MAP00' not in ids, 'Brutal Doom 64 co-op: MAP01 - Staging Area, no TITLEMAP', o[:2])
                o = maps('freedoom2', 'dm', 'bd64')
                ok(named(o, '64DM1') == '64DM1 - Simple Death' and all(x[0].startswith('64DM') for x in o), 'Brutal Doom 64 deathmatch: 64DM1 - Simple Death, only its DM levels', o[:2])
                o = maps('freedoom2', 'coop', 'psxtc')
                ids = [x[0] for x in o]
                ok(ids[:1] == ['MAP01'] and 'MAP90' in ids and 'MAP61' in ids and len(ids) == 90 and not any(m in ids for m in ['TITLEMAP', 'D1END', 'D5END']),
                   'the PSX Doom TC: MAP01-MAP90 (not the title or ending maps)', (len(ids), ids[-3:]))
                ok(named(o, 'MAP01') == 'MAP01 - Hangar' and named(o, 'MAP61') == 'MAP61 - Attack' and named(o, 'MAP90') == 'MAP90 - Onslaught', '...named (MAP61 - Attack)', [named(o, 'MAP61')])
                heads = A.evaluate("(__shell.menu.items.find((i) => i.label === 'Map').options || []).filter((o) => o[2] && o[2].head).map((o) => [o[0], o[2].head])")
                ok(heads == [['MAP01', 'Ultimate Doom'], ['MAP31', 'Doom II'], ['MAP61', 'Master Levels'], ['MAP74', 'TNT'], ['MAP85', 'Plutonia']],
                   '...by episode (headings in the list)', heads)
                o = maps('freedoom2', 'dm', 'psxtc')
                ok(len(o) == 90, 'the PSX Doom TC in deathmatch: the same levels (it has no deathmatch set)', len(o))
                o = maps('freedoom2', 'dm', 'brutal')
                ok(named(o, 'BDM01') == 'BDM01 - Re-Entryway' and named(o, 'MAP01') == 'MAP01 - Hydroelectric Plant', "Brutal Doom in deathmatch: the game's levels and its own (BDM01 - Re-Entryway)", o[-3:])
                o = maps('freedoom2', 'coop', 'brutal')
                ok(not any(x[0].startswith('BDM') for x in o), '...not in co-op', o[-2:])
            o = maps('freedoom2', fn=lan)
            ok(named(o, 'MAP01') == 'MAP01 - Hydroelectric Plant', 'LAN: the map dropdown is named too', o[:1])

            # ---- screenshots and no truncation: Local, LAN -----------------------------------------------------
            # (a player's own PWAD with a long title: a MAP01 and its THINGS, nothing else)
            own = A.evaluate("""async () => { const { library } = await import('/src/wads/library.js');
              const lumps = [['MAP01', 0], ['THINGS', 10]], dir = 12 + 10, b = new Uint8Array(dir + 16 * lumps.length), v = new DataView(b.buffer);
              b.set([80, 87, 65, 68]); v.setInt32(4, lumps.length, true); v.setInt32(8, dir, true);
              lumps.forEach(([n, size], i) => { const o = dir + 16 * i; v.setInt32(o, 12, true); v.setInt32(o + 4, size, true); [...n].forEach((c, k) => { b[o + 8 + k] = c.charCodeAt(0); }); });
              const e = await library.addBytes(b, 'The_Longest_Megawad_Title_Anyone_Has_Ever_Given_One.wad'); return 'own:' + e.sha1; }""")
            lan(A, {'game': own, 'mod': 'none', 'mode': 'coop', 'map': 'MAP01'})
            g = item(A, 'Game')
            ok(g and g['value'] == own and any(o[1] == 'The_Longest_Megawad_Title_Anyone_Has_Ever_Given_One' for o in g['options']), "LAN: a player's own WAD under its whole title", g and g['value'])
            cases = [('local-doom1-brutal', local, {'game': 'doom1', 'mod': 'brutal', 'mode': 'coop', 'map': 'E1M1', 'players': 4, 'bots': 2}),
                     ('local-limewar', local, {'game': 'limewar', 'mod': 'none', 'mode': 'dm', 'map': 'LIME09', 'players': 2}),
                     ('local-freedoom2-psxtc', local, {'game': 'freedoom2', 'mod': 'psxtc', 'mode': 'coop', 'map': 'MAP61', 'players': 2}),
                     ('local-freedoom2-bd64', local, {'game': 'freedoom2', 'mod': 'bd64', 'mode': 'dm', 'map': '64DM4', 'players': 2}),
                     ('lan-freedoom1-d4v', lan, {'game': 'freedoom1', 'mod': 'd4v', 'mode': 'coop', 'map': 'E3M7'}),
                     ('lan-freedoom2-bd64', lan, {'game': 'freedoom2', 'mod': 'bd64', 'mode': 'coop', 'map': 'MAP23'}),
                     ('lan-own-wad', lan, {'game': own, 'mod': 'none', 'mode': 'coop', 'map': 'MAP01'}),
                     ('local-freedoom1-long', local, {'game': 'freedoom1', 'mod': 'none', 'mode': 'coop', 'map': 'E1M7', 'players': 2})]
            for size in SIZES:
                A.set_viewport_size({'width': size[0], 'height': size[1]})
                for name, fn, patch in cases:
                    fn(A, patch)
                    time.sleep(0.2)
                    shot(A, name)
                    no_cut(A, f'{name} at {size[0]}x{size[1]}')
            A.set_viewport_size({'width': 1280, 'height': 720})
            # (the PSX Doom TC's levels open: by episode)
            local(A, {'game': 'freedoom2', 'mod': 'psxtc', 'mode': 'coop', 'map': 'MAP61', 'players': 2})
            A.evaluate("__shell.menu.openPopup(__shell.menu.items.findIndex((i) => i.label === 'Map'))")
            shot(A, 'local-psxtc-maplist')
            n = A.evaluate("document.querySelectorAll('.dpopup .ohead').length")
            ok(n == (5 if have_mods else 0), 'the open Map list shows the episode headings', n)
            A.evaluate('__shell.menu.closePopup(false)')

            # ---- the room: host and joiner ------------------------------------------------------------------
            draft(A, {'key': 'doom1', 'mod': 'none', 'map': 'E1M1', 'mode': 'cooperative', 'bots': 0, 'maxPlayers': 8, 'name': 'Setup test',
                      'access': 'public', 'readyUp': True, 'late': True, 'flags': {}})
            A.evaluate("__shell.menu.reset(__shell.S.main()); __shell.menu.push(__shell.S.multiplayer()); __shell.S.roomHost()")
            ok(wait(A, IN_LOBBY, 30), 'Alpha hosts a room')
            code = A.evaluate(f'{ROOM}.conn.code')
            mo = [o[0] for o in opts(A, 'Mod')]
            ok('brutal' in mo and 'd4v' in mo and 'psxtc' not in mo and 'bd64' not in mo, 'rooms: the shareware offers Brutal Doom and D4V (not the PSX TC, BD64)', mo)
            set_item(A, 'Mod', 'brutal')
            o = opts(A, 'Map')
            ok(named(o, 'E1M1') == 'E1M1 - Hangar', 'rooms: the Map dropdown is named', o[:1])
            B = page('Bravo')
            B.evaluate("(c) => { __shell.menu.reset(__shell.S.main()); __shell.menu.push(__shell.S.multiplayer()); __shell.S.roomJoin(c); }", code)
            ok(wait(B, IN_LOBBY, 30), 'Bravo joins the room')
            ok(wait(B, f"{ROOM}.conn.room.settings.mod === 'brutal' && {ROOM}.conn.room.settings.game === 'doom1'", 10), 'Bravo sees the shareware with Brutal Doom')
            ro = B.evaluate("(__shell.menu.items.find((i) => i.label === 'Map') || { options: [[0, '']] }).options[0][1]")
            ok(ro == 'E1M1 - Hangar', "the joiner's read-only settings name the level", ro)
            summary = B.evaluate("__shell.menu.panels().find((p) => p.id === 'map').items.map((i) => i.text)")
            ok('E1M1 - Hangar' in summary, "the room's game summary names the level", summary)
            if have_mods:
                draft(A, {'key': 'freedoom2', 'mod': 'psxtc', 'mode': 'cooperative', 'map': 'MAP61'})
                ok(wait(B, f"{ROOM}.conn.room.settings.mod === 'psxtc' && {ROOM}.conn.room.settings.map === 'MAP61'", 10),
                   'the room server takes a PSX TC level past MAP32 (MAP61)', B.evaluate(f'{ROOM}.conn.room.settings.map'))
                summary = B.evaluate("__shell.menu.panels().find((p) => p.id === 'map').items.map((i) => i.text)")
                ok('MAP61 - Attack' in summary, '...named for the joiner (MAP61 - Attack)', summary)
                draft(A, {'key': 'freedoom2', 'mod': 'brutal', 'mode': 'deathmatch', 'map': 'BDM03'})
                ok(wait(B, f"{ROOM}.conn.room.settings.map === 'BDM03'", 10), "...and Brutal Doom's own deathmatch level (BDM03)", B.evaluate(f'{ROOM}.conn.room.settings.map'))
                draft(A, {'key': 'freedoom2', 'mod': 'bd64', 'mode': 'deathmatch', 'map': '64DM2'})
                ok(wait(B, f"{ROOM}.conn.room.settings.map === '64DM2'", 10), "...and Brutal Doom 64's (64DM2)")
            room_cases = [('room-doom1-brutal', {'key': 'doom1', 'mod': 'brutal', 'mode': 'cooperative', 'map': 'E1M4'}),
                          ('room-limewar', {'key': 'limewar', 'mod': 'none', 'mode': 'deathmatch', 'map': 'LIME09'}),
                          ('room-psxtc', {'key': 'freedoom2', 'mod': 'psxtc', 'mode': 'teamplay', 'map': 'MAP74'})]
            for size in SIZES:
                for pg in (A, B):
                    pg.set_viewport_size({'width': size[0], 'height': size[1]})
                for name, d in room_cases:
                    draft(A, d)
                    wait(B, f"{ROOM}.conn.room.settings.map === {d['map']!r}", 10)
                    B.evaluate('__shell.menu.render()')
                    shot(A, name + '-host')
                    shot(B, name + '-joiner')
                    no_cut(A, f'{name} (host) at {size[0]}x{size[1]}')
                    no_cut(B, f'{name} (joiner) at {size[0]}x{size[1]}')
                # the Rules: one screen, by category
                draft(A, {'flags': {'weaponsStay': True, 'noJump': True, 'instagib': True}})
                A.evaluate("__shell.menu.items.find((i) => i.label === 'Rules...').run()")
                time.sleep(0.4)
                shot(A, 'room-rules')
                fit = A.evaluate(FIT)
                if size != (844, 390):
                    ok(fit['rules'] == 35 and sorted(fit['heads']) == ['Game', 'Items', 'Monsters', 'Players'], f'Rules at {size[0]}x{size[1]}: every rule, a box per category', fit)
                    ok(fit['scrolls'] == 0 and fit['out'] == 0 and not fit['page'], '...on one screen, no scrolling', fit)
                    no_cut(A, f'Rules at {size[0]}x{size[1]}')
                else:
                    # a phone: one category at a time, picked at the top; each fits the screen
                    seen = 0
                    for cat in ['Items', 'Monsters', 'Players', 'Game']:
                        set_item(A, 'Rules', cat)
                        time.sleep(0.2)
                        shot(A, 'room-rules-' + cat.lower())
                        f = A.evaluate(FIT)
                        seen += f['rules']
                        ok(f['heads'][-1:] == [cat] and f['out'] == 0 and f['scrolls'] == 0 and not f['page'], f'Rules on a phone: {cat} fits the screen', f)
                        no_cut(A, f'Rules: {cat} at {size[0]}x{size[1]}')
                    ok(seen == 35, 'Rules on a phone: every rule in one of the categories', seen)
                # (a rule still switches, and reaches the room)
                if size == (1280, 720):
                    A.evaluate("__shell.menu.items.find((i) => i.label === 'Buckshot').set(true)")
                    ok(wait(B, f"{ROOM}.conn.room.settings.flags.buckshot === true", 10), 'a rule switched on the Rules screen reaches the room')
                    A.evaluate("__shell.menu.items.find((i) => i.label === 'Buckshot').set(false)")
                A.evaluate('__shell.menu.pop()')
                time.sleep(0.3)
            A.set_viewport_size({'width': 1280, 'height': 720})
            B.context.close()
            A.evaluate(f'{ROOM}.conn.leave()')

            # ---- a Local game on the shareware with Brutal Doom ---------------------------------------------
            if have_mods and not a.no_game:
                local(A, {'players': 2, 'devices': ['kbd', 'pad0', 'pad1', 'pad2'], 'game': 'doom1', 'mod': 'brutal', 'mode': 'coop', 'map': 'E1M1', 'bots': 0})
                A.evaluate("__shell.menu.screen.panels().flatMap((p) => p.items).find((i) => i.label === 'Start').run()")
                for _ in range(40):
                    if A.evaluate("__shell.menu.items.some((i) => /^Download/.test(i.label || ''))"):
                        A.evaluate("__shell.menu.items.find((i) => /^Download/.test(i.label || '')).run()")
                    if A.evaluate('!!(__shell.local && __shell.local.session)'):
                        break
                    time.sleep(0.5)
                up = wait_ready(A, 2, timeout=300)
                ok(up, 'Local, the shareware with Brutal Doom: both players come up and are in the game',
                   A.evaluate('__shell.local && __shell.local.session && __shell.local.session.states'))
                if up:
                    srv = A.evaluate("__shell.local.session.server.log")
                    seats = A.evaluate("__shell.local.engines.map((e) => e.log)")
                    added = lambda log: [l.split('adding ')[1].split(',')[0].strip() for l in log if 'adding ' in l]
                    fs = added(srv)
                    ok(any('freedoom1.wad' in f for f in fs) and any('doom1.wad' in f and 'freedoom' not in f for f in fs) and any('brutalv21.pk3' in f for f in fs),
                       'the server loads freedoom1.wad, doom1.wad and brutalv21.pk3', fs)
                    ok(all(added(s) == fs for s in seats), '...and both seats exactly the same files', [added(s) for s in seats])
                    txt = '\n'.join(srv)
                    ok(txt.count('entered the game') + txt.count('joined the game') >= 2 or txt.count('has connected') >= 2, '...and both joined',
                       [l for l in srv if 'join' in l.lower() or 'connect' in l.lower() or 'enter' in l.lower()][-6:])
                    lvl = A.evaluate("__shell.local.engines[0].playerStatus && __shell.local.engines[0].playerStatus()")
                    ok(lvl is not None, 'player 1 is in the level', lvl)
                A.evaluate('__shell.quitToTitle()')
                time.sleep(1)
            ok(not errors, 'no page errors', errors[:5])
            browser.close()
    finally:
        subprocess.run(['taskkill', '/PID', str(wr.pid), '/T', '/F'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        web.shutdown()
        mods.shutdown()
        shutil.rmtree(STATE, ignore_errors=True)
    print(f'{len(fails)} failed' if fails else 'all passed')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
