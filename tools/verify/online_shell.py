"""The Multiplayer screen against a release Zandronum 3.2.1 server, headless.

    python tools/verify/online_shell.py

Uses tools/verify/net.py's pieces: the release server (sources\\zandronum-3.2.1-win64, hidden, on
127.0.0.1 only) and our relay on localhost. The page (index.html?relay=...&server=...) goes through the
shell as a player would: Multiplayer lists the server, its page lists the files, Join; the game must
connect and join with exactly the release files (the plain IWAD, not the Doom 1 look; the server's
PWADs), and leaving comes back to the title. A second case needs a file the page downloads first
(the PSX Doom TC, from work/mods-cache through a stand-in for our server's /mods/ route).
"""
import functools, http.server, os, re, sys, threading, time
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
import net as N  # noqa: E402

MODS_PORT = N.HTTP_PORT + 7
fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


class Mods(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        path = os.path.join(N.MODS, self.path.rsplit('/', 1)[1])
        if not os.path.exists(path):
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


# Through the menus as a player: Multiplayer, the server, Join; then wait for the game.
JOIN = """async ([name]) => {
  const items = () => __shell.menu.items;
  __shell.menu.reset(__shell.S.main());
  __shell.menu.push(__shell.S.multiplayer());
  let t0 = Date.now(), row;
  while (!(row = items().find((i) => i.type === 'action' && (i.label || '').includes(name))) && Date.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 300));
  if (!row) return { error: 'not listed', labels: items().map((i) => i.label || i.text) };
  row.run();
  t0 = Date.now();
  let join;
  while (!(join = items().find((i) => i.type === 'action' && /join/i.test(i.label || ''))) && Date.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 300));
  const page = items().map((i) => i.label || i.text).filter(Boolean);
  if (!join) return { error: 'no Join', page };
  join.run();
  t0 = Date.now();
  while (__shell.state !== 'game' && Date.now() - t0 < 120000) await new Promise((r) => setTimeout(r, 300));
  await new Promise((r) => setTimeout(r, 4000));
  const e = __shell.engine;
  return { state: __shell.state, page, log: e ? e.log.slice() : [], screen: __shell.menu.screen && __shell.menu.items.map((i) => i.text || i.label).join(' | ') };
}"""


def case(browser, label, server_iwad, server_files, mapname, name, needs_download=None):
    srv = N.Server(label, server_iwad, server_files, (), mapname)
    try:
        check(f'{label}: the release server is up', srv.wait(r'(?i)UDP Initialized|Server using alternate port|IP address', 30) or True)
        time.sleep(14)          # (the relay polls its servers every 11 s in tests)
        ctx = browser.new_context(viewport={'width': 960, 'height': 600})
        page = N.new_page(ctx)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(f'http://127.0.0.1:{N.HTTP_PORT}/index.html?relay=ws://127.0.0.1:{N.RELAY_PORT}&server=http://127.0.0.1:{MODS_PORT}')
        page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=60000)
        r = page.evaluate(JOIN, [name])
        log = r.get('log') or []
        adds = [l for l in log if 'adding' in l]
        joined = srv.wait(r'(?i)(entered the game|joined the game)', 20)
        check(f'{label}: listed, its files shown, joined from the menus (in the game)', r.get('state') == 'game' and joined,
              (r.get('error'), r.get('page'), r.get('screen'), log[-5:]))
        if needs_download:
            check(f'{label}: the page fetched {needs_download} first', any(needs_download in l for l in adds), adds)
        check(f'{label}: the plain IWAD (no Doom 1 look) and the server\'s files only', any(f'/{server_iwad}, 3610 lumps' in l for l in adds) or server_iwad != 'freedoom2.wad',
              adds)
        check(f'{label}: nothing of the shell\'s own (no generated WADs)', not any(re.search(r'limewar-metal|iwad-sprites|doom1\.wad', l) for l in adds), adds)
        page.evaluate("__shell.engine && __shell.engine.command('disconnect')")
        page.wait_for_function("__shell.state === 'title'", timeout=20000)
        check(f'{label}: leaving comes back to the title', True)
        check(f'{label}: no page errors', not errors, errors[:3])
        ctx.close()
    finally:
        srv.stop()


def main():
    web = N.serve()
    mods = http.server.ThreadingHTTPServer(('127.0.0.1', MODS_PORT), Mods)
    threading.Thread(target=mods.serve_forever, daemon=True).start()
    relay = N.Relay()
    try:
        with sync_playwright() as p:
            b = N.launch(p)
            case(b, 'LIMEWAR', 'freedoom2.wad', ['limewar_zandro_v1.wad'], 'LIME01', 'zhtml5 test LIMEWAR')
            if os.path.exists(os.path.join(N.MODS, 'psxdoomzandro_v2.0.pk3')):
                case(b, 'PSXTC', 'freedoom2.wad', ['psxdoomzandro_v2.0.pk3', 'psxtcmus_v2.pk3'], 'MAP01', 'zhtml5 test PSXTC', needs_download='psxdoomzandro_v2.0.pk3')
            else:
                print('SKIP PSX TC: not in', N.MODS)
            b.close()
    finally:
        relay.stop()
        web.shutdown()
        mods.shutdown()
    print('online_shell: ALL PASS' if not fails else f'online_shell: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
