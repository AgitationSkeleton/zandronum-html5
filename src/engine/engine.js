// Zandronum HTML5: the engine, for the page.
//
// The WASM module (dist/engine/zandronum.js + .wasm) is compiled once; every
// game start makes a fresh instance on a fresh canvas, so the C engine never
// has to be re-entrant and an old game never leaks into a new one.
//
// API
//
//   import { Engine, preloadEngine } from './src/engine/engine.js';
//
//   preloadEngine()          start downloading/compiling early (optional)
//
//   const engine = await Engine.start({
//     host,                  element the canvas goes into (it fills it), or
//     canvas,                a canvas of your own instead of host
//     iwad: { name, bytes }, the IWAD (Uint8Array)
//     files: [{ name, bytes }],   PWADs/pk3s, loaded with -file in this order
//     args: ['+map', 'MAP01'],    more engine arguments
//     config: { cvar: value },    cvars set on top of the saved ini at start
//     transient: { cvar: value }, [touch] cvars for this game only: the ini keeps what it had (the
//                            fullscreen HUD while touch plays: a desktop player's settings stay theirs)
//     persist: true,         keep the ini (and saves) in IndexedDB (default true)
//     profile: { name, claim, own, game },  a mod's own config over the main ini (profiles.js): claim
//                            the keys its KEYCONF defaultbinds, own its CVARINFO cvar names, game
//                            the ini's game sections (default Doom: Doom.Bindings)
//     onExit(code, message), the engine stopped by itself: quit (0, "quit"),
//                            an error (-1, the error), "restart" (0)
//     onLog(line),           every line the engine prints
//     onFrame(w, h),         every frame shown (diagnostics: fps, tests)
//     maxWidth: 960,         [mobile] render no wider than this (Light video); 0 or none: full size
//     net: { send(addr, bytes) },  [net] online play (src/net/online.js): the engine's UDP datagrams
//                            go to net.send; the page delivers replies with engine.netDeliver
//     extraFiles: [{ name, bytes }],  files put at / but not loaded (a mod's .cfg files for +exec;
//                            a mod's autoexec.cfg or defbinds.cfg)
//   });
//
//   engine.command('map MAP01')   run a console command, as if typed
//   engine.stop()                 end the game, free the canvas (safe twice)
//   engine.saveConfig()           write the ini now (and to IndexedDB): a Promise
//   engine.focus()                give the canvas the keyboard
//   engine.resize()               re-read the size now (a ResizeObserver does it anyway)
//   engine.audioState()           0 none, 1 running, 2 suspended, 3 closed
//   engine.frameMs()              the engine's time for its last frame, in ms
//   engine.frameStats()           { gl, frames, intervalMs, p90Ms, engineMs } over the last ~2 s of
//                                 frames shown while the page was visible (is the GPU keeping up?)
//   engine.resetFrameStats()      start measuring afresh (e.g. once a level is in view)
//   engine.wantsMouse             true while the game wants pointer lock
//   engine.version                "3.2.1-r250804-2140" (what servers compare)
//   build: '3.2.1' | '3.3'  [3.3] which engine: 3.2.1 (dist/engine/, the default) or 3.3-alpha
//                            r260925-2352 (dist/engine33/: MM8BDM's and the 3.3 servers; a
//                            server's version says which: buildFor)
//   engine.netDeliver(addr, bytes)  [net] a datagram from addr ("host:port") for the engine
//   engine.netState()             [net] { net: 0 single | 2 client, conn: 0..5 (CTS_*, cl_main.h) }
//   engine.padState(std, nin, lx, ly, rx, ry)  [pads] a gamepad's buttons and sticks (src/input/gamepad.js)
//   engine.padReset(), engine.padSpeed(turn, look)   [pads] all let go; the right stick's speeds
//   engine.touchAxes(f, s, yaw, pitch)  [touch] held stick values (engine/src/web/webtouch.cpp)
//   engine.touchLook(dyaw, dpitch)      [touch] a swipe, straight onto the view (65536 a full turn)
//   engine.touchButton(name, down)      [touch] hold attack, use, jump... (TOUCH_BUTTONS)
//   engine.touchReset()                 [touch] let go of everything
//   engine.touchStatus()                [touch] Int32Array(32): what the controls need (webtouch.cpp)
//   engine.touchWeapons(), keySections()  [touch] the player's weapons by slot; the mod's KEYCONF actions
//   engine.chat(team, text)             [touch] a chat line, through the engine's own chat send
//   engine.typeText(text), pressKey(code)  [touch] characters and keys for a text field in a menu
//   engine.frameCap(n), setMaxWidth(px)   [mobile] draw every n-th frame; render no wider than px (Light video)
//   input: 'pad', configFiles: { name: text }   [split] a local game's seat: no keyboard or mouse;
//                            with persist false, its settings files to start from
//   engine.configFiles(), engine.audioOutput(gain, pan)   [split] settings files; the sound's level and side
//   engine.canvas, engine.log     the canvas; the last 500 printed lines
//
// The page owns the screen: the canvas fills its host, and the engine renders
// at the host's CSS size x devicePixelRatio (capped at 2), following it live.
// Fullscreen is the page's job (request it on the host). Pointer lock is
// taken on a click on the canvas while the game wants the mouse, never
// otherwise. Keyboard input goes to the canvas only (it takes focus on click).
//
// Files in the engine's file system: the IWAD and files at /, the engine's
// own zandronum.pk3 and skulltag_actors.pk3 at / (skulltag_actors.pk3 is
// loaded only if passed in files or args, like the desktop engine), the ini
// at /home/web_user/.config/zandronum/zandronum.ini.

import createZandronum from '../../dist/engine/zandronum.js';
import { composeProfile, splitProfile } from './profiles.js';
import { fileUrl } from '../offline/files.js';

// The engine builds: each its own wasm and its own zandronum.pk3 / skulltag_actors.pk3 (servers
// check those bytes, and 3.3's carries its netcode dictionary).
const BUILDS = { '3.2.1': '../../dist/engine/', '3.3': '../../dist/engine33/' };
const distOf = (build) => new URL(BUILDS[build] || BUILDS['3.2.1'], import.meta.url);

/** The build a server's version needs ("3.3-alpha-r260925-2352", "3.2.1-r250804-2140"...):
 *  '3.3' or '3.2.1', or null if neither can join it. */
export function buildFor(version) {
  const v = String(version || '');
  if (v === '3.3-alpha-r260925-2352' || v.startsWith('3.3-alpha-r260925-2352 ')) return '3.3';
  if (v === '3.2.1' || v.startsWith('3.2.1-r250804-2140')) return '3.2.1';
  return null;
}
const CONFIG_DIR = '/home/web_user/.config/zandronum';
const MAIN_INI = CONFIG_DIR + '/zandronum.ini';
const DATA_FILES = ['zandronum.pk3', 'skulltag_actors.pk3'];

const loaded = {};   // build -> { compiled, data, factory }
const slot = (build) => (loaded[BUILDS[build] ? build : '3.2.1'] ||= {});

function compile(build = '3.2.1') {
  const b = slot(build);
  if (!b.compiled) {
    const url = fileUrl(new URL('zandronum.wasm', distOf(build)));     // (the published site: ?v=<hash>, tools/build_site.py)
    const plain = () => fetch(url).then((r) => r.arrayBuffer()).then((x) => WebAssembly.compile(x));
    // (a server that sends .wasm without application/wasm fails streaming compilation)
    b.compiled = WebAssembly.compileStreaming ? WebAssembly.compileStreaming(fetch(url)).catch(plain) : plain();
    b.compiled.catch(() => { b.compiled = null; });
  }
  return b.compiled;
}

function loadData(build = '3.2.1') {
  const b = slot(build);
  if (!b.data) {
    b.data = Promise.all(DATA_FILES.map(async (name) => {
      const r = await fetch(fileUrl(new URL(name, distOf(build))));
      if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
      return { name, bytes: new Uint8Array(await r.arrayBuffer()) };
    }));
    b.data.catch(() => { b.data = null; });
  }
  return b.data;
}

// The module factory: 3.2.1's is imported with this file; another build's when first used.
function factory(build = '3.2.1') {
  if (!BUILDS[build] || build === '3.2.1') return Promise.resolve(createZandronum);
  const b = slot(build);
  if (!b.factory) {
    b.factory = import(fileUrl(new URL('zandronum.js', distOf(build))).href).then((m) => m.default);
    b.factory.catch(() => { b.factory = null; });
  }
  return b.factory;
}

/** Start downloading and compiling early (page load), so the first game starts at once. */
export const preloadEngine = (build = '3.2.1') => Promise.all([compile(build), loadData(build), factory(build)]);

/**
 * A file's name in the engine's file system: the last path part, only letters, digits, '_', '-'
 * and '.', never starting with '.', '-', '+' or '@' (it can be neither a path nor an engine
 * option), and unique (case-insensitive) among `taken`.
 */
export function fsName(name, taken = new Set()) {
  let base = String(name || '').split(/[\\/]/).pop().replace(/[^A-Za-z0-9_.-]/g, '').replace(/^[.@+-]+/, '').slice(-60);
  if (!base) base = 'FILE.WAD';
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base, ext = dot > 0 ? base.slice(dot) : '';
  let out = base;
  for (let i = 2; taken.has(out.toUpperCase()); i++) out = `${stem}-${i}${ext}`;
  taken.add(out.toUpperCase());
  return out;
}

// KeyboardEvent.code -> DirectInput scan code (the engine's key numbers, dikeys.h).
// Right shift/ctrl/alt are the left ones, as the SDL build had them.
const DIK = {
  Escape: 0x01, Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05, Digit5: 0x06, Digit6: 0x07,
  Digit7: 0x08, Digit8: 0x09, Digit9: 0x0A, Digit0: 0x0B, Minus: 0x0C, Equal: 0x0D, Backspace: 0x0E,
  Tab: 0x0F, KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15, KeyU: 0x16,
  KeyI: 0x17, KeyO: 0x18, KeyP: 0x19, BracketLeft: 0x1A, BracketRight: 0x1B, Enter: 0x1C,
  ControlLeft: 0x1D, KeyA: 0x1E, KeyS: 0x1F, KeyD: 0x20, KeyF: 0x21, KeyG: 0x22, KeyH: 0x23,
  KeyJ: 0x24, KeyK: 0x25, KeyL: 0x26, Semicolon: 0x27, Quote: 0x28, Backquote: 0x29, ShiftLeft: 0x2A,
  Backslash: 0x2B, KeyZ: 0x2C, KeyX: 0x2D, KeyC: 0x2E, KeyV: 0x2F, KeyB: 0x30, KeyN: 0x31, KeyM: 0x32,
  Comma: 0x33, Period: 0x34, Slash: 0x35, ShiftRight: 0x2A, NumpadMultiply: 0x37, AltLeft: 0x38,
  Space: 0x39, CapsLock: 0x3A, F1: 0x3B, F2: 0x3C, F3: 0x3D, F4: 0x3E, F5: 0x3F, F6: 0x40, F7: 0x41,
  F8: 0x42, F9: 0x43, F10: 0x44, NumLock: 0x45, ScrollLock: 0x46, Numpad7: 0x47, Numpad8: 0x48,
  Numpad9: 0x49, NumpadSubtract: 0x4A, Numpad4: 0x4B, Numpad5: 0x4C, Numpad6: 0x4D, NumpadAdd: 0x4E,
  Numpad1: 0x4F, Numpad2: 0x50, Numpad3: 0x51, Numpad0: 0x52, NumpadDecimal: 0x53, IntlBackslash: 0x56,
  F11: 0x57, F12: 0x58, NumpadEnter: 0x9C, ControlRight: 0x1D, NumpadDivide: 0xB5, PrintScreen: 0xB7,
  AltRight: 0x38, Pause: 0xC5, Home: 0xC7, ArrowUp: 0xC8, PageUp: 0xC9, ArrowLeft: 0xCB,
  ArrowRight: 0xCD, End: 0xCF, ArrowDown: 0xD0, PageDown: 0xD1, Insert: 0xD2, Delete: 0xD3,
  MetaLeft: 0xDB, MetaRight: 0xDC, ContextMenu: 0xDD,
};

// Mouse look: the raw mouse (no OS acceleration, and none of Chrome's stray jumps with it: the view
// flinging around now and then, as ShareQuake and ShareDoom found), else the plain lock where raw
// input is refused (some Linux Chromium builds, Firefox, Safari).
function lockMouse(c) {
  const plain = () => { try { c.requestPointerLock?.()?.catch?.(() => {}); } catch { /* a click tries again */ } };
  try {
    const p = c.requestPointerLock({ unadjustedMovement: true });
    p?.catch?.((e) => { if (e?.name === 'NotSupportedError') plain(); });
  } catch { plain(); }
}

// [touch] The engine's buttons a touch can hold (engine/src/web/webtouch.cpp Buttons, in order).
export const TOUCH_BUTTONS = ['attack', 'altattack', 'use', 'jump', 'crouch', 'speed', 'showscores', 'reload', 'zoom',
  'user1', 'user2', 'user3', 'user4', 'klook', 'moveup', 'movedown', 'am_zoomin', 'am_zoomout'];

const mods = (e) => (e.shiftKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.altKey ? 4 : 0);
// Browser button numbers -> the engine's: 1 left, 2 right, 3 middle, 4 and 5 the side buttons.
const BUTTON = [1, 3, 2, 4, 5];

function syncfs(FS, populate) {
  return new Promise((resolve) => FS.syncfs(populate, (err) => resolve(!err)));
}

export class Engine {
  static async start(o) {
    const build = BUILDS[o.build] ? o.build : '3.2.1';
    const [module, data, create] = await Promise.all([compile(build), loadData(build), factory(build)]);

    let canvas = o.canvas;
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.style.cssText = 'display:block;width:100%;height:100%;image-rendering:pixelated;outline:none';
      o.host.append(canvas);
    }
    const eng = new Engine();
    eng.maxWidth = o.maxWidth > 0 ? Math.max(320, o.maxWidth & ~3) : 0;   // [mobile] Light video
    // [split] input: 'pad' takes no keyboard or mouse (a gamepad seat of a local game: a click on
    // its view can never hand it the keyboard)
    eng.padOnly = o.input === 'pad';
    if (eng.padOnly) { canvas.removeAttribute('tabindex'); canvas.style.pointerEvents = 'none'; } else canvas.tabIndex = -1;
    eng.canvas = canvas;
    eng.ownCanvas = !o.canvas;
    eng.log = [];
    eng.running = false;
    eng.wantsMouse = false;
    eng.gl = false;
    eng.resetFrameStats();
    const log = (t) => {
      if (t.startsWith('GL_VENDOR')) eng.gl = true;
      eng.log.push(t);
      if (eng.log.length > 500) eng.log.shift();
      o.onLog?.(t);
    };

    eng.build = build;
    eng.mod = await create({
      canvas,
      print: log,
      printErr: log,
      instantiateWasm(imports, done) {
        WebAssembly.instantiate(module, imports).then((inst) => done(inst, module));
        return {};
      },
      onEngineExit: (code, msg) => {
        const wasRunning = eng.running;
        eng.running = false;
        eng.detach();
        eng.persistNow();
        if (wasRunning && !eng.stopping) o.onExit?.(code, msg);   // stop() is not an exit
      },
      onFrame: (w, h) => { eng.noteFrame(); o.onFrame?.(w, h); },
      // [net] the engine's UDP datagrams (engine/src/web/net_web.cpp), for src/net/online.js
      zhNetSend: (addr, bytes) => o.net?.send(addr, bytes),
      // [gl] the GL renderer's gamma ramp (gamma, brightness, contrast): engine/src/sdl/sdlglvideo.cpp
      zhGamma: (table) => eng.setGamma(table),
      onMouseWanted: (on) => {
        eng.wantsMouse = !!on;
        if (!on && document.pointerLockElement === canvas) document.exitPointerLock?.();
      },
    });
    const m = eng.mod, FS = m.FS;

    // The ini (and saves) survive reloads: IndexedDB behind the config folder.
    FS.mkdirTree(CONFIG_DIR);
    eng.persist = o.persist !== false;
    if (eng.persist) {
      FS.mount(m.IDBFS, {}, CONFIG_DIR);
      await syncfs(FS, true);
    } else {
      // [split] a seat of a local game starts from player 1's settings (configFiles()), never saving
      for (const [n, text] of Object.entries(o.configFiles || {})) if (/^[\w.-]+$/.test(n)) FS.writeFile(`${CONFIG_DIR}/${n}`, text);
    }

    // A mod's own config (profiles.js): composed from the main ini and the mod's stored changes
    if (o.profile) {
      const read = (path) => { try { return FS.readFile(path, { encoding: 'utf8' }); } catch { return ''; } };
      const name = String(o.profile.name).replace(/[^a-z0-9]/gi, '').slice(0, 24) || 'mod';
      const path = `${CONFIG_DIR}/zandronum-${name}.ini`, store = `${CONFIG_DIR}/profile-${name}.json`;
      let stored = {};
      try { stored = JSON.parse(read(store) || '{}'); } catch { stored = {}; }
      const before = composeProfile(read(MAIN_INI), stored, o.profile.claim || [], o.profile.game || 'Doom');
      FS.writeFile(path, before);
      eng.profile = { path, store, before, stored, own: o.profile.own || [], claim: o.profile.claim || [], read };
    }

    // [mobile] canOwn: the file system keeps the page's bytes (read only) instead of a copy of them
    for (const f of data) FS.writeFile('/' + f.name, f.bytes, { canOwn: true });
    const taken = new Set(DATA_FILES.map((n) => n.toUpperCase()));
    const iwadName = fsName(o.iwad.name, taken);
    FS.writeFile('/' + iwadName, o.iwad.bytes, { canOwn: true });
    const files = (o.files || []).map((f) => {
      // (the engine's own data files, when the page passes them, are the ones already there)
      if (DATA_FILES.includes(String(f.name).toLowerCase())) return String(f.name).toLowerCase();
      const name = fsName(f.name, taken);
      FS.writeFile('/' + name, f.bytes, { canOwn: true });
      return name;
    });
    for (const f of o.extraFiles || []) FS.writeFile('/' + fsName(f.name, taken), f.bytes, { canOwn: true });

    // (diagnostics: environment variables for the engine's libraries, e.g. gl4es's LIBGL_*)
    for (const [k, v] of Object.entries(o.env || {})) m.ENV[k] = String(v);
    const args = ['-iwad', '/' + iwadName];
    if (eng.profile) args.push('-config', eng.profile.path);
    if (files.length) args.push('-file', ...files.map((n) => '/' + n));
    for (const [k, v] of Object.entries(o.config || {})) args.push('+' + k, String(v));
    // [touch] (what the ini had for them: put back whenever the ini is saved)
    const iniPath = eng.profile ? eng.profile.path : MAIN_INI;
    let iniText = '';
    try { iniText = FS.readFile(iniPath, { encoding: 'utf8' }); } catch { /* none yet */ }
    eng.transient = Object.entries(o.transient || {}).filter(([k]) => /^\w+$/.test(k)).map(([k, v]) => {
      args.push('+' + k, String(v));
      const m = new RegExp(`^${k}=(.*)$`, 'mi').exec(iniText);
      return { key: k, was: m ? m[1] : null, path: iniPath };
    });
    args.push(...(o.args || []));

    eng.attach();
    eng.resize();
    eng.running = true;
    try {
      m.callMain(args);
    } catch (e) {
      if (e !== 'unwind' && e?.name !== 'ExitStatus') throw e;
    }
    eng.version = m.UTF8ToString(m._zhtml5_version());
    if (o.net) eng.netAttach();
    return eng;
  }

  // ---- input and size --------------------------------------------------------

  attach() {
    const c = this.canvas, m = this.mod;
    const on = (t, type, fn, opts) => { t.addEventListener(type, fn, opts); this.listeners.push([t, type, fn, opts]); };
    this.listeners = [];
    if (this.padOnly) {
      this.observer = new ResizeObserver(() => this.resize());
      this.observer.observe(c);
      on(window, 'resize', () => this.resize());
      return;
    }

    const key = (down) => (e) => {
      if (!this.running || e.metaKey) return;
      const dik = DIK[e.code];
      if (!dik) return;
      e.preventDefault();
      const ch = down && e.key.length === 1 ? e.key.codePointAt(0) : 0;
      m._zhtml5_key(down ? 1 : 0, dik, ch < 256 ? ch : 0, e.repeat ? 1 : 0, mods(e));
      if (down) m._zhtml5_audio(1);
    };
    on(c, 'keydown', key(true));
    on(c, 'keyup', key(false));
    on(c, 'blur', () => this.running && m._zhtml5_focus(0));
    on(c, 'focus', () => this.running && m._zhtml5_focus(1));

    const pointer = (e) => {
      const r = c.getBoundingClientRect();
      return [Math.round((e.clientX - r.left) * c.width / (r.width || 1)), Math.round((e.clientY - r.top) * c.height / (r.height || 1))];
    };
    on(c, 'mousemove', (e) => {
      if (!this.running) return;
      if (document.pointerLockElement === c) m._zhtml5_mouse_move(e.movementX | 0, e.movementY | 0);
      else m._zhtml5_mouse_pos(...pointer(e));
    });
    on(c, 'mousedown', (e) => {
      if (!this.running) return;
      e.preventDefault();
      c.focus({ preventScroll: true });
      m._zhtml5_audio(1);
      if (this.wantsMouse && document.pointerLockElement !== c) {
        lockMouse(c);
        return;     // (the click that takes the mouse does not fire)
      }
      if (document.pointerLockElement !== c) m._zhtml5_mouse_pos(...pointer(e));
      m._zhtml5_mouse_button(BUTTON[e.button] || 0, 1, mods(e));
    });
    on(window, 'mouseup', (e) => {
      if (this.running) m._zhtml5_mouse_button(BUTTON[e.button] || 0, 0, mods(e));
    });
    // [touch] A finger on the canvas is the menus' mouse (Zandronum's own menus, the console):
    // down, moves, up; a drag up or down scrolls (the wheel). Never pointer lock for a touch, and no
    // compatibility mouse events after it (preventDefault on pointerdown).
    c.style.touchAction = 'none';
    const tp = { id: null, x: 0, y: 0, scroll: false, acc: 0 };
    on(c, 'pointerdown', (e) => {
      if (!this.running || e.pointerType === 'mouse' || tp.id !== null) return;
      e.preventDefault();
      c.focus({ preventScroll: true });
      m._zhtml5_audio(1);
      tp.id = e.pointerId; tp.x = e.clientX; tp.y = tp.ly = e.clientY; tp.scroll = false; tp.acc = 0;
      try { c.setPointerCapture(e.pointerId); } catch { /* gone */ }
      m._zhtml5_mouse_pos(...pointer(e));
      m._zhtml5_mouse_button(1, 1, 0);
    }, { passive: false });
    on(c, 'pointermove', (e) => {
      if (!this.running || e.pointerId !== tp.id) return;
      e.preventDefault();
      const dy = e.clientY - tp.y;
      if (!tp.scroll && Math.abs(dy) > 16 && Math.abs(dy) > Math.abs(e.clientX - tp.x) * 1.5) {
        // (a vertical drag: the press is called off away from every item, then the drag scrolls)
        tp.scroll = true; tp.acc = 0; tp.ly = e.clientY;
        m._zhtml5_mouse_pos(-10000, -10000);
        m._zhtml5_mouse_button(1, 0, 0);
      }
      if (tp.scroll) {
        // (the list follows the finger: down shows what is above, as the wheel turned up)
        tp.acc += e.clientY - (tp.ly ?? tp.y);
        while (Math.abs(tp.acc) >= 24) { m._zhtml5_mouse_wheel(tp.acc > 0 ? 1 : 0, 0); tp.acc -= Math.sign(tp.acc) * 24; }
      } else m._zhtml5_mouse_pos(...pointer(e));
      tp.ly = e.clientY;
    }, { passive: false });
    const tpUp = (e) => {
      if (e.pointerId !== tp.id) return;
      tp.id = null;
      m._zhtml5_audio(1);
      if (!this.running || tp.scroll) return;
      m._zhtml5_mouse_pos(...pointer(e));
      m._zhtml5_mouse_button(1, 0, 0);
    };
    on(c, 'pointerup', tpUp);
    on(c, 'pointercancel', (e) => { if (e.pointerId === tp.id) { tp.scroll = true; tpUp(e); m._zhtml5_mouse_button(1, 0, 0); } });

    on(c, 'wheel', (e) => {
      if (!this.running || !e.deltaY) return;
      e.preventDefault();
      m._zhtml5_mouse_wheel(e.deltaY < 0 ? 1 : 0, mods(e));
    }, { passive: false });
    on(c, 'contextmenu', (e) => e.preventDefault());

    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(c);
    on(window, 'resize', () => this.resize());   // (devicePixelRatio changes: zoom, another screen)
  }

  detach() {
    for (const [t, type, fn, opts] of this.listeners || []) t.removeEventListener(type, fn, opts);
    this.listeners = [];
    this.observer?.disconnect();
    this.observer = null;
    if (document.pointerLockElement === this.canvas) document.exitPointerLock?.();
  }

  /** Render at the canvas's CSS size x devicePixelRatio (capped at 2). */
  resize() {
    if (!this.mod || this.mod.ABORT) return;
    const r = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = Math.round((r.width || 640) * dpr), h = Math.round((r.height || 480) * dpr);
    // [mobile] Light video: no wider than maxWidth (the canvas scales the picture up: pixel art)
    if (this.maxWidth && w > this.maxWidth) { h = Math.round((h * this.maxWidth) / w); w = this.maxWidth; }
    if (w < 320 || h < 200) { const k = Math.max(320 / w, 200 / h); w = Math.round(w * k); h = Math.round(h * k); }
    if (w === this.lastW && h === this.lastH) return;
    this.lastW = w; this.lastH = h;
    this.mod._zhtml5_resize(w, h);
  }

  // ---- [net] online play (src/net/online.js) -----------------------------------

  /** A datagram from addr ("host:port", as the engine sent to it) for the engine. */
  netDeliver(addr, bytes) {
    if (!this.running) return false;
    const m = this.mod;
    const a = new TextEncoder().encode(String(addr));
    if (a.length > 250 || !bytes.length || bytes.length > m._zhtml5_net_buffer_size()) return false;
    m.HEAPU8.set(a, m._zhtml5_net_addr_buffer());
    m.HEAPU8[m._zhtml5_net_addr_buffer() + a.length] = 0;
    m.HEAPU8.set(bytes, m._zhtml5_net_buffer());
    return !!m._zhtml5_net_recv(bytes.length);
  }

  /** { net: NETSTATE_* (0 single, 2 client), conn: CTS_* (0 disconnected ... 5 in the game) } */
  netState() {
    if (!this.running) return { net: 0, conn: 0 };
    const v = this.mod._zhtml5_net_state();
    return { net: v >> 8, conn: v & 255 };
  }

  // A hidden page gets no animation frames: while online the loop then runs on timers, so the
  // client keeps talking to its server (the desktop engine keeps playing when minimised).
  netAttach() {
    const vis = () => { if (this.running) this.mod._zhtml5_net_background(document.hidden ? 1 : 0); };
    document.addEventListener('visibilitychange', vis);
    this.listeners.push([document, 'visibilitychange', vis, undefined]);
    if (document.hidden) vis();
  }

  // ---- [pads] gamepads (src/input/gamepad.js; engine/src/web/webjoystick.cpp) -----------

  /** Buttons held (standard mapping bits 0-15) on standard / Nintendo-layout pads; sticks -1..1. */
  padState(std, nin, lx, ly, rx, ry) {
    if (this.running) this.mod._zhtml5_pad(std | 0, nin | 0, +lx || 0, +ly || 0, +rx || 0, +ry || 0);
  }

  padReset() { if (this.running) this.mod._zhtml5_pad_reset(); }

  /** The right stick's turn and look speeds at full stick (1 = the engine's own). */
  padSpeed(turn, look) { if (this.running) this.mod._zhtml5_pad_speed(+turn || 0, +look || 0); }

  /** (tests) { x, y, z, angle, pitch, health, slot, ammo, run, buttons, automap, menu, gamestate, weapon } */
  playerStatus() {
    if (!this.running) return null;
    const m = this.mod;
    const v = Array.from(new Float64Array(m.HEAPU8.buffer, m._zhtml5_player_status(), 13));
    const k = ['x', 'y', 'z', 'angle', 'pitch', 'health', 'slot', 'ammo', 'run', 'buttons', 'automap', 'menu', 'gamestate'];
    return { ...Object.fromEntries(k.map((n, i) => [n, v[i]])), weapon: m.UTF8ToString(m._zhtml5_player_weapon()) };
  }

  // ---- [touch] touch controls (src/input/touch.js; engine/src/web/webtouch.cpp) -----------

  touchAxes(forward, side, yaw = 0, pitch = 0) { if (this.running) this.mod._zhtml5_touch_axes(0, forward, side, yaw, pitch); }
  touchLook(dyaw, dpitch) { if (this.running) this.mod._zhtml5_touch_look(0, dyaw, dpitch); }
  touchButton(name, down) {
    const id = TOUCH_BUTTONS.indexOf(name);
    if (this.running && id >= 0) this.mod._zhtml5_touch_button(0, id, down ? 1 : 0);
  }
  touchReset() { if (this.running) this.mod._zhtml5_touch_reset(0); }
  /** [touch] The page's own pause menu is over the game (no engine pause picture under it). */
  pagePause(on) { if (this.running) this.mod._zhtml5_page_pause(on ? 1 : 0); }
  /** [touch] Auto-use (ShareDoom's): Use held in the ticcmd while a usable line is in reach. */
  touchAutoUse(on) { if (this.running) this.mod._zhtml5_touch_autouse(0, on ? 1 : 0); }
  /** [touch] The automap by touch: a drag (fractions of the screen) pans, a pinch (its ratio) zooms. */
  automapTouch(dx, dy, zoom) { if (this.running) this.mod._zhtml5_automap_touch(+dx || 0, +dy || 0, +zoom || 1); }
  touchStatus() {
    if (!this.running) return null;
    const m = this.mod;
    this.statusPtr ||= m._malloc(32 * 4);
    m._zhtml5_touch_status(this.statusPtr);
    return new Int32Array(m.HEAPU8.buffer, this.statusPtr, 32).slice();
  }
  /** [touch] A weapon class's picture (its icon, else its spawn sprite) as a canvas, or null (cached). */
  weaponIcon(cls) {
    if (!this.running) return null;
    this.icons ||= new Map();
    if (this.icons.has(cls)) return this.icons.get(cls);
    const m = this.mod;
    this.iconWh ||= m._malloc(8);
    let c = null, w = 0, h = 0, px = null;
    const ptr = m.ccall('zhtml5_weapon_icon', 'number', ['string', 'number'], [String(cls), this.iconWh]);
    if (ptr) {
      [w, h] = new Int32Array(m.HEAPU8.buffer, this.iconWh, 2);
      px = m.HEAPU8.slice(ptr, ptr + w * h * 4);
      let seen = 0;
      for (let i = 0; i < px.length; i += 4) { const b = px[i]; px[i] = px[i + 2]; px[i + 2] = b; seen |= px[i + 3]; }   // (BGRA -> RGBA)
      if (seen) c = document.createElement('canvas');      // (a blank picture, TNT1's: none)
    }
    if (c) {
      c.width = w; c.height = h;
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.buffer), w, h), 0, 0);
    }
    this.icons.set(cls, c);
    return c;
  }
  touchWeapons() { return this.running ? JSON.parse(this.mod.UTF8ToString(this.mod._zhtml5_touch_weapons())) : []; }
  keySections() { return this.running ? JSON.parse(this.mod.UTF8ToString(this.mod._zhtml5_key_sections())) : []; }
  /** A chat line (team: to the team), through the engine's own send: never parsed as commands. */
  chat(team, text) {
    if (!this.running || !String(text).trim()) return false;
    return !!this.mod.ccall('zhtml5_chat', 'number', ['number', 'string'], [team ? 1 : 0, String(text).slice(0, 255)]);
  }
  /** Characters for a text field in Zandronum's menus (its Player Setup name, a save's name). */
  typeText(text) {
    if (!this.running) return;
    for (const ch of String(text)) {
      const c = ch.codePointAt(0);
      if (c < 32 || c > 255) continue;
      this.mod._zhtml5_key(1, 0x59, c, 0, 0);     // (a key with no meaning of its own: only its character counts)
      this.mod._zhtml5_key(0, 0x59, 0, 0, 0);
    }
  }
  /** A key pressed and let go (KeyboardEvent.code: 'Backspace', 'Enter', 'Escape'...). */
  pressKey(code) {
    const dik = DIK[code];
    if (!this.running || !dik) return;
    this.mod._zhtml5_key(1, dik, 0, 0, 0);
    this.mod._zhtml5_key(0, dik, 0, 0, 0);
  }

  // ---- [mobile] -----------------------------------------------------------------------

  /** Draw every n-th animation frame (2: 60 a second on a 120 Hz screen); tics stay 35 a second. */
  frameCap(n) { if (this.running) this.mod._zhtml5_frame_cap(n | 0); }
  /** Render no wider than px engine pixels (0: the page's full size). */
  setMaxWidth(px) { this.maxWidth = px > 0 ? Math.max(320, px & ~3) : 0; this.lastW = 0; this.resize(); }
  // ---- [split] local multiplayer (src/net/local.js) ----------------------------------------

  /** The settings files (inis, mod profiles) as text, for the other seats of a local game. */
  configFiles() {
    const out = {};
    if (!this.mod) return out;
    const FS = this.mod.FS;
    try {
      for (const n of FS.readdir(CONFIG_DIR)) if (/\.(ini|json)$/i.test(n)) out[n] = FS.readFile(`${CONFIG_DIR}/${n}`, { encoding: 'utf8' });
    } catch { /* none yet */ }
    return out;
  }

  /** This instance's whole sound output: gain 0..1, pan -1 (left) .. 1 (right). */
  audioOutput(gain, pan = 0) { if (this.running) this.mod._zhtml5_audio_output?.(+gain || 0, +pan || 0); }

  /** A splitscreen view: k times nearer than the canvas alone would look (a crop of the whole window's picture). */
  viewZoom(k) { if (this.running) this.mod._zhtml5_view_zoom?.(+k || 1); }   // (an older engine build: no zoom, nothing breaks)

  // ---- control -----------------------------------------------------------------

  command(text) {
    if (!this.running) return;
    try {
      this.mod.ccall('zhtml5_command', null, ['string'], [String(text)]);
    } catch (e) {
      // ("quit" ends the engine inside the call: onExit has been told)
      if (e !== 'unwind' && e?.name !== 'ExitStatus') throw e;
    }
  }

  frameMs() {
    return this.mod ? this.mod._zhtml5_frame_ms() : 0;
  }

  // Frame pacing, for telling a GPU too slow for the OpenGL renderer: the time between frames
  // shown (the browser shows at most one per display refresh) next to the engine's own CPU time.
  // A gap over 250 ms (a hidden page, loading, a hitch) starts the measurement afresh.
  noteFrame() {
    const now = performance.now(), f = this.fs;
    if (document.hidden || now - f.last > 250) f.n = 0;
    else {
      f.gaps[f.n % 120] = now - f.last;
      f.cpu[f.n % 120] = this.frameMs();
      f.n++;
    }
    f.last = now;
  }

  resetFrameStats() {
    this.fs = { last: -1e9, n: 0, gaps: new Float64Array(120), cpu: new Float64Array(120) };
  }

  /** { gl, frames, intervalMs, p90Ms, engineMs }: frames measured (up to 120), their mean and
   *  90th-percentile interval, and the engine's mean CPU time per frame. */
  frameStats() {
    const f = this.fs, k = Math.min(f.n, 120);
    if (!k) return { gl: this.gl, frames: 0, intervalMs: 0, p90Ms: 0, engineMs: 0 };
    const gaps = Array.from(f.gaps.subarray(0, k)).sort((a, b) => a - b);
    const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
    return { gl: this.gl, frames: k, intervalMs: mean(gaps), p90Ms: gaps[Math.floor(k * 0.9)],
      engineMs: mean(Array.from(f.cpu.subarray(0, k))) };
  }

  audioState() {
    return this.mod ? this.mod._zhtml5_audio(0) : 0;
  }

  /** [touch] The ini as it was for this game's transient cvars (in the engine's file system). */
  restoreTransient() {
    for (const t of this.transient || []) {
      try {
        const FS = this.mod.FS, text = FS.readFile(t.path, { encoding: 'utf8' });
        const re = new RegExp(`^${t.key}=.*(\r?\n)?`, 'gmi');
        const out = t.was === null ? text.replace(re, '') : text.replace(new RegExp(`^${t.key}=.*$`, 'gmi'), `${t.key}=${t.was}`);
        if (out !== text) FS.writeFile(t.path, out);
      } catch { /* no ini */ }
    }
  }

  persistNow() {
    if (!this.persist || !this.mod) return Promise.resolve(false);
    this.restoreTransient();
    // a mod's config: its own part kept apart, the rest back into the main ini (profiles.js)
    const p = this.profile;
    if (p) {
      try {
        const now = p.read(p.path);
        if (now) {
          const { main, stored } = splitProfile(p.read(MAIN_INI), now, p.before, p.stored, p.own, p.claim);
          this.mod.FS.writeFile(MAIN_INI, main);
          this.mod.FS.writeFile(p.store, JSON.stringify(stored));
          p.stored = stored;
          p.before = now;
        }
      } catch (e) { console.warn('profile', e); }
    }
    return syncfs(this.mod.FS, false);
  }

  saveConfig() {
    if (this.running) this.mod._zhtml5_save_config();
    return this.persistNow();
  }

  focus() { this.canvas?.focus({ preventScroll: true }); }

  /** End the game and free the canvas (the ini is saved first). Safe to call twice. */
  stop() {
    this.stopping = true;
    if (this.running) {
      try { this.mod._zhtml5_stop(); } catch (e) { if (e !== 'unwind') console.warn(e); }
      this.running = false;
    }
    this.detach();
    this.setGamma(null);
    if (this.ownCanvas) this.canvas?.remove();
    this.canvas = null;
  }

  /**
   * [gl] A gamma ramp on the canvas, as desktop GL sets one on the screen: table is 768 values
   * (red, green, blue ramps, 0..65535). An SVG filter's per-channel lookup tables do exactly that;
   * the identity ramp (the default settings) or null takes the filter off. (The software renderer
   * applies gamma to its palette itself.)
   */
  setGamma(table) {
    const c = this.canvas;
    const identity = !table || Array.prototype.every.call(table, (v, i) => Math.abs((v >> 8) - (i & 255)) <= 1);
    if (identity) {
      if (c && c.style.filter.includes('zhgamma')) c.style.filter = '';
      this.gammaSvg?.remove();
      this.gammaSvg = null;
      return;
    }
    if (!c) return;
    const NS = 'http://www.w3.org/2000/svg';
    if (!this.gammaSvg) {
      const id = 'zhgamma' + (Engine.gammaIds = (Engine.gammaIds || 0) + 1);
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('width', '0');
      svg.setAttribute('height', '0');
      svg.setAttribute('aria-hidden', 'true');
      svg.style.position = 'absolute';
      const f = document.createElementNS(NS, 'filter');
      f.id = id;
      f.setAttribute('color-interpolation-filters', 'sRGB');     // (the ramp is in the screen's values)
      const t = document.createElementNS(NS, 'feComponentTransfer');
      for (const ch of ['R', 'G', 'B']) {
        const fn = document.createElementNS(NS, 'feFunc' + ch);
        fn.setAttribute('type', 'table');
        t.append(fn);
      }
      f.append(t);
      svg.append(f);
      document.body.append(svg);
      this.gammaSvg = svg;
      this.gammaId = id;
    }
    this.gammaSvg.querySelectorAll('feComponentTransfer > *').forEach((fn, k) => {
      fn.setAttribute('tableValues', Array.from(table.subarray(k * 256, k * 256 + 256), (v) => (v / 65535).toFixed(4)).join(' '));
    });
    c.style.filter = `url(#${this.gammaId})`;
  }
}
