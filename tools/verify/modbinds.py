"""A mod's own key binds on a fresh run, headless: Brutal Doom (the only Recommended mod with KEYCONF
defaultbinds: Q kick, R reload, F flashlight, G grenade...) as the very first game of a fresh browser
profile (no main ini yet) gets its own binds, not stock Zandronum's (G weapdrop); a plain game after
it keeps stock Zandronum's; Brutal Doom again keeps its own; a bind the player makes in Brutal Doom
(even back to stock's G weapdrop) wins there and stays out of other games; and the stored overrides
of older versions of the page (the whole stock set saved as the mod's, from a first run with no main
ini) no longer hold the mod's keys.

    python tools/verify/modbinds.py

The mod file comes from work/mods-cache/ as in mods.py. Static server on ZANDRONUM_MODBINDS_PORT
(default 8991; the /mods/ stand-in on the port after it). Headless only.
"""
import functools, http.server, os, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
from mods import NOLOCK, RUN, Quiet, CACHE, ROOT  # noqa: E402

PORT = int(os.environ.get('ZANDRONUM_MODBINDS_PORT', '8991'))
MPORT = PORT + 1
fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


BINDS = '''async (keys) => { const e = __shell.engine; const out = {};
  for (const k of keys) { const n = e.log.length; e.command('bind ' + k); await new Promise((r) => setTimeout(r, 250));
    out[k] = e.log.slice(n).join(' ').trim(); }
  return out; }'''
CMD = '''async (c) => { __shell.engine.command(c); await new Promise((r) => setTimeout(r, 300)); }'''

# the pure functions (src/engine/profiles.js): stored overrides of older pages
UNIT = '''async () => {
  const P = await import('/src/engine/profiles.js');
  const claim = ['Q', 'R', 'F', 'G', 'H', 'V', 'N', 'J', 'K', 'X', 'O'];
  const stock = P.stockBinds('Doom.Bindings');
  const binds = (text) => Object.fromEntries((P.parseIni(text).find((s) => s.name === 'Doom.Bindings')?.entries || []).map(([k, v]) => [k.toLowerCase(), v]));
  // an older page's first run with no main ini: every stock bind saved as the mod's
  const old = { binds: { 'Doom.Bindings': Object.fromEntries(Object.entries(stock).map(([k, v]) => [k, v])) }, own: {} };
  const a = binds(P.composeProfile('', old, claim));
  const mainText = '[Doom.Bindings]\\n' + Object.entries(stock).map(([k, v]) => k + '=' + v).join('\\n') + '\\n';
  const b = binds(P.composeProfile(mainText, old, claim));
  // a player's own change in such an old store stays
  const old2 = JSON.parse(JSON.stringify(old)); old2.binds['Doom.Bindings'].l = 'say mine'; old2.binds['Doom.Bindings'].g = 'say grenade mine';
  const c = binds(P.composeProfile(mainText, old2, claim));
  // a fresh main ini: the profile holds the stock binds less the claimed keys
  const d = binds(P.composeProfile('', {}, claim));
  return { a: [a.g, a.q, a.w], b: [b.g, b.q, b.w], c: [c.g, c.l], d: [d.g, d.q, d.r, d.w, d.e, d.mouse1] };
}'''


def main():
    if not os.path.exists(os.path.join(CACHE, 'brutalv21.pk3')):
        print('SKIP: fill work/mods-cache first (see mods.py)')
        return
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=web.serve_forever, daemon=True).start()

    class Mods(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            path = os.path.join(CACHE, self.path.rsplit('/', 1)[1])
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
        page = b.new_page(viewport={'width': 960, 'height': 600})   # (a fresh profile: no ini anywhere)
        page.add_init_script(NOLOCK)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(f'http://127.0.0.1:{PORT}/index.html?server=http://127.0.0.1:{MPORT}')
        page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=30000)
        time.sleep(1)
        quit_ = lambda: (page.evaluate("__shell.engine && __shell.engine.command('quit')"), page.wait_for_function("__shell.state === 'title'", timeout=15000))

        u = page.evaluate(UNIT)
        check('older store (the whole stock set as the mod\'s), no main ini: G and Q freed for the mod, W kept', u['a'] == [None, None, '+forward'], u['a'])
        check('older store, with a main ini: G and Q freed for the mod, W kept', u['b'] == [None, None, '+forward'], u['b'])
        check('older store: the player\'s own changes in it stay (G and L)', u['c'] == ['say grenade mine', 'say mine'], u['c'])
        check('fresh main ini: the profile has the stock binds less the claimed keys', u['d'] == [None, None, None, '+forward', '+use', '+attack'], u['d'])

        KEYS = ['g', 'q', 'r', 'f', 'h', 'w', 'e', 'mouse1', 'l']
        r = page.evaluate(RUN, [['Brutal Doom', 'Freedoom: Phase 2', 'Download', 'Normal (Rifle Start)', 2], 8000])
        log = r.get('log') or []
        check('Brutal Doom as the first game of a fresh profile: MAP01', any(l.startswith('MAP01 - ') for l in log), r.get('error'))
        v = page.evaluate(BINDS, KEYS)
        check('first run: G throws a grenade (not stock weapdrop)', 'grenadetoss' in v['g'], v['g'])
        check('first run: Q kicks, R reloads (BD\'s), F the flashlight, H taunts', 'kickem' in v['q'] and '"reload"' in v['r'] and 'flashlightswitch' in v['f'] and 'brutaltaunt' in v['h'], (v['q'], v['r'], v['f'], v['h']))
        check('first run: the stock binds elsewhere stay (W forward, E use, mouse1 attack)', '+forward' in v['w'] and '+use' in v['e'] and '+attack' in v['mouse1'], (v['w'], v['e'], v['mouse1']))
        quit_()

        page.evaluate(RUN, [['Freedoom: Phase 2', 2], 6000])
        v = page.evaluate(BINDS, KEYS)
        check('a plain game afterwards: stock G weapdrop, Q weapswap (Brutal Doom\'s binds stay with it)', 'weapdrop' in v['g'] and 'weapswap' in v['q'], (v['g'], v['q']))
        page.evaluate(CMD, 'bind l "say plain"')    # a bind of the player's in the main config
        quit_()

        page.evaluate(RUN, [['Brutal Doom', 'Freedoom: Phase 2', 'Normal (Rifle Start)', 2], 8000])
        v = page.evaluate(BINDS, KEYS)
        check('Brutal Doom again: G grenade, Q kick', 'grenadetoss' in v['g'] and 'kickem' in v['q'], (v['g'], v['q']))
        check('Brutal Doom again: the player\'s main-config bind (L) applies here too', 'say plain' in v['l'], v['l'])
        # the player's own choices in Brutal Doom: G back to stock's weapdrop, H something else
        page.evaluate(CMD, 'bind g weapdrop')
        page.evaluate(CMD, 'bind h "say mine"')
        quit_()

        page.evaluate(RUN, [['Brutal Doom', 'Freedoom: Phase 2', 'Normal (Rifle Start)', 2], 8000])
        v = page.evaluate(BINDS, KEYS)
        check('the player\'s own binds in Brutal Doom win there (G weapdrop, H theirs), Q still kicks', 'weapdrop' in v['g'] and 'say mine' in v['h'] and 'kickem' in v['q'], (v['g'], v['h'], v['q']))
        quit_()

        page.evaluate(RUN, [['Freedoom: Phase 2', 2], 6000])
        v = page.evaluate(BINDS, KEYS)
        check('a plain game: none of Brutal Doom\'s binds (H unbound, Q weapswap, G weapdrop), L the player\'s', 'say mine' not in v['h'] and 'brutaltaunt' not in v['h'] and 'weapswap' in v['q'] and 'weapdrop' in v['g'] and 'say plain' in v['l'], (v['h'], v['q'], v['g'], v['l']))
        quit_()

        check('no page errors', not errors, errors[:3])
        b.close()
    web.shutdown()
    mods.shutdown()
    print('modbinds: ALL PASS' if not fails else f'modbinds: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
