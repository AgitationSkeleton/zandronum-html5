"""The menu shell, headless: the title menu draws (logo, the four entries), Singleplayer lists the
games, a skill screen comes up, Settings and Credits open, no page errors. Screenshots with --shots DIR.

    python tools/verify/shell.py [--shots DIR]

Static server on ZANDRONUM_SHELL_PORT (default 8984). Headless only (never a window, never the
mouse): pointer lock, keyboard lock and fullscreen are stubbed out before the page runs.
"""
import argparse, functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PORT = int(os.environ.get('ZANDRONUM_SHELL_PORT', '8984'))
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

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--shots')
    a = ap.parse_args()
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    shot = lambda page, n: a.shots and page.screenshot(path=os.path.join(a.shots, n + '.png'))
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True, args=['--autoplay-policy=no-user-gesture-required'])
        page = b.new_page(viewport={'width': 1280, 'height': 720})
        page.add_init_script(NOLOCK)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        # (a failed network load is the page's own business: Multiplayer asks the relay, which may be unreachable here)
        page.on('console', lambda m: m.type == 'error' and not m.text.startswith('Failed to load resource') and errors.append(m.text))
        page.goto(f'http://127.0.0.1:{PORT}/index.html')
        page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=30000)
        time.sleep(0.5)
        labels = lambda: page.evaluate('__shell.menu.items.filter((i) => i.type === "action").map((i) => i.label)')
        main_items = labels()
        check('title menu: Singleplayer, Multiplayer, Settings, Credits', main_items[:4] == ['Singleplayer', 'Multiplayer', 'Settings', 'Credits'], main_items)
        check('the logo is drawn', page.evaluate('!!document.querySelector("#menu header .logo")'))
        page.wait_for_function('document.querySelector(\'link[rel="icon"]\').dataset.face', timeout=10000)
        check('the page icon: Doomguy from the shareware (the Doom 1 look is on by default)', page.evaluate('document.querySelector(\'link[rel="icon"]\').dataset.face') == 'doom1.wad')
        shot(page, 'title')
        page.evaluate('__shell.menu.push(__shell.S.singleplayer())')
        time.sleep(0.3)
        sp = labels()
        check('Singleplayer lists the four games', all(t in sp for t in ['Doom Shareware', 'Freedoom: Phase 1', 'Freedoom: Phase 2', 'FreeDM']), sp)
        shot(page, 'singleplayer')
        page.evaluate("__shell.S.play(__shell.S.singleplayer().items().find((i) => i.label === 'Freedoom: Phase 1') && { id: 'freedoom1', file: 'freedoom1.wad', title: 'Freedoom: Phase 1', theme: 'freedoom', format: 'ExMy', episodes: [{ title: 'Outpost Outbreak', episode: 1 }, { title: 'Military Labs', episode: 2 }] })")
        time.sleep(0.3)
        check('an ExMy game asks for the episode', page.evaluate('__shell.menu.screen.title') == 'Which Episode?')
        page.evaluate('__shell.menu.items[0].run()')
        time.sleep(0.3)
        check('then the skill (five)', page.evaluate('__shell.menu.screen.title') == 'Choose Skill Level' and labels()[4] in ('Nightmare!', 'Mayhem!'), labels())
        shot(page, 'skill')
        for name in ('settings', 'credits', 'multiplayer', 'wads'):
            page.evaluate(f'__shell.menu.reset(__shell.S.main()); __shell.menu.push(__shell.S.{name}())')
            time.sleep(0.3)
            check(f'{name} opens', bool(page.evaluate('__shell.menu.screen && __shell.menu.screen.title')))
            shot(page, name)
        # a real game from the menus: Freedoom: Phase 2 with the Doom 1 look, then the shareware
        PLAY = """async ([id, skill]) => {
          const C = await import('/src/shell/catalog.js');
          __shell.menu.reset(__shell.S.main());
          __shell.S.play(C.iwadById(id));
          if (__shell.menu.screen.title === 'Which Episode?') __shell.menu.items[0].run();
          __shell.menu.items[skill].run();
          const t0 = Date.now();
          while (Date.now() - t0 < 60000) {
            const e = __shell.engine;
            if (e && e.canvas && e.canvas.width > 0) {
              await new Promise((r) => setTimeout(r, 4000));
              const c = e.canvas, g = document.createElement('canvas'); g.width = 64; g.height = 40;
              g.getContext('2d').drawImage(c, 0, 0, 64, 40);
              const d = g.getContext('2d').getImageData(0, 0, 64, 40).data;
              let lit = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 40) lit++;
              return { state: __shell.state, lit, png: c.toDataURL('image/png'), canvases: document.querySelectorAll('#game canvas:not(.touch-layer)').length, size: [c.width, c.height], head: e.log.filter((l) => /E1M1|MAP01|iwad|W_Init|adding|Hangar|level/i.test(l)).slice(-6), log: e.log.slice(-400).filter((l) => /error|unknown|not found|missing|failed/i.test(l)).slice(0, 5) };
            }
            await new Promise((r) => setTimeout(r, 250));
          }
          return { state: __shell.state, timeout: true };
        }"""
        for id_, overlay in (('freedoom2', True), ('doom1', False)):
            page.evaluate(f"(async () => (await import('/src/shell/settings.js')).update({{ doom1Overlay: {str(overlay).lower()} }}))()")
            r = page.evaluate(PLAY, [id_, 2])
            r.pop('png', None)
            check(f'{id_}{" with the Doom 1 look" if overlay else ""}: the game starts from the menus and draws (one canvas)', r.get('state') == 'game' and r.get('lit', 0) > 200 and not r.get('log') and r.get('canvases') == 1, r)
            shot(page, f'game-{id_}')
            page.evaluate("__shell.engine.command('quit')")
            page.wait_for_function("__shell.state === 'title'", timeout=15000)
            check(f'{id_}: quitting comes back to the title', page.evaluate('__shell.state') == 'title' and page.evaluate('__shell.engine') is None)
        check('no page errors', not errors, errors[:3])
        b.close()
    web.shutdown()
    print('shell: ALL PASS' if not fails else f'shell: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
