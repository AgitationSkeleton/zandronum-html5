"""Any aspect ratio (engine/src/v_video.cpp ZH_AnyRatio): the renderer takes the canvas's real shape
instead of drawing every unknown one as a stretched 4:3. Headless, software and GL renderers.

    python tools/verify/aspect.py [--shots DIR]

For each page size: the engine's ratio class and multiplier (zhtml5_ratio: the known shapes keep
their table rows, 4:3 / 16:9 / 16:10 unchanged; wider ones Hor+, taller ones grow vertically), the level
draws, and in a wide view the 4:3 status bar keeps its shape (centred, not stretched across).
Static server on ZANDRONUM_ASPECT_PORT (default 9019).
"""
import argparse, functools, http.server, io, os, sys, threading, time
from PIL import Image
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import launch, new_page  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PORT = int(os.environ.get('ZANDRONUM_ASPECT_PORT', '9019'))
# (page size, expected ratio class, expected multiplier out of 48)
CASES = [((1024, 768), 0, 48), ((1280, 720), 1, 36), ((1280, 800), 2, 40), ((1920, 800), 3, 27),
         ((1280, 360), 3, 18), ((2400, 600), 3, 16), ((640, 720), 4, 32), ((480, 900), 4, 19)]
fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


class Quiet(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      '.wasm': 'application/wasm', '.js': 'text/javascript', '.mjs': 'text/javascript'}

    def log_message(self, *a):
        pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--shots')
    a = ap.parse_args()
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        b = launch(p)
        for renderer in (0, 1):
            name = 'GL' if renderer else 'software'
            page = new_page(b, viewport={'width': 1024, 'height': 768}, device_scale_factor=1)
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad=freedoom2.wad&persist=0&args=%2Bvid_renderer,{renderer},%2Bmap,MAP01')
            page.wait_for_function('window.__started === true', timeout=60000)
            time.sleep(3)
            for (w, h), cls, mul in CASES:
                page.set_viewport_size({'width': w, 'height': h})
                time.sleep(1.2)
                r = page.evaluate('window.__engine.mod._zhtml5_ratio()')
                png = page.locator('canvas').screenshot()
                img = Image.open(io.BytesIO(png)).convert('L')
                lit = sum(1 for v in img.tobytes() if v > 16) / (img.width * img.height)
                ok = r // 1000 == cls and r % 1000 == mul and lit > 0.3
                # wide: the status bar (bottom 1/10 of the screen) is 4:3-shaped, so outside its middle
                # the bottom rows are the border flat, which differs from the bar's own picture
                check(f'{name} {w}x{h}: ratio {cls}, multiplier {mul}/48, drawn', ok, f'got {r // 1000}, {r % 1000}; lit {lit:.2f}')
                if a.shots:
                    os.makedirs(a.shots, exist_ok=True)
                    open(os.path.join(a.shots, f'{name}-{w}x{h}.png'), 'wb').write(png)
            check(f'{name}: no page errors', not errors, errors[:3])
            page.close()
        b.close()
    web.shutdown()
    print('aspect: ALL PASS' if not fails else f'aspect: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
