"""Local multiplayer with a Recommended mod (screens-local.js's Mod row, src/shell/modchoice.js), headless:
2 players on Freedoom: Phase 2 with Brutal Doom, downloaded first from a stand-in of our server's /mods/
route (work/mods-cache, as online_shell.py and lan.py; skipped if absent).

    "C:/Program Files/Python313/python.exe" tools/verify/splitmods.py

Checks: the setup has Mod (Brutal Doom) with its Version and Doom Metal rows; Start asks to download it;
both seats and the server come up with Brutal Doom loaded and join; every seat runs Brutal Doom's own
config (its keys); LIMEWAR offers the mod and its Extras; the big-mod note with 3 players.
"""
import functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import launch, new_page  # noqa: E402
from splitscreen import Quiet, wait_ready, FAKEPADS, ROOT  # noqa: E402

PORT = int(os.environ.get('ZANDRONUM_SPLITMODS_PORT', '8994'))
MODS_PORT = int(os.environ.get('ZANDRONUM_SPLITMODS_MODS_PORT', '9034'))
MODS = os.environ.get('ZANDRONUM_MODS', os.path.join(ROOT, 'work', 'mods-cache'))
fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


class Mods(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        path = os.path.join(MODS, os.path.basename(self.path.split('?')[0]))
        if not os.path.isfile(path):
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


SETUP = """async (local) => {
  const S = await import('/src/shell/settings.js');
  S.update({ local: { ...S.settings.local, ...local } });
  __shell.menu.reset(__shell.S.main());
  __shell.menu.push(__shell.S.multiplayer());
  __shell.menu.push(__shell.S.local());
  await new Promise((r) => setTimeout(r, 300));
}"""
# every row of the setup's panels (labels, and a choice's value)
ROWS = """() => { const sc = __shell.menu.screen; const ps = typeof sc.panels === 'function' ? sc.panels() : [];
  return ps.flatMap((p) => p.items).filter((i) => i.label || i.text).map((i) => [i.label || i.text, i.get ? String(i.get()) : '', (i.options || []).map((o) => o[1]).join('|')]); }"""


def main():
    if not os.path.isfile(os.path.join(MODS, 'brutalv21.pk3')):
        print('SKIP: no Brutal Doom in', MODS)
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

            page.evaluate(SETUP, {'players': 2, 'devices': ['kbd', 'pad0', 'pad1', 'pad2'], 'game': 'freedoom2', 'map': 'MAP01',
                                  'mode': 'dm', 'bots': 0, 'mod': 'brutal'})
            rows = page.evaluate(ROWS)
            mod = next((r for r in rows if r[0] == 'Mod'), None)
            check('the setup has Mod, Brutal Doom chosen', mod and 'Brutal Doom' in mod[2] and mod[1] == 'brutal', mod)
            labels = [r[0] for r in rows]
            check('...with its Version and Doom Metal music rows', 'Version' in labels and any('Metal' in l for l in labels), labels)

            page.evaluate("__shell.menu.screen.panels().flatMap((p) => p.items).find((i) => i.label === 'Start').run()")
            asked = False
            for _ in range(60):
                if page.evaluate("__shell.menu.items.some((i) => /^Download/.test(i.label || ''))"):
                    asked = True
                    break
                time.sleep(0.25)
            check('Start asks to download Brutal Doom first', asked, page.evaluate("__shell.menu.items.map((i) => i.label || i.text)"))
            if asked:
                page.evaluate("__shell.menu.items.find((i) => /^Download/.test(i.label || '')).run()")
            ok = wait_ready(page, 2, timeout=300)
            check('both players come up and are in the game', ok, page.evaluate('__shell.local && __shell.local.session && __shell.local.session.states'))
            if ok:
                srv = '\n'.join(page.evaluate('__shell.local.session.server.log'))
                seats = page.evaluate("__shell.local.engines.map((e) => e.log.join('\\n'))")
                check('the server and both seats loaded Brutal Doom', 'brutalv21.pk3' in srv and all('brutalv21.pk3' in s for s in seats),
                      [l for l in srv.split('\n') if 'adding' in l][-4:])
                check('...and both joined', srv.count('joined the game') >= 2 or srv.count('has connected') >= 2,
                      [l for l in srv.split('\n') if 'join' in l.lower() or 'connect' in l.lower()][-6:])
                prof = page.evaluate("__shell.local.engines.map((e) => e.profile ? e.profile.path : null)")
                check("every seat runs Brutal Doom's own config (its keys)", all(p and 'brutal' in p for p in prof), prof)
            page.evaluate('__shell.quitToTitle()')
            time.sleep(1)

            page.evaluate(SETUP, {'players': 3, 'game': 'limewar', 'mod': 'brutal', 'mode': 'dm'})
            rows = page.evaluate(ROWS)
            mod = next((r for r in rows if r[0] == 'Mod'), None)
            check('LIMEWAR offers the mod', mod and mod[1] == 'brutal', mod)
            texts = ' | '.join(r[0] for r in rows)
            check('3 players with a big mod: the note', '3 players with a big mod need a fast computer.' in texts, texts)
            # (LIMEWAR's Extras: not with Brutal Doom, as in Singleplayer; with no mod, they are there)
            page.evaluate(SETUP, {'players': 2, 'game': 'limewar', 'mod': 'none', 'mode': 'dm'})
            lw = [r[0] for r in page.evaluate(ROWS)]
            extras = page.evaluate("import('/src/mods/mods.js').then((m) => m.mods.limewarExtras()).then((l) => l.map((x) => x.title))")
            check("LIMEWAR with no mod: its Extras' rows", extras and all(t in lw for t in extras), (extras, lw))
            page.evaluate(SETUP, {'players': 2, 'game': 'freedm', 'mod': 'none', 'mode': 'dm'})
            rows = page.evaluate(ROWS)
            check('no mod: Mod None, no Version row', next((r[1] for r in rows if r[0] == 'Mod'), None) == 'none' and 'Version' not in [r[0] for r in rows])
            check('no page errors', not errors, errors[:3])
            b.close()
    finally:
        web.shutdown()
        mods.shutdown()
    print('ALL PASS' if not fails else f'{len(fails)} FAILED: {fails}')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
