"""Gamepads in single player and the engine's menus, headless, through the shell (index.html).

    python tools/verify/gamepad.py [--verbose]

No real controller, mouse or keyboard is ever read: navigator.getGamepads is stubbed
(tools/verify/fakepads.js: __padConnect / __padSet / __padUnplug) and pointer lock and
fullscreen are stubbed (nolock.js). Static server on ZANDRONUM_PAD_PORT (default 9011).

Checks, on Freedoom: Phase 2 MAP01: the default pad binds in a fresh ini (the user's layout);
hot-plug after the start; the left stick walks (half stick slower); the right stick turns and
looks; RT fires; A, X and R3 use, LT use + run, L3 always run (ShareDoom's layout); LB/RB change weapons;
the D-pad's weapon pairs (with give all); Back opens and closes the automap; Start opens the menu
(the held Start picks nothing) and B / Start close it; a Nintendo pad by its id goes by its labels
(A use, B run, B backs out of the menu); a second pad drives the player too; unplugging lets go
of everything; an axis that never centres never moves the player.
"""
import argparse, functools, http.server, math, os, sys, threading, time
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import launch, new_page  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PORT = int(os.environ.get('ZANDRONUM_PAD_PORT', '9011'))
FAKEPADS = os.path.join(os.path.dirname(__file__), 'fakepads.js')
NIN_ID = 'Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)'

BT = dict(attack=1, use=2, jump=4, crouch=8, altattack=32, reload=64, speed=256)
# standard mapping button numbers
A, B, X, Y, LB, RB, LT, RT, BACK, START, L3, R3, UP, DOWN, LEFT, RIGHT = range(16)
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


class Pad:
    def __init__(self, page):
        self.page = page

    def connect(self, i, pid=None, axes=None):
        self.page.evaluate('([i, id, axes]) => { __padConnect(i, id); if (axes) __padSet(i, { axes }); }', [i, pid, axes])

    def set(self, i, axes=(0, 0, 0, 0), buttons=()):
        self.page.evaluate('([i, axes, b]) => __padSet(i, { axes, buttons: Object.fromEntries(b.map((k) => [k, true])) })',
                           [i, list(axes), list(buttons)])

    def unplug(self, i):
        self.page.evaluate('(i) => __padUnplug(i)', i)

    def press(self, i, button, hold=0.15, after=0.25):
        self.set(i, buttons=[button])
        time.sleep(hold)
        self.set(i)
        time.sleep(after)


def status(page):
    return page.evaluate('__shell.engine && __shell.engine.playerStatus()')


def log_since(page, n):
    return page.evaluate('(n) => __shell.engine.log.slice(n)', n)


def command_out(page, cmd, wait=0.4):
    n = page.evaluate('__shell.engine.log.length')
    page.evaluate('(c) => __shell.engine.command(c)', cmd)
    time.sleep(wait)
    return log_since(page, n)


def held_buttons(page, pad, i, buttons, t=0.3):
    """The tic's buttons (BT_*) while the pad buttons are held."""
    pad.set(i, buttons=buttons)
    time.sleep(t)
    b = int(status(page)['buttons'])
    pad.set(i)
    time.sleep(0.25)
    return b


def walked(page, pad, i, axes, t=1.0):
    s0 = status(page)
    pad.set(i, axes=axes)
    time.sleep(t)
    pad.set(i)
    time.sleep(0.4)
    s1 = status(page)
    return math.hypot(s1['x'] - s0['x'], s1['y'] - s0['y']), s0, s1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--verbose', action='store_true')
    a = ap.parse_args()
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        b = launch(p)
        page = new_page(b, viewport={'width': 960, 'height': 600})
        page.add_init_script(path=FAKEPADS)
        page.add_init_script('__padConnect(0)')       # (a pad plugged in before the page loads)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: m.type == 'error' and not m.text.startswith('Failed to load resource') and errors.append(m.text))
        if a.verbose:
            page.on('console', lambda m: print('   console:', m.text[:200], flush=True))
        page.goto(f'http://127.0.0.1:{PORT}/index.html')
        page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=30000)
        pad = Pad(page)

        # the shell's own menus with a pad (menu.js pollPads): down moves, A opens, B goes back
        time.sleep(0.3)
        pad.set(0, buttons=[DOWN]); time.sleep(0.15); pad.set(0); time.sleep(0.2)
        sel = page.evaluate('__shell.menu.sel')
        pad.press(0, A)
        title = page.evaluate('__shell.menu.screen.title')
        pad.press(0, B)
        check('shell menus: D-pad down, A opens Multiplayer, B goes back', sel == 1 and title == 'Multiplayer'
              and page.evaluate('__shell.menu.screen.logo') is True, (sel, title))
        pad.unplug(0)

        # Freedoom: Phase 2, MAP01 (a fresh ini: the default pad binds go in)
        page.evaluate("""async () => { const C = await import('/src/shell/catalog.js');
          __shell.startGame(C.iwadById('freedoom2'), { skill: 2, map: 'MAP01' }); }""")
        page.wait_for_function("__shell.engine && __shell.engine.log.some((l) => /^MAP01 - /.test(l))", timeout=90000)
        time.sleep(1.5)
        page.evaluate("__shell.engine.command('god')")
        out = command_out(page, 'bind pad_a; bind pad_x; bind rthumb; bind lthumb; bind ltrigger; bind rtrigger; bind joy1; bind joy2; bind joy3; bind joy4; bind dpadup; bind dpaddown; bind pad_start; bind use_joystick')
        binds = ' '.join(out)
        want = ['"pad_a" = "+use"', '"pad_x" = "+use"', '"rthumb" = "+use"', '"lthumb" = "toggle cl_run"',
                '"ltrigger" = "+zh_userun"', '"rtrigger" = "+attack"', '"joy1" = "+use"', '"joy2" = "+speed"', '"joy3" = "weapnext"', '"joy4" = "weapprev"',
                '"dpadup" = "slot 3"', '"dpaddown" = "zh_slotpair 5 1"', '"pad_start" = "menu_main"']
        check('default pad binds in a fresh ini (ShareDoom\'s layout)', all(w in binds for w in want), [l for l in out if '=' in l][:12])

        # hot-plug after the start
        pad.connect(0)
        time.sleep(0.4)
        full, s0, s1 = walked(page, pad, 0, (0, -1, 0, 0))
        check('hot-plugged pad: full left stick forward walks', full > 200, f'{full:.0f} units/s from {s0["x"]:.0f},{s0["y"]:.0f}')
        back, _, _ = walked(page, pad, 0, (0, 1, 0, 0))
        half, _, _ = walked(page, pad, 0, (0, -0.55, 0, 0))
        check('half stick walks slower (about half)', 0.25 * full < half < 0.75 * full, f'half {half:.0f} vs full {full:.0f}')
        walked(page, pad, 0, (0, 0.55, 0, 0))
        page.evaluate("__shell.engine.command('cl_run 0')")
        walk_off, _, _ = walked(page, pad, 0, (0, 1, 0, 0), 0.6)
        half_off, _, _ = walked(page, pad, 0, (0, -0.55, 0, 0), 0.6)
        page.evaluate("__shell.engine.command('cl_run 1')")
        check('with always run off, full stick still runs (about twice half stick: zh_padrun)', walk_off > 1.6 * half_off, f'full {walk_off:.0f} vs half {half_off:.0f}')
        right, s0, s1 = walked(page, pad, 0, (1, 0, 0, 0), 0.6)
        left, _, s2 = walked(page, pad, 0, (-1, 0, 0, 0), 0.6)
        check('left stick sideways strafes (angle unchanged)', max(left, right) > 80 and abs(s2['angle'] - s0['angle']) < 0.5, f'right {right:.0f}, left {left:.0f}')

        s0 = status(page)
        pad.set(0, axes=(0, 0, 1, 0)); time.sleep(0.5); pad.set(0); time.sleep(0.3)
        s1 = status(page)
        turned = (s0['angle'] - s1['angle']) % 360
        check('right stick right turns right', 20 < turned < 300, f'{s0["angle"]:.1f} -> {s1["angle"]:.1f}')
        s0 = status(page)
        pad.set(0, axes=(0, 0, 0, -1)); time.sleep(0.3); pad.set(0); time.sleep(0.3)
        s1 = status(page)
        check('right stick up looks up', s1['pitch'] < s0['pitch'] - 2 or (s1['pitch'] - s0['pitch']) % 360 > 180, f'{s0["pitch"]:.1f} -> {s1["pitch"]:.1f}')
        page.evaluate("__shell.engine.command('centerview')")
        time.sleep(0.2)

        # buttons through the binds
        s0 = status(page)
        pad.set(0, buttons=[RT]); time.sleep(0.8); pad.set(0); time.sleep(0.3)
        s1 = status(page)
        check('RT fires (ammo drops)', s1['ammo'] < s0['ammo'], f'{s0["ammo"]} -> {s1["ammo"]}')
        for name, btn, bits in (('A uses', A, BT['use']), ('X uses', X, BT['use']),
                                ('R3 uses', R3, BT['use']), ('LT uses and runs', LT, BT['use'] | BT['speed'])):
            got = held_buttons(page, pad, 0, [btn])
            check(f'{name}', got & bits == bits, f'buttons {got:#x}')
        check('nothing held after release', int(status(page)['buttons']) == 0, status(page)['buttons'])

        # weapons: LB/RB, the D-pad pairs
        page.evaluate("__shell.engine.command('give all')")
        time.sleep(0.5)
        slot = lambda: int(status(page)['slot'])
        wait_slot = lambda: (time.sleep(1.2), slot())[1]
        s_a = slot()
        pad.press(0, RB, after=0)
        s_b = wait_slot()
        pad.press(0, LB, after=0)
        s_c = wait_slot()
        check('RB next weapon, LB previous', s_b != s_a and s_c == s_a, (s_a, s_b, s_c))
        seq = []
        for btn in (DOWN, DOWN, LEFT, LEFT, RIGHT, RIGHT, UP):
            pad.press(0, btn, after=0)
            seq.append((wait_slot(), status(page)['weapon']))
        slots = [s for s, _ in seq]
        check('D-pad pairs: down rocket/chainsaw, left BFG/plasma, right chaingun/pistol, up shotguns',
              slots == [5, 1, 7, 6, 4, 2, 3], seq)

        # Back: the automap
        pad.press(0, BACK)
        on = status(page)['automap']
        pad.press(0, BACK)
        off = status(page)['automap']
        check('Back opens and closes the automap', on == 1 and off == 0, (on, off))

        # Start: the engine's menu; the held Start picks nothing; B closes it; Start closes it too
        pad.set(0, buttons=[START]); time.sleep(0.6)
        m_open = status(page)['menu']
        pad.set(0); time.sleep(0.3)
        m_still = status(page)['menu']
        pad.press(0, B)
        m_closed = status(page)['menu']
        pad.press(0, START)
        m_again = status(page)['menu']
        pad.press(0, DOWN)
        pad.press(0, A)              # (Options: a submenu)
        pad.press(0, B)              # back to the main menu
        m_sub = status(page)['menu']
        pad.press(0, START)          # Start: back, i.e. closed
        m_start = status(page)['menu']
        check('Start opens the menu (held: nothing picked), B closes it; A/B in and out of a submenu; Start closes it',
              m_open == 1 and m_still == 1 and m_closed == 0 and m_again == 1 and m_sub == 1 and m_start == 0,
              (m_open, m_still, m_closed, m_again, m_sub, m_start))
        pad.unplug(0)
        time.sleep(0.3)

        # a Nintendo pad (by its id): A (the right button) uses, B (the bottom one) runs, B backs out of the menu
        pad.connect(1, NIN_ID)
        time.sleep(0.3)
        j = held_buttons(page, pad, 1, [1])
        r = held_buttons(page, pad, 1, [0])
        x = held_buttons(page, pad, 1, [3])
        check('Nintendo pad by label: A uses, B runs, X does not use', j & BT['use'] and r & BT['speed'] and not r & BT['use']
              and not x & BT['use'], (hex(j), hex(r), hex(x)))
        pad.press(1, START)
        o = status(page)['menu']
        pad.press(1, 0)
        c = status(page)['menu']
        check('Nintendo pad: B (by label) backs out of the menu', o == 1 and c == 0, (o, c))

        # a second pad drives the player too; unplugging lets go of everything
        pad.connect(2)
        time.sleep(0.3)
        d2, _, _ = walked(page, pad, 2, (0, -1, 0, 0), 0.6)
        check('a second pad also drives the player', d2 > 100, f'{d2:.0f}')
        pad.set(2, axes=(0, -1, 0, 0), buttons=[RT])
        time.sleep(0.4)
        moving = int(status(page)['buttons'])
        pad.unplug(2)
        time.sleep(1.2)                 # (the walk's momentum dies down)
        s0 = status(page)
        time.sleep(0.5)
        s1 = status(page)
        check('unplugging lets go (fire released, no more walking)', moving & BT['attack'] and int(s1['buttons']) == 0
              and math.hypot(s1['x'] - s0['x'], s1['y'] - s0['y']) < 2, (hex(moving), s1['buttons']))
        pad.unplug(1)

        # an axis that never centres (a phone's sensor listed as a pad) never moves the player
        pad.connect(3, 'Sensor (Vendor: 18d1)', [1, 0.9, 0, 0])
        time.sleep(0.3)
        s0 = status(page)
        time.sleep(0.8)
        s1 = status(page)
        check('an axis that never centres never moves the player', math.hypot(s1['x'] - s0['x'], s1['y'] - s0['y']) < 2,
              f'{s0["x"]:.0f},{s0["y"]:.0f} -> {s1["x"]:.0f},{s1["y"]:.0f}')
        pad.unplug(3)

        page.evaluate("__shell.engine.command('quit')")
        page.wait_for_function("__shell.state === 'title'", timeout=15000)
        check('quitting comes back to the title', page.evaluate('__shell.state') == 'title')
        check('no page errors', not errors, errors[:3])
        b.close()
    web.shutdown()
    print('gamepad: ALL PASS' if not fails else f'gamepad: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
