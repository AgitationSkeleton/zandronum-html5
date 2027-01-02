"""Headless engine smoke test: boot each IWAD to its title, go into a level,
check that the canvas draws, the sound runs and nothing errors; then check
that the engine's resolution follows the page when the window changes size.

    python tools/verify/smoke.py [--only NAME] [--shots DIR] [--verbose]

Starts its own static server on 127.0.0.1:$ZANDRONUM_TEST_PORT (default 8980),
serving the repository (dist/engine, src/engine, dev/engine.html, wads/).
Headless only: never opens a visible window, takes focus or moves the mouse
(tools/verify/nolock.js stubs pointer lock and fullscreen).
"""
import argparse
import re, functools, http.server, io, os, sys, threading, time
from PIL import Image
from playwright.sync_api import sync_playwright
sys.path.insert(0, os.path.dirname(__file__))
from browser import launch, new_page  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PORT = int(os.environ.get('ZANDRONUM_TEST_PORT', '8980'))

# (name, IWAD, the level to go into)
CASES = [
    ('doom1', 'doom1.wad', 'E1M1'),
    ('freedoom1', 'freedoom1.wad', 'E1M1'),
    ('freedoom2', 'freedoom2.wad', 'MAP01'),
    ('freedm', 'freedm.wad', 'MAP01'),
]


class Quiet(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      '.wasm': 'application/wasm', '.js': 'text/javascript', '.mjs': 'text/javascript'}

    def log_message(self, *a):
        pass


def serve():
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def lit(page):
    """Pixels brighter than near-black on the canvas, and its size (a real screenshot)."""
    png = page.locator('canvas').screenshot()
    img = Image.open(io.BytesIO(png)).convert('L')
    return sum(1 for v in img.tobytes() if v > 16), img, png


def wait_frames(page, n, timeout=20):
    """Wait until the engine has shown n more frames; returns frames/second over them."""
    start = page.evaluate('window.__frames')
    t0 = time.time()
    while time.time() - t0 < timeout:
        if page.evaluate('window.__frames') - start >= n:
            break
        time.sleep(0.1)
    got = page.evaluate('window.__frames') - start
    return got / max(time.time() - t0, 0.001)


def frame_ms(page, n=60):
    """The engine's own time per frame (engine.frameMs), averaged over n frames."""
    vals = []
    last = page.evaluate('window.__frames')
    t0 = time.time()
    while len(vals) < n and time.time() - t0 < 20:
        f = page.evaluate('window.__frames')
        if f != last:
            last = f
            vals.append(page.evaluate('window.__engine.frameMs()'))
        time.sleep(0.005)
    vals.sort()
    return (sum(vals) / len(vals), vals[len(vals) // 2]) if vals else (0, 0)


FRAME_HOOK = """
window.__frames = 0;
window.__frameSize = [0, 0];
"""


def run_case(browser, a, name, iwad, level, errors_out):
    page = new_page(browser, viewport={'width': 960, 'height': 600})
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: (m.type == 'error') and errors.append('console: ' + m.text[:300]))
    if a.verbose:
        page.on('console', lambda m: print('   console:', m.text[:200], flush=True))
    page.add_init_script(FRAME_HOOK)
    page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad={iwad}&persist=0&args=%2Bvid_renderer,{1 if a.renderer == "GL" else 0}')
    page.wait_for_function('window.__started === true', timeout=60000)
    start_error = page.evaluate('window.__startError || null')
    if start_error:
        errors.append('start: ' + start_error)
    else:
        # count frames through the engine's onFrame hook (set after start: wrap Module.onFrame)
        page.evaluate("""() => { const m = window.__engine.mod; m.onFrame = (w, h) => { window.__frames++; window.__frameSize = [w, h]; }; }""")
    ok = not errors
    title_lit = level_lit = 0
    fps = 0.0
    audio = 0
    if ok:
        wait_frames(page, 30)
        time.sleep(1.5)
        title_lit, img, png = lit(page)
        if a.shots:
            os.makedirs(a.shots, exist_ok=True)
            open(os.path.join(a.shots, f'{name}-title.png'), 'wb').write(png)
        page.evaluate(f"window.__engine.command('map {level}')")
        time.sleep(2.5)
        fps = wait_frames(page, 60)
        level_lit, img, png = lit(page)
        if a.shots:
            open(os.path.join(a.shots, f'{name}-level.png'), 'wb').write(png)
        # keyboard: hold "forward" (W, bound by default) on the canvas: the view changes
        page.evaluate("window.__engine.focus()")
        before = img
        page.keyboard.down('ArrowUp')
        time.sleep(0.8)
        page.keyboard.up('ArrowUp')
        time.sleep(0.3)
        _, after, _ = lit(page)
        moved = sum(1 for x, y in zip(before.tobytes(), after.tobytes()) if abs(x - y) > 24)
        if moved < 2000:
            errors.append(f'the view did not change when walking forward ({moved} pixels)')
        # the identity servers compare: the 3.2.1 release's
        ver = page.evaluate('[window.__engine.version, window.__engine.mod._zhtml5_netgame_version()]')
        if ver != ['3.2.1-r250804-2140', 194]:
            errors.append(f'version {ver}, not 3.2.1-r250804-2140 / NETGAMEVERSION 194')
        audio = page.evaluate('window.__engine.audioState()')
        exited = page.evaluate('window.__engineExit || null')
        if exited:
            errors.append(f"engine exit {exited['code']}: {exited['msg']}")
        log = page.evaluate('window.__engineLog')
        bad = [l for l in log if 'AL error' in l or 'Script error' in l or 'Unsupported' in l
               or 'Could not open MIDI' in l or 'Unknown' in l and 'function' in l]
        errors += ['log: ' + l for l in bad[:5]]
        in_level = any(level.lower() in l.lower() for l in log[-80:])
        if not in_level:
            errors.append(f'no sign of {level} in the log')
    renderer = 'GL' if any(l.startswith('GL_VENDOR') for l in (page.evaluate('window.__engineLog || []') or [])) else 'software'
    if renderer != a.renderer:
        errors.append(f'the {a.renderer} renderer did not start')
    ok = not errors and title_lit > 5000 and level_lit > 5000 and audio == 1
    print(f"{'PASS' if ok else 'FAIL'} {name:10} {renderer} title lit={title_lit} level lit={level_lit} "
          f"fps={fps:.0f} audio={['none', 'running', 'suspended', 'closed'][audio] if isinstance(audio, int) and audio < 4 else audio} "
          f"errors={len(errors)}", flush=True)
    for e in errors[:8]:
        print('   ', e[:300])
    if not ok:
        for l in (page.evaluate('window.__engineLog || []') or [])[-25:]:
            print('   tail:', l[:200])
    errors_out += errors
    page.close()
    return ok


def run_resize(browser, a):
    """The engine's resolution follows the page: viewport size x devicePixelRatio."""
    page = new_page(browser, viewport={'width': 800, 'height': 500}, device_scale_factor=1)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.add_init_script(FRAME_HOOK)
    page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad=freedoom2.wad&persist=0')
    page.wait_for_function('window.__started === true', timeout=60000)
    page.evaluate("""() => { const m = window.__engine.mod; m.onFrame = (w, h) => { window.__frames++; window.__frameSize = [w, h]; }; }""")
    page.evaluate("window.__engine.command('map MAP01')")
    results = []
    for (w, h) in [(800, 500), (1280, 720), (1920, 1080), (2560, 1440), (640, 480), (1023, 767)]:
        page.set_viewport_size({'width': w, 'height': h})
        t0 = time.time()
        want = [w & ~3, h]
        got = None
        while time.time() - t0 < 10:
            got = page.evaluate('window.__frameSize')
            if got == want:
                break
            time.sleep(0.1)
        fps = wait_frames(page, 40) if got == want else 0
        ms = frame_ms(page) if got == want else (0, 0)
        results.append((w, h, got, want, fps, ms))
    ok = not errors and all(r[2] == r[3] for r in results)
    print(f"{'PASS' if ok else 'FAIL'} resize     " + '  '.join(f"{w}x{h}->{g[0]}x{g[1]}" for w, h, g, *_ in results), flush=True)
    for w, h, g, _, f, ms in results:
        print(f"      {g[0]}x{g[1]}: {f:.0f} fps shown, engine {ms[0]:.1f} ms/frame (median {ms[1]:.1f})", flush=True)
    for e in errors[:5]:
        print('   ', e[:300])
    page.close()
    return ok


def run_config(browser, a):
    """The ini survives a reload (IndexedDB)."""
    errors = []
    page = new_page(browser, viewport={'width': 800, 'height': 500})
    page.on('pageerror', lambda e: errors.append(str(e)))
    url = f'http://127.0.0.1:{PORT}/dev/engine.html?iwad=freedoom2.wad'
    page.goto(url)
    page.wait_for_function('window.__started === true', timeout=60000)
    time.sleep(1)
    page.evaluate("window.__engine.command('snd_musicvolume 0.37')")
    page.evaluate("window.__engine.saveConfig()")
    page.evaluate("window.__engine.stop()")
    time.sleep(1)
    page.reload()
    page.wait_for_function('window.__started === true', timeout=60000)
    time.sleep(1)
    page.evaluate("window.__engine.command('snd_musicvolume')")
    time.sleep(0.5)
    log = page.evaluate('window.__engineLog')
    kept = any('0.37' in l for l in log[-10:] if 'snd_musicvolume' in l)
    if not kept:
        errors.append('snd_musicvolume did not survive a reload: ' + ' | '.join(l for l in log[-6:]))
    # (the options menu, for a look: no "Set video mode" in it, the page owns the screen)
    page.evaluate("window.__engine.command('openmenu OptionsMenu')")
    time.sleep(0.7)
    if a.shots:
        page.locator('canvas').screenshot(path=os.path.join(a.shots, 'options-menu.png'))
    page.evaluate("window.__engine.command('closemenu')")
    # (put it back; the test browser's profile is a fresh one anyway)
    page.evaluate("window.__engine.command('snd_musicvolume 0.5')")
    page.evaluate("window.__engine.saveConfig()")
    ok = not errors
    print(f"{'PASS' if ok else 'FAIL'} config     the ini survives a reload", flush=True)
    for e in errors[:5]:
        print('   ', e[:400])
    page.close()
    return ok


SPECTRUM = """() => { const an = window.__engine.mod.zhAnalyser; const f = new Float32Array(an.frequencyBinCount);
  an.getFloatFrequencyData(f); const hz = an.context.sampleRate / an.fftSize; let lo = 0, hi = 0;
  for (let i = 1; i < f.length; i++) { const p = Math.pow(10, f[i] / 10); if (i * hz < 1500) lo += p; else if (i * hz < 5500) hi += p; }
  return [lo, hi]; }"""
RMS = """() => { const an = window.__engine.mod.zhAnalyser; const t = new Float32Array(an.fftSize);
  an.getFloatTimeDomainData(t); let s = 0; for (const v of t) s += v * v; return Math.sqrt(s / t.length); }"""


def pistol_hf(browser, hrtf):
    """Fire the pistol a few times; the share of its sound energy at 1.5-5.5 kHz (vs below)."""
    page = new_page(browser, viewport={'width': 800, 'height': 500})
    args = '' if hrtf is None else f'&args=%2Bsnd_hrtf,{hrtf}'
    page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad=doom1.wad&persist=0{args}')
    page.wait_for_function('window.__started === true', timeout=60000)
    time.sleep(1)
    page.evaluate("window.__engine.command('snd_musicvolume 0')")
    page.evaluate("window.__engine.command('map E1M1')")
    time.sleep(2)
    page.evaluate('window.__engine.mod._zhtml5_audio_diag(1)')
    lo = hi = 0
    for k in range(6):
        page.evaluate("window.__engine.command('+attack')")
        time.sleep(0.05)
        for j in range(6):
            l, h = page.evaluate(SPECTRUM)
            lo += l
            hi += h
            time.sleep(0.03)
        page.evaluate("window.__engine.command('-attack')")
        time.sleep(0.4)
    diag = page.evaluate('window.__engine.mod._zhtml5_audio_diag(0)')
    page.close()
    return hi / max(lo, 1e-12), diag


def run_audio(browser, a):
    """Sounds are not muffled (no HRTF filtering unless asked for), and the music
    keeps playing through a screen wipe."""
    errors = []
    ratio, diag = pistol_hf(browser, None)
    ref, _ = pistol_hf(browser, 1)          # the muffled sound, for comparison
    if diag != 0:
        errors.append(f'{diag % 1000} sources through the HRTF panner (context HRTF: {diag >= 1000})')
    if ratio < ref * 1.4:
        errors.append(f'the pistol is as dull as with HRTF on (high/low {ratio:.3f}, HRTF {ref:.3f})')

    page = new_page(browser, viewport={'width': 800, 'height': 500})
    page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad=freedoom2.wad&persist=0')
    page.wait_for_function('window.__started === true', timeout=60000)
    time.sleep(1)
    page.evaluate("window.__engine.command('snd_sfxvolume 0')")
    # (the title's music, then a wipe into the level: TITLE and the level share no song in
    # freedoom2, so watch the level's own music through its second wipe: restart the map)
    page.evaluate("window.__engine.command('map MAP01')")
    time.sleep(3)
    page.evaluate('window.__engine.mod._zhtml5_audio_diag(1)')
    under = page.evaluate('window.__engine.mod._zhtml5_stream_underruns()')
    page.evaluate("window.__engine.command('wipetype 2')")
    page.evaluate("window.__engine.command('openmenu MainMenu')")   # menus, too, keep the music going
    vals = []
    for i in range(20):
        vals.append(page.evaluate(RMS))
        time.sleep(0.05)
    page.evaluate("window.__engine.command('closemenu')")
    page.evaluate("window.__engine.command('changemap MAP01')")      # same song: no restart
    for i in range(30):
        vals.append(page.evaluate(RMS))
        time.sleep(0.05)
    under = page.evaluate('window.__engine.mod._zhtml5_stream_underruns()') - under
    quiet = sum(1 for v in vals if v < 0.002)
    if under or quiet > 2:
        errors.append(f'the music ran dry {under} times; {quiet} of {len(vals)} samples silent')
    page.close()
    ok = not errors
    print(f"{'PASS' if ok else 'FAIL'} audio      pistol high/low {ratio:.3f} (HRTF would be {ref:.3f}); "
          f"music through a menu and a wipe: {len(vals) - quiet}/{len(vals)} samples playing", flush=True)
    for e in errors:
        print('   ', e)
    return ok


def run_secret(browser, a):
    """"A secret is revealed!" shows (a HUD message: they were all invisible once)."""
    errors = []
    page = new_page(browser, viewport={'width': 800, 'height': 500})
    page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad=doom1.wad&persist=0')
    page.wait_for_function('window.__started === true', timeout=60000)
    time.sleep(1)
    page.evaluate("window.__engine.command('map E1M1')")
    time.sleep(2)
    # (an open secret sector of E1M1, by the nukage room)
    page.evaluate("window.__engine.command('warp 3277 -3856')")
    time.sleep(0.5)
    _, shown, png = lit(page)
    time.sleep(3.5)                     # con_midtime 3: the message has gone
    _, gone, _ = lit(page)
    box = (int(shown.width * 0.3), int(shown.height * 0.25), int(shown.width * 0.7), int(shown.height * 0.4))
    diff = sum(1 for x, y in zip(shown.crop(box).tobytes(), gone.crop(box).tobytes()) if abs(x - y) > 40)
    if a.shots:
        os.makedirs(a.shots, exist_ok=True)
        open(os.path.join(a.shots, 'secret.png'), 'wb').write(png)
    if diff < 150:
        errors.append(f'no message on screen ({diff} pixels changed where it goes)')
    ok = not errors
    print(f"{'PASS' if ok else 'FAIL'} secret     the secret message shows ({diff} pixels)", flush=True)
    for e in errors:
        print('   ', e)
    page.close()
    return ok


def run_midi(browser, a):
    """Every MIDI device the menu offers plays (OPL3, OPL2, OPL3 with DMXOPL), switched
    while a song plays; an old ini's device number (FMOD, -1) falls back to OPL3."""
    errors = []
    page = new_page(browser, viewport={'width': 800, 'height': 500})
    page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad=freedoom2.wad&persist=0&args=%2Bsnd_mididevice,-1')
    page.wait_for_function('window.__started === true', timeout=60000)
    time.sleep(1)
    page.evaluate("window.__engine.command('snd_sfxvolume 0')")
    page.evaluate("window.__engine.command('snd_mididevice')")
    time.sleep(0.3)
    if not any('"snd_mididevice" is "-3"' in l for l in page.evaluate('window.__engineLog')[-3:]):
        errors.append('an old snd_mididevice -1 did not become -3')
    page.evaluate("window.__engine.command('map MAP01')")
    time.sleep(2)
    page.evaluate('window.__engine.mod._zhtml5_audio_diag(1)')
    results = []
    for dev, name in ((-3, 'OPL3'), (-6, 'OPL2'), (-7, 'OPL3 (DMXOPL)'), (-3, 'OPL3 again')):
        page.evaluate(f"window.__engine.command('snd_mididevice {dev}')")
        time.sleep(1.0)
        vals = []
        for i in range(20):
            vals.append(page.evaluate(RMS))
            time.sleep(0.05)
        playing = sum(1 for v in vals if v > 0.002)
        results.append(f'{name} {playing}/20')
        if playing < 15:
            errors.append(f'{name}: music silent ({playing} of 20 samples playing)')
    log = page.evaluate('window.__engineLog')
    errors += ['log: ' + l for l in log if 'Unsupported' in l or 'Could not' in l or 'GENMIDI' in l][:5]
    page.close()
    ok = not errors
    print(f"{'PASS' if ok else 'FAIL'} midi       " + ', '.join(results), flush=True)
    for e in errors:
        print('   ', e)
    return ok


def run_glmod(browser, a):
    """A mod written for the GL renderer loads: the PSX Doom TC (its MAPINFO has GL-only
    keys such as LightMode). Needs work/mods-cache/psxdoomzandro_v2.0.pk3 (not in git)."""
    pk3 = os.path.join(ROOT, 'work', 'mods-cache', 'psxdoomzandro_v2.0.pk3')
    if not os.path.exists(pk3):
        print('SKIP glmod      (no work/mods-cache/psxdoomzandro_v2.0.pk3)', flush=True)
        return True
    errors = []
    page = new_page(browser, viewport={'width': 800, 'height': 500})
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad=freedoom2.wad&file=/work/mods-cache/psxdoomzandro_v2.0.pk3&persist=0')
    page.wait_for_function('window.__started === true', timeout=120000)
    t0 = time.time()
    while time.time() - t0 < 30 and not page.evaluate("(window.__engineLog || []).some((l) => l.startsWith('Resolution:')) || !!window.__engineExit"):
        time.sleep(0.5)
    page.evaluate("window.__engine.command('map MAP01')")
    time.sleep(3)
    exited = page.evaluate('window.__engineExit || null')
    if exited:
        errors.append(f"engine exit {exited['code']}: {exited['msg']}")
    log = page.evaluate('window.__engineLog')
    errors += ['log: ' + l for l in log if 'Script error' in l or 'error' in l.lower() and 'gldefs' in l.lower()][:5]
    level_lit, _, _ = lit(page)
    if level_lit < 5000:
        errors.append('nothing drawn')
    page.close()
    ok = not errors
    print(f"{'PASS' if ok else 'FAIL'} glmod      the PSX Doom TC loads and plays", flush=True)
    for e in errors:
        print('   ', e[:300])
    return ok


def run_xhair(browser, a):
    """True colour crosshairs (Brutal Doom's PNGs) draw as shapes, not solid squares; the
    stock ones still draw. Needs work/mods-cache/brutalv21.pk3 (not in git)."""
    pk3 = os.path.join(ROOT, 'work', 'mods-cache', 'brutalv21.pk3')
    if not os.path.exists(pk3):
        print('SKIP xhair      (no work/mods-cache/brutalv21.pk3)', flush=True)
        return True
    errors = []
    page = new_page(browser, viewport={'width': 800, 'height': 500})
    page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad=freedoom2.wad&file=/work/mods-cache/brutalv21.pk3&persist=0')
    page.wait_for_function('window.__started === true', timeout=120000)
    t0 = time.time()
    while time.time() - t0 < 60 and not page.evaluate("(window.__engineLog || []).some((l) => l.startsWith('Resolution:'))"):
        time.sleep(0.5)
    page.evaluate("window.__engine.command('map MAP01')")
    time.sleep(4)
    counts = {}
    for num in (1, 3, 30, 41):  # stock (IMGZ), stock 3, BD "Diamond", BD "Nothing" (the fists' own, all black)
        page.evaluate(f"window.__engine.command('crosshairforce 1; crosshaircolor \"00 ff 00\"; crosshair {num}')")
        time.sleep(0.6)
        img = Image.open(io.BytesIO(page.locator('canvas').screenshot())).convert('RGB')
        box = img.crop((300, 110, 500, 310))
        counts[num] = sum(1 for r, g, b in box.convert('RGB').tobytes() and zip(*[iter(box.tobytes())] * 3) if g > 100 and g > r + 50 and g > b + 50)
    if counts[41] > 50:
        errors.append(f'crosshair 41 (an all-black PNG) drew {counts[41]} green pixels: the square')
    if counts[1] < 3 or counts[3] < 3 or counts[30] < 5:
        errors.append(f'a crosshair is missing: stock {counts[1]} and {counts[3]}, Diamond {counts[30]} green pixels')
    page.close()
    ok = not errors
    print(f"{'PASS' if ok else 'FAIL'} xhair      green pixels: stock {counts[1]} and {counts[3]}, Brutal Diamond {counts[30]}, Brutal Nothing {counts[41]}", flush=True)
    for e in errors:
        print('   ', e)
    return ok


def run_metal(browser, a):
    """Ogg Vorbis music from a PWAD streams (Doom Metal's D_* lumps), alone and after Brutal
    Doom, instead of the IWAD's MIDI, and loops at its end (not a quarter of the way in). Needs work/mods-cache/doommetalmodified.wad (not in git)."""
    cache = os.path.join(ROOT, 'work', 'mods-cache')
    if not os.path.exists(os.path.join(cache, 'doommetalmodified.wad')):
        print('SKIP metal      (no work/mods-cache/doommetalmodified.wad)', flush=True)
        return True
    sets = [['doommetalmodified.wad']]
    if os.path.exists(os.path.join(cache, 'brutalv21.pk3')):
        sets.append(['brutalv21.pk3', 'doommetalmodified.wad'])
    errors, results = [], []
    for files in sets:
        page = new_page(browser, viewport={'width': 800, 'height': 500})
        q = ''.join(f'&file=/work/mods-cache/{f}' for f in files)
        page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad=freedoom2.wad{q}&persist=0')
        page.wait_for_function('window.__started === true', timeout=180000)
        t0 = time.time()
        while time.time() - t0 < 90 and not page.evaluate("(window.__engineLog || []).some((l) => l.startsWith('Resolution:'))"):
            time.sleep(0.5)
        page.evaluate("window.__engine.command('snd_sfxvolume 0')")
        page.evaluate("window.__engine.command('map MAP01')")
        time.sleep(4)
        page.evaluate('window.__engine.mod._zhtml5_audio_diag(1)')
        vals = []
        for i in range(20):
            vals.append(page.evaluate(RMS))
            time.sleep(0.05)
        kind = page.evaluate('window.__engine.mod.UTF8ToString(window.__engine.mod._zhtml5_music_info())')
        playing = sum(1 for v in vals if v > 0.002)
        name = '+'.join(f.split('.')[0] for f in files)
        results.append(f'{name}: {kind} {playing}/20')
        if kind.split(' ')[0] != 'vorbis':
            errors.append(f'{name}: the music is "{kind}", not the WAD\'s Ogg Vorbis')
        # (D_RUNNIN has no loop tags: it must loop at its end, not part way: "vorbis 44100 Hz,
        # <n> frames, loop <a>..<b>")
        m = re.search(r'(\d+) frames, loop (\d+)\.\.(\d+)', kind)
        if not m or int(m.group(2)) != 0 or int(m.group(3)) != int(m.group(1)) or int(m.group(1)) < 44100 * 60:
            errors.append(f'{name}: the song does not loop at its end ({kind})')
        if playing < 15:
            errors.append(f'{name}: music silent ({playing} of 20 samples playing)')
        log = page.evaluate('window.__engineLog')
        errors += [f'{name} log: ' + l for l in log if 'Unknown sound format' in l or 'Could not open a music' in l][:3]
        page.close()
    ok = not errors
    print(f"{'PASS' if ok else 'FAIL'} metal      " + ', '.join(results), flush=True)
    for e in errors:
        print('   ', e)
    return ok


def run_color(browser, a):
    """Coloured sector light (Sector_SetColor, UDMF lightcolor: the PSX Doom TC's lighting) tints
    the scene: testcolor turns the view red."""
    errors = []
    page = new_page(browser, viewport={'width': 800, 'height': 500})
    page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad=freedoom2.wad&persist=0')
    page.wait_for_function('window.__started === true', timeout=60000)
    time.sleep(1)
    page.evaluate("window.__engine.command('map MAP01')")
    time.sleep(2)

    def mean():
        img = Image.open(io.BytesIO(page.locator('canvas').screenshot())).convert('RGB').crop((0, 0, 800, 380))
        b = img.tobytes()
        n = len(b) // 3
        return [sum(b[i::3]) / n for i in range(3)]
    plain = mean()
    page.evaluate("window.__engine.command('testcolor ff0000')")
    time.sleep(1)
    red = mean()
    if not (red[0] > 3 * red[1] and red[0] > 3 * red[2]):
        errors.append(f'testcolor ff0000 did not tint the view: mean rgb {plain} -> {red}')
    page.close()
    ok = not errors
    print(f"{'PASS' if ok else 'FAIL'} color      sector colour: mean rgb {[round(v) for v in plain]} -> {[round(v) for v in red]}", flush=True)
    for e in errors:
        print('   ', e)
    return ok


def run_glcolor(browser, a):
    """The GL renderer lights in full colour: the PSX Doom TC's blue-lit room (MAP01) is blue
    under GL and grey under the software renderer's 256 colours. Needs the TC (not in git)."""
    if not os.path.exists(os.path.join(ROOT, 'work', 'mods-cache', 'psxdoomzandro_v2.0.pk3')):
        print('SKIP glcolor    (no work/mods-cache/psxdoomzandro_v2.0.pk3)', flush=True)
        return True
    errors, blue = [], {}
    for renderer in (1, 0):
        page = new_page(browser, viewport={'width': 960, 'height': 600})
        page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad=freedoom2.wad&file=/work/mods-cache/psxdoomzandro_v2.0.pk3&persist=0&args=%2Bvid_renderer,{renderer}')
        page.wait_for_function('window.__started === true', timeout=120000)
        t0 = time.time()
        while time.time() - t0 < 60 and not page.evaluate("(window.__engineLog || []).some((l) => l.startsWith('Resolution:'))"):
            time.sleep(0.5)
        page.evaluate("window.__engine.command('map MAP01')")
        time.sleep(3)
        page.evaluate("window.__engine.command('kill monsters')")        # (nothing walking into the view)
        time.sleep(0.5)
        page.evaluate("window.__engine.command('warp 2160 -2432')")     # (lightcolor 949DB9, steel blue)
        time.sleep(1.5)
        img = Image.open(io.BytesIO(page.locator('canvas').screenshot())).convert('RGB').crop((0, 0, 960, 480))
        b = img.tobytes()
        px = list(zip(b[0::3], b[1::3], b[2::3]))
        blue[renderer] = sum(1 for p in px if p[2] > p[0] + 6 and p[2] > p[1] + 3) / len(px)
        page.close()
    if blue[1] < 0.1:
        errors.append(f'under GL the blue-lit room is not blue ({blue[1]:.0%} bluish pixels)')
    ok = not errors
    print(f"{'PASS' if ok else 'FAIL'} glcolor    PSX TC blue room: {blue[1]:.0%} bluish under GL, {blue[0]:.0%} under software", flush=True)
    for e in errors:
        print('   ', e)
    return ok


def run_glmatch(browser, a):
    """The GL renderer draws what the software renderer draws: the same indoor views
    (Doom's E1M1 start, Freedoom's MAP01 water pool: animated flats) and the status bar.
    Missing flats show the sky or nothing, garbled textures change the status bar."""
    # (E1M1 at 1800,-2300: the computer wall, COMPTALL is 256x96 and repeats: with WebGL 1
    # rules it was clamped and smeared sideways)
    views = [('doom1.wad', 'E1M1', None), ('doom1.wad', 'E1M1', (1800, -2300)), ('freedoom2.wad', 'MAP01', None),
             ('freedoom2.wad', 'MAP01', (-77, -1498))]
    errors, res = [], []
    for iwad, level, pt in views:
        shots = {}
        for r in (0, 1):
            page = new_page(browser, viewport={'width': 800, 'height': 500})
            page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad={iwad}&persist=0&args=%2Bvid_renderer,{r}')
            page.wait_for_function('window.__started === true', timeout=60000)
            time.sleep(1.5)
            page.evaluate(f"window.__engine.command('map {level}')")
            time.sleep(2.5)
            if pt:
                page.evaluate(f"window.__engine.command('warp {pt[0]} {pt[1]}')")
                time.sleep(1.5)
            shots[r] = Image.open(io.BytesIO(page.locator('canvas').screenshot())).convert('L')
            page.close()
        h = shots[0].height
        bar = int(h * 32 / 200)            # (the status bar: 32 of 200 rows)
        def differ(box):
            a, b = shots[0].crop(box).tobytes(), shots[1].crop(box).tobytes()
            return sum(1 for x, y in zip(a, b) if abs(x - y) > 60) / len(a)
        view, sbar = differ((0, 0, 800, h - bar)), differ((0, h - bar, 800, h))
        name = f"{level}{' at %d,%d' % pt if pt else ''}"
        res.append(f'{name}: view {view:.1%}, status bar {sbar:.1%}')
        if view > 0.06:
            errors.append(f'{name}: the GL view differs from software in {view:.1%} of its pixels')
        if sbar > 0.06:
            errors.append(f'{name}: the GL status bar differs from software in {sbar:.1%} of its pixels')
    ok = not errors
    print(f"{'PASS' if ok else 'FAIL'} glmatch    " + '; '.join(res), flush=True)
    for e in errors:
        print('   ', e)
    return ok


def run_glgamma(browser, a):
    """Gamma, brightness and contrast under GL: desktop GL sets them as a hardware gamma ramp, which a
    browser has not; the engine hands the ramp to the page, which filters the canvas with it
    (engine.js setGamma). gamma 1.8 brightens the view about as much as under software; gamma 1
    takes the filter off again."""
    page = new_page(browser, viewport={'width': 800, 'height': 500})
    page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad=freedoom2.wad&persist=0&args=%2Bvid_renderer,1')
    page.wait_for_function('window.__started === true', timeout=60000)
    time.sleep(1.5)
    page.evaluate("window.__engine.command('map MAP01')")
    time.sleep(3)
    def mean():
        img = Image.open(io.BytesIO(page.locator('canvas').screenshot())).convert('L')
        return sum(img.getdata()) / (img.width * img.height)
    m0 = mean()
    page.evaluate("window.__engine.command('gamma 1.8')")
    time.sleep(1)
    m1, f1 = mean(), page.evaluate("document.querySelector('canvas').style.filter")
    page.evaluate("window.__engine.command('gamma 1')")
    time.sleep(1)
    m2, f2 = mean(), page.evaluate("document.querySelector('canvas').style.filter")
    page.close()
    ok = m1 > m0 * 1.6 and 'zhgamma' in f1 and abs(m2 - m0) < 2 and not f2
    print(f"{'PASS' if ok else 'FAIL'} glgamma     mean {m0:.1f}, gamma 1.8 {m1:.1f} ({f1 or 'no filter'}), back to 1 {m2:.1f} ({f2 or 'no filter'})", flush=True)
    return ok


def run_glshaders(browser, a):
    """Under GL, mods' hardware shaders compile in WebGL (GLSL ES has no implicit int to
    float conversion; web/glsl_relax.cpp makes them compile) and big client-side vertex
    arrays don't throw (getTempVertexBuffer). Doom 4 Vanilla from work/mods-cache/ (not in git),
    and any other GL mod named by ZANDRONUM_GLMOD: the page query that loads it, e.g.
    "iwad=/work/mymod/mymod.wad&file=/work/mymod/a.pk3" (files under the repository, not in git).
    Skipped when neither is there. A shader's '::colormap' variant that reads pixelpos, which
    main_colormap.fp does not declare, fails on desktop Zandronum too, so it is not counted."""
    d4v = os.path.join(ROOT, 'work', 'mods-cache', 'd4v_v3.2.1.wad')
    runs = []
    if os.environ.get('ZANDRONUM_GLMOD'):
        runs.append(('GL mod', os.environ['ZANDRONUM_GLMOD'], 'wait'))
    if os.path.exists(d4v):
        runs.append(('D4V', 'iwad=freedoom2.wad&file=/work/mods-cache/d4v_v3.2.1.wad', 'map MAP02'))
    if not runs:
        print('SKIP glshaders  (no work/mods-cache/d4v_v3.2.1.wad, no ZANDRONUM_GLMOD)', flush=True)
        return True
    errors, res = [], []
    for name, q, cmd in runs:
        perr = []
        page = new_page(browser, viewport={'width': 800, 'height': 500})
        page.on('pageerror', lambda e: perr.append(str(e)))
        page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?{q}&persist=0&args=%2Bvid_renderer,1')
        page.wait_for_function('window.__started === true', timeout=240000)
        t0 = time.time()
        while time.time() - t0 < 120 and not page.evaluate("(window.__engineLog || []).some((l) => l.startsWith('Resolution:')) || !!window.__engineExit"):
            time.sleep(0.5)
        page.evaluate(f"window.__engine.command('{cmd}')")
        time.sleep(5)
        log = page.evaluate('window.__engineLog') or []
        exited = page.evaluate('window.__engineExit || null')
        page.close()
        if not any(l.startswith('GL_VENDOR') for l in log):
            errors.append(f'{name}: not running under GL')
        failed = sorted({l.split("'")[1] for l in log if l.startswith('Init Shader') and "'" in l})
        bad = [s for s in failed if '::colormap' not in s]
        if bad:
            errors.append(f'{name}: {len(bad)} shaders failed: ' + ', '.join(bad[:8]))
        if exited:
            errors.append(f"{name}: engine exit {exited['code']}: {exited['msg']}")
        errors += [f'{name}: page error: {e[:200]}' for e in perr[:3]]
        res.append(f'{name}: {len(failed) - len(bad)} desktop-failing colormap variants, {len(bad)} other failures')
    ok = not errors
    print(f"{'PASS' if ok else 'FAIL'} glshaders  " + '; '.join(res), flush=True)
    for e in errors:
        print('   ', e)
    return ok


WIPE_HOOK = """() => { const m = window.__engine.mod; const c = document.querySelector('canvas');
  const t = document.createElement('canvas'); t.width = 64; t.height = 40;
  const x = t.getContext('2d', { willReadFrequently: true });
  window.__rec = null;
  m.onFrame = () => {
    if (!window.__rec) return;
    x.drawImage(c, 0, 0, 64, 40);
    const d = x.getImageData(0, 0, 64, 40).data, g = [];
    for (let i = 0; i < d.length; i += 4) g.push((d[i] + d[i + 1] + d[i + 2]) / 3 | 0);
    window.__rec.push(g);
  }; }"""


def run_wipes(browser, a):
    """Screen wipes (melt, crossfade, burn) on a level change, under both renderers: the
    frames in between are a mix of the old and the new screen, never black or a garbled
    screen (GL wipes read the canvas: WebGL clears it once shown unless preserveDrawingBuffer,
    and refuses copying the alpha-less canvas into an RGBA texture)."""
    errors, res = [], []
    for r, rname in ((0, 'software'), (1, 'GL')):
        page = new_page(browser, viewport={'width': 800, 'height': 500})
        page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad=freedoom2.wad&persist=0&args=%2Bvid_renderer,{r},%2Bmap,MAP01')
        page.wait_for_function('window.__started === true', timeout=60000)
        t0 = time.time()
        while time.time() - t0 < 30 and not page.evaluate("(window.__engineLog || []).some((l) => l.startsWith('Resolution:')) || !!window.__engineExit"):
            time.sleep(0.5)
        time.sleep(2)
        page.evaluate(WIPE_HOOK)
        for wt, wname in ((1, 'melt'), (2, 'crossfade'), (3, 'burn')):
            page.evaluate(f"window.__engine.command('wipetype {wt}')")
            page.evaluate("window.__rec = []")
            page.evaluate(f"window.__engine.command('map {'MAP02' if wt != 2 else 'MAP03'}')")
            time.sleep(3)
            rec = page.evaluate('window.__rec')
            page.evaluate('window.__rec = null')
            page.evaluate("window.__engine.command('map MAP01')")
            time.sleep(3)
            if len(rec) < 10:
                errors.append(f'{rname} {wname}: only {len(rec)} frames')
                continue
            first, last = rec[0], rec[-1]
            diff = lambda p, q: sum(abs(u - v) for u, v in zip(p, q)) / len(p)
            mean = lambda g: sum(g) / len(g)
            floor = 0.5 * min(mean(first), mean(last))
            dark = [i for i, g in enumerate(rec) if mean(g) < floor]
            between = [i for i, g in enumerate(rec) if diff(g, first) > 2 and diff(g, last) > 2]
            if dark:
                errors.append(f'{rname} {wname}: {len(dark)} frames dark (black) in the wipe')
            if len(between) < 3:
                errors.append(f'{rname} {wname}: no frames between the old and new screen')
            res.append(f'{rname} {wname} {len(between)}')
        page.close()
    ok = not errors
    print(f"{'PASS' if ok else 'FAIL'} wipes      frames between old and new screen: " + ', '.join(res), flush=True)
    for e in errors:
        print('   ', e)
    return ok


AL_SNAP = """() => { const AL = window.__engine.mod.zhAL; const out = [];
  for (const c of (AL.contexts.values ? AL.contexts.values() : Object.values(AL.contexts))) {
    if (!c) continue;
    const L = c.listener.position, W = c.audioCtx.listener;
    const wl = W.positionX ? [W.positionX.value, W.positionY.value, W.positionZ.value] : Array.from(L);
    for (const s of c.sources.values()) {
      if (s.state !== 0x1012) continue;   // AL_PLAYING
      out.push({ rel: !!s.relative, pan: !!s.panner, gain: s.gain.gain.value, pos: Array.from(s.position),
        L: Array.from(L), wl, model: s.panner ? s.panner.distanceModel : null });
    }
  }
  return out; }"""


def run_attenuation(browser, a):
    """Other actors' sounds are positional: monsters' shots go through a Web Audio panner and get
    quieter with distance (the engine places a sound 1/gain OpenAL units away from the
    listener), and Web Audio's listener is where OpenAL's is. Vanilla monsters on freedoom2, and
    the same with Doom 4 Vanilla when work/mods-cache/d4v_v3.2.1.wad is there."""
    import math
    runs = [('freedoom2', 'iwad=freedoom2.wad')]
    if os.path.exists(os.path.join(ROOT, 'work', 'mods-cache', 'd4v_v3.2.1.wad')):
        runs.append(('D4V', 'iwad=freedoom2.wad&file=/work/mods-cache/d4v_v3.2.1.wad'))
    errors, res = [], []
    for name, q in runs:
        page = new_page(browser, viewport={'width': 640, 'height': 400})
        page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?{q}&persist=0&args=%2Bmap,MAP01')
        page.wait_for_function('window.__started === true', timeout=120000)
        t0 = time.time()
        while time.time() - t0 < 90 and not page.evaluate("(window.__engineLog || []).some((l) => l.startsWith('Resolution:'))"):
            time.sleep(0.5)
        time.sleep(2)
        page.evaluate('window.__engine.mod._zhtml5_audio_diag(1)')
        for c in ('snd_musicvolume 0', 'god', 'summon zombieman', 'summon shotgunguy', '+attack'):
            page.evaluate(f"window.__engine.command('{c}')")
        time.sleep(0.4)
        page.evaluate("window.__engine.command('-attack')")
        # (to a deathmatch start some 650 units off: the monsters fire from there, then follow)
        page.evaluate("window.__engine.command('warp 448 -328')")
        snaps = []
        t0 = time.time()
        while time.time() - t0 < 10:
            snaps += page.evaluate(AL_SNAP)
            time.sleep(0.03)
        page.close()
        world = [s for s in snaps if not s['rel']]
        unpanned = [s for s in world if not s['pan']]
        gains = [1 / max(math.dist(s['pos'], s['L']), 1) for s in world if math.dist(s['pos'], s['L']) < 1000]
        apart = [s for s in snaps if math.dist(s['wl'], s['L']) > 0.01]
        if not world:
            errors.append(f'{name}: no monster sounds heard')
        if unpanned:
            errors.append(f'{name}: {len(unpanned)} world sounds without a panner (played as 2D)')
        if gains and min(gains) > 0.8:
            errors.append(f'{name}: monster sounds never got quieter with distance (lowest gain {min(gains):.2f})')
        if apart:
            errors.append(f"{name}: Web Audio's listener is not at OpenAL's")
        res.append(f"{name}: {len(world)} monster sound samples, distance gains {min(gains, default=0):.2f}..{max(gains, default=0):.2f}")
    ok = not errors
    print(f"{'PASS' if ok else 'FAIL'} attenuation " + '; '.join(res), flush=True)
    for e in errors:
        print('   ', e)
    return ok


def run_scroll(browser, a):
    """A scrolling wall whose texture is not a power of two in size (FreeDM MAP13's SP_FACE1,
    128x96) looks the same under GL as under software: under WebGL 1 rules gl4es clamped such
    textures, so a scrolled wall drew as horizontal smears (each row one colour)."""
    from PIL import ImageStat
    vals = {}
    for r, rname in ((0, 'software'), (1, 'GL')):
        page = new_page(browser, viewport={'width': 640, 'height': 400})
        page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad=freedm.wad&persist=0&args=%2Bvid_renderer,{r},%2Bmap,MAP13')
        page.wait_for_function('window.__started === true', timeout=60000)
        t0 = time.time()
        while time.time() - t0 < 30 and not page.evaluate("(window.__engineLog || []).some((l) => l.startsWith('Resolution:'))"):
            time.sleep(0.5)
        time.sleep(1)
        for c in ('god', 'notarget', 'warp 24 640'):
            page.evaluate(f"window.__engine.command('{c}')")
        time.sleep(0.5)
        page.evaluate("window.__engine.command('+left')")
        time.sleep(0.45)
        page.evaluate("window.__engine.command('-left')")
        time.sleep(6)                          # (the wall scrolls past its texture's width)
        _, img, png = lit(page)
        page.close()
        if a.shots:
            open(os.path.join(a.shots, f'scroll-{rname}.png'), 'wb').write(png)
        # how much each row of the wall area varies across (a smear: hardly at all)
        w, h = img.size
        rows = [ImageStat.Stat(img.crop((w // 6, y, w * 5 // 6, y + 1))).stddev[0] for y in range(h // 5, h // 2)]
        vals[rname] = sum(rows) / len(rows)
    ok = vals['GL'] >= 0.6 * vals['software']
    print(f"{'PASS' if ok else 'FAIL'} scroll     row detail on FreeDM MAP13's scrolling wall: software {vals['software']:.1f}, GL {vals['GL']:.1f}", flush=True)
    return ok


AL_2D = """() => { const AL = window.__engine.mod.zhAL; const out = [];
  for (const c of (AL.contexts.values ? AL.contexts.values() : Object.values(AL.contexts))) {
    if (!c) continue;
    for (const [id, s] of c.sources.entries ? c.sources.entries() : Object.entries(c.sources))
      if (s.state === 0x1012 && (s.relative || !s.panner)) out.push(String(id));   // playing, heard everywhere
  }
  return out; }"""


def run_d4vbots(browser, a):
    """Doom 4 Vanilla's pistol plays its shot through A_BrainPain, which the engine plays at full
    volume everywhere (for the Icon of Sin): bots' pistols were heard across the map. A weapon's
    call is now heard from its player. Idle among 4 bots in a deathmatch, the sounds heard
    everywhere (2D) are counted with D4V and without it: D4V must not add a stream of them."""
    if not os.path.exists(os.path.join(ROOT, 'work', 'mods-cache', 'd4v_v3.2.1.wad')):
        print('SKIP d4vbots   (no work/mods-cache/d4v_v3.2.1.wad)', flush=True)
        return True
    counts = {}
    for name, extra in (('plain', ''), ('D4V', '&file=/work/mods-cache/d4v_v3.2.1.wad')):
        page = new_page(browser, viewport={'width': 640, 'height': 400})
        page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad=freedoom2.wad{extra}&persist=0&args=-deathmatch,%2Bmap,MAP01')
        page.wait_for_function('window.__started === true', timeout=120000)
        t0 = time.time()
        while time.time() - t0 < 90 and not page.evaluate("(window.__engineLog || []).some((l) => l.startsWith('Resolution:'))"):
            time.sleep(0.5)
        time.sleep(2)
        page.evaluate('window.__engine.mod._zhtml5_audio_diag(1)')
        for c in ('snd_musicvolume 0', 'god', 'addbot', 'addbot', 'addbot', 'addbot'):
            page.evaluate(f"window.__engine.command('{c}')")
        starts, prev = 0, set()
        t0 = time.time()
        while time.time() - t0 < 25:
            now = set(page.evaluate(AL_2D))
            starts += len(now - prev)
            prev = now
            time.sleep(0.03)
        page.close()
        counts[name] = starts
    ok = counts['D4V'] <= counts['plain'] + 3
    print(f"{'PASS' if ok else 'FAIL'} d4vbots    sounds heard everywhere in 60 s among 4 bots: plain {counts['plain']}, D4V {counts['D4V']}", flush=True)
    return ok


def run_sndtwice(browser, a):
    """A sound that played to its end is not played again (both engines). Emscripten's OpenAL reports
    an ended sound's position as duration x rate in floating point, a sample short for about one
    length in twelve (LIMEWAR Extras' 13088-sample death sound at 11025 Hz); the engine then took the
    sound for cut off and restarted it from the beginning. Counted by the engine
    (zhtml5_sound_restart_count): LIMEWAR + Extras, deathmatch against 6 bots for 30 s, with the fix
    off (zh_sound_endfix 0: the check sees restarts) and on (none)."""
    res, errors = [], []
    for build in ('3.2.1', '3.3'):
        counts = {}
        for fix in (0, 1):
            page = new_page(browser, viewport={'width': 640, 'height': 400})
            page.goto(f'http://127.0.0.1:{PORT}/dev/engine.html?iwad=freedoom2.wad&file=limewar_zandro_v1.wad'
                      f'&file=limewar_extras_v2.pk3&build={build}&persist=0&args=-deathmatch,%2Bmap,LIME01,%2Bzh_sound_endfix,{fix}')
            page.wait_for_function('window.__started === true', timeout=120000)
            t0 = time.time()
            while time.time() - t0 < 60 and not page.evaluate("(window.__engineLog || []).some((l) => l.startsWith('Resolution:'))"):
                time.sleep(0.5)
            time.sleep(1)
            for c in ('snd_musicvolume 0', 'god', 'addbot', 'addbot', 'addbot', 'addbot', 'addbot', 'addbot'):
                page.evaluate(f"window.__engine.command('{c}')")
            time.sleep(30)
            counts[fix] = page.evaluate('window.__engine.mod._zhtml5_sound_restart_count()')
            page.close()
        res.append(f"{build}: {counts[0]} restarts with the fix off, {counts[1]} with it on")
        if counts[1] != 0:
            errors.append(f'{build}: {counts[1]} sounds played again after they ended')
        if counts[0] == 0:
            errors.append(f'{build}: no restarts even with the fix off (the check sees nothing)')
    ok = not errors
    print(f"{'PASS' if ok else 'FAIL'} sndtwice   " + '; '.join(res), flush=True)
    for e in errors:
        print('   ', e)
    return ok


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--shots', help='folder for canvas screenshots')
    ap.add_argument('--only')
    ap.add_argument('--verbose', action='store_true')
    ap.add_argument('--renderer', choices=['software', 'GL'], default='software', help='the renderer for the IWAD cases (default: software, the page\'s default)')
    ap.add_argument('--gpu', action='store_true', help='WebGL on the real GPU (ANGLE D3D11) instead of SwiftShader')
    a = ap.parse_args()
    srv = serve()
    failed = 0
    errors = []
    with sync_playwright() as p:
        browser = launch(p, gpu=a.gpu)
        for name, iwad, level in CASES:
            if a.only and a.only != name:
                continue
            failed += not run_case(browser, a, name, iwad, level, errors)
        if not a.only or a.only == 'resize':
            failed += not run_resize(browser, a)
        if not a.only or a.only == 'config':
            failed += not run_config(browser, a)
        if not a.only or a.only == 'audio':
            failed += not run_audio(browser, a)
        if not a.only or a.only == 'secret':
            failed += not run_secret(browser, a)
        if not a.only or a.only == 'midi':
            failed += not run_midi(browser, a)
        if not a.only or a.only == 'glmod':
            failed += not run_glmod(browser, a)
        if not a.only or a.only == 'xhair':
            failed += not run_xhair(browser, a)
        if not a.only or a.only == 'metal':
            failed += not run_metal(browser, a)
        if not a.only or a.only == 'color':
            failed += not run_color(browser, a)
        if not a.only or a.only == 'glcolor':
            failed += not run_glcolor(browser, a)
        if not a.only or a.only == 'glmatch':
            failed += not run_glmatch(browser, a)
        if not a.only or a.only == 'glgamma':
            failed += not run_glgamma(browser, a)
        if not a.only or a.only == 'scroll':
            failed += not run_scroll(browser, a)
        if not a.only or a.only == 'attenuation':
            failed += not run_attenuation(browser, a)
        if not a.only or a.only == 'sndtwice':
            failed += not run_sndtwice(browser, a)
        if not a.only or a.only == 'd4vbots':
            failed += not run_d4vbots(browser, a)
        if not a.only or a.only == 'wipes':
            failed += not run_wipes(browser, a)
        if not a.only or a.only == 'glshaders':
            failed += not run_glshaders(browser, a)
        browser.close()
    srv.shutdown()
    print('all passed' if not failed else f'{failed} failed')
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
