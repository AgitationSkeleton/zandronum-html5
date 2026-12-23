"""The desktop app (client/), headless: starts it with --test-window (the
window is never shown, so it can never take the focus; muted, no update
check) and its own profile in work/, reaches the page through Chromium's
debugging port, and checks the game loads from app://game, the page knows it
is the app (Settings > App), the Fullscreen switch is offered, a game
starts and plays (ShareDoom's, for this app), and Ctrl+W (sent into the page, not the real keyboard) does
not close the window. Afterwards the app is killed hard (only the process tree
this script started), its profile and any update download folder removed.

    python tools/verify/app.py [--exe PATH]

Default --exe: client/dist/win-unpacked/Zandronum HTML5.exe (cd client; npx
electron-builder --dir). With --dev, the repository's own files through
client/node_modules/electron instead.
"""
import argparse, os, shutil, subprocess, sys, time
from playwright.sync_api import sync_playwright
import browser  # noqa: F401,E402  (every process it starts: no window of its own)
import net as N  # noqa: E402  (the release server, for joining straight over UDP)

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
CLIENT = os.path.join(ROOT, 'client')
PROFILE = os.path.join(ROOT, 'work', 'electron-profile')
UPDATER = os.path.join(os.environ.get('LOCALAPPDATA', ''), 'zandronum-html5-updater')
fails = []


def check(name, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


def kill_tree(proc):
    if proc.poll() is None:
        subprocess.run(['taskkill', '/PID', str(proc.pid), '/T', '/F'], capture_output=True)
        try:
            proc.wait(10)
        except Exception:
            pass


def static_checks(exe_dir):
    """The packaged app's update configuration and icons, without running it."""
    res = os.path.join(exe_dir, 'resources')
    upd = os.path.join(res, 'app-update.yml')
    if os.path.isfile(upd):        # (written for installer builds, not for --dir)
        text = open(upd, encoding='utf-8').read()
        check('app-update.yml: GitHub provider for the repository', 'provider: github' in text and 'owner: AgitationSkeleton' in text and 'repo: zandronum-html5' in text.splitlines(), text.replace('\n', ' ')[:120])
        check('app-update.yml: no publisherName while builds are unsigned', 'publisherName' not in text)
    else:
        print('(no app-update.yml: a --dir build; an installer build writes it)')
    check('the packaged site has its icons', os.path.isfile(os.path.join(res, 'game', 'icons', 'icon-512.png')))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--exe', default=os.path.join(CLIENT, 'dist', 'win-unpacked', 'Zandronum HTML5.exe'))
    ap.add_argument('--dev', action='store_true')
    ap.add_argument('--port', type=int, default=int(os.environ.get('ZANDRONUM_APP_PORT', '9029')))
    a = ap.parse_args()
    if not a.dev:
        static_checks(os.path.dirname(os.path.abspath(a.exe)))
    flags = [f'--remote-debugging-port={a.port}', '--test-window', f'--user-data={PROFILE}']
    if a.dev:
        cmd = [os.path.join(CLIENT, 'node_modules', 'electron', 'dist', 'electron.exe'), CLIENT] + flags
    else:
        cmd = [os.path.abspath(a.exe)] + flags
    env = dict(os.environ)
    env.pop('ELECTRON_RUN_AS_NODE', None)      # editors built on Electron set it
    updater_existed = os.path.isdir(UPDATER)
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
    try:
        with sync_playwright() as pw:
            browser = None
            for _ in range(60):
                try:
                    browser = pw.chromium.connect_over_cdp(f'http://127.0.0.1:{a.port}')
                    break
                except Exception:
                    time.sleep(0.5)
            check('the app starts', browser is not None)
            page = None
            for _ in range(60):
                page = next((p for c in browser.contexts for p in c.pages if p.url.startswith('app://')), None)
                if page:
                    break
                time.sleep(0.5)
            check('its window shows the game from app://game', bool(page) and page.url.startswith('app://game/'), page and page.url)
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.wait_for_function('window.__shell && document.body.classList.contains("ready") && __shell.state === "title"', timeout=60000)
            check('the title comes up', True)
            r = page.evaluate("""() => ({ version: window.zandronumApp && zandronumApp.version,
                visible: document.visibilityState, sw: !!navigator.serviceWorker.controller })""")
            check('the page knows it is the app', bool(r['version']), r['version'])
            check('no service worker in the app', not r['sw'])
            labels = page.evaluate("""() => { __shell.menu.push(__shell.S.app());
                const t = __shell.menu.items.map((i) => i.label || i.text || '').join(' | '); __shell.menu.pop(); return t; }""")
            check('Settings > App says it is the app', 'This is the app' in labels, labels[:100])
            br = page.evaluate("""() => ({ restart: typeof zandronumApp.restartToUpdate, out: typeof zandronumApp.onUpdateAvailable,
                face: (document.querySelector('link[rel=icon]') || {}).dataset?.face || null })""")
            check('the bridge offers restart-to-update and notify-only updates', br['restart'] == 'function' and br['out'] == 'function', br)
            fs = page.evaluate("""() => { __shell.menu.push(__shell.S.settings());
                const it = __shell.menu.items.find((i) => i.label === 'Fullscreen'); __shell.menu.pop();
                return it ? it.get() : null; }""")
            check('Settings offers Fullscreen (the window\'s)', fs is False, fs)
            g = page.evaluate("""async () => {
                const m = JSON.parse(document.querySelector('script[type=importmap]')?.textContent || '{"imports":{}}').imports;
                const c = await import(m['./src/shell/catalog.js'] || './src/shell/catalog.js');
                __shell.S.play(c.iwadById('freedoom2')); __shell.menu.items[2].run();
                const t0 = Date.now();
                while (Date.now() - t0 < 60000 && !(__shell.engine && __shell.engine.running && __shell.engine.touchStatus()[22])) await new Promise((r) => setTimeout(r, 300));
                const e = __shell.engine; return { state: __shell.state, running: !!(e && e.running), gs: e ? e.touchStatus()[0] : -1 }; }""")
            check('a game starts and plays', g['running'] and g['state'] == 'game' and g['gs'] == 0, g)
            # Ctrl+W into the page (CDP input, never the real keyboard): nothing closes
            cdp = page.context.new_cdp_session(page)
            for t in ('rawKeyDown', 'keyUp'):
                cdp.send('Input.dispatchKeyEvent', {'type': t, 'key': 'Control', 'code': 'ControlLeft', 'modifiers': 2, 'windowsVirtualKeyCode': 17})
                cdp.send('Input.dispatchKeyEvent', {'type': t, 'key': 'w', 'code': 'KeyW', 'modifiers': 2, 'windowsVirtualKeyCode': 87})
            time.sleep(1)
            alive = proc.poll() is None and page.evaluate('() => __shell.state') == 'game'
            check('Ctrl+W does not close the window', alive)
            os.makedirs(os.path.join(ROOT, 'work'), exist_ok=True)
            # online straight to the server: a release 3.2.1 server on 127.0.0.1 and no relay at all
            if os.path.isfile(os.path.join(N.RELEASE, 'zandronum.exe')):
                page.evaluate('() => __shell.quitToTitle()')
                srv = N.Server('appdirect', 'freedoom2.wad', (), (), 'MAP01')
                try:
                    srv.wait(r'(?i)UDP Initialized|IP address', 30)
                    j = page.evaluate("""async (port) => {
                        const server = { addr: '127.0.0.1:' + port, name: 'zhtml5 test appdirect', iwad: 'freedoom2.wad', pwads: [] };
                        __shell.startOnline(server, { iwad: { bundled: 'freedoom2.wad' }, files: [] });
                        const t0 = Date.now();
                        while (Date.now() - t0 < 60000 && !(__shell.state === 'game' && __shell.session)) await new Promise((r) => setTimeout(r, 300));
                        await new Promise((r) => setTimeout(r, 3000));
                        return { state: __shell.state, transport: __shell.session && __shell.session.transport,
                          conn: __shell.engine ? __shell.engine.netState().conn : -1 }; }""", N.SRV_PORT)
                    check('online straight to the server over the app\'s own UDP (no relay running)',
                          j['state'] == 'game' and j['transport'] == 'direct' and j['conn'] == 5 and srv.wait(r'(?i)(entered the game|joined the game)', 20), j)
                    page.evaluate("() => __shell.engine && __shell.engine.command('disconnect')")
                    time.sleep(2)
                finally:
                    srv.stop()
            else:
                print('SKIP online direct: no release server at', N.RELEASE)
            check('no page errors', not errors, errors[:2])
            browser.close()
    finally:
        kill_tree(proc)
        shutil.rmtree(PROFILE, ignore_errors=True)
        if not updater_existed and os.path.isdir(UPDATER):
            shutil.rmtree(UPDATER, ignore_errors=True)
    print('app:', 'ALL PASS' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
