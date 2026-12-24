"""The scaled status bar's sides, headless: the border flat beside the bar meets it, with no column
left undrawn between them (those columns kept whatever was drawn there before: lines down the bar's
sides, black here, yellow or anything else in a browser that keeps the last frame's pixels).

The side fill was placed at whole 48ths of the width (BaseRatioSizes' width multiplier: 17:10's 37
for 37.6, an any-ratio screen's rounded 64/aspect) while the bar is drawn at 960/BaseRatioSizes[][0]
of it, so on most window shapes a gap of up to several pixels was left (shared_sbar.cpp,
RefreshBackground). Freedoom: Phase 2 MAP01 at window sizes whose multiplier rounds up (the gap side;
the engine without the fix leaves 1 to 8 columns), 17:10 (rounded down in stock Zandronum too: the
fill reaches under the bar, no gap) and the exact 16:10 and 16:9: in the bar's rows, no column near
the bar's sides may be black from the bar's top to the bottom.

    python tools/verify/sbaredges.py

Static server on ZANDRONUM_SBAR_PORT (default 8994). Headless only.
"""
import functools, http.server, io, os, sys, threading, time
from playwright.sync_api import sync_playwright
from PIL import Image

sys.path.insert(0, os.path.dirname(__file__))
from mods import NOLOCK, RUN, Quiet, ROOT  # noqa: E402

PORT = int(os.environ.get('ZANDRONUM_SBAR_PORT', '8994'))
ROOT = os.environ.get('ZANDRONUM_SBAR_ROOT', ROOT)      # (another checkout: its engine, e.g. one without the fix)
# 1000x713, 1855x1000, 1200x560: any-ratio screens whose 64/aspect rounds up (the gap side);
# 1020x600: 17:10; 1000x625: 16:10; 1280x720: 16:9 (no gap before either)
SIZES = [(1000, 713), (1855, 1000), (1200, 560), (1020, 600), (1000, 625), (1280, 720)]
fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


def black_columns(png):
    im = Image.open(io.BytesIO(png)).convert('RGB')
    w, h = im.size
    px = im.load()
    rows = range(int(h - h * 0.15), h - 4)       # the bar's rows (32 of 200), less the border's bottom line
    edge = list(range(0, int(w * 0.2))) + list(range(int(w * 0.8), w))
    return [x for x in edge if all(sum(px[x, y]) < 12 for y in rows)]


def main():
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True, args=['--autoplay-policy=no-user-gesture-required'])
        for (w, h) in SIZES:
            page = b.new_page(viewport={'width': w, 'height': h})
            page.add_init_script(NOLOCK)
            page.goto(f'http://127.0.0.1:{PORT}/index.html')
            page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=120000)
            time.sleep(1)
            # full video (software WebGL's Auto is Light: no wider than 960, scaled up in the screenshot)
            page.evaluate("(async () => (await import('/src/input/touchsettings.js')).updateTouch({ videoQuality: 'full' }))()")
            r = page.evaluate(RUN, [['Freedoom: Phase 2', 2], 4000])
            size = page.evaluate("(() => { const c = __shell.engine.canvas; return [c.width, c.height]; })()")
            cols = black_columns(page.screenshot())
            same = abs(size[0] - w) < 4 and size[1] == h      # (the engine's width: a multiple of 4)
            check(f'{w}x{h} (engine {size[0]}x{size[1]}): the side fill meets the status bar (no undrawn column beside it)', not cols and same, (cols[:12], r.get('error')))
            page.close()
        b.close()
    web.shutdown()
    print('sbaredges: ALL PASS' if not fails else f'sbaredges: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
