"""Online splitscreen: two players from one page join a release Zandronum 3.2.1 server through the
relay (net.py's loopback server and local relay; never the user's live servers). Headless, fake pads.

    python tools/verify/splitscreen_online.py

Checks: the server's page offers "Players here"; with 2, both seats join as separate
players (the server logs both names, each from its own relay socket: its own UDP port); the pad moves
player 2 only; leaving takes both out (the server logs both disconnects) and comes back to the title.
Ports as net.py (ZANDRONUM_TEST_PORT, ZANDRONUM_RELAY_PORT, ZANDRONUM_SRV_PORT).
"""
import math, os, re, sys, time
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
import net as N  # noqa: E402

FAKEPADS = os.path.join(os.path.dirname(__file__), 'fakepads.js')
fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


JOIN = """async ([name]) => {
  const S = await import('/src/shell/settings.js');
  S.update({ playerName: 'SeatA', onlineSeats: 2, local: { ...S.settings.local, devices: ['kbd', 'pad0', 'pad1', 'pad2'], names: ['x', 'SeatB', 'SeatC', 'SeatD'] } });
  const items = () => __shell.menu.items;
  __shell.menu.reset(__shell.S.main());
  __shell.menu.push(__shell.S.multiplayer());
  let t0 = Date.now(), row;
  while (!(row = items().find((i) => i.type === 'action' && (i.label || '').includes(name))) && Date.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 300));
  if (!row) return { error: 'not listed' };
  row.run();
  t0 = Date.now();
  let join;
  while (!(join = items().find((i) => i.type === 'action' && /join/i.test(i.label || ''))) && Date.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 300));
  const page = items().map((i) => i.label || i.text).filter(Boolean);
  if (!join) return { error: 'no Join', page };
  join.run();
  t0 = Date.now();
  while (__shell.state !== 'game' && Date.now() - t0 < 120000) await new Promise((r) => setTimeout(r, 300));
  await new Promise((r) => setTimeout(r, 3000));
  return { state: __shell.state, page, seats: __shell.local ? __shell.local.engines.length : 0, screen: __shell.menu.items.map((i) => i.text || i.label).join(' | ') };
}"""


def main():
    web = N.serve()
    relay = N.Relay()
    srv = N.Server('SPLIT', 'freedoom2.wad', [], (), 'MAP01')
    try:
        srv.wait(r'(?i)UDP Initialized|IP address', 30)
        time.sleep(14)                     # (the relay polls its servers every 11 s in tests)
        with sync_playwright() as p:
            b = N.launch(p)
            ctx = b.new_context(viewport={'width': 1280, 'height': 720})
            page = N.new_page(ctx)
            page.add_init_script(path=FAKEPADS)
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(f'http://127.0.0.1:{N.HTTP_PORT}/index.html?relay=ws://127.0.0.1:{N.RELAY_PORT}')
            page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=60000)
            page.evaluate('__padConnect(0)')
            r = page.evaluate(JOIN, ['zhtml5 test SPLIT'])
            check('the server page offers "Players here"', 'Players here' in (r.get('page') or []), r.get('page'))
            check('two seats in the game', r.get('state') == 'game' and r.get('seats') == 2, r)
            both = srv.wait(r'SeatA.*(entered|joined) the game', 20) and srv.wait(r'SeatB.*(entered|joined) the game', 20)
            log = srv.log()
            check('the server sees two separate players joined', both, [l for l in log.splitlines() if 'Seat' in l][:6])
            ports = set(re.findall(r'Seat[AB] \(127\.0\.0\.1:(\d+)\)', log))
            check('each from its own relay socket (two UDP ports)', len(ports) == 2, ports)
            st = lambda: page.evaluate('__shell.local.engines.map((e) => e.playerStatus())')
            time.sleep(1.5)
            s0 = st()
            page.evaluate('__padSet(0, { axes: [0, -1, 0, 0] })')
            time.sleep(0.8)
            page.evaluate('__padSet(0, { axes: [0, 0, 0, 0] })')
            time.sleep(0.6)
            s1 = st()
            m = [round(math.hypot(b_['x'] - a_['x'], b_['y'] - a_['y'])) for a_, b_ in zip(s0, s1)]
            check('the pad moves player 2 only', m[1] > 100 and m[0] < 5, m)
            page.evaluate('__shell.quitToTitle()')
            time.sleep(2)
            check('leaving takes both seats out (the server logs both)', srv.wait(r'SeatA.*disconnected', 15) and srv.wait(r'SeatB.*disconnected', 15),
                  [l for l in srv.log().splitlines() if 'Seat' in l][-4:])
            check('back at the title, no seats', page.evaluate("[__shell.state, !!__shell.local, document.querySelectorAll('#game .seat').length]") == ['title', False, 0])
            check('no page errors', not errors, errors[:3])
            b.close()
    finally:
        srv.stop()
        relay.stop()
        web.shutdown()
    print('splitscreen_online: ALL PASS' if not fails else f'splitscreen_online: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
