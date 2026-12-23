"""Local multiplayer (splitscreen), headless, through the shell: Multiplayer > Local multiplayer
(screens-local.js, main.js startLocal, src/net/local.js).

    python tools/verify/splitscreen.py [--verbose]

Fake pads only (fakepads.js), keys dispatched in the page, pointer lock stubbed (nolock.js): no real
input is ever read. Static server on ZANDRONUM_SPLIT_TEST_PORT (default 9018).

Checks: 2 players (keyboard + pad) co-op on Freedoom: Phase 2: the server and both seats come up and
join; each view is drawn in its own rectangle; each seat moves only from its own controller; the
keyboard reaches only its seat; a pad's Start opens that seat's menu only; unplugging shows that seat's
notice; Back held 2 s opens the pause screen and Quit to title stops everything. 4 players (keyboard +
3 pads, one Nintendo by its id). 3-player deathmatch on FreeDM with a bot. A seat's Quit ends the game.
"""
import argparse, functools, http.server, io, math, os, re, sys, threading, time
from PIL import Image
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import launch, new_page  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PORT = int(os.environ.get('ZANDRONUM_SPLIT_TEST_PORT', '9018'))
FAKEPADS = os.path.join(os.path.dirname(__file__), 'fakepads.js')
NIN_ID = 'Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)'
A, B, X, Y, LB, RB, LT, RT, BACK, START = range(10)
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

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


START_LOCAL = """async (local) => {
  const S = await import('/src/shell/settings.js');
  const L = await import('/src/shell/screens-local.js');
  S.update({ local: { ...S.settings.local, ...local } });
  __shell.menu.reset(__shell.S.main());
  __shell.menu.push(__shell.S.multiplayer());
  const mp = __shell.menu.items.map((i) => i.label);
  __shell.menu.push(__shell.S.local());
  const start = __shell.menu.items.find((i) => i.label === 'Start');
  start.run();
  return mp;
}"""


def statuses(page):
    return page.evaluate('__shell.local ? __shell.local.engines.map((e) => e.playerStatus()) : null')


def wait_ready(page, n, timeout=90):
    t0 = time.time()
    while time.time() - t0 < timeout:
        st = page.evaluate("""() => { const L = __shell.local; if (!L || !L.session) return null;
          return L.session.states.slice(); }""")
        if st and len(st) == n and all(s == 'connected' for s in st):
            ss = statuses(page)
            if ss and all(s and s['gamestate'] == 0 and s['health'] > 0 for s in ss):
                return True
        time.sleep(0.3)
    return False


def pad_set(page, i, axes=(0, 0, 0, 0), buttons=()):
    page.evaluate('([i, axes, b]) => __padSet(i, { axes, buttons: Object.fromEntries(b.map((k) => [k, true])) })', [i, list(axes), list(buttons)])


def moved(page, act, t=0.8):
    time.sleep(1.5)                 # (everyone at rest first: momentum, prediction)
    s0 = statuses(page)
    act(True)
    time.sleep(t)
    act(False)
    time.sleep(0.4)
    s1 = statuses(page)
    return [round(math.hypot(b['x'] - a['x'], b['y'] - a['y'])) for a, b in zip(s0, s1)]


def views_lit(page):
    """Each seat's canvas: its rectangle on the page and how much of it is lit."""
    out = []
    rects = page.evaluate('__shell.local.views.map((v) => { const r = v.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })')
    png = page.screenshot()
    img = Image.open(io.BytesIO(png)).convert('L')
    for (x, y, w, h) in rects:
        crop = img.crop((int(x) + 2, int(y) + 2, int(x + w) - 2, int(y + h) - 2))
        lit = sum(1 for v in crop.tobytes() if v > 24)
        out.append((round(x), round(y), round(w), round(h), round(lit / max(1, crop.width * crop.height), 2)))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--verbose', action='store_true')
    a = ap.parse_args()
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': 1280, 'height': 720})
        page.add_init_script(path=FAKEPADS)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: m.type == 'error' and not m.text.startswith('Failed to load resource') and errors.append(m.text))
        if a.verbose:
            page.on('console', lambda m: print('   console:', m.text[:200], flush=True))
        page.goto(f'http://127.0.0.1:{PORT}/index.html')
        page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=30000)

        # ---- 2 players: keyboard + pad, co-op on Freedoom: Phase 2
        page.evaluate('__padConnect(0)')
        mp = page.evaluate(START_LOCAL, {'players': 2, 'devices': ['kbd', 'pad0', 'pad1', 'pad2'], 'game': 'freedoom2', 'map': 'MAP01',
                                         'mode': 'coop', 'bots': 0, 'side': False})
        check('Multiplayer lists Local multiplayer', 'Local multiplayer' in mp, mp[-3:])
        ok = wait_ready(page, 2)
        check('2 players: the server and both seats come up and join the game', ok, page.evaluate('__shell.local && __shell.local.session && __shell.local.session.states'))
        if not ok:
            print(page.evaluate("__shell.local && __shell.local.session ? __shell.local.session.server.log.slice(-15) : __lastEngineLog && __lastEngineLog.slice(-10)"))
        time.sleep(1)
        srv = '\n'.join(page.evaluate('__shell.local.session.server.log'))
        check('the server saw both players join', 'Player 1 joined the game' in srv and 'Player 2 joined the game' in srv,
              [l for l in srv.split('\n') if 'joined' in l])
        lit = views_lit(page)
        check('2 views top and bottom, each the full width (as ShareDoom) and drawn', [v[:4] for v in lit] == [(0, 0, 1280, 360), (0, 360, 1280, 360)] and all(v[4] > 0.15 for v in lit), lit)

        page.evaluate('__shell.local.engines[0].focus()')
        m = moved(page, lambda down: page.keyboard.down('ArrowUp') if down else page.keyboard.up('ArrowUp'))
        check('the keyboard moves player 1 only', m[0] > 100 and m[1] < 5, m)
        m = moved(page, lambda down: pad_set(page, 0, (0, -1 if down else 0, 0, 0)))
        check('gamepad 1 moves player 2 only', m[1] > 100 and m[0] < 5, m)
        p0 = [s['pitch'] for s in statuses(page)]
        pad_set(page, 0, (0, 0, 0, -1)); time.sleep(0.4); pad_set(page, 0); time.sleep(0.3)
        p1 = [s['pitch'] for s in statuses(page)]
        dp = [round(((b_ - a_ + 180) % 360) - 180, 1) for a_, b_ in zip(p0, p1)]
        check('player 2 looks up and down with the right stick (freelook), player 1 does not move', dp[1] < -5 and abs(dp[0]) < 0.5, dp)
        page.evaluate('__shell.local.engines[1].command("centerview")')
        # the pad's Start: its seat's own menu
        pad_set(page, 0, buttons=[START]); time.sleep(0.3); pad_set(page, 0); time.sleep(0.4)
        menus = [s['menu'] for s in statuses(page)]
        check("a pad's Start opens that seat's menu only", menus == [0, 1], menus)
        pad_set(page, 0, buttons=[B]); time.sleep(0.3); pad_set(page, 0); time.sleep(0.3)
        # unplugged: the seat's notice
        page.evaluate('__padUnplug(0)')
        time.sleep(0.3)
        note = page.evaluate("[...document.querySelectorAll('.seat-notice')].map((n) => n.textContent)")
        check("unplugging shows that seat's notice", note == ['Player 2: reconnect your gamepad'], note)
        page.evaluate('__padConnect(0)')
        time.sleep(0.4)
        check('plugging it back removes the notice', page.evaluate("document.querySelectorAll('.seat-notice').length") == 0)
        # Back held: the pause screen; Quit to title
        pad_set(page, 0, buttons=[BACK]); time.sleep(2.4); pad_set(page, 0); time.sleep(0.4)
        st = page.evaluate('[__shell.state, __shell.menu.items.map((i) => i.label)]')
        check('Back held 2 s opens the pause screen', st[0] == 'paused' and 'Quit to title' in st[1], st)
        page.evaluate("__shell.menu.items.find((i) => i.label === 'Quit to title').run()")
        time.sleep(1)
        gone = page.evaluate("[__shell.state, document.querySelectorAll('#game canvas:not(.touch-layer)').length, !!__shell.local]")
        check('Quit to title stops the server and every seat (no canvases left)', gone == ['title', 0, False], gone)
        page.evaluate('__padUnplug(0)')

        # ---- 4 players: keyboard + 3 pads (pad 3 a Nintendo pad), quadrants
        page.evaluate(f'() => {{ __padConnect(0); __padConnect(1); __padConnect(2, "{NIN_ID}"); }}')
        page.evaluate(START_LOCAL, {'players': 4, 'devices': ['kbd', 'pad0', 'pad1', 'pad2'], 'game': 'freedoom2', 'map': 'MAP01', 'mode': 'coop', 'bots': 0})
        ok = wait_ready(page, 4)
        check('4 players: all four join', ok, page.evaluate('__shell.local && __shell.local.session && __shell.local.session.states'))
        time.sleep(1)
        lit = views_lit(page)
        check('4 views in quadrants, each drawn', len(lit) == 4 and sorted({(v[0] > 100, v[1] > 100) for v in lit}) == [(False, False), (False, True), (True, False), (True, True)]
              and all(v[4] > 0.1 for v in lit), lit)
        for k in range(3):
            m = moved(page, lambda down, k=k: pad_set(page, k, (0, -1 if down else 0, 0, 0)), 0.6)
            check(f'gamepad {k + 1} moves player {k + 2} only', m[k + 1] > 60 and all(v < 5 for i, v in enumerate(m) if i != k + 1), m)
            p0 = [s['pitch'] for s in statuses(page)]
            pad_set(page, k, (0, 0, 0, -1)); time.sleep(0.4); pad_set(page, k); time.sleep(0.3)
            dp = [round(((s['pitch'] - a_ + 180) % 360) - 180, 1) for a_, s in zip(p0, statuses(page))]
            check(f'player {k + 2} looks up with gamepad {k + 1} (only them)', dp[k + 1] < -5 and all(abs(v) < 0.5 for i, v in enumerate(dp) if i != k + 1), dp)
        pad_set(page, 2, buttons=[1]); time.sleep(0.3)
        bt = [int(s['buttons']) for s in statuses(page)]
        pad_set(page, 2); time.sleep(0.3)
        check("the Nintendo pad's A (by label) uses in its own seat", bt[3] & 2 and not any(x & 2 for x in bt[:3]), bt)
        # a seat's Quit ends the whole game
        page.evaluate("__shell.local.engines[2].command('quit')")
        time.sleep(1.5)
        gone = page.evaluate("[__shell.state, document.querySelectorAll('#game canvas:not(.touch-layer)').length, !!__shell.local]")
        check("one seat's Quit ends the game for all", gone == ['title', 0, False], gone)
        for k in range(3):
            page.evaluate(f'__padUnplug({k})')

        # ---- team DM: each seat on its chosen team (changeteam, as the Join menu sends it)
        page.evaluate(START_LOCAL, {'players': 2, 'devices': ['kbd', 'pad0', 'pad1', 'pad2'], 'teams': [1, 0, 'auto', 'auto'], 'game': 'freedm',
                                    'map': 'MAP01', 'mode': 'tdm', 'bots': 0, 'side': True})
        ok = wait_ready(page, 2)
        time.sleep(3)
        srv = page.evaluate('__shell.local.session.server.log')
        teams = [l for l in srv if 'team' in l.lower() and 'Player' in l]
        check('team DM: player 1 on Red, player 2 on Blue', ok and any(re.search(r'Player 1.*red', l, re.I) for l in teams)
              and any(re.search(r'Player 2.*blue', l, re.I) for l in teams), teams[:4])
        lit = views_lit(page)
        check('2 views side by side, each half the width and the full height', [v[:4] for v in lit] == [(0, 0, 640, 720), (640, 0, 640, 720)], lit)
        page.evaluate('__shell.quitToTitle()')
        time.sleep(1)

        # ---- a touch seat: its own controls in its own view (keyboard player 1, touch player 2)
        page.evaluate(START_LOCAL, {'players': 2, 'devices': ['kbd', 'touch', 'pad1', 'pad2'], 'teams': ['auto'] * 4, 'game': 'freedoom2', 'map': 'MAP01', 'mode': 'coop', 'side': False})
        ok = wait_ready(page, 2)
        check('touch seat: both join, player 2 has touch controls in its view', ok and page.evaluate(
            "!!(__shell.local.touch[1] && __shell.local.views[1].querySelector('.touch-layer') && !__shell.local.touch[0])"))
        stick = page.evaluate("""() => { const t = __shell.local.touch[1]; const k = Object.keys(t.huds).find((n) => /^(move|forward)Stick$/.test(n));
          const h = t.huds[k], r = t.canvas.getBoundingClientRect(); return k ? [k, r.left + h.x + h.w / 2, r.top + h.y + h.h / 2] : null; }""")
        def touch_drag(down):
            if not stick:
                return
            _, x, y = stick
            ev = "([type, x, y]) => __shell.local.touch[1].canvas.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, bubbles: true, cancelable: true }))"
            if down:
                page.evaluate(ev, ['pointerdown', x, y])
                for k in range(1, 7):
                    page.evaluate(ev, ['pointermove', x, y - 12 * k])
            else:
                page.evaluate(ev, ['pointerup', x, y - 72])
        m = moved(page, touch_drag)
        check('the touch stick moves player 2 only', stick and m[1] > 60 and m[0] < 5, (stick, m))
        page.evaluate('__shell.quitToTitle()')
        time.sleep(1)
        check('the touch seat\'s layer is gone with it', page.evaluate("document.querySelectorAll('#game .seat .touch-layer').length") == 0)

        # ---- LIMEWAR (shipped with the page): both join LIME01
        page.evaluate('() => __padConnect(0)')
        page.evaluate(START_LOCAL, {'players': 2, 'devices': ['kbd', 'pad0', 'pad1', 'pad2'], 'teams': ['auto'] * 4, 'game': 'limewar', 'map': 'LIME01', 'mode': 'dm', 'bots': 0, 'side': False})
        ok = wait_ready(page, 2)
        srv = page.evaluate('__shell.local ? __shell.local.session.server.log : []')
        check('LIMEWAR: both join LIME01', ok and any('limewar_zandro_v1.wad' in l for l in srv) and any('*** LIME01' in l for l in srv),
              (ok, [l for l in srv if 'limewar' in l.lower() or 'LIME' in l][:4]))
        page.evaluate('__shell.quitToTitle()')
        time.sleep(1)

        # ---- 3-player deathmatch on FreeDM with a bot (side note: views 1 wide, 2 below)
        page.evaluate('() => { __padConnect(0); __padConnect(1); }')
        page.evaluate(START_LOCAL, {'players': 3, 'devices': ['kbd', 'pad0', 'pad1', 'pad2'], 'game': 'freedm', 'map': 'MAP01', 'mode': 'dm', 'bots': 1})
        ok = wait_ready(page, 3)
        check('3-player deathmatch: all three join', ok)
        time.sleep(3)
        srv = page.evaluate('__shell.local.session.server.log')
        bots = [l for l in srv if 'entered the game' in l or ('joined' in l and 'Player' not in l)]
        check('a bot joins the deathmatch', any('Player' not in l for l in bots), bots[:5])
        lit = views_lit(page)
        check('3 views: one wide on top, two below', len(lit) == 3 and lit[0][1] == 0 and lit[1][1] > 300 and lit[2][1] > 300 and lit[1][0] < lit[2][0], lit)
        page.evaluate("__shell.quitToTitle()")
        time.sleep(1)
        check('no canvases or seats left', page.evaluate("document.querySelectorAll('#game canvas:not(.touch-layer)').length") == 0)
        check('no page errors', not errors, errors[:3])
        b.close()
    web.shutdown()
    print('splitscreen: ALL PASS' if not fails else f'splitscreen: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
