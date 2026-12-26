"""LAN and Bluetooth games (docs/LINK.md), headless: pages whose native layer is tools/verify/fakelink.js,
the network between them tools/verify/linkrelay.mjs (--real: LAN through the desktop app's own
client/link.js, TCP and UDP on 127.0.0.1).

    "C:/Program Files/Python313/python.exe" tools/verify/lan.py [--kinds lan,bt] [--real] [--verbose]

The website (no native layer): Multiplayer lists LAN and Bluetooth, which say the app is needed.
For each kind: Alpha hosts (Multiplayer > LAN > Host a game: Freedoom: Phase 2 deathmatch) and is in
its lobby; Bravo finds the room (Find game, no code field) and joins it from the room's page; lobby
chat; Alpha starts: Alpha's page runs Zandronum's server and plays on it, Bravo's engine joins it over
the link (the server's log has both joining; Bravo connected and receiving). LAN also: Charlie joins
late, straight into the running game. Alpha leaves: the joiners are told the host left.
LAN only: a passworded room (wrong password refused, right one in); LIMEWAR (a PWAD bundled with the
page, matched by MD5: Bravo gets into the game); the PSX Doom TC, a catalog mod (the host and then
the joiner download it from a stand-in of our server's /mods/, from work/mods-cache as
online_shell.py; skipped without it); a room on a WAD of the host's own (Charlie is told
which file they need, and nothing is sent); without --real, both ends as the Android app (the ZanLink
plugin as Capacitor's generated JS gives it: promises, base64 data).
Never touches the network beyond 127.0.0.1; the relay list points at a dead local port.
"""
import argparse, functools, http.server, os, subprocess, sys, threading, time
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import launch  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
PORT = int(os.environ.get('ZANDRONUM_LAN_TEST_PORT', '9031'))
RELAY = int(os.environ.get('ZANDRONUM_LAN_RELAY_PORT', '9032'))
MODS_PORT = int(os.environ.get('ZANDRONUM_LAN_MODS_PORT', '9033'))
# the PSX Doom TC's files for a stand-in of our server's /mods/ route (as online_shell.py; skipped if absent)
MODS = os.environ.get('ZANDRONUM_MODS', os.path.join(ROOT, 'work', 'mods-cache'))
PSXTC = ['psxdoomzandro_v2.0.pk3', 'psxtcmus_v2.pk3']
KIND_NAME = {'lan': 'LAN', 'bt': 'Bluetooth'}
fails = []


def ok(cond, what, info=''):
    print(('PASS ' if cond else 'FAIL ') + what + (f'  ({info})' if info != '' and not cond else ''), flush=True)
    if not cond:
        fails.append(what)
    return cond


class Quiet(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      '.wasm': 'application/wasm', '.js': 'text/javascript', '.mjs': 'text/javascript'}

    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


class Mods(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        path = os.path.join(MODS, os.path.basename(self.path.split('?')[0]))
        if not os.path.basename(path) in PSXTC or not os.path.exists(path):
            self.send_response(404); self.send_header('Access-Control-Allow-Origin', '*'); self.end_headers(); return
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Content-Length', str(os.path.getsize(path)))
        self.end_headers()
        with open(path, 'rb') as f:
            while chunk := f.read(1 << 20):
                self.wfile.write(chunk)

    def log_message(self, *a):
        pass


def wait(pg, expr, timeout=20):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            if pg.evaluate(expr):
                return True
        except Exception:
            pass
        time.sleep(0.25)
    return False


LABELS = "(() => __shell.menu.items.map((i) => i && (i.text || i.label || (i.lines || []).join(' / '))).filter(Boolean).map(String))()"


def labels(pg):
    return pg.evaluate(LABELS)


def run(pg, label, timeout=20):
    """Run the menu item with this label once it is there."""
    found = wait(pg, f"__shell.menu.items.some((i) => i.label === {label!r} && i.run && !i.disabled)", timeout)
    if found:
        pg.evaluate(f"__shell.menu.items.find((i) => i.label === {label!r}).run()")
    return found


def set_item(pg, label, value):
    pg.evaluate("([l, v]) => __shell.menu.items.find((i) => i.label === l).set(v)", [label, value])


def to_kind(pg, kind):
    pg.evaluate("() => { __shell.menu.reset(__shell.S.main()); __shell.menu.push(__shell.S.multiplayer()); }")
    mp = labels(pg)
    run(pg, KIND_NAME[kind])
    wait(pg, "__shell.menu.items.length > 0 && !__shell.menu.items.some((i) => i.text === '...')", 10)
    return mp


def host_game(pg, kind, lan, password=''):
    pg.evaluate("(lan) => import('./src/shell/settings.js').then((m) => m.update({ lan: { ...m.settings.lan, ...lan } }))", lan)
    to_kind(pg, kind)
    run(pg, 'Host a game')
    wait(pg, "__shell.menu.items.some((i) => i.label === 'Password')")
    set_item(pg, 'Password', password)
    run(pg, 'Host')
    return wait(pg, "__shell.menu.screen && __shell.menu.screen.lanLobby", 30)


def find_and_open(pg, kind, room):
    to_kind(pg, kind)
    run(pg, 'Find game')
    hit = wait(pg, f"__shell.menu.items.some((i) => i.label === {room!r})", 40)
    if hit:
        run(pg, room)
        wait(pg, "__shell.menu.items.some((i) => ['Join', 'Download and join'].includes(i.label)) || "
                 "__shell.menu.items.some((i) => /You need/.test(i.text || ''))", 30)
    return hit


# a joiner in the game: its engine connected to the host's server
IN_GAME = "(() => { const s = __shell.session; if (!s || __shell.state !== 'game') return false; const n = s.engine.netState(); return n.net === 2 && n.conn === 5; })()"


def server_log(pg):
    return pg.evaluate("__shell.lanSession ? __shell.lanSession.server.log.join('\\n') : ''")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--kinds', default='lan,bt')
    ap.add_argument('--real', action='store_true')
    ap.add_argument('--verbose', action='store_true')
    a = ap.parse_args()
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    mods = http.server.ThreadingHTTPServer(('127.0.0.1', MODS_PORT), Mods)
    threading.Thread(target=mods.serve_forever, daemon=True).start()
    relay = subprocess.Popen(['node', os.path.join(HERE, 'linkrelay.mjs'), str(RELAY), *(['--real'] if a.real else [])],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    # (the relay's server list: a dead local port, so nothing goes out)
    base = f'http://127.0.0.1:{PORT}/index.html?relay=ws://127.0.0.1:9&server=http://127.0.0.1:{MODS_PORT}'
    errors = []
    try:
        time.sleep(1)
        with sync_playwright() as p:
            browser = launch(p)

            def page(name, linked=True, android=False):
                ctx = browser.new_context(viewport={'width': 960, 'height': 600})
                ctx.add_init_script(path=os.path.join(HERE, 'nolock.js'))
                if linked:
                    ctx.add_init_script(f"window.__linkRelay = {{ url: 'ws://127.0.0.1:{RELAY}', id: '{name}', capacitor: {'true' if android else 'false'} }};")
                    ctx.add_init_script(path=os.path.join(HERE, 'fakelink.js'))
                pg = ctx.new_page()
                pg.on('pageerror', lambda e: errors.append(f'{name}: {e}'))
                if a.verbose:
                    pg.on('console', lambda m: print(f'   [{name}]', m.text[:220], flush=True))
                pg.goto(base)
                pg.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=240000)
                pg.evaluate("(n) => import('./src/shell/settings.js').then((m) => m.update({ playerName: n, fullscreenGames: false }))", name)
                return pg

            # ---- the website ----
            W = page('Web', linked=False)
            mp = to_kind(W, 'lan')
            ok('LAN' in mp and 'Bluetooth' in mp, 'Multiplayer lists LAN and Bluetooth', mp)
            t = labels(W)
            ok(any('need the Zandronum HTML5 app' in x for x in t) and 'Get the app' in t, 'the website: LAN says the app is needed, with a link', t)
            W.context.close()

            A, B = page('Alpha'), page('Bravo')
            dm = {'game': 'freedoom2', 'mod': 'none', 'mode': 'dm', 'map': 'MAP01', 'bots': 0, 'max': 8, 'fraglimit': 0, 'timelimit': 0}
            for kind in a.kinds.split(','):
                K = KIND_NAME[kind]
                room = f'{K} DM'
                to_kind(A, kind)
                ok(labels(A)[:2] == ['Host a game', 'Find game'], f'{K}: Host a game and Find game', labels(A))
                ok(host_game(A, kind, {**dm, 'name': room}), f'{K}: Alpha hosts and is in its lobby', labels(A))
                ok(not B.evaluate(f"__shell.menu.items.some((i) => i.label === 'Code')"), f'{K}: Find game has no code field')
                hit = find_and_open(B, kind, room)
                ok(hit, f'{K}: Bravo finds the room', labels(B))
                ok(not A.evaluate(f"""(async () => {{ __shell.menu.push(__shell.S.lanFind('{kind}')); await new Promise((r) => setTimeout(r, 2500));
                    const own = __shell.menu.items.some((i) => i.label === {room!r}); __shell.menu.pop(); return own; }})()"""),
                   f'{K}: the host does not see its own room')
                t = labels(B)
                ok('freedoom2.wad' in t and 'Join' in t, f'{K}: the room page lists the IWAD and Join', t)
                run(B, 'Join')
                ok(wait(B, '__shell.menu.screen && __shell.menu.screen.lanLobby', 20), f'{K}: Bravo joins the lobby', labels(B))
                ok(wait(A, "__shell.menu.items.some((i) => /Bravo/.test((i.lines || []).join(' ')))", 10), f'{K}: Alpha sees Bravo in the lobby', labels(A))
                B.evaluate("__shell.menu.items.find((i) => i.label === 'Chat').submit('hello lan')")
                ok(wait(A, "__shell.menu.items.some((i) => /Bravo: hello lan/.test((i.lines || []).join(' ')))", 10), f'{K}: lobby chat')
                run(A, 'Start')
                ok(wait(A, "__shell.state === 'game' && !!__shell.lanSession", 90), f'{K}: Alpha starts and plays on its own server')
                ok(wait(B, IN_GAME, 90),
                   f'{K}: Bravo joins the game over the link', labels(B))
                ok(wait(A, "/Alpha joined the game/.test(__shell.lanSession.server.log.join('\\n')) && /Bravo joined the game/.test(__shell.lanSession.server.log.join('\\n'))", 30),
                   f"{K}: the host's server log has both joining", [l for l in server_log(A).split('\n') if 'join' in l.lower() or 'connect' in l.lower()][-6:])
                r0 = B.evaluate('__shell.session.relay.received')
                time.sleep(1.5)
                r1 = B.evaluate('__shell.session.relay.received')
                ok(r1 - r0 > 10 and B.evaluate('__shell.session.transport') == kind, f"{K}: Bravo's engine receives the server's datagrams over {K}", [r0, r1])
                # (a few tries: just after the join the player may still be respawning out of the
                # spectators, which puts it back on its start spot on a busy machine)
                for _try in range(3):
                    s0 = B.evaluate('__shell.engine.playerStatus()')
                    B.evaluate("__shell.engine.command('+forward')")
                    time.sleep(1.0)
                    B.evaluate("__shell.engine.command('-forward')")
                    time.sleep(0.6)
                    s1 = B.evaluate('__shell.engine.playerStatus()')
                    if s0 and s1 and abs(s1['x'] - s0['x']) + abs(s1['y'] - s0['y']) > 30:
                        break
                ok(s0 and s1 and abs(s1['x'] - s0['x']) + abs(s1['y'] - s0['y']) > 30, f'{K}: Bravo moves in the game', [s0 and (s0['x'], s0['y']), s1 and (s1['x'], s1['y'])])
                C = None
                if kind == 'lan':
                    C = page('Charlie')
                    find_and_open(C, kind, room)
                    ok('Join' in labels(C), 'LAN: Charlie sees the running game', labels(C))
                    run(C, 'Join')
                    ok(wait(C, IN_GAME, 90),
                       'LAN: Charlie joins late, straight into the running game', labels(C))
                    ok(wait(A, "/Charlie joined the game/.test(__shell.lanSession.server.log.join('\\n'))", 30), "LAN: the server log has Charlie joining")
                A.evaluate('__shell.quitToTitle()')
                for pg, who in [(B, 'Bravo')] + ([(C, 'Charlie')] if C else []):
                    told = wait(pg, f"__shell.state === 'title' && JSON.stringify({LABELS}).includes('The host left.')", 20)
                    ok(told, f'{K}: Alpha leaves: {who} is told the host left', [pg.evaluate('__shell.state'), labels(pg)])
                ok(not A.evaluate("import('./src/net/link.js').then((m) => m.hosting())"), f'{K}: Alpha no longer hosts')
                if C:
                    C.context.close()

            if 'lan' in a.kinds.split(','):
                # ---- a passworded room ----
                ok(host_game(A, 'lan', {**dm, 'name': 'Locked'}, password='secret'), 'password: Alpha hosts a passworded room')
                find_and_open(B, 'lan', 'Locked')
                B.evaluate("__shell.menu.pop()")
                wait(B, "__shell.menu.items.some((i) => i.label === 'Locked')", 10)
                row = B.evaluate("(() => { const it = __shell.menu.items.find((i) => i.label === 'Locked'); return it && it.value; })()")
                ok(row and 'locked' in row, 'password: Find shows the room locked', [row, labels(B)])
                run(B, 'Locked')
                wait(B, "__shell.menu.items.some((i) => i.label === 'Password')")
                set_item(B, 'Password', 'wrong')
                run(B, 'Join')
                ok(wait(B, "__shell.menu.items.some((i) => i.text === 'Wrong password.')", 15), 'password: a wrong password is refused', labels(B))
                ok(A.evaluate("__shell.menu.screen.items().find((i) => i.type === 'info').lines.length") == 1, 'password: the host has nobody new')
                set_item(B, 'Password', 'secret')
                run(B, 'Join')
                ok(wait(B, '__shell.menu.screen && __shell.menu.screen.lanLobby', 15), 'password: the right password gets in', labels(B))
                A.evaluate("__shell.menu.pop()")      # (Leave: the room closes)
                ok(wait(B, f"__shell.state === 'title' && JSON.stringify({LABELS}).includes('The host left.')", 15), 'password: Alpha leaves the lobby: Bravo is told')

                # ---- LIMEWAR: a PWAD bundled with the page, matched by MD5 ----
                ok(host_game(A, 'lan', {**dm, 'name': 'Lime', 'game': 'limewar', 'map': 'LIME01'}), 'LIMEWAR: Alpha hosts LIMEWAR')
                find_and_open(B, 'lan', 'Lime')
                t = labels(B)
                ok('limewar_zandro_v1.wad' in t and 'Included' in B.evaluate("JSON.stringify(__shell.menu.items.map((i) => i.value))") and 'Join' in t,
                   'LIMEWAR: the room page has limewar_zandro_v1.wad, included', t)
                run(B, 'Join')
                wait(B, '__shell.menu.screen && __shell.menu.screen.lanLobby', 15)
                run(A, 'Start')
                ok(wait(B, IN_GAME, 90) and wait(A, "/Bravo joined the game/.test(__shell.lanSession.server.log.join('\\n'))", 30),
                   'LIMEWAR: Bravo joins the game (the server accepts its files)', [l for l in server_log(A).split('\n') if 'Bravo' in l][-4:])
                A.evaluate('__shell.quitToTitle()')
                wait(B, "__shell.state === 'title'", 15)

                # ---- a catalog mod (the PSX Doom TC): the host downloads it, then the joiner ----
                if all(os.path.exists(os.path.join(MODS, f)) for f in PSXTC):
                    A.evaluate("(lan) => import('./src/shell/settings.js').then((m) => m.update({ lan: { ...m.settings.lan, ...lan } }))",
                               {**dm, 'name': 'PSX', 'mod': 'psxtc', 'mode': 'coop'})
                    to_kind(A, 'lan')
                    run(A, 'Host a game')
                    wait(A, "__shell.menu.items.some((i) => i.label === 'Password')")
                    set_item(A, 'Password', '')
                    run(A, 'Host')
                    asked = wait(A, "__shell.menu.items.some((i) => /^Download/.test(i.label || ''))", 15)
                    ok(asked, 'catalog mod: hosting the PSX Doom TC asks to download it first', labels(A))
                    if asked:
                        A.evaluate("__shell.menu.items.find((i) => /^Download/.test(i.label || '')).run()")
                    ok(wait(A, "__shell.menu.screen && __shell.menu.screen.lanLobby", 180), 'catalog mod: Alpha downloads it and hosts', labels(A))
                    find_and_open(B, 'lan', 'PSX')
                    t = labels(B)
                    ok('psxdoomzandro_v2.0.pk3' in t and 'Download and join' in t, 'catalog mod: the room page offers its files to download', t)
                    run(B, 'Download and join')
                    ok(wait(B, '__shell.menu.screen && __shell.menu.screen.lanLobby', 180), 'catalog mod: Bravo downloads them and joins the lobby', labels(B))
                    run(A, 'Start')
                    ok(wait(B, IN_GAME, 120) and wait(A, "/Bravo joined the game/.test(__shell.lanSession.server.log.join('\\n'))", 30),
                       'catalog mod: Bravo plays on the PSX Doom TC (the server accepts its files)', [l for l in server_log(A).split('\n') if 'Bravo' in l or 'auth' in l.lower()][-4:])
                    A.evaluate('__shell.quitToTitle()')
                    wait(B, "__shell.state === 'title'", 15)
                else:
                    print('SKIP catalog mod: no PSX Doom TC files in', MODS)

                # ---- a WAD of the host's own ----
                sha = A.evaluate("""(async () => {
                    const name = 'ZHTEST', data = new TextEncoder().encode('zandronum html5 lan test'.repeat(40));
                    const b = new Uint8Array(12 + data.length + 16), dv = new DataView(b.buffer);
                    b.set(new TextEncoder().encode('PWAD')); dv.setInt32(4, 1, true); dv.setInt32(8, 12 + data.length, true);
                    b.set(data, 12); dv.setInt32(12 + data.length, 12, true); dv.setInt32(16 + data.length, data.length, true);
                    b.set(new TextEncoder().encode(name), 20 + data.length);
                    const { library } = await import('./src/wads/library.js');
                    return (await library.addBytes(b, 'my_own_test.wad')).sha1; })()""")
                ok(host_game(A, 'lan', {**dm, 'name': 'Own WAD', 'game': 'own:' + sha}), "own file: Alpha hosts on a WAD of its own")
                info = A.evaluate("__shell.menu.items.map((i) => i.text).filter(Boolean)")
                ok(any('Freedoom: Phase 2' in x or 'my_own_test' in x for x in info), 'own file: the lobby shows the game', info)
                C = page('Charlie')
                find_and_open(C, 'lan', 'Own WAD')
                t = labels(C)
                ok(any('You need my_own_test.wad' in x for x in t) and 'Join' not in t, 'own file: Charlie is told which file they need (no Join)', t)
                C.context.close()
                A.evaluate("__shell.menu.pop()")
                A.evaluate("(s) => import('./src/wads/library.js').then((m) => m.library.remove(s))", sha)
            if 'lan' in a.kinds.split(',') and not a.real:
                # ---- the Android app's plugin shape (ZanLink through Capacitor), both ends ----
                A.context.close()
                B.context.close()
                D, E = page('Delta', android=True), page('Echo', android=True)
                ok(D.evaluate("import('./src/net/native-link.js').then((m) => !!m.nativeLink() && !window.__zanLinkTest)"), 'Android: the page takes the ZanLink plugin')
                ok(host_game(D, 'lan', {**dm, 'name': 'Phone DM'}), 'Android: Delta hosts')
                find_and_open(E, 'lan', 'Phone DM')
                run(E, 'Join')
                ok(wait(E, '__shell.menu.screen && __shell.menu.screen.lanLobby', 20), 'Android: Echo joins the lobby', labels(E))
                run(D, 'Start')
                ok(wait(E, IN_GAME, 90) and wait(D, "/Echo joined the game/.test(__shell.lanSession.server.log.join('\\n'))", 30), 'Android: Echo plays on Delta\'s server')
                D.evaluate('__shell.quitToTitle()')
                ok(wait(E, f"__shell.state === 'title' && JSON.stringify({LABELS}).includes('The host left.')", 20), 'Android: Delta leaves: Echo is told')
            ok(not errors, 'no page errors', errors[:3])
            browser.close()
    finally:
        relay.terminate()
        web.shutdown()
        mods.shutdown()
    print('ALL PASS' if not fails else f'{len(fails)} FAILED: ' + '; '.join(fails))
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
