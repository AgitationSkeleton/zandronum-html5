"""Online rooms (docs/research/rooms.md), headless, against a local `wrangler dev` of server/ (the Room
and Lobby Durable Objects):

    "C:/Program Files/Python313/python.exe" tools/verify/rooms.py [--verbose] [--no-mod]

Alpha hosts (Multiplayer > Host a game: a room at once, its code in the address as ?join=CODE) a
Freedoom: Phase 2 deathmatch for 16 with 12 bots; Bravo joins by code, Charlie by the invite link;
the room list shows the room; lobby chat, the host's settings (the others see them, read-only),
Ready (Start waits for it); Start: Alpha's page runs Zandronum's server and plays on it, Bravo and
Charlie's engines join it through the room server (the server log has them, Bravo receives the
server's datagrams and moves); Delta joins late, straight into the running game (16 players: 4
people and 12 bots); Alpha ends the game: everyone is back in the lobby, the room kept. A password
(Echo: wrong one refused, right one in). Brutal Doom 64 in the settings: only its deathmatch levels
in deathmatch, its campaign in co-op, never a TITLEMAP. A curated mod (the PSX Doom TC, from a
stand-in of our server's /mods/ serving work/mods-cache, as lan.py): the host downloads it when
starting, the joiner is offered it and plays. The host's page closing during a game: the others are
told and get the room (Bravo hosts it now). Everyone leaving: the room is gone from the list.
Nothing leaves 127.0.0.1: the relay's server list points at a dead local port.
"""
import argparse, functools, http.server, json, os, subprocess, sys, threading, time, urllib.request, shutil
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import launch  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
PORT = int(os.environ.get('ZANDRONUM_ROOMS_TEST_PORT', '9041'))
ROOMS = int(os.environ.get('ZANDRONUM_ROOMS_SERVER_PORT', '9042'))
MODS_PORT = int(os.environ.get('ZANDRONUM_ROOMS_MODS_PORT', '9043'))
MODS = os.environ.get('ZANDRONUM_MODS', os.path.join(ROOT, 'work', 'mods-cache'))
PSXTC = ['psxdoomzandro_v2.0.pk3', 'psxtcmus_v2.pk3']
WRANGLER = os.environ.get('WRANGLER_JS') or next((p for p in [
    os.path.join(ROOT, 'server', 'node_modules', 'wrangler', 'bin', 'wrangler.js'),
    os.path.join(ROOT, '..', 'zandronum-html5-priv', 'server', 'node_modules', 'wrangler', 'bin', 'wrangler.js')] if os.path.exists(p)), None)
STATE = os.path.join(ROOT, 'work', 'rooms-wrangler-state')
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
        if os.path.basename(path) not in PSXTC or not os.path.exists(path):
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
ROOM = '__shell.S.room()'
IN_LOBBY = '!!(__shell.menu.screen && __shell.menu.screen.roomLobby && __shell.S.room() && __shell.S.room().conn.room)'
# a joiner in the game: its engine connected to the host's server
IN_GAME = "(() => { const s = __shell.session; if (!s || __shell.state !== 'game') return false; const n = s.engine.netState(); return n.net === 2 && n.conn === 5; })()"


def labels(pg):
    return pg.evaluate(LABELS)


def run(pg, label, timeout=20):
    found = wait(pg, f"__shell.menu.items.some((i) => i.label === {label!r} && i.run && !i.disabled)", timeout)
    if found:
        pg.evaluate(f"__shell.menu.items.find((i) => i.label === {label!r} && i.run && !i.disabled).run()")
    return found


def set_item(pg, label, value):
    pg.evaluate("([l, v]) => __shell.menu.items.find((i) => i.label === l).set(v)", [label, value])


def multiplayer(pg):
    pg.evaluate("() => { __shell.menu.reset(__shell.S.main()); __shell.menu.push(__shell.S.multiplayer()); }")
    return labels(pg)


def server_log(pg):
    return pg.evaluate("__shell.lanSession ? __shell.lanSession.server.log.join('\\n') : ''")


def joined(pg, name):
    return f"/{name} (joined|entered) the game/.test(__shell.lanSession ? __shell.lanSession.server.log.join('\\n') : '')"


def moves(pg):
    # (a few tries: just after the join the player may still be respawning out of the spectators, and
    # twelve bots may have fragged it: dead, Use respawns it)
    s0 = s1 = None
    for _ in range(6):
        s0 = pg.evaluate('__shell.engine.playerStatus()')
        if s0 and s0['health'] <= 0:
            pg.evaluate("__shell.engine.command('+use')")
            time.sleep(0.3)
            pg.evaluate("__shell.engine.command('-use')")
            time.sleep(1.2)
            continue
        pg.evaluate("__shell.engine.command('+forward')")
        time.sleep(1.0)
        pg.evaluate("__shell.engine.command('-forward')")
        time.sleep(0.6)
        s1 = pg.evaluate('__shell.engine.playerStatus()')
        if s0 and s1 and abs(s1['x'] - s0['x']) + abs(s1['y'] - s0['y']) > 30:
            return True, None
    return False, [s0 and (s0['x'], s0['y'], s0['health']), s1 and (s1['x'], s1['y'], s1['health'])]


def listed(code):
    try:
        with urllib.request.urlopen(f'http://127.0.0.1:{ROOMS}/lobbies', timeout=5) as r:
            return any(x['code'] == code for x in json.load(r)['rooms'])
    except Exception:
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--verbose', action='store_true')
    ap.add_argument('--no-mod', action='store_true')
    a = ap.parse_args()
    if not WRANGLER:
        print('FAIL wrangler not found (npm ci in server/, or set WRANGLER_JS)')
        sys.exit(2)
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    mods = http.server.ThreadingHTTPServer(('127.0.0.1', MODS_PORT), Mods)
    threading.Thread(target=mods.serve_forever, daemon=True).start()
    shutil.rmtree(STATE, ignore_errors=True)
    wr = subprocess.Popen(['node', WRANGLER, 'dev', '--port', str(ROOMS), '--ip', '127.0.0.1', '--show-interactive-dev-session=false',
                           '--persist-to', STATE], cwd=os.path.join(ROOT, 'server'), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f'http://127.0.0.1:{PORT}/index.html?relay=ws://127.0.0.1:9&server=http://127.0.0.1:{MODS_PORT}&rooms=http://127.0.0.1:{ROOMS}'
    errors = []
    try:
        up = False
        for _ in range(120):
            try:
                with urllib.request.urlopen(f'http://127.0.0.1:{ROOMS}/health', timeout=2) as r:
                    up = r.status == 200
            except Exception:
                pass
            if up:
                break
            time.sleep(0.5)
        if not ok(up, 'the room server (wrangler dev) is up'):
            return
        with sync_playwright() as p:
            browser = launch(p)

            def page(name, url=base):
                ctx = browser.new_context(viewport={'width': 1280, 'height': 720})
                ctx.add_init_script(path=os.path.join(HERE, 'nolock.js'))
                pg = ctx.new_page()
                pg.on('pageerror', lambda e: errors.append(f'{name}: {e}'))
                if a.verbose:
                    pg.on('console', lambda m: print(f'   [{name}]', m.text[:220], flush=True))
                pg.goto(base)
                pg.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=240000)
                pg.evaluate("(n) => import('./src/shell/settings.js').then((m) => m.update({ playerName: n, fullscreenGames: false }))", name)
                if url != base:
                    pg.goto(url)
                    pg.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=240000)
                return pg

            def draft(pg, d):
                pg.evaluate("(d) => import('./src/shell/lobby/roomgame.js').then((m) => m.setDraft(d))", d)

            A = page('Alpha')
            mp = multiplayer(A)
            ok(mp[:3] == ['Host a game', 'Find game', 'Join by code'] and 'LAN' in mp, 'Multiplayer: Host a game, Find game, Join by code (and LAN)', mp)
            draft(A, {'key': 'freedoom2', 'mod': 'none', 'map': 'MAP01', 'mode': 'deathmatch', 'bots': 12, 'maxPlayers': 16, 'fraglimit': 0,
                      'timelimit': 0, 'name': 'Rooms DM', 'access': 'public', 'readyUp': True, 'late': True, 'flags': {'noMonsters': True}})
            run(A, 'Host a game')
            ok(wait(A, IN_LOBBY, 30), 'Alpha hosts: a room at once, in its lobby', labels(A))
            code = A.evaluate(f'{ROOM}.conn.code')
            ok(code and f'join={code}' in A.evaluate('location.search'), 'the room code is in the address (?join=CODE)', [code, A.evaluate('location.search')])
            ok(A.evaluate(f'{ROOM}.conn.isHost') and A.evaluate("__shell.menu.panels().map((p) => p.id).join()") == 'players,buttons,chat,map,room,settings',
               "the lobby: players, buttons, chat, game, room, settings", A.evaluate("__shell.menu.panels().map((p) => p.id)"))
            ok(A.evaluate(f"document.querySelector('.roomcode') && document.querySelector('.roomcode').dataset.code") == code, 'the lobby shows the code')

            # the room list
            G = page('Golf')
            multiplayer(G)
            run(G, 'Find game')
            ok(wait(G, f"__shell.menu.items.some((i) => i.room === {code!r} && i.label === 'Rooms DM')", 20), 'Find game lists the room', labels(G))

            # join by code
            B = page('Bravo')
            multiplayer(B)
            run(B, 'Join by code')
            set_item(B, 'Code', code.lower())
            run(B, 'Join')
            ok(wait(B, IN_LOBBY, 20), 'Bravo joins by code (typed in lower case)', labels(B))
            ok(wait(A, f"{ROOM}.conn.room.members.some((m) => m.name === 'Bravo')", 10), 'Alpha sees Bravo')
            # join by invite link
            C = page('Charlie', base + f'&join={code}')
            ok(wait(C, IN_LOBBY, 30), 'Charlie joins by the invite link', labels(C))
            ok(wait(A, f"{ROOM}.conn.room.members.length === 3", 10), 'three in the room')

            # chat, settings, ready
            B.evaluate("__shell.menu.items.find((i) => i.id === 'room-chat').submit('hello room')")
            ok(wait(A, f"{ROOM}.conn.chat.some((c) => c.name === 'Bravo' && c.text === 'hello room')", 10) and
               wait(C, f"{ROOM}.conn.chat.some((c) => c.text === 'hello room')", 10), 'lobby chat reaches everyone')
            set_item(A, 'Map', 'MAP02')
            ok(wait(B, f"{ROOM}.conn.room.settings.map === 'MAP02'", 10), "the host's settings reach the others (Map)")
            ro = B.evaluate("__shell.menu.panels().find((p) => p.id === 'settings').items.filter((i) => i.type === 'dropdown').every((i) => i.readonly)")
            ok(ro, "the others see the settings read-only")
            ok(A.evaluate("__shell.menu.items.some((i) => i.label === 'Start' && i.disabled)"), 'Start waits for everyone to be ready', labels(A))
            for pg in (B, C):
                set_item(pg, 'Ready', True)
            ok(wait(A, "__shell.menu.items.some((i) => i.label === 'Start' && !i.disabled)", 10), 'everyone ready: Start', labels(A))

            # Brutal Doom 64 in the settings: deathmatch levels only in DM, the campaign in co-op, never a TITLEMAP
            draft(A, {'mod': 'bd64'})
            A.evaluate('__shell.menu.render()')
            dm_maps = A.evaluate("(__shell.menu.items.find((i) => i.label === 'Map') || {options: []}).options.map((o) => o[0])")
            set_item(A, 'Mode', 'cooperative')
            coop_maps = A.evaluate("(__shell.menu.items.find((i) => i.label === 'Map') || {options: []}).options.map((o) => o[0])")
            ok(dm_maps and all(m.startswith('64DM') for m in dm_maps) and coop_maps and not any(m.startswith('64DM') or m == 'TITLEMAP' for m in coop_maps),
               'Brutal Doom 64: its deathmatch levels in deathmatch, its campaign in co-op, no TITLEMAP', [dm_maps, coop_maps[:3]])
            ok(wait(B, f"{ROOM}.conn.room.settings.mod === 'bd64' && {ROOM}.conn.room.settings.mode === 'cooperative'", 10), 'the others see the mod')
            draft(A, {'mod': 'none', 'mode': 'deathmatch', 'map': 'MAP02'})
            A.evaluate('__shell.menu.render()')
            ok(wait(B, f"{ROOM}.conn.room.settings.mod === 'none' && {ROOM}.conn.room.settings.map === 'MAP02'", 10), 'back to Freedoom: Phase 2 DM')
            for pg in (B, C):
                wait(pg, "__shell.menu.items.some((i) => i.label === 'Ready')", 5)
                set_item(pg, 'Ready', True)
            wait(A, "__shell.menu.items.some((i) => i.label === 'Start' && !i.disabled)", 10)

            # Start: the host's server, the joiners in it
            run(A, 'Start')
            ok(wait(A, "__shell.state === 'game' && !!__shell.lanSession", 90), "Start: Alpha's page runs the server and plays on it")
            ok(wait(B, IN_GAME, 90) and wait(C, IN_GAME, 90), "Bravo and Charlie are in the host's game", [labels(B), labels(C)])
            ok(wait(A, joined(A, 'Alpha') + ' && ' + joined(A, 'Bravo') + ' && ' + joined(A, 'Charlie'), 30),
               "the host's server log has them joining", [l for l in server_log(A).split('\n') if 'game' in l.lower()][-8:])
            r0 = B.evaluate('__shell.session.relay.received')
            time.sleep(1.5)
            r1 = B.evaluate('__shell.session.relay.received')
            ok(r1 - r0 > 10 and B.evaluate('__shell.session.transport') == 'room', "Bravo's engine receives the server's datagrams through the room", [r0, r1])
            mv, info = moves(B)
            ok(mv, 'Bravo moves in the game', info)
            # a late joiner, straight in
            D = page('Delta')
            multiplayer(D)
            run(D, 'Join by code')
            set_item(D, 'Code', code)
            run(D, 'Join')
            ok(wait(D, IN_GAME, 90), 'Delta joins late, straight into the running game', labels(D))
            ok(wait(A, joined(A, 'Delta'), 30), "the server log has Delta joining")
            time.sleep(3)
            # (bots may share a name: every line counts)
            n = A.evaluate("__shell.lanSession.server.log.filter((l) => / (joined|entered) the game/.test(l)).length")
            ok(n >= 16, f'16 players in the game: 4 people and 12 bots ({n} joined)', [l for l in server_log(A).split('\n') if 'game' in l.lower()][-20:])

            # the host ends the game: everyone back in the lobby
            A.evaluate('__shell.quitToTitle()')
            ok(wait(A, IN_LOBBY, 20), 'Alpha ends the game: back in the lobby, the room kept', labels(A))
            for pg, who in [(B, 'Bravo'), (C, 'Charlie'), (D, 'Delta')]:
                ok(wait(pg, IN_LOBBY + " && __shell.state === 'title'", 30), f'{who} is back in the lobby', [pg.evaluate('__shell.state'), labels(pg)])
            ok(B.evaluate("JSON.stringify(__shell.menu.items.map((i) => i.text || ''))").find('ended the game') >= 0, 'and told why', labels(B))
            D.context.close()

            # a password
            A.evaluate("__shell.menu.items.find((i) => i.id === 'room-privacy').set('password')")
            wait(A, "__shell.menu.items.some((i) => i.label === 'Password')", 5)
            set_item(A, 'Password', 'secret')
            ok(wait(A, f"{ROOM}.conn.room.access === 'password'", 10), 'the host sets a password')
            E = page('Echo')
            multiplayer(E)
            run(E, 'Join by code')
            set_item(E, 'Code', code)
            run(E, 'Join')
            ok(wait(E, "__shell.menu.screen && __shell.menu.screen.title === 'Password'", 15), 'a password room asks for it', labels(E))
            set_item(E, 'Password', 'wrong')
            run(E, 'Join')
            ok(wait(E, "__shell.menu.items.some((i) => i.text === 'Wrong password.')", 15), 'a wrong password is refused', labels(E))
            set_item(E, 'Password', 'secret')
            run(E, 'Join')
            ok(wait(E, IN_LOBBY, 15), 'the right one gets in', labels(E))
            E.context.close()
            A.evaluate("__shell.menu.items.find((i) => i.id === 'room-privacy').set('public')")
            wait(A, f"{ROOM}.conn.room.access === 'public'", 10)

            # a curated mod: the PSX Doom TC (co-op)
            if not a.no_mod and all(os.path.exists(os.path.join(MODS, f)) for f in PSXTC):
                C.context.close()
                draft(A, {'key': 'freedoom2', 'mod': 'psxtc', 'mode': 'cooperative', 'map': 'MAP01', 'bots': 0})
                A.evaluate('__shell.menu.render()')
                ok(wait(B, f"{ROOM}.conn.room.settings.mod === 'psxtc'", 10), 'the host picks the PSX Doom TC; the others see it')
                set_item(B, 'Ready', True)
                wait(A, "__shell.menu.items.some((i) => i.label === 'Start' && !i.disabled)", 10)
                run(A, 'Start')
                asked = wait(A, "__shell.menu.items.some((i) => /^Download/.test(i.label || ''))", 15)
                ok(asked, 'the host is asked to download the mod first', labels(A))
                if asked:
                    A.evaluate("__shell.menu.items.find((i) => /^Download/.test(i.label || '')).run()")
                ok(wait(A, "__shell.state === 'game' && !!__shell.lanSession", 240), 'the host downloads it and plays', labels(A))
                offer = wait(B, "__shell.menu.items.some((i) => /^Download and join/.test(i.label || ''))", 30)
                ok(offer, 'the joiner is offered the download (Download and join)', labels(B))
                if offer:
                    B.evaluate("__shell.menu.items.find((i) => /^Download and join/.test(i.label || '')).run()")
                ok(wait(B, IN_GAME, 240) and wait(A, joined(A, 'Bravo'), 30), 'Bravo downloads it and plays on the PSX Doom TC (the server accepts the files)',
                   [labels(B), [l for l in server_log(A).split('\n') if 'Bravo' in l][-3:]])
                # the host's page closes during the game: the others are told, and get the room
                A.close()
                told = wait(B, IN_LOBBY + f" && {ROOM}.conn.isHost", 60)
                ok(told, "the host's page closes: Bravo is back in the lobby and hosts the room", [B.evaluate('__shell.state'), labels(B)])
                ok(B.evaluate(f"{ROOM}.conn.chat.some((c) => c.system && /Alpha left/.test(c.text))"), 'everyone is told the host left', B.evaluate(f'{ROOM}.conn.chat.slice(-3)'))
            else:
                print('SKIP curated mod: no PSX Doom TC files in', MODS)
                A.evaluate("__shell.menu.items.find((i) => i.label === 'Leave').run()")
                told = wait(B, IN_LOBBY + f" && {ROOM}.conn.isHost", 30)
                ok(told and B.evaluate(f"{ROOM}.conn.chat.some((c) => c.system && /Alpha left/.test(c.text))"), 'the host leaves: the others are told, Bravo hosts the room')
                C.context.close()

            # everyone out: the room is gone from the list
            time.sleep(1.5)
            ok(listed(code) is True, 'the room is listed under its new host')
            run(B, 'Leave')
            ok(wait(B, "!__shell.S.room()", 10), 'Bravo leaves')
            t0 = time.time()
            while time.time() - t0 < 30 and listed(code):
                time.sleep(1)
            ok(listed(code) is False, 'the room is gone from the list')
            run(G, 'Refresh')
            ok(wait(G, f"!__shell.menu.items.some((i) => i.room === {code!r}) && !__shell.menu.items.some((i) => i.text === 'Looking for rooms...')", 15),
               'Find game no longer lists it', labels(G))
            ok(not errors, 'no page errors', errors[:3])
            browser.close()
    finally:
        if os.name == 'nt':
            subprocess.run(['taskkill', '/PID', str(wr.pid), '/T', '/F'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            wr.terminate()
        web.shutdown()
        mods.shutdown()
        time.sleep(1)
        shutil.rmtree(STATE, ignore_errors=True)
    print('ALL PASS' if not fails else f'{len(fails)} FAILED: ' + '; '.join(fails))
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
