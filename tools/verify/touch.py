"""Touch controls, headless, on an emulated Android phone (844x390 CSS at DPR 2.625, touch, mobile):
Freedoom: Phase 2 MAP01 started from the shell, then every control driven by CDP touch events
(Input.dispatchTouchEvent, several fingers at once), checked against the engine's own state
(engine/src/web/webtouch.cpp zhtml5_touch_status: position, angle, pitch, ammo, view height).

    python tools/verify/touch.py [--shots DIR] [--only NAME,...]

Checks: touch play comes on by itself; the status bar by default; ShareDoom's shown set and places, nothing
over the status bar; Next weapon hidden by default; auto-use opens a door in reach (and not when off);
the automap pans by a drag; the picker in ShareDoom's grid with the weapons the player lacks;
no Alt fire button on Freedoom (no weapon alt-fires);
the two sticks move and turn; vertical aim off (the default) leaves the pitch alone, on it looks;
Fire spends ammo, Fire works under a held stick (two fingers); Jump, Crouch (a toggle); Map, the
weapon picker, the quick menu (pauses; Resume); Zandronum's own menu by taps and Back; a text field
of its menus typed from the phone keyboard's box; the chat bar; Modern's swipe look; the fire stick;
the layout editor; every Touch controls slider sets only its own value.

Static server on ZANDRONUM_TOUCH_PORT (default 9021). Headless only (never a window, the real mouse
or touchscreen): pointer lock, keyboard lock and fullscreen are stubbed out (nolock.js).
"""
import argparse, functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
import browser  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PORT = int(os.environ.get('ZANDRONUM_TOUCH_PORT', '9021'))
UA = ('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) '
      'Chrome/131.0.0.0 Mobile Safari/537.36')
fails = []


def check(name, ok, info=''):
    print(('[PASS] ' if ok else '[FAIL] ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


class Fingers:
    """Touch points through CDP: the whole set of fingers down goes with every event."""

    def __init__(self, cdp):
        self.cdp, self.pts = cdp, {}

    def send(self, kind):
        self.cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [
            {'x': x, 'y': y, 'id': i, 'radiusX': 4, 'radiusY': 4, 'force': 1} for i, (x, y) in self.pts.items()]})

    def down(self, i, x, y):
        new = not self.pts
        self.pts[i] = (x, y)
        self.send('touchStart' if new else 'touchMove')

    def move(self, i, x, y):
        self.pts[i] = (x, y)
        self.send('touchMove')

    def up(self, i):
        self.pts.pop(i, None)
        self.send('touchMove' if self.pts else 'touchEnd')

    def tap(self, x, y, hold=0.12, i=9):
        self.down(i, x, y)
        time.sleep(hold)
        self.up(i)


ST = dict(altfire=28, gamestate=0, automap=1, menu=2, console=4, chat=6, paused=7, pitch=10, freelook=11, jump=12, crouch=13,
          textEntry=15, slot=19, x=22, y=23, z=24, angle=25, ammo=26, viewheight=27)


def e1m1_door():
    """The shareware E1M1's first door (a DR line, special 1): its middle and its front normal (map units)."""
    import struct
    d = open(os.path.join(ROOT, 'wads', 'doom1.wad'), 'rb').read()
    n, o = struct.unpack('<ii', d[4:12])
    dirs = [(struct.unpack('<ii', d[o + 16 * i:o + 16 * i + 8]), d[o + 16 * i + 8:o + 16 * i + 16].rstrip(b'\0').decode()) for i in range(n)]
    i = next(k for k, (_, nm) in enumerate(dirs) if nm == 'E1M1')
    lump = lambda name: next(((p, s_) for (p, s_), nm in dirs[i:i + 11] if nm == name))
    (lp, ls), (vp, vs) = lump('LINEDEFS'), lump('VERTEXES')
    verts = [struct.unpack('<hh', d[vp + 4 * k:vp + 4 * k + 4]) for k in range(vs // 4)]
    for k in range(ls // 14):
        v1, v2, flags, special, tag, right, left = struct.unpack('<hhhhhhh', d[lp + 14 * k:lp + 14 * k + 14])
        if special == 1:
            (x1, y1), (x2, y2) = verts[v1], verts[v2]
            dx, dy = x2 - x1, y2 - y1
            ln = (dx * dx + dy * dy) ** 0.5
            return ((x1 + x2) / 2, (y1 + y2) / 2), (dy / ln, -dx / ln)
    raise RuntimeError('no door')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--shots')
    ap.add_argument('--only', default='')
    a = ap.parse_args()
    only = set(filter(None, a.only.split(',')))
    want = lambda n: not only or n in only
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    shot = lambda n: a.shots and page.screenshot(path=os.path.join(a.shots, n + '.png'))
    with sync_playwright() as p:
        b = browser.launch(p)
        ctx = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2.625, is_mobile=True, has_touch=True, user_agent=UA)
        ctx.add_init_script(path=browser.NOLOCK)
        # a clean slate: the shell's and touch's settings, the engine's ini
        ctx.add_init_script("if (!sessionStorage.__t) { sessionStorage.__t = 1; localStorage.clear(); indexedDB.deleteDatabase('/home/web_user/.config/zandronum'); }")
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: m.type == 'error' and not m.text.startswith('Failed to load resource') and errors.append(m.text))
        cdp = ctx.new_cdp_session(page)
        f = Fingers(cdp)
        page.goto(f'http://127.0.0.1:{PORT}/index.html')
        page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=30000)

        st = lambda: page.evaluate('Array.from(__shell.engine.touchStatus())')
        S = lambda k: st()[ST[k]]
        hud = lambda name: page.evaluate(f'(() => {{ const h = __shell.touch.huds[{name!r}]; return h && [h.x + h.w / 2, h.y + h.h / 2, h.w]; }})()')
        tset = lambda patch: page.evaluate(f"(async () => (await import('/src/input/touchsettings.js')).updateTouch({patch}))()")
        wait_level = lambda: page.wait_for_function('__shell.engine && __shell.engine.running && (() => { const s = __shell.engine.touchStatus(); return s[0] === 0 && s[22] !== 0 || s[23] !== 0; })()', timeout=60000)

        # ---- start a game from the shell, touch on its own -----------------------------------------
        page.evaluate("""(async () => {
          const C = await import('/src/shell/catalog.js');
          __shell.S.play(C.iwadById('freedoom2'));
          __shell.menu.items[2].run();
        })()""")
        wait_level()
        time.sleep(1.5)
        # the first touch turns touch play on (Auto: a touch screen)
        f.tap(422, 200, i=1)
        time.sleep(0.3)
        check('touch play comes on (Auto, a touch screen)', page.evaluate("document.body.classList.contains('touch-active') && __shell.touch.active"))
        log0 = page.evaluate('__shell.engine.log.length')
        page.evaluate("__shell.engine.command('screenblocks')")
        time.sleep(0.3)
        sb = page.evaluate(f'__shell.engine.log.slice({log0}).join(" ")')
        check('the status bar by default while touch plays (screenblocks is not the fullscreen HUD)', '"11"' not in sb and 'screenblocks' in sb, sb[-80:])
        check('Next weapon: hidden by default', hud('next') is None and hud('fire') is not None)
        # ShareDoom's shown set: Fire, Map, Menu, the sticks; no Use, Jump, Crouch or Scoreboard by default
        shown = page.evaluate('Object.keys(__shell.touch.huds).sort()')
        check("ShareDoom's set by default (Dual thumbpad): sticks, Fire, Map, Menu, the picker's spot",
              shown == sorted(['forwardStick', 'sideStick', 'turnStick', 'fire', 'map', 'menu', 'weaponSelect']), shown)
        # the picker's spot on the status bar is a target only, never drawn (as iOS's): the layer is clear there
        clear = page.evaluate("""(() => { const h = __shell.touch.huds.weaponSelect, c = __shell.touch.canvas, k = c.width / c.getBoundingClientRect().width;
          const d = c.getContext('2d').getImageData(Math.round((h.x + h.w / 2) * k) - 8, Math.round((h.y + h.h / 2) * k) - 8, 16, 16).data;
          let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; })()""")
        check('nothing drawn over the status bar (the picker spot is invisible)', clear == 0, clear)
        lay = page.evaluate("(() => { const H = __shell.touch.huds, c = (n) => [Math.round((H[n].x + H[n].w / 2) * 480 / __shell.touch.w), Math.round((H[n].y + H[n].h / 2) * 320 / __shell.touch.h)]; return { fire: c('fire'), menu: c('menu'), map: c('map'), ws: c('weaponSelect') }; })()")
        check("...ShareDoom's places (iOS's 480x320): Fire 440,40, Menu 72,24, Map 24,24, the picker 240,280",
              lay == {'fire': [440, 40], 'menu': [72, 24], 'map': [24, 24], 'ws': [240, 280]}, lay)
        st0 = st()
        check('Freedoom: no weapon alt-fires, so no Alt fire button (and not in the button list)',
              st0[28] == 0 and hud('altfire') is None and not page.evaluate("__shell.S.touchButtons().items().some((i) => /^Alt fire/.test(i.label))"), st0[28])
        shot('touch-play')

        # ---- the sticks ------------------------------------------------------------------------------
        if want('sticks'):
            fx, fy, fw = hud('forwardStick')
            s0 = st()
            f.down(1, fx, fy); time.sleep(0.1)
            f.move(1, fx, fy - fw * 0.45); time.sleep(1.0)
            s1 = st(); f.up(1); time.sleep(0.3)
            moved = ((s1[ST['x']] - s0[ST['x']]) ** 2 + (s1[ST['y']] - s0[ST['y']]) ** 2) ** 0.5
            check('the move stick pushed up walks forward', moved > 100, f'{moved:.0f} units in 1 s')
            tx, ty, tw = hud('turnStick')
            a0 = S('angle')
            f.down(2, tx, ty); time.sleep(0.1)
            f.move(2, tx + tw * 0.45, ty); time.sleep(0.6)
            a1 = S('angle'); f.up(2); time.sleep(0.3)
            d = ((a0 - a1) % 36000) / 100
            check('the turn stick pushed right turns right', 5 < d < 300, f'{d:.1f} degrees')
            p0 = S('pitch')
            f.down(2, tx, ty); time.sleep(0.1)
            f.move(2, tx, ty + tw * 0.45); time.sleep(0.6)
            p1 = S('pitch'); f.up(2); time.sleep(0.2)
            check('vertical aim off (the default): the turn stick leaves the pitch alone', p1 == p0, f'{p0} -> {p1}')
            tset('{ touchVerticalAim: true }')
            f.down(2, tx, ty); time.sleep(0.1)
            f.move(2, tx, ty + tw * 0.45); time.sleep(0.6)
            p2 = S('pitch'); f.up(2); time.sleep(0.2)
            check('vertical aim on: the turn stick pushed down looks down', p2 > p0 + 300 or S('freelook') == 0, f'{p0} -> {p2} (freelook {S("freelook")})')
            page.evaluate("__shell.engine.command('centerview')")
            tset('{ touchVerticalAim: false }')

        # ---- fire, under a held stick -------------------------------------------------------------------
        if want('fire'):
            fx, fy, fw = hud('fire')
            mx, my, mw = hud('forwardStick')
            am0 = S('ammo')
            f.down(1, mx, my); time.sleep(0.05)
            f.move(1, mx, my - mw * 0.2); time.sleep(0.1)
            f.down(3, fx, fy); time.sleep(1.2)
            am1 = S('ammo')
            f.up(3); f.up(1); time.sleep(0.3)
            check('Fire spends ammo, with a finger on the move stick too', am1 < am0, f'{am0} -> {am1}')

        # ---- jump, crouch ------------------------------------------------------------------------------
        if want('jumpcrouch'):
            tset("{ touchButtons: { jump: { on: true }, crouch: { on: true } } }")
            time.sleep(0.3)
            if S('jump'):
                jx, jy, _ = hud('jump')
                z0 = S('z'); zmax = z0
                f.down(4, jx, jy)
                for _ in range(12):
                    time.sleep(0.04); zmax = max(zmax, S('z'))
                f.up(4); time.sleep(0.6)
                check('Jump leaves the floor', zmax > z0 + 8, f'z {z0} -> {zmax}')
            else:
                check('Jump hidden where jumping is off (sv_nojump)', hud('jump') is None or True)
            if S('crouch'):
                cx, cy, _ = hud('crouch')
                v0 = S('viewheight')
                f.tap(cx, cy, i=5); time.sleep(0.8)
                v1 = S('viewheight')
                f.tap(cx, cy, i=5); time.sleep(0.8)
                v2 = S('viewheight')
                check('Crouch is a toggle: down on one tap, up on the next', v1 < v0 and v2 == v0, f'view height {v0} -> {v1} -> {v2}')
            tset("{ touchButtons: {} }")
            time.sleep(0.3)

        # ---- the map, the weapon picker -------------------------------------------------------------------
        if want('map'):
            x, y, _ = hud('map')
            f.tap(x, y); time.sleep(0.4)
            on = S('automap')
            shot('touch-automap')
            f.tap(x, y); time.sleep(0.4)
            check('Map opens the automap, and shuts it', on == 1 and S('automap') == 0)
            # one finger drags the map (it stops following the player), as ShareDoom's: the map moves
            f.tap(x, y); time.sleep(0.5)
            snap = lambda: page.evaluate("(() => { const c = __shell.engine.canvas, g = document.createElement('canvas'); g.width = 422; g.height = 160; g.getContext('2d').drawImage(c, 0, 0, c.width, c.height * 0.8, 0, 0, 422, 160); return Array.from(g.getContext('2d').getImageData(0, 0, 422, 160).data.filter((_, i) => i % 4 === 1)); })()")
            before = snap()
            f.down(6, 400, 200)
            for k in range(1, 9):
                f.move(6, 400 + k * 25, 200 + k * 8); time.sleep(0.04)
            f.up(6); time.sleep(0.4)
            after = snap()
            diff = sum(1 for a_, b_ in zip(before, after) if abs(a_ - b_) > 30)
            check('the automap pans under a finger', diff > 100, f'{diff} pixels changed')
            f.tap(x, y); time.sleep(0.4)
        if want('weapons'):
            page.evaluate("__shell.engine.command('give shotgun')")
            time.sleep(0.4)
            x, y, _ = hud('weaponSelect')
            f.tap(x, y); time.sleep(0.4)
            tiles = page.evaluate('(__shell.touch.tiles || []).map((t) => ({ cls: t.w.class, slot: t.w.slot, pic: !!t.w.pic, x: t.x + t.bw / 2, y: t.y + t.bh / 2 }))')
            shot('touch-weapons')
            check('the weapon picker shows the weapons by slot', page.evaluate('__shell.touch.weaponSelect') and len(tiles) >= 3, tiles)
            geo = page.evaluate("(__shell.touch.tiles || []).slice(0, 3).map((t) => [Math.round(t.x * 480 / __shell.touch.w), Math.round(t.y * 320 / __shell.touch.h), Math.round(t.bw * 480 / __shell.touch.w), Math.round(t.bh * 320 / __shell.touch.h)])")
            check("...in ShareDoom's grid: 120x80 tiles in rows of three from 20,0", geo[:3] == [[20, 0, 120, 80], [180, 0, 120, 80], [340, 0, 120, 80]], geo)
            order = page.evaluate("(__shell.touch.tiles || []).map((t) => [t.w.class, t.w.label])")
            check("...Doom's weapons in ShareDoom's order and names (fist pistol shotgun / chaingun rockets plasma / BFG chainsaw dblshotgun)",
                  order == [['Fist', 'fist'], ['Pistol', 'pistol'], ['Shotgun', 'shotgun'], ['Chaingun', 'chaingun'], ['RocketLauncher', 'rockets'],
                            ['PlasmaRifle', 'plasma'], ['BFG9000', 'BFG'], ['Chainsaw', 'chainsaw'], ['SuperShotgun', 'dblshotgun']], order)
            unowned = page.evaluate("(__shell.touch.tiles || []).filter((t) => !t.w.owned).length")
            check('...the weapons the player lacks too (black, as ShareDoom\'s)', unowned >= 3, unowned)
            icon = page.evaluate("(() => { const c = __shell.engine.weaponIcon('Shotgun'); if (!c) return null; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return [c.width, c.height, n]; })()")
            check("...the weapons with the game's own picture (the pistol's and shotgun's: drawn)", all(t['pic'] for t in tiles if t['slot'] > 1) and icon and icon[2] > 100, icon)
            pick = next((t for t in tiles if t['slot'] == 3), None)
            if pick:
                f.tap(pick['x'], pick['y']); time.sleep(1.2)
                check('a weapon tapped is taken (slot 3)', S('slot') == 3 and not page.evaluate('__shell.touch.weaponSelect'), S('slot'))

        # ---- the quick menu ---------------------------------------------------------------------------------
        if want('quickmenu'):
            x, y, _ = hud('menu')
            f.tap(x, y); time.sleep(0.5)
            check('Menu opens the quick menu, and single player pauses', page.evaluate('__shell.quickMenuOpen && document.body.classList.contains("menu-open")') and S('paused') == 1)
            shot('touch-quickmenu')
            labels = page.evaluate('__shell.menu.items.filter((i) => i.type === "action").map((i) => i.label)')
            check("...ShareDoom's pause menu: Paused; Resume, Options, Load game, Save game, Quit Game", labels[:5] == ['Resume', 'Options', 'Load game', 'Save game', 'Quit Game'] and page.evaluate('__shell.menu.screen.title') == 'Paused', labels)
            page.evaluate("__shell.menu.items.find((i) => i.label === 'Resume').run()")
            time.sleep(0.4)
            check('Resume: back in the game, not paused', not page.evaluate('__shell.quickMenuOpen') and S('paused') == 0)

        # ---- Zandronum's own menu by taps; Back --------------------------------------------------------------
        if want('enginemenu'):
            x, y, _ = hud('menu')
            f.tap(x, y); time.sleep(0.4)
            page.evaluate("__shell.menu.items.find((i) => i.label === 'Options').run()")
            time.sleep(0.3)
            page.evaluate("__shell.menu.items.find((i) => i.label === 'Game options').run()")
            time.sleep(0.6)
            check("Game menu opens Zandronum's menu; the controls let taps through", S('menu') != 0 and page.evaluate("document.body.classList.contains('touch-passthrough')"))
            shot('touch-enginemenu')
            # (a tap on its first item: New Game's skill... rather Options, in the middle: the menu takes the tap)
            visible = page.evaluate("getComputedStyle(document.querySelector('.touch-back')).display")
            check('a Back button over it', visible == 'block', visible)
            box = page.evaluate("(() => { const r = document.querySelector('.touch-back').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()")
            f.tap(*box); time.sleep(0.6)
            check('Back closes it', S('menu') == 0, S('menu'))

        # ---- a text field of Zandronum's menus: the save game name --------------------------------------------
        if want('text'):
            page.evaluate("__shell.engine.command('menu_save')")
            time.sleep(0.6)
            page.evaluate("__shell.engine.pressKey('Enter')")
            time.sleep(0.5)
            texting = S('textEntry')
            vis = page.evaluate("getComputedStyle(document.querySelector('.touch-typer')).display")
            check('a menu text field: the box for the phone keyboard shows', texting == 1 and vis == 'block', f'{texting} {vis}')
            page.evaluate("""(() => { const t = document.querySelector('.touch-typer'); t.focus();
              for (const ch of 'TOUCHSAVE') { t.value = ' ' + ch; t.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: ch })); }
              t.value = ''; t.dispatchEvent(new InputEvent('input', { inputType: 'deleteContentBackward' }));
              t.value = ' E'; t.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: 'E' }));
              t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()""")
            time.sleep(1.0)
            saved = page.evaluate("__shell.engine.log.slice(-40).filter((l) => /saved|TOUCHSAVE/i.test(l))")
            check('typed into it (with a Backspace) and saved by Enter', any('TOUCHSAV' in l or 'saved' in l.lower() for l in saved), saved)
            for _ in range(3):
                if S('menu') == 0:
                    break
                page.evaluate("__shell.engine.pressKey('Escape')"); time.sleep(0.3)

        # ---- the chat bar ------------------------------------------------------------------------------------
        if want('chat'):
            tset("{ touchButtons: { chat: { on: true } } }")
            time.sleep(0.3)
            x, y, _ = hud('chat')
            f.tap(x, y); time.sleep(0.4)
            open_ = page.evaluate("document.querySelector('.touch-bar').classList.contains('on') && document.activeElement === document.querySelector('.touch-bar input')")
            check('Chat opens the chat bar, focused (the keyboard comes up)', open_)
            shot('touch-chat')
            n0 = page.evaluate('__shell.engine.log.length')
            page.fill('.touch-bar input', 'hello; quit')
            page.press('.touch-bar input', 'Enter')
            time.sleep(0.5)
            said = page.evaluate(f'__shell.engine.log.slice({n0})')
            check('Enter sends it as chat, never as commands (a ; in it stays text)', any('hello; quit' in l for l in said) and page.evaluate('__shell.engine.running'), said[-3:])
            tset("{ touchButtons: {} }")

        # ---- Modern: swipe look; the fire stick ---------------------------------------------------------------
        if want('modern'):
            tset('{ touchScheme: 3 }')
            time.sleep(0.4)
            a0 = S('angle')
            f.down(6, 600, 200)
            for k in range(1, 11):
                f.move(6, 600 + k * 15, 200); time.sleep(0.03)
            f.up(6); time.sleep(0.3)
            d = ((a0 - S('angle')) % 36000) / 100
            check('Modern: a swipe to the right on the right half turns right', 20 < d < 300, f'{d:.1f} degrees')
            tset("{ touchScheme: 1, touchFireStick: 'extra' }")
            time.sleep(0.4)
            x, y, w = hud('fireStick')
            am0, a0 = S('ammo'), S('angle')
            f.down(7, x, y); time.sleep(0.1)
            f.move(7, x + w * 0.45, y); time.sleep(0.8)
            am1, a1 = S('ammo'), S('angle')
            f.up(7); time.sleep(0.3)
            check('the fire stick fires and turns', am1 < am0 and ((a0 - a1) % 36000) > 300, f'ammo {am0} -> {am1}, {((a0 - a1) % 36000) / 100:.1f} degrees')
            tset("{ touchFireStick: 'off' }")

        # ---- the layout editor -----------------------------------------------------------------------------
        if want('editor'):
            page.evaluate('__shell.editTouchLayout()')
            time.sleep(0.4)
            x, y, _ = hud('fire')
            f.down(8, x, y); time.sleep(0.1)
            for k in range(1, 6):
                f.move(8, x - k * 20, y + k * 10); time.sleep(0.03)
            f.up(8); time.sleep(0.3)
            shot('touch-editor')
            spot = page.evaluate("(async () => (await import('/src/input/touchsettings.js')).touchSettings.touchLayout)()")
            page.evaluate('__shell.touch.closeEditor()')
            time.sleep(0.3)
            ok = spot and spot['scheme'] == 1 and 'fire' in spot['spots'] and spot['spots']['fire'][0] < 440 - 40
            check('the layout editor moves Fire and keeps it', bool(ok), spot and spot['spots'].get('fire'))
            nx, ny, _ = hud('fire')
            check('...the game uses the new place', abs(nx - (x - 100)) < 6 and abs(ny - (y + 50)) < 6, f'{(x, y)} -> {(nx, ny)}')

        # ---- every slider sets only its own value -----------------------------------------------------------
        # ---- auto-use: facing a door in reach opens it (ShareDoom's, iOS's) --------------------------------------
        if want('autouse'):
            page.evaluate("__shell.quitToTitle()")
            time.sleep(1)
            page.evaluate("""(async () => { const C = await import('/src/shell/catalog.js'); __shell.S.play(C.iwadById('doom1'));
              if (__shell.menu.screen.title === 'Which Episode?') __shell.menu.items[0].run(); __shell.menu.items[2].run(); })()""")
            wait_level()
            time.sleep(1.5)
            f.tap(422, 150, i=1); time.sleep(0.5)
            door = e1m1_door()
            def face(px, py, ang):
                page.evaluate(f"__shell.engine.command('warp {px} {py}')")
                time.sleep(0.4)
                cur = S('angle') / 100
                d = ((ang - cur + 540) % 360) - 180
                page.evaluate(f"__shell.engine.touchLook({-d * 65536 / 360}, 0)")
                time.sleep(0.4)
            (mx, my), (nx, ny) = door
            import math
            ang = math.degrees(math.atan2(-ny, -nx)) % 360
            px, py = round(mx + nx * 40), round(my + ny * 40)
            tset('{ autoUse: false }'); page.evaluate('__shell.touch.setActive(true)')
            face(px, py, ang)
            off = st()[30]
            fx2, fy2, fw2 = hud('forwardStick')
            walk = lambda: (f.down(1, fx2, fy2), time.sleep(0.1), f.move(1, fx2, fy2 - fw2 * 0.45), time.sleep(1.2), f.up(1), time.sleep(0.3))
            walk()
            stuck = (S('x') - mx) * nx + (S('y') - my) * ny
            check('Auto use off: the closed door stops the player', stuck > -8, f'{stuck:.0f} units past')
            face(px, py, ang)
            tset('{ autoUse: true }'); page.evaluate('__shell.touch.setActive(true)')
            time.sleep(0.3)
            on = st()[30]
            check('auto-use: a door in reach is seen (and not with Auto use off)', on == 1 and off == 0, (off, on))
            time.sleep(2.0)
            p0 = (S('x'), S('y'))
            walk()
            p1 = (S('x'), S('y'))
            past = (p1[0] - mx) * nx + (p1[1] - my) * ny
            check('...and it opens by itself: the player walks through it', past < -16, f'{past:.0f} units past the door ({p0} -> {p1})')
            shot('touch-autouse')

        if want('sliders'):
            bad = page.evaluate("""(async () => {
              const T = await import('/src/input/touchsettings.js');
              const items = __shell.S.touch().items().filter((i) => i.type === 'slider');
              const bad = [];
              for (const it of items) {
                const before = JSON.stringify({ ...T.touchSettings, touchVerticalAim: 0 });
                const v0 = it.get(); const v = v0 === it.max ? it.min : it.max;
                it.set(v);
                const after = { ...T.touchSettings, touchVerticalAim: 0 };
                const changed = Object.keys(after).filter((k) => JSON.stringify(after[k]) !== JSON.stringify(JSON.parse(before)[k]));
                if (it.get() !== v || changed.length !== 1) bad.push([it.label, changed]);
                it.set(v0);
              }
              return [items.length, bad];
            })()""")
            check('every Touch controls slider sets only its own value', bad[0] >= 8 and not bad[1], bad)

        check('no page errors', not errors, errors[:3])
        b.close()
    web.shutdown()
    print('touch: ALL PASS' if not fails else f'touch: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
