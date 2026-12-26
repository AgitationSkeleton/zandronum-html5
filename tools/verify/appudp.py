"""The Android app's own UDP (src/net/direct.js, mobile/.../UdpPlugin.java), headless: the page gets a
stand-in for Capacitor's ZanUdp plugin shaped exactly as the app's WebView gives it (Capacitor's
generated plugin JS: open and close return promises, send, a RETURN_NONE method, returns a callback
id string), and its datagrams go to a RELEASE Zandronum 3.2.1 server on 127.0.0.1 through real UDP
sockets in this script. tools/verify/net.py's pieces (the server, our relay for the fallback).

    python tools/verify/appudp.py

Checks: joined from the menus over the app's own UDP (no relay session); the game goes on; a network
that drops the app's UDP: the join falls back to the relay by itself and gets in.
"""
import base64, os, socket, sys, time
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
import net as N  # noqa: E402
from online_shell import JOIN  # noqa: E402

fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


# Capacitor on Android, as JSExport.getPluginJS writes it for UdpPlugin, with the datagrams handed
# to this script (window.__udpPump: out [[id, addr, b64]] -> in [[id, addr, b64]])
FAKE = """(() => {
  let next = 1;
  const out = [], listeners = [];
  const ZanUdp = {
    open: () => Promise.resolve({ id: next++ }),
    send: (o) => { out.push([o.id, o.addr, o.data]); return 'cb' + Math.random(); },   // RETURN_NONE: a callback id
    close: (o) => { out.push([o.id, '', '']); return Promise.resolve(); },
    addListener: (ev, f) => { if (ev === 'packet') listeners.push(f); return { remove: async () => {} }; },
  };
  window.Capacitor = {
    isNativePlatform: () => true, getPlatform: () => 'android',
    Plugins: { ZanUdp, App: { getInfo: () => Promise.resolve({ version: '0.0.0' }), addListener: () => ({ remove() {} }) } },
  };
  let busy = false;
  setInterval(async () => {
    if (busy || !window.__udpPump) return;
    busy = true;
    try {
      const got = await window.__udpPump(out.splice(0));
      for (const [id, addr, data] of got) for (const f of listeners) f({ id, addr, data });
    } finally { busy = false; }
  }, 4);
})();"""


class Udp:
    """The plugin's sockets, for real: one UDP socket per open(), replies tagged with the page's name."""

    def __init__(self):
        self.socks = {}
        self.block = False
        self.sent = 0
        self.heard = 0

    def pump(self, out):
        for id_, addr, data in out:
            if not addr:
                s = self.socks.pop(id_, None)
                if s:
                    s[0].close()
                continue
            if id_ not in self.socks:
                s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                s.bind(('127.0.0.1', 0))
                s.setblocking(False)
                self.socks[id_] = (s, {})
            s, names = self.socks[id_]
            host, port = addr.rsplit(':', 1)
            key = (socket.gethostbyname(host), int(port))
            names[key] = addr
            if self.block:
                continue
            s.sendto(base64.b64decode(data), key)
            self.sent += 1
        got = []
        for id_, (s, names) in self.socks.items():
            while True:
                try:
                    d, frm = s.recvfrom(9000)
                except (BlockingIOError, OSError):
                    break
                if frm in names:
                    self.heard += 1
                    got.append([id_, names[frm], base64.b64encode(d).decode()])
        return got


def run(browser, udp, label, name):
    ctx = browser.new_context(viewport={'width': 960, 'height': 600})
    ctx.add_init_script(FAKE)
    page = N.new_page(ctx)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.expose_function('__udpPump', udp.pump)
    page.goto(f'http://127.0.0.1:{N.HTTP_PORT}/index.html?relay=ws://127.0.0.1:{N.RELAY_PORT}')
    page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=60000)
    r = page.evaluate(JOIN, [name])
    transport = page.evaluate('__shell.session && __shell.session.transport')
    return ctx, page, r, transport, errors


def main():
    web = N.serve()
    relay = N.Relay()
    srv = N.Server('appudp', 'freedoom2.wad', (), (), 'MAP01')
    name = 'zhtml5 test appudp'
    try:
        srv.wait(r'(?i)UDP Initialized|IP address', 30)
        time.sleep(14)          # (the relay polls its servers every 11 s in tests: the list comes from it)
        with sync_playwright() as p:
            b = N.launch(p)

            udp = Udp()
            ctx, page, r, transport, errors = run(b, udp, 'direct', name)
            joined = srv.wait(r'(?i)(entered the game|joined the game)', 20)
            check('the app\'s own UDP: joined from the menus', r.get('state') == 'game' and joined, (r.get('error'), r.get('screen'), (r.get('log') or [])[-4:]))
            check('...straight to the server (no relay)', transport == 'direct' and udp.sent > 10 and udp.heard > 10, (transport, udp.sent, udp.heard))
            h0, s0 = udp.heard, udp.sent
            page.wait_for_timeout(3000)
            st = page.evaluate('[__shell.state, JSON.stringify(__shell.engine && __shell.engine.netState()), (__shell.engine ? __shell.engine.log.slice(-3) : []).join(" / ")]')
            check('...the game goes on (both ways)', udp.heard - h0 > 30 and udp.sent - s0 > 30, (udp.heard - h0, udp.sent - s0, st))
            check('...no page errors', not errors, errors[:3])
            page.evaluate('__shell.quitToTitle()')
            page.wait_for_timeout(1500)
            ctx.close()
            time.sleep(11)      # (the server ignores an address 10 s after a client leaves it)

            udp = Udp()
            udp.block = True
            t0 = time.time()
            ctx, page, r, transport, errors = run(b, udp, 'blocked', name)
            joined = srv.wait(r'(?i)(entered the game|joined the game).*\n(?:.*\n)*?.*(entered the game|joined the game)', 5) or srv.log().lower().count('entered the game') + srv.log().lower().count('joined the game') >= 2
            check('UDP dropped by the network: the join falls back to the relay and gets in', r.get('state') == 'game' and transport == 'relay' and joined,
                  (r.get('error'), r.get('screen'), transport, f'{time.time() - t0:.0f} s'))
            check('...no page errors', not errors, errors[:3])
            ctx.close()
            b.close()
    finally:
        srv.stop()
        relay.stop()
        web.shutdown()
    print('ALL PASS' if not fails else f'{len(fails)} FAILED: {fails}')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
