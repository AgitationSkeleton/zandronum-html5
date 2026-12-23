"""The installable web app (sw.js, src/offline/offline.js, tools/build_site.py), headless:
the published site built into work/pwa-site, served on localhost; the manifest names its icons;
the service worker takes over and keeps every file (the engine and the WADs too); then, with the
network cut off, the page reloads from the kept files and a single-player game starts and draws.
A second build with a changed file shows the "new version" notice, and reloading takes it.

    python tools/verify/pwa.py

Static server on ZANDRONUM_PWA_PORT (default 9027). Headless only.
"""
import functools, http.server, json, os, subprocess, sys, threading, time
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.dirname(__file__))
import browser  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
SITE = os.path.join(ROOT, 'work', 'pwa-site')
PORT = int(os.environ.get('ZANDRONUM_PWA_PORT', '9027'))
PY = sys.executable
fails = []


def check(name, ok, info=''):
    print(('[PASS] ' if ok else '[FAIL] ') + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


class Quiet(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.wasm': 'application/wasm',
                      '.js': 'text/javascript', '.webmanifest': 'application/manifest+json'}

    def log_message(self, *a):
        pass


def main():
    subprocess.run([PY, os.path.join(ROOT, 'tools', 'build_site.py'), '--out', SITE], check=True)
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=SITE))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    url = f'http://127.0.0.1:{PORT}/'
    with sync_playwright() as p:
        b = browser.launch(p)
        ctx = b.new_context(viewport={'width': 960, 'height': 600})
        ctx.add_init_script(path=browser.NOLOCK)
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('requestfailed', lambda r: print('  (request failed:', r.url[:100], ')', flush=True))
        page.on('console', lambda m: m.type in ('error', 'warning') and print('  (console:', m.text[:160], ')', flush=True))
        page.goto(url)
        page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=30000)
        man = json.loads(open(os.path.join(SITE, 'manifest.webmanifest'), encoding='utf-8').read())
        check('the manifest: full screen, its icons there', man['display'] == 'fullscreen' and all(os.path.isfile(os.path.join(SITE, i['src'])) for i in man['icons']))
        page.wait_for_function('navigator.serviceWorker.controller !== null', timeout=60000)
        check('the service worker takes over', True)
        page.wait_for_function("""(async () => { const o = (await import(document.querySelector('script[type=importmap]') ? JSON.parse(document.querySelector('script[type=importmap]').textContent).imports['./src/offline/offline.js'] : './src/offline/offline.js')).offline;
          await o.refreshStatus(); await new Promise((r) => setTimeout(r, 500)); const s = o.status;
          return s && s.core[0] === s.core[1] && s.wads[0] === s.wads[1]; })()""", timeout=180000, polling=2000)
        check('every file kept (the engine, the WADs)', True)
        time.sleep(5)
        ctx.set_offline(True)
        page.reload()
        page.wait_for_function('window.__shell && document.body.classList.contains("ready")', timeout=30000)
        r = page.evaluate("""async () => {
          const C = await import(JSON.parse(document.querySelector('script[type=importmap]').textContent).imports['./src/shell/catalog.js']);
          __shell.S.play(C.iwadById('freedoom2')); __shell.menu.items[2].run();
          const t0 = Date.now();
          while (Date.now() - t0 < 60000) {
            const e = __shell.engine;
            if (e && e.running && (window.__lastEngineLog || []).some((l) => /^MAP01/.test(l))) return { ok: true };
            await new Promise((r) => setTimeout(r, 300));
          }
          return { ok: false, state: __shell.state, screen: __shell.menu.screen?.title, items: (__shell.menu.items || []).map((i) => i.label || i.text).slice(0, 4), log: (window.__lastEngineLog || []).slice(-5) };
        }""")
        check('offline: the page comes back and a game starts', r.get('ok'), r)
        page.evaluate('__shell.quitToTitle()')
        ctx.set_offline(False)
        # a new version: the notice, then reload takes it
        with open(os.path.join(SITE, 'src', 'version.js'), 'a', encoding='utf-8') as f:
            f.write('// changed\n')
        subprocess.run([PY, os.path.join(ROOT, 'tools', 'build_site.py'), '--restamp', SITE], check=True, capture_output=True)
        page.evaluate('navigator.serviceWorker.getRegistration().then((r) => r.update())')
        try:
            page.wait_for_function("document.getElementById('update-notice')", timeout=60000)
            check('a new version: the notice on the title', True)
            page.click('#update-notice')
            page.wait_for_function('window.__shell && document.body.classList.contains("ready") && !document.getElementById("update-notice")', timeout=60000)
            check('...and taking it reloads into it', True)
        except Exception as e:
            check('a new version: the notice on the title', False, str(e)[:120])
        check('no page errors', not errors, errors[:3])
        b.close()
    web.shutdown()
    print('pwa: ALL PASS' if not fails else f'pwa: {len(fails)} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
