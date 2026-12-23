"""Local multiplayer, P0 measurement (docs/research/splitscreen.md section 4): an in-page server
(-host in the client wasm) and N seats on one page (dev/split.html, src/net/local.js). Measures
start-up time, memory (the page's, measureUserAgentSpecificMemory, and each instance's wasm
heap), frame times (the page's animation frames, each engine's own), audio, keyboard focus.

    python tools/verify/splitp0.py [--seats 2,3,4] [--iwad freedm.wad]
        [--renderer 0|1] [--gpu] [--file x.wad] [--mode coop|dm] [--seconds 6]

Headless only (--gpu: the real GPU through ANGLE, still headless). Static server on
ZANDRONUM_SPLIT_PORT (default 9012), sending COOP/COEP so the page can measure its memory.
"""
import argparse, functools, http.server, json, os, statistics, sys, threading, time
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import NOLOCK  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PORT = int(os.environ.get('ZANDRONUM_SPLIT_PORT', '9012'))


class Isolated(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      '.wasm': 'application/wasm', '.js': 'text/javascript', '.mjs': 'text/javascript'}

    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


FRAMES = """(ms) => new Promise((done) => {
  const gaps = []; let last = performance.now(); const t0 = last;
  const engines = [...__split.engines];
  const eng = engines.map(() => []);
  const step = (now) => {
    gaps.push(now - last); last = now;
    engines.forEach((e, i) => eng[i].push(e.frameMs()));
    if (now - t0 < ms) requestAnimationFrame(step); else done({ gaps, eng });
  };
  requestAnimationFrame(step);
})"""


def stats(v):
    v = sorted(v)
    if not v:
        return {}
    return {'mean': round(statistics.mean(v), 2), 'p50': round(v[len(v) // 2], 2), 'p95': round(v[int(len(v) * 0.95)], 2), 'max': round(v[-1], 2)}


def procs():
    # (pid, parent, name, private bytes) of every process: the browser this run starts is told apart by its tree
    import subprocess
    r = subprocess.run(['powershell', '-NoProfile', '-Command',
        "Get-CimInstance Win32_Process | % { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, $_.Name, $_.PrivatePageCount }"],
        capture_output=True, text=True)
    out = {}
    for line in r.stdout.splitlines():
        f = line.split()
        if len(f) >= 4 and f[0].isdigit():
            out[int(f[0])] = (int(f[1]), f[2], int(f[3]) if f[3].isdigit() else 0)
    return out


def tree(before):
    now = procs()
    new = {pid for pid, (par, name, _) in now.items() if pid not in before and 'chrome' in name.lower()}
    roots = {pid for pid in new if now[pid][0] not in new}
    return roots, new


def private_mb(mine):
    roots, _ = mine
    now = procs()
    pids = set(roots)
    grew = True
    while grew:
        grew = False
        for pid, (par, name, _) in now.items():
            if par in pids and pid not in pids:
                pids.add(pid); grew = True
    return round(sum(now[p][2] for p in pids if p in now) / 1048576), len(roots)


def run(p, a, seats):
    args = ['--autoplay-policy=no-user-gesture-required', '--disable-features=PointerLockOptions,KeyboardLockAPI',
            '--enable-blink-features=ForceEagerMeasureMemory']
    if a.gpu:
        args += ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist']
    before = procs()
    b = p.chromium.launch(headless=True, args=args)
    mine = tree(before)
    page = b.new_page(viewport={'width': 1280, 'height': 720})
    page.add_init_script(path=NOLOCK)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    url = f'http://127.0.0.1:{PORT}/dev/split.html?iwad={a.iwad}&seats={seats}&renderer={a.renderer}&mode={a.mode}&map={a.map}' + ''.join(f'&file={f}' for f in a.file)
    t0 = time.time()
    page.goto(url)
    page.wait_for_function('window.__started === true', timeout=120000)
    err = page.evaluate('window.__startError || null')
    out = {'seats': seats, 'iwad': a.iwad, 'renderer': 'GL' if a.renderer == '1' else 'software', 'gpu': a.gpu}
    if err:
        out['error'] = err
        b.close()
        return out
    try:
        page.wait_for_function("__events.some((e) => e.type === 'ready')", timeout=60000)
    except Exception:
        out['error'] = 'not ready: ' + json.dumps(page.evaluate('__events'))[:600]
        out['tails'] = page.evaluate('Object.fromEntries(Object.entries(__logs).map(([k, v]) => [k, v.slice(-12)]))')
        b.close()
        return out
    out['ready_s'] = round(page.evaluate("__events.find((e) => e.type === 'ready').t") / 1000, 1)
    time.sleep(3)                                   # (joined, in the level)
    st = page.evaluate('__split.engines.map((e) => e.playerStatus())')
    out['in_level'] = [bool(s and s['gamestate'] == 0 and s['health'] > 0) for s in st]
    srv = '\n'.join(page.evaluate('__logs.server'))
    out['server_saw'] = [l for l in srv.split('\n') if 'Player' in l][:8]

    fr = page.evaluate(FRAMES, a.seconds * 1000)
    out['page_frame_ms'] = stats(fr['gaps'][5:])
    out['engine_frame_ms'] = [stats(v[5:])['mean'] for v in fr['eng']]
    out['fps'] = round(1000 / statistics.mean(fr['gaps'][5:]), 1)

    mem = page.evaluate("""async () => {
      const heaps = [__split.server, ...__split.engines].map((e) => e.mod.HEAPU8.buffer.byteLength);
      let total = null;
      try { total = (await performance.measureUserAgentSpecificMemory()).bytes; } catch (e) { total = 'n/a: ' + e.message; }
      return { heaps, total, isolated: crossOriginIsolated };
    }""")
    mb = lambda n: round(n / 1048576) if isinstance(n, (int, float)) else n
    out['heap_mb'] = {'server': mb(mem['heaps'][0]), 'seats': [mb(h) for h in mem['heaps'][1:]]}
    out['page_memory_mb'] = mb(mem['total'])

    out['process_private_mb'] = private_mb(mine)
    out['audio'] = page.evaluate('__split.engines.map((e) => e.audioState())')
    # keyboard: seat 1's canvas has the focus; holding forward moves seat 1 only
    page.evaluate('__split.engines[0].focus()')
    before = page.evaluate('__split.engines.map((e) => e.playerStatus())')
    page.keyboard.down('ArrowUp')
    time.sleep(0.8)
    page.keyboard.up('ArrowUp')
    time.sleep(0.3)
    after = page.evaluate('__split.engines.map((e) => e.playerStatus())')
    moved = [round(abs(x['x'] - y['x']) + abs(x['y'] - y['y'])) for x, y in zip(before, after)]
    out['keyboard_moves'] = moved
    out['errors'] = errors[:3]
    page.evaluate('__split.close()')
    time.sleep(0.5)
    b.close()
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--seats', default='2,3,4')
    ap.add_argument('--iwad', default='freedm.wad')
    ap.add_argument('--file', action='append', default=[])
    ap.add_argument('--map', default='MAP01')
    ap.add_argument('--mode', default='dm')
    ap.add_argument('--renderer', default='0')
    ap.add_argument('--gpu', action='store_true')
    ap.add_argument('--seconds', type=int, default=6)
    a = ap.parse_args()
    web = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Isolated, directory=ROOT))
    threading.Thread(target=web.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        for n in [int(x) for x in a.seats.split(',')]:
            r = run(p, a, n)
            print(json.dumps(r), flush=True)
    web.shutdown()


if __name__ == '__main__':
    main()
