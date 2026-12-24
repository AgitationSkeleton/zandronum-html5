"""A mod's own touch buttons (src/input/modtouch.js), headless on an emulated Android phone:
Brutal Doom v21 over Freedoom: Phase 2 and MM8BDM, from work/mods-cache.

    python tools/verify/touchmods.py [--shots DIR]

Checks: Brutal Doom's curated buttons (Kick, Reload, Grenade) are on without setup and its other
KEYCONF actions are listed, hidden; a tap on Kick runs its action (kickem) and nothing unknown;
Mod buttons hides one and shows another; the layout editor moves one and keeps it per mod; MM8BDM's
Weapon wheel is held (+weapwheel on press, -weapwheel on release).

The mod files are added to the page's WAD library straight from the cache (ZANDRONUM_MODS, default
work/mods-cache: never committed). Static server on ZANDRONUM_TOUCH_PORT + 1 (default 9022).
"""
import argparse, functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
import browser  # noqa: E402
from touch import Fingers, UA, Quiet  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
CACHE = os.environ.get('ZANDRONUM_MODS', os.path.join(ROOT, 'work', 'mods-cache'))
PORT = int(os.environ.get('ZANDRONUM_TOUCH_PORT', '9021')) + 1
fails = []


def check(name, ok, info=''):
    print(('[PASS] ' if ok else '[FAIL] ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


class Both(Quiet):
    """The repository, and the mod cache under /mods-cache/."""

    def translate_path(self, path):
        if path.startswith('/mods-cache/'):
            return os.path.join(CACHE, os.path.basename(path.split('?')[0]))
        return super().translate_path(path)


ADD = """async ([name, mod]) => {
  const { library } = await import('/src/wads/library.js');
  await library.ready();
  if (library.list().some((e) => e.mod === mod && e.name.toLowerCase() === name.toLowerCase())) return 'had';
  const b = new Uint8Array(await (await fetch('/mods-cache/' + name)).arrayBuffer());
  await library.addBytes(b, name, { mod });
  return 'added';
}"""

# Start a Recommended mod as the menus would (its first base, its first class, skill 3).
START = """async ([title, base]) => {
  const list = await (await import('/src/mods/mods.js')).mods.list();
  const m = list.find((x) => x.title === title);
  const old = __shell.engine;
  __shell.menu.reset(__shell.S.main());
  __shell.S.mod(m);
  const pick = async (re) => {
    const t0 = Date.now();
    for (;;) {
      const it = __shell.menu.items.find((i) => i.type === 'action' && re.test(i.label));
      if (it) { it.run(); await new Promise((r) => setTimeout(r, 300)); return true; }
      if (Date.now() - t0 > 20000) return false;
      await new Promise((r) => setTimeout(r, 200));
    }
  };
  if (base) {
    await pick(new RegExp('^' + base));
    if (/Class/.test(__shell.menu.screen?.title || '')) __shell.menu.items.filter((i) => i.type === 'action')[0].run();
    await new Promise((r) => setTimeout(r, 300));
    if (/Skill/.test(__shell.menu.screen?.title || '')) __shell.menu.items.filter((i) => i.type === 'action')[2].run();
  }
  const t0 = Date.now();
  while (Date.now() - t0 < 120000 && !(__shell.engine && __shell.engine !== old && __shell.engine.running)) await new Promise((r) => setTimeout(r, 250));
  return !!__shell.engine;
}"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--shots')
    a = ap.parse_args()
    if not os.path.exists(os.path.join(CACHE, 'brutalv21.pk3')):
        print('SKIP: no brutalv21.pk3 in', CACHE)
        return
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Both, directory=ROOT))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        b = browser.launch(p)
        ctx = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2.625, is_mobile=True, has_touch=True, user_agent=UA)
        ctx.add_init_script(path=browser.NOLOCK)
        ctx.add_init_script("if (!sessionStorage.__t) { sessionStorage.__t = 1; localStorage.clear(); }")
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        f = Fingers(ctx.new_cdp_session(page))
        page.goto(f'http://127.0.0.1:{PORT}/index.html')
        page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=30000)
        tset = lambda patch: page.evaluate(f"(async () => (await import('/src/input/touchsettings.js')).updateTouch({patch}))()")
        # (every command the controls send, for the checks)
        spy = """(() => { const e = __shell.engine; if (e.__spied) return; e.__spied = true; window.__cmds = [];
          const c = e.command.bind(e); e.command = (t) => { window.__cmds.push(t); return c(t); }; })()"""
        boxes = lambda: page.evaluate('__shell.touch.mods.layout().map((b) => ({ action: b.action, label: b.label, x: b.x + b.w / 2, y: b.y + b.h / 2 }))')

        print('adding Brutal Doom v21 to the library:', page.evaluate(ADD, ['brutalv21.pk3', 'brutal']), flush=True)
        check('Brutal Doom starts over Freedoom: Phase 2', page.evaluate(START, ['Brutal Doom', 'Freedoom: Phase 2']))
        page.wait_for_function('(() => { const s = __shell.engine.touchStatus(); return s && s[0] === 0 && (s[22] || s[23]); })()', timeout=90000)
        time.sleep(2)
        f.tap(422, 200, i=1); time.sleep(0.5)
        page.evaluate(spy)
        info = page.evaluate('__shell.touchModButtons()')
        acts = {x['action']: x for x in info['buttons']}
        check("the curated buttons on without setup: Kick, Reload, Grenade", all(acts.get(k, {}).get('on') for k in ('kickem', 'reload', 'grenadetoss')), [(k, v['label'], v['on']) for k, v in acts.items()][:6])
        check('its other KEYCONF actions are listed, hidden (Wave(1), Advanced Taunt...)', not acts.get('wave1', {'on': True})['on'] and 'advtaunt' in acts, sorted(acts)[:12])
        hasalt = page.evaluate('__shell.engine.touchStatus()[28]')
        alt = page.evaluate("(() => { const h = __shell.touch.huds.altfire; return !!h; })()")
        listed = page.evaluate("__shell.S.touchButtons().items().some((i) => /^Alt fire/.test(i.label))")
        check('Brutal Doom: its weapons alt-fire, so the Alt fire button is there (and listed)', hasalt == 1 and alt and listed, (hasalt, alt, listed))
        # the weapon picker: a mod's own weapons keep the game's slot order and their own names
        page.evaluate('__shell.touch.weaponSelect = true; __shell.touch.weapons = null'); time.sleep(0.6)
        wl = page.evaluate('(__shell.touch.tiles || []).map((t) => [t.w.slot, t.w.class, t.w.label || null])')
        page.evaluate('__shell.touch.weaponSelect = false'); time.sleep(0.3)
        check("Brutal Doom's picker: its own weapons, by slot, with their own names (not Doom's nine)",
              len(wl) > 0 and all(l is None for _, _, l in wl) and [x[0] for x in wl] == sorted(x[0] for x in wl), wl[:6])
        bx = boxes()
        check('three mod buttons on the screen', [x['label'] for x in bx] == ['KICK', 'RELOAD', 'GRENADE'], bx)
        a.shots and page.screenshot(path=os.path.join(a.shots, 'touch-brutal.png'))
        n0 = page.evaluate('__shell.engine.log.length')
        kick = next(x for x in bx if x['action'] == 'kickem')
        f.tap(kick['x'], kick['y'], i=2); time.sleep(0.6)
        cmds = page.evaluate('window.__cmds')
        bad = page.evaluate(f'__shell.engine.log.slice({n0}).filter((l) => /unknown/i.test(l))')
        check('a tap on Kick runs kickem (and nothing unknown)', 'kickem' in cmds and not bad, (cmds, bad))
        # Mod buttons: hide Kick, show Wave(1)
        page.evaluate("""(() => { const sc = __shell.S.modButtons(); const it = sc.items();
          it.find((i) => i.label === 'Kick').set('off'); it.find((i) => i.label === 'Wave(1)').set('1'); })()""")
        time.sleep(0.3)
        labels = [x['label'] for x in boxes()]
        check('Mod buttons: Kick hidden, Wave(1) shown', 'KICK' not in labels and 'WAVE(1)' in labels, labels)
        # the editor moves a mod button, kept per mod
        page.evaluate('__shell.editTouchLayout()'); time.sleep(0.4)
        g = next(x for x in boxes() if x['action'] == 'grenadetoss')
        f.down(3, g['x'], g['y']); time.sleep(0.1)
        for k in range(1, 6):
            f.move(3, g['x'] + k * 10, g['y'] + k * 20); time.sleep(0.03)
        f.up(3); time.sleep(0.3)
        page.evaluate('__shell.touch.closeEditor()'); time.sleep(0.3)
        at = page.evaluate("(async () => (await import('/src/input/touchsettings.js')).touchSettings.touchMods.brutal?.grenadetoss?.at)()")
        g2 = next(x for x in boxes() if x['action'] == 'grenadetoss')
        check('the layout editor moves Grenade, kept for Brutal Doom', at and abs(g2['x'] - g['x'] - 50) < 6 and abs(g2['y'] - g['y'] - 100) < 6, (at, g, g2))
        page.evaluate("__shell.quitToTitle()")
        time.sleep(1)

        # D4V: whatever its weapons define, the button follows the engine's answer
        if os.path.exists(os.path.join(CACHE, 'd4v_v3.2.1.wad')):
            print('adding D4V:', page.evaluate(ADD, ['d4v_v3.2.1.wad', 'd4v']), flush=True)
            check('D4V starts over Freedoom: Phase 2', page.evaluate(START, ['Doom 4 Vanilla', 'Freedoom: Phase 2']))
            page.wait_for_function('(() => { const s = __shell.engine.touchStatus(); return s && s[0] === 0 && (s[22] || s[23]); })()', timeout=90000)
            time.sleep(1.5)
            f.tap(422, 200, i=1); time.sleep(0.5)
            hasalt = page.evaluate('__shell.engine.touchStatus()[28]')
            alt = page.evaluate('!!__shell.touch.huds.altfire')
            print('D4V: a weapon with AltFire:', bool(hasalt), flush=True)
            check('D4V: the Alt fire button matches its weapons', alt == bool(hasalt), (hasalt, alt))
            page.evaluate("__shell.quitToTitle()")
            time.sleep(1)

        if os.path.exists(os.path.join(CACHE, 'mm8bdm-v6c.pk3')):
            print('adding MM8BDM:', page.evaluate(ADD, ['mm8bdm-v6c.pk3', 'mm8bdm']), page.evaluate(ADD, ['megagame.wad', 'mm8bdm']), flush=True)
            check('MM8BDM starts', page.evaluate(START, ['Mega Man 8-Bit Deathmatch', None]))
            time.sleep(8)
            page.evaluate(spy)
            info = page.evaluate('__shell.touchModButtons()')
            print('MM8BDM: a weapon with AltFire:', page.evaluate('__shell.engine.touchStatus()[28]'), '(title level)', flush=True)
            check("MM8BDM's buttons: Weapon wheel and Item wheel on", [x['action'] for x in info['buttons'] if x['on']][:2] == ['+weapwheel', '+invwheel'], info['buttons'][:4])
            # (its title level is no game: the buttons run in a level, so hold one there)
            page.evaluate("__shell.engine.command('map MAP01')")
            page.wait_for_function('(() => { const s = __shell.engine.touchStatus(); return s && s[0] === 0 && (s[22] || s[23]); })()', timeout=90000)
            time.sleep(3)
            f.tap(422, 200, i=1); time.sleep(0.5)
            hasalt = page.evaluate('__shell.engine.touchStatus()[28]')
            check('MM8BDM: the Alt fire button matches its weapons (Mega Man\'s buster alt-fires)', bool(page.evaluate('!!__shell.touch.huds.altfire')) == bool(hasalt), hasalt)
            ww = next((x for x in boxes() if x['action'] == '+weapwheel'), None)
            if ww:
                f.down(4, ww['x'], ww['y']); time.sleep(0.5)
                held = page.evaluate('window.__cmds.slice()')
                f.up(4); time.sleep(0.4)
                cmds = page.evaluate('window.__cmds')
                a.shots and page.screenshot(path=os.path.join(a.shots, 'touch-mm8bdm.png'))
                check('Weapon wheel is held: +weapwheel on press, -weapwheel on release', '+weapwheel' in held and '-weapwheel' not in held and '-weapwheel' in cmds, cmds[-4:])
            else:
                check('Weapon wheel on the screen', False, boxes())
            page.evaluate("__shell.quitToTitle()")
        check('no page errors', not errors, errors[:3])
        b.close()
    web.shutdown()
    print('touchmods: ALL PASS' if not fails else f'touchmods: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
