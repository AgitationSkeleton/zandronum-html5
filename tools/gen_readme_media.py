"""The README's pictures (docs/media/): the title logo and the screenshots.

    python tools/gen_readme_media.py [scene ...]
    python tools/gen_readme_media.py --list

Needs dist/engine/ (tools/build_engine.ps1) and Playwright. Everything runs in headless Chromium
through tools/verify/browser.py (nolock.js: no pointer lock, keyboard lock or full screen ever
reaches the machine; no gamepads). Static server on ZANDRONUM_MEDIA_PORT (default 8987).

Only Freedoom, FreeDM and LIMEWAR are shown, with the Doom 1 look off and the Freedoom theme and
title, so no id Software art from doom1.wad ends up in the pictures. LIMEWAR is the file as
published (wads/), as the public repository ships it.

The title (zandronum-title.png, zandronum-title@2x.png) is the shell's own logo, the main menu's
theme.js bigText('Zandronum HTML5', { color: 'green' }), on a transparent background, scaled up by
whole pixels. It is drawn in the Freedoom theme's font (DBIGFONT from freedoom2.wad, BSD license),
not the Doom theme's, which is cut from the menu pictures of doom1.wad (id Software's shareware).
"""
import argparse, base64, functools, http.server, io, json, os, sys, threading, time, urllib.parse
from PIL import Image
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(HERE, 'verify'))
from browser import launch, new_page  # noqa: E402

PORT = int(os.environ.get('ZANDRONUM_MEDIA_PORT', '8987'))
OUT = os.path.join(ROOT, 'docs', 'media')
DESKTOP = dict(viewport={'width': 1280, 'height': 720})
SETTINGS = {'theme': 'freedoom', 'titleIwad': 'freedoom2', 'doom1Overlay': False, 'playerName': 'Vio',
            'music': False, 'uiSounds': False}
LIMEWAR = '/wads/limewar_zandro_v1.wad'


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


def save_png(png_bytes, name, colors=256):
    im = Image.open(io.BytesIO(png_bytes)).convert('RGB')
    q = im.quantize(colors=colors, method=Image.Quantize.MEDIANCUT)
    q.save(os.path.join(OUT, name), optimize=True)
    print('wrote', name, os.path.getsize(os.path.join(OUT, name)) // 1024, 'KB')


def shell_page(b):
    page = new_page(b, **DESKTOP)
    page.add_init_script(f"localStorage.setItem('zandronum-html5:settings', {json.dumps(json.dumps(SETTINGS))});")
    page.goto(f'http://127.0.0.1:{PORT}/index.html')
    page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=60000)
    time.sleep(1.5)
    return page


def title(b):
    page = shell_page(b)
    data = page.evaluate("""async () => {
      const T = await import('/src/shell/theme.js');
      const t = await T.loadTheme('freedoom');
      const c = t.bigText('Zandronum HTML5', { color: 'green' });
      return c.toDataURL('image/png'); }""")
    page.close()
    im = Image.open(io.BytesIO(base64.b64decode(data.split(',', 1)[1]))).convert('RGBA')
    for scale, name in ((3, 'zandronum-title.png'), (6, 'zandronum-title@2x.png')):
        im.resize((im.width * scale, im.height * scale), Image.NEAREST).save(os.path.join(OUT, name), optimize=True)
        print('wrote', name, im.width * scale, 'x', im.height * scale)


def menus(b):
    page = shell_page(b)
    save_png(page.screenshot(), 'menu-main.png')
    page.evaluate("() => __shell.menu.push(__shell.S.singleplayer())")
    time.sleep(1)
    save_png(page.screenshot(), 'menu-singleplayer.png')
    page.close()


def engine_shot(b, name, iwad, files, args, wait=6):
    page = new_page(b, **DESKTOP)
    q = f'iwad={iwad}' + ''.join(f'&file={f}' for f in files) + '&persist=0&args=' + ','.join(urllib.parse.quote(x, safe='') for x in args)
    page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?{q}')
    page.wait_for_function('window.__started === true', timeout=240000)
    err = page.evaluate('window.__startError || null')
    if err:
        raise SystemExit(f'{name}: {err}')
    t0 = time.time()
    while time.time() - t0 < 120 and not page.evaluate("(window.__engineLog || []).some((l) => l.startsWith('Resolution:'))"):
        time.sleep(0.5)
    time.sleep(wait)
    save_png(page.screenshot(), name)
    page.close()


SCENES = {
    'title': title,
    'menus': menus,
    'freedoom2': lambda b: engine_shot(b, 'play-freedoom2.png', 'freedoom2.wad', [], ['+vid_renderer', '1', '+map', 'MAP01', '+hud_althud', '0']),
    'freedoom1': lambda b: engine_shot(b, 'play-freedoom1.png', 'freedoom1.wad', [], ['+vid_renderer', '0', '+map', 'E1M1']),
    'limewar': lambda b: engine_shot(b, 'play-limewar.png', 'freedoom2.wad', [LIMEWAR], ['+vid_renderer', '1', '+map', 'LIME08']),
    'freedm': lambda b: engine_shot(b, 'play-freedm.png', 'freedm.wad', [], ['+vid_renderer', '1', '+deathmatch', '1', '+map', 'MAP01']),
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('scenes', nargs='*')
    ap.add_argument('--list', action='store_true')
    a = ap.parse_args()
    if a.list:
        print('\n'.join(SCENES))
        return
    os.makedirs(OUT, exist_ok=True)
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        b = launch(p)
        for s in a.scenes or SCENES:
            SCENES[s](b)
        b.close()
    web.shutdown()


if __name__ == '__main__':
    main()
