"""Online play, end to end: the browser engine joins a RELEASE Zandronum 3.2.1 server through the relay.

    python tools/verify/net.py [--only NAME] [--keep] [--verbose]

For each case it starts, all on 127.0.0.1 and hidden:
  - the official Windows 3.2.1 build as a dedicated server (zandronum.exe -host -useip 127.0.0.1,
    never listed on the master, never broadcasting), from ZANDRONUM_RELEASE (default
    ..\\..\\sources\\zandronum-3.2.1-win64 next to the repository folder);
  - relay/zandronum-relay.mjs with only that server allowed;
  - a static server for the repository (dev/net.html);
then headless Chromium pages that join with src/net/online.js, and checks: connected, joined the
game and moved (currentpos before/after +forward), the other page seen (playerinfo), chat both ways,
disconnect seen by the server. Failure cases check the event the shell gets (password, files).

WADs: the repository's free ones (wads/), the PSX TC from work/mods-cache (ZANDRONUM_MODS), and
a commercial DOOM2.WAD from ZANDRONUM_DOOM2 (default work/DOOM2.WAD) for the cases that need
it (skipped if missing). Nothing is copied or committed.
Never touches any live server; stops only the processes it started.
"""
import argparse, functools, http.server, json, os, re, socket, subprocess, sys, threading, time
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import launch, new_page  # noqa: E402
import hiddendesk  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
WORK = os.path.join(ROOT, 'work', 'net')
RELEASE = os.environ.get('ZANDRONUM_RELEASE', os.path.abspath(os.path.join(ROOT, '..', '..', 'sources', 'zandronum-3.2.1-win64')))
DOOM2 = os.environ.get('ZANDRONUM_DOOM2', os.path.join(ROOT, 'work', 'DOOM2.WAD'))
MODS = os.environ.get('ZANDRONUM_MODS', os.path.join(ROOT, 'work', 'mods-cache'))
HTTP_PORT = int(os.environ.get('ZANDRONUM_TEST_PORT', '8981'))
RELAY_PORT = int(os.environ.get('ZANDRONUM_RELAY_PORT', '8892'))
SRV_PORT = int(os.environ.get('ZANDRONUM_SRV_PORT', '10700'))
# The engine build the pages use (engine.js `build`): ZANDRONUM_BUILD=3.3 with ZANDRONUM_RELEASE set
# to the 3.3-alpha r260925-2352 Windows build tests the 3.3 engine (tools/verify/net33.py).
BUILD = os.environ.get('ZANDRONUM_BUILD', '')

# Files the test web server hands out under /ext/ (outside the repository).
EXT = {
    'DOOM2.WAD': DOOM2,
    'psxdoomzandro_v2.0.pk3': os.path.join(MODS, 'psxdoomzandro_v2.0.pk3'),
    'psxtcmus_v2.pk3': os.path.join(MODS, 'psxtcmus_v2.pk3'),
}
WADS = os.path.join(ROOT, 'wads')


def wad_path(name):
    return EXT[name] if name in EXT else os.path.join(WADS, name)


def page_wad(name):
    return '/ext/' + name if name in EXT else name


class Quiet(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      '.wasm': 'application/wasm', '.js': 'text/javascript', '.mjs': 'text/javascript'}

    def log_message(self, *a):
        pass

    def translate_path(self, path):
        p = path.split('?')[0]
        if p.startswith('/ext/') and p[5:] in EXT:
            return EXT[p[5:]]
        return super().translate_path(path)


def serve():
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', HTTP_PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def hidden():
    si = subprocess.STARTUPINFO()
    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    si.wShowWindow = 0   # SW_HIDE: zandronum.exe -host is a GUI program
    return si


class Server:
    """A release Zandronum 3.2.1 dedicated server on 127.0.0.1 only (no firewall prompt, no master)."""

    def __init__(self, name, iwad, files=(), extra=(), mapname='MAP01'):
        self.dir = os.path.join(WORK, name)
        os.makedirs(self.dir, exist_ok=True)
        for f in os.listdir(self.dir):
            if f.startswith('server.log'):
                os.remove(os.path.join(self.dir, f))
        args = [os.path.join(RELEASE, 'zandronum.exe'), '-host', '-useip', '127.0.0.1', '-port', str(SRV_PORT),
                '-iwad', wad_path(iwad), '-config', os.path.join(self.dir, 'server.ini')]
        if files:
            args += ['-file'] + [wad_path(f) for f in files]
        args += ['+sv_updatemaster', '0', '+sv_broadcast', '0', '+sv_hostname', f'zhtml5 test {name}',
                 '+logfile', os.path.join(self.dir, 'server.log'), '+sv_maxclientsperip', '4'] + list(extra) + ['+map', mapname]
        # on a desktop of its own: the GUI server can't show a window or take focus (hiddendesk.py)
        self.proc = hiddendesk.launch(args, cwd=self.dir)

    def log(self):
        out = ''
        for f in sorted(os.listdir(self.dir)):
            if f.startswith('server.log'):
                out += open(os.path.join(self.dir, f), encoding='latin1').read()
        return out

    def wait(self, pattern, timeout=30):
        t0 = time.time()
        while time.time() - t0 < timeout:
            if re.search(pattern, self.log()):
                return True
            if self.proc.poll() is not None:
                return False
            time.sleep(0.25)
        return False

    def stop(self):
        if self.proc.poll() is None:
            subprocess.run(['taskkill', '/PID', str(self.proc.pid), '/F'], capture_output=True)


class Relay:
    def __init__(self, verbose=False):
        os.makedirs(WORK, exist_ok=True)
        self.config = os.path.join(WORK, 'relay-servers.json')
        json.dump({'master': '', 'servers': [{'addr': f'127.0.0.1:{SRV_PORT}', 'note': 'test'}]}, open(self.config, 'w'))
        self.logf = open(os.path.join(WORK, 'relay.log'), 'w')
        self.proc = subprocess.Popen(['node', os.path.join(ROOT, 'relay', 'zandronum-relay.mjs'), '--host', '127.0.0.1',
                                      '--port', str(RELAY_PORT), '--config', self.config, '--poll', '11', '--verbose'],
                                     stdout=self.logf, stderr=subprocess.STDOUT)
        for _ in range(50):
            try:
                socket.create_connection(('127.0.0.1', RELAY_PORT), 0.2).close()
                return
            except OSError:
                time.sleep(0.1)

    def log(self):
        return open(os.path.join(WORK, 'relay.log'), encoding='utf-8', errors='replace').read()

    def stop(self):
        if self.proc.poll() is None:
            subprocess.run(['taskkill', '/PID', str(self.proc.pid), '/F'], capture_output=True)
        self.logf.close()


def open_client(browser, name, iwad, files=(), password=''):
    ctx = browser.new_context(viewport={'width': 640, 'height': 400})
    page = new_page(ctx)
    q = [('server', f'127.0.0.1:{SRV_PORT}'), ('relay', f'ws://127.0.0.1:{RELAY_PORT}'), ('iwad', page_wad(iwad)), ('name', name)]
    q += [('file', page_wad(f)) for f in files]
    if BUILD:
        q.append(('build', BUILD))
    if password:
        q.append(('password', password))
    from urllib.parse import urlencode
    page.goto(f'http://127.0.0.1:{HTTP_PORT}/dev/net.html?' + urlencode(q))
    page.wait_for_function('window.__started === true', timeout=60000)
    err = page.evaluate('window.__startError || null')
    if err:
        raise RuntimeError(f'{name}: {err}')
    return page


def events(page):
    return page.evaluate('window.__net')


def wait_event(page, types, timeout=40):
    t0 = time.time()
    while time.time() - t0 < timeout:
        for e in events(page):
            if e['type'] in types:
                return e
        time.sleep(0.2)
    return None


def log_of(page):
    return page.evaluate('window.__engineLog')


def command(page, text):
    page.evaluate('(t) => window.__engine.command(t)', text)


def wait_log(page, pattern, timeout=15, since=0):
    t0 = time.time()
    while time.time() - t0 < timeout:
        lines = log_of(page)[since:]
        for l in lines:
            if re.search(pattern, l):
                return l
        time.sleep(0.2)
    return None


def position(page):
    n = len(log_of(page))
    command(page, 'currentpos')
    l = wait_log(page, r'Current player position', 5, n)
    m = l and re.search(r'\(([-\d.]+),([-\d.]+),([-\d.]+)\)', l)
    return tuple(float(x) for x in m.groups()) if m else None


class Results:
    def __init__(self):
        self.rows = []

    def check(self, case, what, ok, detail=''):
        self.rows.append((case, what, bool(ok), detail))
        print(f'  [{"PASS" if ok else "FAIL"}] {what}' + (f'  ({detail})' if detail else ''), flush=True)
        return ok


# ---- cases ---------------------------------------------------------------------------------------

def case_play(browser, res, case, server_iwad, client_iwad, files, mapname, extra=(), second=True):
    """Two pages join, one moves, both chat, then leave."""
    srv = Server(case, server_iwad, files, extra, mapname)
    try:
        if not res.check(case, 'release server up', srv.wait(r'\*\*\* ' + mapname, 40)):
            print(srv.log()[-1500:])
            return
        a = open_client(browser, 'PageA', client_iwad, files)
        e = wait_event(a, ('connected', 'failed', 'disconnected'), 60)
        if not res.check(case, 'A connected', e and e['type'] == 'connected', json.dumps(e) if e and e['type'] != 'connected' else ''):
            print('\n'.join(log_of(a)[-25:]))
            return
        b = open_client(browser, 'PageB', client_iwad, files) if second else None
        if b:
            e = wait_event(b, ('connected', 'failed', 'disconnected'), 60)
            res.check(case, 'B connected', e and e['type'] == 'connected', json.dumps(e) if e and e['type'] != 'connected' else '')
        # join the game (clients start as spectators) and move
        command(a, 'join')
        time.sleep(2.5)
        p0 = position(a)
        command(a, '+forward')
        time.sleep(1.2)
        command(a, '-forward')
        command(a, '+right')
        time.sleep(0.5)
        command(a, '-right')
        time.sleep(1.0)
        p1 = position(a)
        moved = p0 and p1 and (abs(p0[0] - p1[0]) + abs(p0[1] - p1[1])) > 16
        res.check(case, 'A joined and moved (server-confirmed position)', moved, f'{p0} -> {p1}')
        if case == 'freedoom2':
            # a hidden page runs the loop on timers (engine.js netAttach): still playing on them?
            a.evaluate('window.__engine.mod._zhtml5_net_background(1)')
            f0 = a.evaluate('window.__frames')
            command(a, '+right')
            time.sleep(0.6)
            command(a, '-right')
            command(a, '+forward')
            time.sleep(1.2)
            command(a, '-forward')
            time.sleep(0.8)
            p2 = position(a)
            f1 = a.evaluate('window.__frames')
            a.evaluate('window.__engine.mod._zhtml5_net_background(0)')
            res.check(case, 'the timer loop (hidden page) keeps playing', p1 and p2 and abs(p2[0] - p1[0]) + abs(p2[1] - p1[1]) > 16, f'{p1} -> {p2}, {f1 - f0} frames in 2.6 s')
        if b:
            # B sees A in its player list
            n = len(log_of(b))
            command(b, 'playerinfo')
            seen = wait_log(b, r'PageA', 5, n)
            res.check(case, 'B sees A (playerinfo)', seen, seen or '')
            n = len(log_of(b))
            command(a, 'say hello_from_A')
            got = wait_log(b, r'hello_from_A', 8, n)
            res.check(case, 'chat A -> B', got, got or '')
            n = len(log_of(a))
            command(b, 'say hello_from_B')
            got = wait_log(a, r'hello_from_B', 8, n)
            res.check(case, 'chat B -> A', got, got or '')
        else:
            command(a, 'say hello_from_A')
        res.check(case, 'server saw the chat', srv.wait(r'hello_from_A', 8))
        # leave
        a.evaluate('window.__session.close()')
        left = srv.wait(r'PageA.*(disconnected|left)', 10)
        res.check(case, 'A disconnected (server log)', left)
        if b:
            b.evaluate('window.__session.close()')
            b.context.close()
        a.context.close()
    finally:
        srv.stop()


def case_rotation(browser, res, case, server_iwad, client_iwad, files, maps, extra=()):
    """One page joins on the first map; the server moves on to the next (timelimit): still in?"""
    rot = []
    for m in maps:
        rot += ['+addmap', m]
    srv = Server(case, server_iwad, files, tuple(extra) + ('+sv_maprotation', '1', '+timelimit', '0.4', *rot), maps[0])
    try:
        if not res.check(case, 'release server up', srv.wait(r'\*\*\* ' + maps[0], 40)):
            return
        a = open_client(browser, 'PageR', client_iwad, files)
        e = wait_event(a, ('connected', 'failed'), 60)
        if not res.check(case, f'connected on {maps[0]}', e and e['type'] == 'connected', json.dumps(e)[:200]):
            return
        command(a, 'join')
        nxt = srv.wait(r'\*\*\* ' + maps[1], 90)
        res.check(case, f'server moved on to {maps[1]}', nxt)
        time.sleep(6)
        e = wait_event(a, ('disconnected', 'failed'), 1)
        st = a.evaluate('window.__engine.netState()')
        # (expected: a Freedoom player is kicked when the rotation reaches one of Doom II's own maps)
        kicked = e and e['type'] == 'disconnected' and 'Level authentication failed' in (e.get('reason') or '')
        res.check(case, f'kicked on {maps[1]} (Level authentication failed), as the shell must expect', kicked, f'state {st}, event {json.dumps(e)[:300] if e else None}')
        a.evaluate('window.__session.close()')
        a.context.close()
    finally:
        srv.stop()


def case_fail(browser, res, case, server_iwad, server_files, client_iwad, client_files, kind, extra=(), password='', mapname='MAP01'):
    srv = Server(case, server_iwad, server_files, extra, mapname)
    try:
        if not res.check(case, 'release server up', srv.wait(r'\*\*\* ' + mapname, 40)):
            return
        a = open_client(browser, 'PageF', client_iwad, client_files, password)
        e = wait_event(a, ('connected', 'failed'), 60)
        res.check(case, f'refused with kind "{kind}"', e and e['type'] == 'failed' and e['kind'] == kind, json.dumps(e)[:300])
        a.evaluate('window.__session.close()')
        a.context.close()
    finally:
        srv.stop()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--only')
    ap.add_argument('--verbose', action='store_true')
    args = ap.parse_args()
    have_doom2 = os.path.exists(DOOM2)
    have_psx = all(os.path.exists(EXT[k]) for k in ('psxdoomzandro_v2.0.pk3', 'psxtcmus_v2.pk3'))
    cases = [
        ('freedoom2', lambda b, r: case_play(b, r, 'freedoom2', 'freedoom2.wad', 'freedoom2.wad', (), 'MAP01', ('+deathmatch', '1'))),
        ('limewar', lambda b, r: case_play(b, r, 'limewar', 'freedoom2.wad', 'freedoom2.wad', ('limewar_zandro_v1.wad',), 'LIME01', ('+deathmatch', '1'))),
        ('wrong-password', lambda b, r: case_fail(b, r, 'wrong-password', 'freedoom2.wad', (), 'freedoom2.wad', (), 'password',
                                                  ('+sv_forcepassword', '1', '+sv_password', 'letmein'), password='nope')),
        ('missing-pwad', lambda b, r: case_fail(b, r, 'missing-pwad', 'freedoom2.wad', ('limewar_zandro_v1.wad',), 'freedoom2.wad', (), 'files', mapname='LIME01')),
    ]
    if have_doom2:
        cases += [
            # the user's LIMEWAR server: DOOM2.WAD + LIMEWAR; a Freedoom player on a LIMEWAR map
            ('doom2-limewar-freedoom-client', lambda b, r: case_play(b, r, 'doom2-limewar-freedoom-client', 'DOOM2.WAD', 'freedoom2.wad', ('limewar_zandro_v1.wad',), 'LIME01', ('+deathmatch', '1'), second=False)),
            # ... and on one of Doom II's own maps (the server's rotation has them)
            ('doom2-map01-freedoom-client', lambda b, r: case_fail(b, r, 'doom2-map01-freedoom-client', 'DOOM2.WAD', (), 'freedoom2.wad', (), 'files')),
            ('doom2-rotation-freedoom-client', lambda b, r: case_rotation(b, r, 'doom2-rotation-freedoom-client', 'DOOM2.WAD', 'freedoom2.wad', ('limewar_zandro_v1.wad',), ('LIME01', 'MAP01'), ('+deathmatch', '1'))),
            ('doom2-map01-doom2-client', lambda b, r: case_play(b, r, 'doom2-map01-doom2-client', 'DOOM2.WAD', 'DOOM2.WAD', (), 'MAP01', second=False)),
        ]
        if have_psx:
            cases += [
                ('psx-coop-freedoom-client', lambda b, r: case_play(b, r, 'psx-coop-freedoom-client', 'DOOM2.WAD', 'freedoom2.wad', ('psxdoomzandro_v2.0.pk3', 'psxtcmus_v2.pk3'), 'MAP01', second=False)),
            ]
    else:
        print(f'(no {DOOM2}: the DOOM2.WAD cases are skipped)')
    srv = serve()
    relay = Relay(args.verbose)
    res = Results()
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
