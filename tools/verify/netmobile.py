"""Online play on a phone's network, against a RELEASE Zandronum 3.2.1 server (tools/verify/net.py's
pieces: the server on 127.0.0.1 only, our relay on localhost), headless on an emulated Android phone.
The page reaches the relay through a TCP proxy this test can cut, as a phone moving between Wi-Fi and
mobile data cuts its connection (no WebSocket close frame).

    python tools/verify/netmobile.py

Checks: joined from the menus; the quick menu's line (the ping, through the relay); the touch move
stick moves the player online; the connection cut: the page resumes its relay session (the relay's
log), the server sees no new client and no one leaving, and the game goes on (the player moves); cut
for good: the page says so and offers Reconnect, which joins again.
"""
import os, re, socket, sys, threading, time
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
import net as N  # noqa: E402
from online_shell import JOIN  # noqa: E402
from touch import UA, Fingers  # noqa: E402

PROXY = int(os.environ.get('ZANDRONUM_PROXY_PORT', '9028'))
fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


class Proxy:
    """TCP from PROXY to the relay; cut() drops every connection at once (a reset, no close frame)."""

    def __init__(self):
        self.refuse = False
        self.conns = []
        self.srv = socket.socket()
        self.srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.srv.bind(('127.0.0.1', PROXY))
        self.srv.listen(16)
        threading.Thread(target=self.accept, daemon=True).start()

    def accept(self):
        while True:
            try:
                a, _ = self.srv.accept()
            except OSError:
                return
            if self.refuse:
                self.reset(a)
                continue
            b = socket.create_connection(('127.0.0.1', N.RELAY_PORT))
            self.conns += [a, b]
            for x, y in ((a, b), (b, a)):
                threading.Thread(target=self.pipe, args=(x, y), daemon=True).start()

    @staticmethod
    def pipe(x, y):
        try:
            while d := x.recv(65536):
                y.sendall(d)
        except OSError:
            pass
        for s in (x, y):
            try:
                s.close()
            except OSError:
                pass

    @staticmethod
    def reset(s):
        try:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, b'\x01\x00\x00\x00\x00\x00\x00\x00')
            s.close()
        except OSError:
            pass

    def cut(self):
        for s in self.conns:
            self.reset(s)
        self.conns = []

    def stop(self):
        self.cut()
        self.srv.close()


def moved(page, fingers, seconds=1.0):
    """A thumb on the touch move stick, pushed forward a moment: how far the player went (engine status)."""
    a = page.evaluate('Array.from(__shell.engine.touchStatus())')
    x, y, w = page.evaluate('(() => { const h = __shell.touch.huds.forwardStick; return [h.x + h.w / 2, h.y + h.h / 2, h.w]; })()')
    fingers.down(1, x, y); time.sleep(0.1)
    fingers.move(1, x, y - w * 0.45)
    time.sleep(seconds)
    fingers.up(1)
    time.sleep(0.3)
    b = page.evaluate('Array.from(__shell.engine.touchStatus())')
    return ((b[22] - a[22]) ** 2 + (b[23] - a[23]) ** 2) ** 0.5


def main():
    web = N.serve()
    relay = N.Relay()
    proxy = Proxy()
    srv = N.Server('mobile', 'freedoom2.wad', (), (), 'MAP01')
    try:
        srv.wait(r'(?i)UDP Initialized|IP address', 30)
        time.sleep(14)          # (the relay polls its servers every 11 s in tests)
        with sync_playwright() as p:
            b = N.launch(p)
            ctx = b.new_context(viewport={'width': 844, 'height': 390}, device_scale_factor=2.625, is_mobile=True, has_touch=True, user_agent=UA)
            page = N.new_page(ctx)
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            fingers = Fingers(ctx.new_cdp_session(page))
            page.goto(f'http://127.0.0.1:{N.HTTP_PORT}/index.html?relay=ws://127.0.0.1:{PROXY}')
            page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=60000)
            r = page.evaluate(JOIN, ['zhtml5 test mobile'])
            check('joined from the menus', r.get('state') == 'game' and srv.wait(r'(?i)(entered the game|joined the game)', 20), (r.get('error'), r.get('screen')))
            time.sleep(2)
            fingers.tap(422, 200, i=2)            # (the first touch: touch play on)
            time.sleep(0.5)
            line = page.evaluate("(() => { __shell.openQuickMenu(); const t = __shell.menu.items.map((i) => i.text || '').join(' | '); __shell.closeQuickMenu(); return t; })()")
            check('the quick menu: the ping, and that it goes through the relay', re.search(r'Ping \d+ ms, through the relay', line), line)
            d = moved(page, fingers)
            check('the touch move stick moves the player online', d > 50, f'{d:.0f} units')

            # a phone between networks: the connection cut, no close frame
            log0 = srv.log()
            n0 = len(page.evaluate('__shell.engine.log'))
            proxy.cut()
            ok = False
            for _ in range(40):
                time.sleep(0.5)
                if 'resumed from' in relay.log():
                    ok = True
                    break
            check('the connection cut: the page resumes its relay session', ok, relay.log()[-300:])
            time.sleep(1.5)
            said = page.evaluate(f'__shell.engine.log.slice({n0})')
            check('...the player is told (reconnecting, reconnected)', any('reconnecting' in l for l in said) and any('Reconnected' in l for l in said), said[-4:])
            d = moved(page, fingers)
            new = srv.log()[len(log0):]
            check('...the game goes on: the player moves', d > 50 and page.evaluate('__shell.state') == 'game', f'{d:.0f} units')
            check('...and the server saw no new client and no one leave', not re.search(r'(?i)connect|disconnect|left the game|timed out', new), new[-300:])

            # cut for good: Reconnect
            proxy.refuse = True
            proxy.cut()
            page.wait_for_function("__shell.state === 'title'", timeout=60000)
            labels = page.evaluate("__shell.menu.items.map((i) => i.label || i.text || '')")
            check('cut for good: back to the title, with Reconnect', 'Reconnect' in labels, labels)
            proxy.refuse = False
            page.evaluate("__shell.menu.items.find((i) => i.label === 'Reconnect').run()")
            page.wait_for_function("__shell.state === 'game'", timeout=60000)
            time.sleep(3)
            check('Reconnect joins the server again', page.evaluate("!!(__shell.session && __shell.engine && __shell.engine.netState().conn === 5)"))
            page.evaluate("__shell.engine.command('disconnect')")
            page.wait_for_function("__shell.state === 'title'", timeout=20000)
            check('no page errors', not errors, errors[:3])
            b.close()
    finally:
        srv.stop()
        proxy.stop()
        relay.stop()
        web.shutdown()
    print('netmobile: ALL PASS' if not fails else f'netmobile: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
