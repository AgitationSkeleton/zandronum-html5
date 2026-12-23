"""Online play on the 3.3 build: the browser's 3.3-alpha engine (dist/engine33, engine.js build '3.3')
joins a RELEASE Zandronum 3.3-alpha r260925-2352 server through the relay, as net.py does for 3.2.1.

    python tools/verify/net33.py [--only NAME] [--verbose]

The server is the official Windows testing build (zandronum.com/downloads/testing/3.3/
ZandroDev3.3-260925-2352windows.zip), from ZANDRONUM_RELEASE33 (default
..\\..\\sources\\zandronum-3.3-r260925\\win next to the repository folder), run hidden on 127.0.0.1
only (never the master, never broadcasting). Cases: FreeDM-style deathmatch on freedoom2, LIMEWAR,
MM8BDM (megagame.wad + mm8bdm-v6c.pk3 from ZANDRONUM_MODS, skipped if missing: 3.3 is what its
servers run), and the 3.2.1 engine refused by the 3.3 server with a version error (so the page must
pick the build). Never touches a live server; stops only what it started.
"""
import os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
os.environ.setdefault('ZANDRONUM_RELEASE', os.environ.get(
    'ZANDRONUM_RELEASE33', os.path.abspath(os.path.join(ROOT, '..', '..', 'sources', 'zandronum-3.3-r260925', 'win'))))
os.environ['ZANDRONUM_BUILD'] = '3.3'
os.environ.setdefault('ZANDRONUM_SRV_PORT', '10710')
os.environ.setdefault('ZANDRONUM_RELAY_PORT', '8893')
os.environ.setdefault('ZANDRONUM_TEST_PORT', '8982')
sys.path.insert(0, HERE)
import argparse, json, time  # noqa: E402
import net  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402
from browser import launch  # noqa: E402

net.WORK = os.path.join(ROOT, 'work', 'net33')
MODS = os.environ.get('ZANDRONUM_MODS', os.path.join(ROOT, 'work', 'mods-cache'))
for name in ('megagame.wad', 'mm8bdm-v6c.pk3'):
    net.EXT[name] = os.path.join(MODS, name)


def case_wrong_build(browser, res, case):
    """A 3.2.1 page is refused by the 3.3 server for its version (what the page must avoid)."""
    srv = net.Server(case, 'freedoom2.wad', (), ('+deathmatch', '1'), 'MAP01')
    try:
        if not res.check(case, 'release 3.3 server up', srv.wait(r'\*\*\* MAP01', 40)):
            return
        net.BUILD = ''
        page = net.open_client(browser, 'Old', 'freedoom2.wad')
        e = net.wait_event(page, ('connected', 'failed', 'disconnected'), 40)
        res.check(case, 'refused for its version', e and e['type'] == 'failed' and e.get('kind') in ('version', 'protocol'), json.dumps(e))
        page.context.close()
    finally:
        net.BUILD = '3.3'
        srv.stop()


def case_mm8bdm(browser, res, case):
    """MM8BDM (megagame.wad + mm8bdm-v6c.pk3, deathmatch): join, play, chat, leave. Its players take
    a few seconds to spawn after "join", so positions are read later than case_play does."""
    srv = net.Server(case, 'megagame.wad', ('mm8bdm-v6c.pk3',), ('+deathmatch', '1'), 'MAP01')
    try:
        if not res.check(case, 'release 3.3 server up', srv.wait(r'\*\*\* MAP01', 60)):
            return
        a = net.open_client(browser, 'PageA', 'megagame.wad', ('mm8bdm-v6c.pk3',))
        e = net.wait_event(a, ('connected', 'failed', 'disconnected'), 90)
        if not res.check(case, 'A connected', e and e['type'] == 'connected', json.dumps(e) if e and e['type'] != 'connected' else ''):
            return
        net.command(a, 'join')
        p0 = None
        for _ in range(10):
            time.sleep(1)
            p0 = net.position(a)
            if p0:
                break
        net.command(a, '+forward')
        time.sleep(1.2)
        net.command(a, '-forward')
        time.sleep(1.0)
        p1 = net.position(a)
        moved = p0 and p1 and (abs(p0[0] - p1[0]) + abs(p0[1] - p1[1])) > 16
        res.check(case, 'A joined and moved (server-confirmed position)', moved, f'{p0} -> {p1}')
        net.command(a, 'say hello_from_A')
        res.check(case, 'server saw the chat', srv.wait(r'hello_from_A', 8))
        a.evaluate('window.__session.close()')
        res.check(case, 'A disconnected (server log)', srv.wait(r'PageA.*(disconnected|left)', 10))
        a.context.close()
    finally:
        srv.stop()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--only')
    ap.add_argument('--verbose', action='store_true')
    args = ap.parse_args()
    if not os.path.exists(os.path.join(net.RELEASE, 'zandronum.exe')):
        print(f'SKIP: no 3.3 release in {net.RELEASE}')
        return
    have_mm8 = all(os.path.exists(net.EXT[k]) for k in ('megagame.wad', 'mm8bdm-v6c.pk3'))
    cases = [
        ('freedoom2', lambda b, r: net.case_play(b, r, 'freedoom2', 'freedoom2.wad', 'freedoom2.wad', (), 'MAP01', ('+deathmatch', '1'))),
        ('limewar', lambda b, r: net.case_play(b, r, 'limewar', 'freedoom2.wad', 'freedoom2.wad', ('limewar_zandro_v1.wad',), 'LIME01', ('+deathmatch', '1'))),
        ('missing-pwad', lambda b, r: net.case_fail(b, r, 'missing-pwad', 'freedoom2.wad', ('limewar_zandro_v1.wad',), 'freedoom2.wad', (), 'files', mapname='LIME01')),
        ('wrong-build', lambda b, r: case_wrong_build(b, r, 'wrong-build')),
    ]
    if have_mm8:
        cases.append(('mm8bdm', lambda b, r: case_mm8bdm(b, r, 'mm8bdm')))
    else:
        print('(no megagame.wad / mm8bdm-v6c.pk3: the MM8BDM case is skipped)')
    srv = net.serve()
    relay = net.Relay(args.verbose)
    res = net.Results()
    try:
        with sync_playwright() as p:
            browser = launch(p)
            for name, fn in cases:
                if args.only and args.only != name:
                    continue
                print(f'== {name}', flush=True)
                try:
                    fn(browser, res)
                except Exception as e:
                    res.check(name, 'ran', False, repr(e)[:300])
                time.sleep(1)
            browser.close()
    finally:
        relay.stop()
        srv.shutdown()
    if args.verbose:
        print(relay.log()[-3000:])
    failed = [r for r in res.rows if not r[2]]
    print(f'\n{len(res.rows) - len(failed)}/{len(res.rows)} checks passed')
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
