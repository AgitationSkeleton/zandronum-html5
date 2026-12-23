"""The Recommended entries, headless: LIMEWAR against Zandronum's bots; Brutal Doom downloaded (asked
first, with progress) and played over Freedoom: Phase 2 and over the shareware (Freedoom: Phase 1 as
the IWAD, the shareware on top); the PSX Doom TC to its own title; a mod already downloaded starts
without asking again.

    python tools/verify/mods.py

The mod files come from work/mods-cache/ (fill it once through a local `wrangler dev` of server/:
curl http://127.0.0.1:8986/mods/<file> with an Origin header), served to the page in place of the
server's /mods/ route; the route itself is checked against wrangler dev separately. Static server on
ZANDRONUM_MODS_PORT (default 8985). Headless only.
"""
import functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
CACHE = os.environ.get('ZANDRONUM_MODS', os.path.join(ROOT, 'work', 'mods-cache'))
PORT = int(os.environ.get('ZANDRONUM_MODS_PORT', '8985'))
MPORT = PORT + 4       # (the stand-in for the server's /mods/ route: never 8986, a developer's wrangler dev)
NOLOCK = """(() => { const no = () => Promise.reject(new Error('disabled in tests'));
  Element.prototype.requestPointerLock = no; Element.prototype.requestFullscreen = no;
  if (navigator.keyboard) navigator.keyboard.lock = no;
  navigator.getGamepads = () => [null, null, null, null]; })();"""
fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


# Run the game the screens start (a label path through the menus) and report what the engine did.
RUN = """async ([path, wait]) => {
  const labels = () => __shell.menu.items.filter((i) => i.type === 'action').map((i) => i.label);
  __shell.menu.reset(__shell.S.main());
  __shell.menu.push(__shell.S.singleplayer());
  const old = __shell.engine;
  for (const step of path) {
    const t0 = Date.now();
    let it;
    while (!(it = __shell.menu.items.find((i) => i.type === 'action' && (typeof step === 'number' ? false : i.label.startsWith(step))))
           && typeof step !== 'number' && Date.now() - t0 < 120000) await new Promise((r) => setTimeout(r, 200));
    if (typeof step === 'number') {        // (an episode or skill screen: after any download)
      const t1 = Date.now();
      while (!/Episode|Skill/.test(__shell.menu.screen?.title || '') && Date.now() - t1 < 300000) await new Promise((r) => setTimeout(r, 250));
      it = __shell.menu.items.filter((i) => i.type === 'action')[step];
    }
    if (!it) return { error: 'no ' + step, labels: labels(), screen: __shell.menu.screen?.title };
    it.run();
    await new Promise((r) => setTimeout(r, 300));
  }
  const t0 = Date.now();
  while (Date.now() - t0 < 120000 && !(__shell.engine && __shell.engine !== old)) await new Promise((r) => setTimeout(r, 250));
  const e = __shell.engine;
  if (!e) return { error: 'no engine', screen: __shell.menu.screen?.title, text: (__shell.menu.items || []).map((i) => i.text).join(' | '), lastLog: (window.__lastEngineLog || []).slice(-15) };
  await new Promise((r) => setTimeout(r, wait));
  return { log: e.log.slice(), args: e.args || null };
}"""


def main():
    need = ['brutalv21.pk3', 'psxdoomzandro_v2.0.pk3', 'psxtcmus_v2.pk3']
    if not all(os.path.exists(os.path.join(CACHE, f)) for f in need):
        print('SKIP: fill work/mods-cache first (see the docstring)')
        return
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    asked = []

    # the server's /mods/ route, from the cache (the page is pointed at it with ?server=)
    class Mods(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            name = self.path.rsplit('/', 1)[1]
            asked.append(name)
            path = os.path.join(CACHE, name)
            if not self.path.startswith('/mods/') or not os.path.exists(path):
                self.send_response(404)
                self.send_header('Access-Control-Allow-Origin', '*')
                self.end_headers()
                return
            self.send_response(200)
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Content-Length', str(os.path.getsize(path)))
            self.end_headers()
            with open(path, 'rb') as f:
                while chunk := f.read(1 << 20):
                    self.wfile.write(chunk)

        def log_message(self, *a):
            pass
    mods = http.server.ThreadingHTTPServer(('127.0.0.1', MPORT), Mods)
    threading.Thread(target=mods.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True, args=['--autoplay-policy=no-user-gesture-required'])
        page = b.new_page(viewport={'width': 960, 'height': 600})
        page.add_init_script(NOLOCK)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e) + ' @ ' + (e.stack or '').replace(chr(10), ' | ')[:400]))

        page.goto(f'http://127.0.0.1:{PORT}/index.html?server=http://127.0.0.1:{MPORT}')
        page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=30000)
        time.sleep(1)
        sp = page.evaluate("__shell.menu.reset(__shell.S.main()), __shell.menu.push(__shell.S.singleplayer()), __shell.menu.items.map((i) => i.label).filter(Boolean)")
        check('Singleplayer: Recommended has LIMEWAR, Brutal Doom, Doom 4 Vanilla, the PSX Doom TC and MM8BDM',
              all(any(x.startswith(t) for x in sp) for t in ['LIMEWAR', 'Brutal Doom', 'Doom 4 Vanilla', 'PSX Doom TC', 'Mega Man 8-Bit Deathmatch']), sp)

        quit_ = lambda: (page.evaluate("__shell.engine && __shell.engine.command('quit')"), page.wait_for_function("__shell.state === 'title'", timeout=15000))

        CVAR = '''async (names) => { const e = __shell.engine; const out = {};
          for (const n of names) { const k = e.log.length; e.command(n); await new Promise((r) => setTimeout(r, 250));
            out[n] = e.log.slice(k).join(' ').replace(/^.*?is\\s*/, '').trim(); }
          return out; }'''
        RULES = ['fraglimit', 'timelimit', 'sv_weaponstay', 'sv_itemrespawn', 'sv_noexit']
        r = page.evaluate(RUN, [['FreeDM', 'Play'], 9000])
        log = r.get('log') or []
        bots = [l for l in log if 'entered the game' in l]
        v = page.evaluate(CVAR, RULES)
        check('FreeDM: a skirmish at once (no skill), MAP01 in deathmatch, three bots', any(l.startswith('MAP01 - ') for l in log) and len(bots) >= 3, (bots, r.get('error')))
        check('FreeDM: ShareDoom\'s skirmish rules (25 frags, 10 minutes, weapons stay, items respawn, no exits)',
              '25' in v['fraglimit'] and '10' in v['timelimit'] and all(('true' in v[k].lower() or '1' in v[k]) for k in ('sv_weaponstay', 'sv_itemrespawn', 'sv_noexit')), v)
        quit_()
        page.evaluate(RUN, [['Freedoom: Phase 2', 2], 6000])
        v = page.evaluate(CVAR, RULES)
        check('a campaign afterwards: plain rules again (no frag or time limit, items do not respawn)', '"0"' in v['fraglimit'] or v['fraglimit'].endswith('0') , v)
        check('a campaign afterwards: weapons stay, item respawn and no exit off', all(('false' in v[k].lower() or v[k].endswith('0') or '"0"' in v[k]) for k in ('sv_weaponstay', 'sv_itemrespawn', 'sv_noexit')), v)
        quit_()

        r = page.evaluate(RUN, [['LIMEWAR', 'Play'], 9000])
        log = r.get('log') or []
        bots = [l for l in log if 'entered the game' in l or 'joined' in l.lower()]
        check('LIMEWAR: straight onto FreeDM (no Doom II added), its own LIME01 Hangway in deathmatch, three bots in', any('/freedm.wad' in l for l in log) and any('limewar_zandro_v1.wad' in l for l in log) and any(l.startswith('LIME01 - Hangway') for l in log) and not any(l.startswith('MAP01') for l in log) and len(bots) >= 3, (bots, [l for l in log if ' - ' in l][:4], r.get('error')))
        quit_()

        r = page.evaluate(RUN, [['Brutal Doom', 'Freedoom: Phase 2', 'Download', 'Normal (Rifle Start)', 2], 8000])
        log = r.get('log') or []
        check('Brutal Doom: asked, downloaded once, played over Freedoom: Phase 2 (MAP01)', asked.count('brutalv21.pk3') == 1 and any('brutalv21.pk3' in l for l in log) and any(l.startswith('MAP01 - ') for l in log),
              (asked, [l for l in log if 'adding' in l or l.startswith('MAP')][-6:], r.get('error'), r.get('text')))
        bad = [l for l in log if any(k in l for k in ('Script error', 'Execution could not continue', 'Unknown actor'))]
        check('Brutal Doom: no script errors', not bad, bad[:3])
        li = page.evaluate('__shell.lastIwad')
        check('Brutal Doom with the Doom 1 look: the shareware\'s art under it, no Freedoom jump sound', li and li['doom1Face'] == 808 and not li['jump'], li)
        # its own config over the main one: its binds (Q kicks) here, and not in other games
        BIND = '''async (k) => { const e = __shell.engine; const n = e.log.length; e.command('bind ' + k);
          await new Promise((r) => setTimeout(r, 400)); return e.log.slice(n).join(' | '); }'''
        q = page.evaluate(BIND, 'q')
        check('Brutal Doom: its own binds (Q kicks)', 'kickem' in q, q)
        pc = page.evaluate(BIND.replace("'bind ' + k", "k"), 'playerclass')
        check('Brutal Doom: the class chosen in the shell (not a random one)', 'Normal (Rifle Start)' in pc, pc)
        quit_()
        page.evaluate(RUN, [['Freedoom: Phase 2', 2], 6000])
        q = page.evaluate(BIND, 'q')
        check('a plain game afterwards: Brutal Doom\'s binds stay with Brutal Doom', 'kickem' not in q, q)
        quit_()

        # LIMEWAR's Extras (v2, shipped with the page: no download), the Skins and the Quake 3 announcer
        page.evaluate('''() => { __shell.menu.reset(__shell.S.main()); __shell.menu.push(__shell.S.singleplayer());
          __shell.menu.items.find((i) => (i.label || '').startsWith('LIMEWAR')).run();
          for (const t of ['Extras', 'Skins', 'Quake 3 announcer']) __shell.menu.items.find((i) => i.label === t).set(true); }''')
        n0 = len(asked)
        r = page.evaluate(RUN, [['LIMEWAR', 'Play', 'Download', 'Download'], 9000])
        adds = [l for l in (r.get('log') or []) if 'adding' in l]
        names = [l.split('/')[-1].split(',')[0] for l in adds]
        check('LIMEWAR with Extras (v2, shipped), Skins and the Quake 3 announcer: in that order after LIMEWAR, FreeDM\'s super shotgun frames last (iwad-sprites.wad), only the two from Sentinel\'s Playground downloaded',
              names[-5:] == ['limewar_zandro_v1.wad', 'limewar_extras_v2.pk3', '150skins.wad', 'quake3announcer2.0.pk3', 'iwad-sprites.wad'] and sorted(asked[n0:]) == ['150skins.wad', 'quake3announcer2.0.pk3'], (names[-5:], asked[n0:], r.get('error'), r.get('text')))
        quit_()
        page.evaluate('''() => { __shell.menu.reset(__shell.S.main()); __shell.menu.push(__shell.S.singleplayer());
          __shell.menu.items.find((i) => i.label === 'FreeDM').run(); }''')
        fd = page.evaluate("__shell.menu.items.map((i) => i.label).filter(Boolean)")
        check('FreeDM: its screen has Play and the Skins and Quake 3 announcer switches', fd[:3] == ['Play', 'Skins', 'Quake 3 announcer'], fd)
        r = page.evaluate(RUN, [['FreeDM', 'Play'], 8000])
        names = [l.split('/')[-1].split(',')[0] for l in (r.get('log') or []) if 'adding' in l]
        check('FreeDM with the extras on: both loaded, nothing downloaded again', names[-2:] == ['150skins.wad', 'quake3announcer2.0.pk3'] and asked.count('150skins.wad') == 1, (names[-3:], r.get('error')))
        quit_()
        page.evaluate("(async () => (await import('/src/shell/settings.js')).update({ modExtras: {} }))()")


        # Brutal Doom over FreeDM or LIMEWAR: no Skins (they clash with its player sprites)
        sk = page.evaluate('''async () => {
          const step = async (label) => { const t0 = Date.now(); let it;
            while (!(it = __shell.menu.items.find((i) => i.label === label)) && Date.now() - t0 < 10000) await new Promise((r) => setTimeout(r, 100));
            it.run(); await new Promise((r) => setTimeout(r, 200)); };
          const out = {};
          for (const mod of ['Brutal Doom', 'Doom 4 Vanilla']) for (const g of ['FreeDM', 'LIMEWAR  by Vio']) {
            __shell.menu.reset(__shell.S.main()); __shell.menu.push(__shell.S.singleplayer());
            await step(mod);
            if (!__shell.menu.items.find((i) => i.label === g)) continue;     // (D4V not downloaded yet here)
            await step(g);
            if (g === 'FreeDM' && mod === 'Brutal Doom') await step('Normal (Rifle Start)');
            out[mod + ' / ' + g] = __shell.menu.items.map((i) => i.label).filter(Boolean);
          }
          return out; }''')
        check('Brutal Doom (and D4V) over FreeDM and LIMEWAR: no Skins and no LIMEWAR Extras switch (the Quake 3 announcer stays)', all('Skins' not in v and 'Extras' not in v and 'Quake 3 announcer' in v for v in sk.values()), sk)
        r = page.evaluate(RUN, [['Brutal Doom', 'LIMEWAR', 'Play', 'Normal (Rifle Start)'], 9000])
        log = r.get('log') or []
        adds = [l for l in log if 'adding' in l and '.pk3:' not in l]
        bots = [l for l in log if 'entered the game' in l]
        check('Brutal Doom over LIMEWAR: FreeDM, LIMEWAR then Brutal Doom over it, LIME01 with three bots', any('/freedm.wad' in l for l in adds) and [i for i, l in enumerate(adds) if 'limewar_zandro' in l] < [i for i, l in enumerate(adds) if 'brutalv21' in l] and any(l.startswith('LIME01 - ') for l in log) and len(bots) >= 3,
              (adds[-3:], bots, r.get('error')))
        quit_()

        r = page.evaluate(RUN, [['Brutal Doom', 'Doom Shareware', 'Normal (Rifle Start)', 0, 2], 8000])
        log = r.get('log') or []
        adds = [l for l in log if 'adding' in l]
        check('Brutal Doom on the shareware: Freedoom: Phase 1 as the IWAD, the shareware and Brutal Doom on top, E1M1 Hangar; no second download',
              asked.count('brutalv21.pk3') == 1 and any('freedoom1.wad' in l for l in adds) and any('doom1.wad' in l and 'freedoom' not in l for l in adds) and any('E1M1 - Hangar' in l for l in log), (adds, [l for l in log if l.startswith('E1')]))
        li = page.evaluate('__shell.lastIwad')
        check('Brutal Doom on the shareware: no Freedoom jump sound in the Freedoom: Phase 1 under it', li and not li['jump'], li)
        quit_()

        # without the Doom 1 look too: a mod over plain Freedoom has no Freedoom jump sound
        page.evaluate("async () => { const S = await import('/src/shell/settings.js'); S.update({ doom1Overlay: false }); }")
        r = page.evaluate(RUN, [['Brutal Doom', 'Freedoom: Phase 2', 'Normal (Rifle Start)', 2], 8000])
        li = page.evaluate('__shell.lastIwad')
        check('Brutal Doom over plain Freedoom: Phase 2: no Freedoom jump sound', li and li['name'] == 'freedoom2.wad' and not li['jump'], (li, r.get('error')))
        quit_()
        page.evaluate("async () => { const S = await import('/src/shell/settings.js'); S.update({ doom1Overlay: true }); }")

        r = page.evaluate(RUN, [['PSX Doom TC', 'Download'], 8000])
        log = r.get('log') or []
        check('PSX Doom TC: downloaded, on Freedoom: Phase 2 only (no choice), each file loaded once, at its own title', any('freedoom2.wad' in l for l in log if 'adding' in l) and sum('psxdoomzandro_v2.0.pk3' in l for l in log if 'adding' in l) == 1 and sum('psxtcmus_v2.pk3' in l for l in log if 'adding' in l) == 1 and not any(l.startswith('MAP') for l in log),
              ([l for l in log if 'adding' in l][-4:], r.get('error')))
        bad = [l for l in log if any(k in l for k in ('Script error', 'Execution could not continue'))]
        check('PSX Doom TC: no script errors', not bad, bad[:3])
        adds = [l for l in log if 'adding' in l]
        check('PSX Doom TC: the IWAD\'s own super shotgun frames over the TC\'s three (iwad-sprites.wad, last)', adds and 'iwad-sprites.wad' in adds[-1], adds[-2:])
        li = page.evaluate('__shell.lastIwad')
        check('PSX Doom TC with the Doom 1 look: the shareware\'s art under it (Doomguy\'s face), no DEHACKED', li and li['doom1Face'] == 808 and not li['dehacked'], li)
        page.evaluate("__shell.engine.command('map MAP01')")
        page.wait_for_timeout(6000)
        names = page.evaluate("__shell.engine.log.filter((l) => l.startsWith('MAP01 - '))")
        check('PSX Doom TC: its own level names, not Freedoom\'s (MAP01)', names and 'Hydroelectric' not in names[-1], names)
        page.screenshot(path=os.path.join(ROOT, 'work', 'psxtc.png'))
        quit_()

        # Brutal Doom with the Doom Metal music switched on: asked, downloaded once, loaded after Brutal Doom
        if os.path.exists(os.path.join(CACHE, 'doommetalmodified.wad')):
            page.evaluate('''() => { __shell.menu.reset(__shell.S.main()); __shell.menu.push(__shell.S.singleplayer());
              __shell.menu.items.find((i) => i.label === 'Brutal Doom').run();
              __shell.menu.items.find((i) => i.label === 'Doom Metal music').set(true); }''')
            r = page.evaluate(RUN, [['Brutal Doom', 'Freedoom: Phase 2', 'Download', 'Normal (Rifle Start)', 2], 8000])
            log = r.get('log') or []
            adds = [l for l in log if 'adding' in l and '.pk3:' not in l]
            order = [i for i, l in enumerate(adds) if 'brutalv21.pk3' in l or 'doommetalmodified.wad' in l]
            check('Brutal Doom + Doom Metal music: asked, downloaded, loaded after Brutal Doom', asked.count('doommetalmodified.wad') == 1 and len(order) == 2 and 'doommetal' in adds[order[1]], (adds[-3:], r.get('error'), r.get('text')))
            quit_()
        else:
            print('SKIP Doom Metal: not in work/mods-cache')
        if os.path.exists(os.path.join(CACHE, 'brutalv20b_r.pk3')):
            page.evaluate('''() => { __shell.menu.reset(__shell.S.main()); __shell.menu.push(__shell.S.singleplayer());
              __shell.menu.items.find((i) => i.label === 'Brutal Doom').run();
              __shell.menu.items.find((i) => i.label === 'Version').set('v20b'); }''')
            r = page.evaluate(RUN, [['Brutal Doom', 'Freedoom: Phase 2', 'Download', 'Modern', 2], 8000])
            adds = [l for l in (r.get('log') or []) if 'adding' in l and '.pk3:' not in l]
            check('Brutal Doom, version Brutal v20b: brutalv20b_r.pk3 (asked, downloaded), not v21', any('brutalv20b_r.pk3' in l for l in adds) and not any('brutalv21' in l for l in adds), (adds[-3:], r.get('error'), r.get('text')))
            quit_()
            page.evaluate("(async () => (await import('/src/shell/settings.js')).update({ modVersions: {} }))()")
            # Doom Metal is still on: LIMEWAR's own tracks become Doom Metal's (limewar-metal.wad, last)
            r = page.evaluate(RUN, [['Brutal Doom', 'LIMEWAR', 'Play', 'Normal (Rifle Start)'], 8000])
            adds = [l for l in (r.get('log') or []) if 'adding' in l and '.pk3:' not in l]
            check('Brutal Doom + Doom Metal over LIMEWAR: LIMEWAR\'s tracks from Doom Metal (limewar-metal.wad after LIMEWAR)', adds and 'limewar-metal.wad' in adds[-1] and any('limewar_zandro' in l for l in adds), (adds[-3:], r.get('error')))
            quit_()
            page.evaluate("(async () => (await import('/src/shell/settings.js')).update({ modExtras: {} }))()")

        if os.path.exists(os.path.join(CACHE, 'con_psxdoom-1.2-fixed.pk3')):
            st = page.evaluate('''async () => { (await import('/src/shell/settings.js')).update({ modExtras: { doommetal: true, psxmaps: true } });
              __shell.menu.reset(__shell.S.main()); __shell.menu.push(__shell.S.singleplayer());
              __shell.menu.items.find((i) => i.label === 'Brutal Doom').run();
              const it = __shell.menu.items; const metal = it.find((i) => i.label === 'Doom Metal music');
              return { metal: { disabled: !!metal.disabled, on: metal.get() }, games: it.filter((i) => i.type === 'action').map((i) => i.label) }; }''')
            check('PSX Doom Maps on: the Doom Metal music greyed out, only Freedoom: Phase 2 (no LIMEWAR, no FreeDM)', st['metal']['disabled'] and not st['metal']['on'] and [g for g in st['games'] if g != 'Back'] == ['Freedoom: Phase 2'], st)
            r = page.evaluate(RUN, [['Brutal Doom', 'Freedoom: Phase 2', 'Download', 'Normal (Rifle Start)', 'Doom II', 2], 9000])
            log = r.get('log') or []
            adds = [l for l in log if 'adding' in l and '.pk3:' not in l]
            check('Brutal Doom + PSX Doom Maps, episode Doom II: MAP31, the maps pack loaded, no Doom Metal', any(l.startswith('MAP31 - ') for l in log) and any('con_psxdoom' in l for l in adds) and not any('doommetal' in l for l in adds), (adds[-3:], [l for l in log if l.startswith('MAP')][-2:], r.get('error'), r.get('text')))
            quit_()
            page.evaluate("(async () => (await import('/src/shell/settings.js')).update({ modExtras: {} }))()")
        else:
            print('SKIP PSX Doom Maps: not in work/mods-cache')

        if os.path.exists(os.path.join(CACHE, 'd4v_v3.2.1.wad')):
            r = page.evaluate(RUN, [['Doom 4 Vanilla', 'Download', 'Freedoom: Phase 2', 2], 9000])
            log = r.get('log') or []
            adds = [l for l in log if 'adding' in l]
            # (its replacements for other mods' monsters, Doom 64's and Nash's gore, and a newer flag name (SF_NORANDOM)
            # are warnings on the desktop 3.2.1 too)
            bad = [l for i, l in enumerate(log) if any(k in l for k in ('Script error', 'Execution could not continue', 'Unknown actor', 'Unknown class'))
                   and not (i + 1 < len(log) and log[i + 1].startswith('Replaced type ')) and not l.startswith("Unknown class name 'SF_")]
            check('Doom 4 Vanilla: downloaded, skulltag_actors.pk3 before it, played over Freedoom: Phase 2 (MAP01), no script errors', any('skulltag_actors.pk3' in l for l in adds) and any('d4v_v3.2.1.wad' in l for l in adds) and any(l.startswith('MAP01 - ') for l in log) and not bad, (adds[-2:], bad[:3], r.get('error'), r.get('text')))
            page.screenshot(path=os.path.join(ROOT, 'work', 'd4v.png'))
            quit_()
        else:
            print('SKIP Doom 4 Vanilla: not in work/mods-cache')

        if os.path.exists(os.path.join(CACHE, 'mm8bdm-v6c.pk3')):
            r = page.evaluate(RUN, [['Mega Man 8-Bit Deathmatch', 'Download'], 15000])
            log = r.get('log') or []
            adds = [l for l in log if 'adding' in l]
            check('MM8BDM: megagame.wad as the IWAD, its pk3 on top, to its own title', any('/megagame.wad' in l for l in adds) and any('mm8bdm-v6c.pk3' in l for l in adds) and not any('freedoom' in l for l in adds), (adds[:4], r.get('error'), r.get('text')))
            # (v6c is made for Zandronum 3.3: its MAPINFO's `noskirmish`, a 3.3 key, is reported and skipped on 3.2.1)
            with __import__('zipfile').ZipFile(os.path.join(CACHE, 'mm8bdm-v6c.pk3')) as z:
                info = z.read(next(n for n in z.namelist() if n.lower() == 'mapinfo.txt')).decode('latin1').splitlines()
            noskirmish = {k + 1 for k, l in enumerate(info) if 'noskirmish' in l.lower()}
            bad = [l for l in log if any(k in l for k in ('Script error', 'Execution could not continue', 'Unknown actor'))
                   and not (l.startswith('Script error, "mm8bdm-v6c.pk3:mapinfo.txt" line ') and int(l.rsplit('line ', 1)[1].rstrip(':')) in noskirmish)]
            check('MM8BDM: no script errors but 3.3\'s noskirmish', not bad, bad[:3])
            page.screenshot(path=os.path.join(ROOT, 'work', 'mm8bdm.png'))
            quit_()
        else:
            print('SKIP MM8BDM: not in work/mods-cache')

        # with the player's own Doom II: the PSX TC offers it beside Freedoom: Phase 2 (and nothing else)
        d2 = os.environ.get('ZANDRONUM_DOOM2', os.path.join(ROOT, 'work', 'DOOM2.WAD'))
        if os.path.exists(d2):
            page.evaluate('''async (b64) => { const L = await import('/src/wads/library.js');
              const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
              await L.library.addBytes(bytes, 'DOOM2.WAD'); }''', __import__('base64').b64encode(open(d2, 'rb').read()).decode())
            opts = page.evaluate('''() => { __shell.menu.reset(__shell.S.main()); __shell.menu.push(__shell.S.singleplayer());
              __shell.menu.items.find((i) => i.label === 'PSX Doom TC').run();
              return __shell.menu.items.filter((i) => i.type === 'action').map((i) => i.label); }''')
            check('with Doom II added, the PSX TC offers Freedoom: Phase 2 and Doom II only', opts[:2] == ['Freedoom: Phase 2', 'Doom II (your copy)'] and len([o for o in opts if o != 'Back']) == 2, opts)
            opts = page.evaluate('''() => { __shell.menu.reset(__shell.S.main()); __shell.menu.push(__shell.S.singleplayer());
              __shell.menu.items.find((i) => (i.label || '').startsWith('LIMEWAR')).run(); __shell.menu.items.find((i) => i.label === 'Play').run();
              return __shell.menu.items.filter((i) => i.type === 'action').map((i) => i.label); }''')
            check('with Doom II added, LIMEWAR asks: FreeDM or Doom II', opts[:2] == ['FreeDM', 'Doom II (your copy)'] and len([o for o in opts if o != 'Back']) == 2, opts)
        else:
            print('SKIP Doom II: no DOOM2.WAD at', d2)
        check('no page errors', not errors, errors[:3])
        b.close()
    web.shutdown()
    mods.shutdown()
    print('mods: ALL PASS' if not fails else f'mods: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
