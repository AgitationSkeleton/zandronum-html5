// Zandronum HTML5 shell: the front end (menus drawn from the IWAD's own art, as ShareDoom's) and
// the engine page around it. Zandronum's own menus and input run during a game; quitting the game
// (its Quit Game, or the engine stopping) comes back here.
//
// States:
//   title   the menu over the title picture
//   game    a game runs; the menu is hidden; keys and mouse go to the engine

import { IWADS, iwadById, gameArgs, SKIRMISH_RULES, PLAIN_RULES } from './catalog.js';
import { settings, update } from './settings.js';
import { GamepadInput } from '../input/gamepad.js';
import { joinCommand } from './screens-local.js';
import { TouchControls } from '../input/touch.js';
import { updateTouch } from '../input/touchsettings.js';
import { loadTheme, ditherUrl } from './theme.js';
import { Menu } from './menu.js';
import { screens } from './screens.js';
import { play, sfxGain } from './sound.js';
import { initFullscreen, fullscreen } from './fullscreen.js';
import { initFavicon } from './favicon.js';
import { initTouch } from './touchsetup.js';
import { initMobile, useDirectUdp } from './mobile.js';
import { initOffline } from '../offline/offline.js';
import { initUpdates } from './updates.js';
import { rendererFor } from '../engine/gpu.js';
import { wadBytes } from '../storage/wads.js';
import { library } from '../wads/library.js';
import { Wad } from '../wad/wad.js';
import { buildDoom1Overlay, writeWad } from '../wad/overlay.js';

const host = document.getElementById('game');
const menuEl = document.getElementById('menu');

const app = {
  state: 'title',
  engine: null,
  themeData: null,
  theme: () => app.themeData,
  starting: 0,
};

const uiSound = (name) => settings.uiSounds && play(app.themeData?.sounds[name], sfxGain(settings.sfxVolume));
app.menu = new Menu(menuEl, { theme: app.theme, sound: uiSound });
const S = screens(app);
app.S = S;
initFullscreen({ playing: () => app.state === 'game', onChange: () => app.menu.render() });
initFavicon(app);         // the page icon: the status-bar face from the IWAD (Freedoom's, Doomguy's with the Doom look)
app.uiSound = uiSound;
const touch = initTouch(app, host);   // [touch] the touch controls and what goes with them (touchsetup.js)
const mobile = initMobile(app);       // [mobile] phones: draw size, frame rate, screen on, landscape (mobile.js)
app.mobileApply = () => mobile.apply();

// ---- theme ----------------------------------------------------------------------------------

/** Auto: the last game's look (Doom or Freedoom), else the title IWAD's. */
function themeName() {
  if (settings.theme !== 'auto') return settings.theme;
  const id = settings.lastGame?.iwad;
  const theme = (IWADS.find((w) => w.id === id) || iwadById(settings.titleIwad)).theme;
  return theme !== 'doom' && settings.doom1Overlay ? 'doom' : theme;
}

app.applyTheme = async () => {
  const t = await loadTheme(themeName());
  app.themeData = t;
  document.documentElement.dataset.theme = t.name;
  document.documentElement.style.setProperty('--tile', t.background ? `url(${t.background})` : 'none');
  // the title IWAD's TITLEPIC behind the menu (no engine runs on the title)
  const title = (await loadTheme(iwadById(settings.titleIwad).theme)).pic('TITLEPIC');
  host.style.backgroundImage = title ? `url(${title.toDataURL()})` : 'none';
  app.menu.render();
};

// ---- state ------------------------------------------------------------------------------------

function setState(s) {
  app.state = s;
  document.body.dataset.state = s;
  document.body.classList.toggle('menu-open', s !== 'game');
  if (s !== 'game') requestAnimationFrame(padLoop);
}

window.addEventListener('keydown', (e) => {
  if (app.state === 'game') return;                 // the engine's own
  if (app.menu.key(e)) { e.preventDefault(); e.stopImmediatePropagation(); }
}, { capture: true });

function padLoop(now) {
  if (app.state === 'game') return;
  app.menu.pollPads(now);
  requestAnimationFrame(padLoop);
}

new ResizeObserver(() => app.menu.fit()).observe(host);

// ---- [pads] gamepads in games (src/input/gamepad.js): every pad drives the player ---------------

app.pads = new GamepadInput({
  // (local multiplayer: each seat's engine; else the one game)
  engine: (i) => (app.local ? app.local.engines[i] : app.engine),
  playing: () => app.state === 'game' && !!(app.engine || app.local) && !document.hidden,
  settings: () => settings,
  onLost: (i) => app.local && seatNotice(i, `Player ${i + 1}: reconnect your gamepad`),
  onHoldBack: () => app.local && pauseLocal(),
  onSeen: () => {
    if (settings.padHinted) return;
    app.engine?.command('echo Gamepad: Start opens the menu');
    update({ padHinted: true });
  },
});
// A game is up: the pads go to it (the default buttons again first, if Settings asked for them).
function padsTo(eng) {
  if (settings.padResetBinds) { eng.command('zh_padbinds_reset'); update({ padResetBinds: false }); }
  app.pads.start(['any']);
}

// ---- [split] local multiplayer (screens-local.js, src/net/local.js) ------------------------------

// ShareDoom's views (sd_split.c ViewRect, from Doom 64 Splitscreen): 2 players top and bottom (or side
// by side), 3 one wide on top and two below, 4 quadrants; every view fills its rectangle.
function viewRect(i, n, side) {
  if (n === 2) return side ? [i * 0.5, 0, 0.5, 1] : [0, i * 0.5, 1, 0.5];
  if (n === 3) return i === 0 ? [0, 0, 1, 0.5] : [(i - 1) * 0.5, 0.5, 0.5, 0.5];
  return [(i & 1) * 0.5, (i >> 1) * 0.5, 0.5, 0.5];
}
// As in ShareDoom, a view is the whole window's picture at the scale max(w/W, h/H), cropped to the
// view: top/bottom views keep the window's horizontal field of view (cropped top and bottom),
// side-by-side views its vertical one (cropped at the sides), quadrants are the window at half size.
// Zandronum draws a canvas of aspect a with a horizontal field of tan = max(a, 4/3) x 3/4 (4:3 at 90
// degrees, wider screens Hor+), so the view looks k times nearer than its canvas alone would.
const fieldTan = (aspect) => Math.max(aspect, 4 / 3) * 0.75;
function viewZoom(w, h, W, H) {
  const s = Math.max(w / W, h / H);
  const want = (fieldTan(W / H) * w) / (s * W);
  return fieldTan(w / h) / want;
}
function layoutSeats() {
  const L = app.local;
  host.classList.toggle('split', !!L);   // (nothing of the shell's title behind or between the views: black)
  if (!L) return;
  const W = host.clientWidth, H = host.clientHeight;
  L.views.forEach((v, i) => {
    const [x, y, w, h] = viewRect(i, L.views.length, L.side);
    // (whole pixels, the second view taking the rest, as ViewRect's W - W/2)
    const x0 = Math.round(x * W), y0 = Math.round(y * H), x1 = Math.round((x + w) * W), y1 = Math.round((y + h) * H);
    Object.assign(v.style, { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
    L.engines[i]?.viewZoom(viewZoom(x1 - x0, y1 - y0, W, H));
  });
}new ResizeObserver(layoutSeats).observe(host);

// A touch seat: touch controls of its own in its own view (src/input/touch.js, one per touch player,
// as ShareDoom's touch splitscreen), driving that seat's engine.
function seatTouch(i) {
  const L = app.local, eng = L?.engines[i];
  if (!eng || L.touch[i]) return;
  const tc = new TouchControls(L.views[i], {
    engine: () => eng,
    smallText: (s, opt) => app.themeData?.smallText(s, opt),
    online: () => !!L.online,
    onMenu: () => eng.command('menu_main'),          // (that player's own Zandronum menu)
    onChat: () => {},                                // (no text entry for a seat: the shell's chat bar is player 1's)
    gesture: () => { if (eng.running) eng.mod._zhtml5_audio(1); },
    sound: (name) => app.uiSound?.(name),
    saveLayout: (layout) => updateTouch({ touchLayout: layout }),
  });
  L.touch[i] = tc;
  tc.start();
  tc.setActive(true);                                 // (the player chose Touch screen: on whatever the pointer)
}

function seatNotice(i, text) {
  const v = app.local?.views[i];
  if (!v) return;
  let n = v.querySelector('.seat-notice');
  if (!n) { n = document.createElement('div'); n.className = 'seat-notice'; v.append(n); }
  n.textContent = text;
}
window.addEventListener('gamepadconnected', () => {
  // (a pad plugged back in takes its index again: the seat's notice goes)
  const pads = GamepadInput.pads().map((p) => p.index);
  app.local?.owners.forEach((o, i) => { if (pads.includes(o)) app.local.views[i].querySelector('.seat-notice')?.remove(); });
});

// Back held on a pad: the shell's pause screen (pads have no Esc), over the running game.
function pauseLocal() {
  if (app.state !== 'game') return;
  setState('paused');
  app.menu.holdPads?.();
  app.menu.reset({ title: 'Local Multiplayer', items: [
    { type: 'action', label: 'Resume', run: () => { setState('game'); app.pads.resume(); app.local?.engines[app.local.keyboard]?.focus(); } },
    { type: 'action', label: 'Quit to title', run: () => backToTitle() },
  ], onBack: () => { setState('game'); app.pads.resume(); } });
}

/**
 * Start a local game (screens-local.js localStart): { game, rules, bots, side, sound, seats: [{ device,
 * name, color }] }. The server and one engine per player, each in its own view.
 */
app.startLocal = async (setup) => {
  const ticket = ++app.starting;
  app.lastStart = null;
  app.current = { iwad: setup.game.g, local: true };
  if (settings.fullscreenGames && KEYBOARD_LOCK && fullscreen.supported && !fullscreen.on) { app.autoFullscreen = true; fullscreen.set(true); }
  setState('game');
  try {
    app.engine?.stop();
    app.engine = null;
    const g = setup.game.g;
    // (the same bytes for the server and every seat: the Doom 1 look is fine, nothing leaves the page)
    // (the shareware with a mod: Freedoom: Phase 1 without its DEHACKED, as in Singleplayer, whose texts
    // would rename the shareware's levels; doom1.wad is the first of the files)
    const iwad = setup.game.overShareware ? await noDehacked(g.file)
      : settings.doom1Overlay && OVERLAY_GAMES.includes(g.id) ? await overlayIwad(g) : await fileFor(g);
    const files = await Promise.all(setup.game.files.map(fileFor));
    if (ticket !== app.starting) return;
    const n = setup.seats.length;
    const views = setup.seats.map(() => { const d = document.createElement('div'); d.className = 'seat'; host.append(d); return d; });
    const keyboard = setup.seats.findIndex((s) => s.device === 'kbd');
    const owners = setup.seats.map((s) => (s.device.startsWith('pad') ? +s.device.slice(3) : null));
    app.local = { views, side: setup.side, owners, keyboard, engines: [], session: null, touch: [] };
    layoutSeats();
    views.forEach((_, i) => seatNotice(i, `Player ${i + 1}: starting...`));
    const { startLocal } = await import('../net/local.js');
    const renderer = rendererFor(settings.renderer) === 'opengl' ? 1 : 0;
    const session = await startLocal({
      iwad, files, serverArgs: setup.rules,
      seats: setup.seats.map((s, i) => ({
        host: views[i], name: s.name, args: ['+color', s.color],
        engine: {
          // (player 1 keeps their settings; the others start from them and save nothing)
          persist: i === 0, input: s.device === 'kbd' ? 'all' : 'pad',
          // (a mod's own config, as in Singleplayer: Brutal Doom's keys; every seat, from player 1's files)
          ...(setup.profile ? { profile: setup.profile } : {}),
          // (music from player 1 only: the same music out of step is noise)
          config: { vid_renderer: renderer, ...(i ? { snd_musicvolume: 0 } : {}) },
        },
      })),
      onEvent: (e) => {
        if (ticket !== app.starting) return;
        if (e.type === 'seat' && e.state === 'connected') app.local?.views[e.i]?.querySelector('.seat-notice')?.remove();
        if (e.type === 'ready') {
          app.local.session.engines.forEach((eng, i) => eng.command(joinCommand(setup.seats[i].team)));   // (on its team in team games)
          if (setup.bots) app.local.session.addBots(setup.bots);
        } else if (e.type === 'exit') {
          backToTitle(e.who === 'server' && e.code ? `The local server stopped: ${e.message}` : null);   // (any player's Quit ends the game)
        }
      },
    });
    if (ticket !== app.starting) { session.close(); return; }
    app.local.session = session;
    app.local.engines = session.engines;
    app.pads.start(owners);            // (first: nothing after this may leave the players without their pads)
    layoutSeats();                     // (each view's zoom, now that its engine is up)
    setup.seats.forEach((s, i) => { if (s.device === 'touch') seatTouch(i); });
    // sound: every player's (quieter as there are more), or player 1's only; side by side, left and right
    session.engines.forEach((e, i) => e.audioOutput(setup.sound === 'p1' && i ? 0 : 1 / Math.sqrt(n), setup.side ? (i ? 0.6 : -0.6) : 0));
    if (keyboard >= 0) session.engines[keyboard].focus();
    if (settings.padResetBinds) { session.engines[0].command('zh_padbinds_reset'); update({ padResetBinds: false }); }
  } catch (e) {
    console.error(e);
    backToTitle(`The game could not start: ${e.message || e}`);
  }
};

/**
 * Several players from this computer on a server (the server's page, "Players here"):
 * each an ordinary client with its own relay socket (src/net/online.js connect), so release servers
 * see separate players. Controllers and names from Local multiplayer's setup; player 1's name is the
 * Multiplayer one. The same release files for every seat (compat.md).
 */
async function startOnlineSeats(server, { iwad, files, password, seats: n }) {
  const ticket = ++app.starting;
  app.lastStart = null;
  app.current = { iwad: { theme: 'doom' }, online: server, local: true };
  const status = { text: `Joining ${server.name}...` };
  const screen = { title: 'Multiplayer', items: () => [{ type: 'para', text: status.text, center: true },
    { type: 'action', label: 'Cancel', run: () => backToTitle() }] };
  app.menu.push(screen);
  if (settings.fullscreenGames && KEYBOARD_LOCK && fullscreen.supported && !fullscreen.on) { app.autoFullscreen = true; fullscreen.set(true); }
  try {
    app.engine?.stop();
    app.engine = null;
    const bytesOf = async (f) => (f.engine ? { name: f.engine, bytes: new Uint8Array(0) }
      : f.bundled ? { name: f.bundled, bytes: await wadBytes(f.bundled) }
        : { name: f.name, bytes: await library.get(f.sha1) });
    const iw = await bytesOf(iwad);
    const fs = await Promise.all(files.map(bytesOf));
    if (ticket !== app.starting) return;
    const L = settings.local;
    const devices = L.devices.slice(0, n);
    if (devices.find((x, i) => x !== 'touch' && devices.indexOf(x) !== i)) throw new Error('two players have the same controller (Multiplayer > Local multiplayer)');
    const views = devices.map(() => { const d = document.createElement('div'); d.className = 'seat'; host.append(d); return d; });
    const keyboard = devices.indexOf('kbd');
    const owners = devices.map((d) => (d.startsWith('pad') ? +d.slice(3) : null));
    const sessions = [];
    const local = app.local = { views, side: L.side, owners, keyboard, engines: [], touch: [], online: true, close: () => sessions.forEach((s) => { try { s.close(); } catch { /* gone */ } }) };
    layoutSeats();
    views.forEach((_, i) => seatNotice(i, `Player ${i + 1}: joining...`));
    const { connect } = await import('../net/online.js');
    const renderer = rendererFor(settings.renderer) === 'opengl' ? 1 : 0;
    const inGame = new Set();
    for (let i = 0; i < n; i++) {
      if (ticket !== app.starting || app.local !== local) return;
      status.text = `Joining ${server.name}: player ${i + 1} of ${n}...`;
      if (app.menu.screen === screen) app.menu.render();
      const s = await connect({
        host: views[i], server, iwad: iw, files: fs, password, name: i ? L.names[i] : settings.playerName,
        engineOptions: {
          persist: i === 0, input: devices[i] === 'kbd' ? 'all' : 'pad',
          ...(i ? { configFiles: sessions[0].engine.configFiles() } : {}),
          config: { vid_renderer: renderer, ...(i ? { snd_musicvolume: 0 } : {}) },
        },
        onEvent: (e) => {
          if (ticket !== app.starting || app.local !== local) return;
          if (e.type === 'connected') {
            views[i].querySelector('.seat-notice')?.remove();
            sessions[i]?.engine.command(joinCommand(L.teams[i]));   // (a team game: the seat's team, as the Join menu sends it)
            inGame.add(i);
            if (inGame.size === n) {
              setState('game');
              local.engines.forEach((eng, k) => eng.audioOutput(1 / Math.sqrt(n), L.side && n === 2 ? (k ? 0.6 : -0.6) : 0));
              if (keyboard >= 0) local.engines[keyboard].focus();
              app.pads.start(owners);
            }
          } else if (e.type === 'failed') {
            backToTitle(`Player ${i + 1}: ${FAILED[e.kind] || e.message || 'could not join the server.'}`);
          } else if (e.type === 'disconnected') {
            backToTitle(e.reason ? `Disconnected: ${e.reason}` : null);
          }
        },
      });
      sessions.push(s);
      local.engines[i] = s.engine;
      layoutSeats();
      if (devices[i] === 'touch') seatTouch(i);
    }
  } catch (e) {
    console.error(e);
    backToTitle(`Could not join: ${e.message || e}`);
  }
}

function stopLocal() {
  const L = app.local;
  if (!L) return;
  app.local = null;
  host.classList.remove('split');
  for (const tc of L.touch || []) tc?.destroy();
  try { L.session?.close(); L.close?.(); } catch (e) { console.warn(e); }
  for (const v of L.views) v.remove();
}

// ---- games ----------------------------------------------------------------------------------

// A file's bytes for the engine: bundled (wads/) or from the library.
// (engine: one of Zandronum's own files, skulltag_actors.pk3: engine.js has it already)
const fileFor = async (f) => (f.engine ? { name: f.engine, bytes: new Uint8Array(0) }
  : f.sha1 ? { name: f.name || f.file, bytes: await library.get(f.sha1) }
    : { name: f.file, bytes: await wadBytes(f.file) });

// The Doom 1 look (Settings): Freedoom's levels with the shareware's art, sounds, music and text,
// one IWAD built in memory from both (src/wad/overlay.js, ShareDoom's), under Freedoom's file name.
const OVERLAY_GAMES = ['freedoom1', 'freedoom2', 'freedm'];
const FREEDOOM_ONLY_SOUNDS = new Set(['DSJUMP', 'DSOUCH']);
const overlays = new Map();
function overlayIwad(g) {
  if (!overlays.has(g.file)) {
    overlays.set(g.file, Promise.all([wadBytes(g.file), wadBytes('doom1.wad')])
      .then(([fd, d1]) => {
        // (Freedoom's sounds for ZDoom-family ports that Doom has none of go too: its jump, DSJUMP,
        // and DSOUCH; with Doom's look a jump is silent, as with Doom's own IWAD)
        const b = buildDoom1Overlay(new Wad(fd, g.file), new Wad(d1, 'doom1.wad'));
        const w = new Wad(b, g.file);
        return { name: g.file, bytes: writeWad('IWAD', w.lumps.filter((l) => !FREEDOOM_ONLY_SOUNDS.has(l.name)).map((l) => [l.name, b.subarray(l.pos, l.pos + l.size)])) };
      }));
    overlays.get(g.file).catch(() => overlays.delete(g.file));
  }
  return overlays.get(g.file);
}

function withoutFreedoomSounds(iwad) {
  const w = new Wad(iwad.bytes, iwad.name);
  if (!w.lumps.some((l) => FREEDOOM_ONLY_SOUNDS.has(l.name))) return iwad;
  return { name: iwad.name, bytes: writeWad('IWAD', w.lumps.filter((l) => !FREEDOOM_ONLY_SOUNDS.has(l.name)).map((l) => [l.name, iwad.bytes.subarray(l.pos, l.pos + l.size)])) };
}

const KEYBOARD_LOCK = !!navigator.keyboard?.lock;

// A Freedoom IWAD without its DEHACKED, whose texts would rename the levels of what goes on top: the
// shareware's under add-ons ("Outer Prison" for E1M1 Hangar), the PSX Doom TC's (its LANGUAGE names).
const bare = new Map();
// (look: 'doom1' starts from the Doom 1 look's IWAD, overlayIwad: the shareware's art under the mod)
function noDehacked(file, look = null) {
  const key = file + (look ? ':' + look : '');
  if (!bare.has(key)) {
    const src = look === 'doom1' ? overlayIwad({ file }).then((o) => o.bytes) : wadBytes(file);
    bare.set(key, src.then((b) => {
      const w = new Wad(b, file);
      return { name: file, bytes: writeWad('IWAD', w.lumps.filter((l) => l.name !== 'DEHACKED').map((l) => [l.name, b.subarray(l.pos, l.pos + l.size)])) };
    }));
    bare.get(key).catch(() => bare.delete(key));
  }
  return bare.get(key);
}

// Sprites of the IWAD's that win over a mod's (the PSX TC replaces three super shotgun frames, which clash
// with the IWAD's others): copied from the IWAD into a small WAD loaded last.
function keepIwadSprites(iwad, names) {
  const w = new Wad(iwad.bytes, iwad.name);
  const out = names.map((n) => w.lumps.find((l) => l.name === n)).filter(Boolean).map((l) => [l.name, iwad.bytes.subarray(l.pos, l.pos + l.size)]);
  return out.length ? { name: 'iwad-sprites.wad', bytes: writeWad('PWAD', [['S_START', new Uint8Array(0)], ...out, ['S_END', new Uint8Array(0)]]) } : null;
}

// LIMEWAR plays its own tracks (L_RUNNIN, L_STALKS...: SilentZorah's covers), so Doom music
// replacements never reach it. With the Doom Metal music on (Brutal Doom's extra) LIMEWAR's tracks become
// Doom Metal's of the same name (L_RUNNIN <- D_RUNNIN), in a small WAD loaded after both.
function limewarMetal(files) {
  const lw = files.find((f) => /^limewar_zandro/i.test(f.name)), dm = files.find((f) => /^doommetal/i.test(f.name));
  if (!lw || !dm) return null;
  const metal = new Wad(dm.bytes, dm.name);
  const out = [];
  for (const l of new Wad(lw.bytes, lw.name).lumps) {
    if (!/^L_/.test(l.name)) continue;
    const d = metal.lumps.find((x) => x.name === 'D_' + l.name.slice(2));
    if (d) out.push([l.name, dm.bytes.subarray(d.pos, d.pos + d.size)]);
  }
  return out.length ? { name: 'limewar-metal.wad', bytes: writeWad('PWAD', out) } : null;
}

/**
 * Start a single-player game: g an IWAD game (catalog.js, or a library IWAD), opts { episode, skill,
 * files: library entries to load after it }.
 */
app.startGame = async (g, opts = {}) => {
  const ticket = ++app.starting;
  app.current = { iwad: g };
  app.lastStart = [g, opts];
  mobile.gameStarting();                 // [mobile] (inside the tap: full screen and landscape on phones)
  // Full screen with the keyboard lock (Chromium), asked now while the click or key that started
  // the game counts as the player's: only then do Ctrl+W, Ctrl+T, Ctrl+N reach the game
  if (settings.fullscreenGames && KEYBOARD_LOCK && fullscreen.supported && !fullscreen.on) {
    app.autoFullscreen = true;
    fullscreen.set(true);
  }
  setState('game');
  try {
    app.engine?.stop();
    app.engine = null;
    // Zandronum refuses add-ons with the shareware as the IWAD: then Freedoom: Phase 1 is the IWAD
    // and the shareware goes on top of it (its levels, art and sounds win)
    const overShareware = g.id === 'doom1' && opts.files?.length;
    const base = overShareware ? iwadById('freedoom1') : g;
    let iwad = opts.iwad ? await fileFor(opts.iwad)
      : overShareware ? await noDehacked('freedoom1.wad')
        : opts.bareIwad && !g.sha1 ? await noDehacked(g.file, settings.doom1Overlay && OVERLAY_GAMES.includes(g.id) ? 'doom1' : null)
        : settings.doom1Overlay && OVERLAY_GAMES.includes(g.id) ? await overlayIwad(g) : await fileFor(base);
    // a Recommended mod (Brutal Doom, D4V...) over Freedoom: without Freedoom's own jump and "oof"
    // (DSJUMP, DSOUCH), which Doom's IWADs lack and those mods don't bring (single player only: online,
    // the IWAD stays as it is)
    if (opts.mod && !opts.iwad && !g.sha1 && (overShareware || OVERLAY_GAMES.includes(g.id))) iwad = withoutFreedoomSounds(iwad);
    const files = await Promise.all([...(overShareware ? [{ file: 'doom1.wad' }] : []), ...(opts.files || [])]
      .map((e) => (e.sha1 ? fileFor({ sha1: e.sha1, name: e.name }) : fileFor(e))));   // (e.engine: Zandronum's own)
    const metal = limewarMetal(files);
    if (metal) files.push(metal);
    // (on Freedoom only: the player's own Doom II has the super shotgun those mods' frames were made for)
    const kept = opts.keepIwad?.length && !g.sha1 && keepIwadSprites(iwad, opts.keepIwad);
    if (kept) files.push(kept);
    if (ticket !== app.starting) return;
    touch.starting([...(opts.files || []), ...files]);
    const args = gameArgs({ ...g, file: iwad.name }, { episode: opts.episode, skill: opts.skill, title: opts.title, deathmatch: !!opts.bots, map: opts.map, playerClass: opts.playerClass });
    const { Engine } = await import('../engine/engine.js');
    // (an engine can stop while it starts, before start resolves: its exit is then the start's error)
    let eng = null, early = null;
    if (window.__shell) {                       // (tests: what the IWAD holds)
      const w = new Wad(iwad.bytes, iwad.name);
      app.lastIwad = { name: iwad.name, lumps: w.lumps.length, dehacked: w.lumps.some((l) => l.name === 'DEHACKED'), jump: w.lumps.some((l) => l.name === 'DSJUMP'),
        doom1Face: (() => { const l = w.lumps.find((x) => x.name === 'STFST01'); return l ? l.size : 0; })() };
    }
    const lines = window.__lastEngineLog = [];     // (the start-up lines, for tests and errors)
    eng = await Engine.start({ ...touch.engineOptions(), ...mobile.engineOptions(), host, iwad, files, args, profile: opts.profile || null, config: { ...(opts.bots ? SKIRMISH_RULES : PLAIN_RULES), vid_renderer: rendererFor(settings.renderer) === 'opengl' ? 1 : 0 }, onLog: (l) => { if (lines.length < 2000) lines.push(l); },
      onExit: (code, msg) => (eng ? engineExited(eng, code, msg) : (early = { code, msg })) });
    if (early) { eng.stop(); throw new Error(early.msg || `the engine stopped (${early.code})`); }
    if (ticket !== app.starting) { eng.stop(); return; }
    app.engine = eng;
    eng.focus?.();
    padsTo(eng);
    touch.started();
    mobile.started();
    if (opts.bots) addBots(eng, opts.bots);
  } catch (e) {
    console.error(e);
    backToTitle(`The game could not start: ${e.message || e}`);
  }
};

// A deathmatch against Zandronum's own bots: added once the level runs (the console's addbot).
function addBots(eng, n) {
  const t0 = Date.now();
  const tick = setInterval(() => {
    if (eng !== app.engine || Date.now() - t0 > 30000) { clearInterval(tick); return; }
    if (!eng.log.some((l) => /^[A-Z][A-Z0-9_]{2,7} - /.test(l))) return;      // (a level's title line: MAP01 - ..., LIME01 - ...)
    clearInterval(tick);
    for (let i = 0; i < n; i++) eng.command('addbot');
  }, 250);
}

// ---- online --------------------------------------------------------------------------------

/**
 * Join a server (screens-online.js): the game as the release client would run it (src/net/online.js
 * connect): iwad and files are where the bytes are ({ bundled } / { sha1, name } / { engine }), exactly
 * the server's files, nothing of the shell's own (no Doom 1 look, no generated WADs, no rules).
 */
// link: a LAN or Bluetooth game's (screens-lan.js), or an online room's (lobby/rooms.js): { socket } the
// room's socket to the host's server (lanroom.js / netroom.js gameSocket), instead of the relay or the
// app's UDP; no Reconnect.
app.startOnline = async (server, { iwad, files, password = '', seats = 1, viaRelay = false, link = null }) => {
  if (seats > 1 && !link) return startOnlineSeats(server, { iwad, files, password, seats });   // [split]
  const ticket = ++app.starting;
  app.lastStart = null;                       // (never restarted with single-player arguments)
  app.lastOnline = link ? null : [server, { iwad, files, password }];     // [mobile] (Reconnect after a drop)
  app.current = { iwad: { theme: 'doom' }, online: server };
  const status = { text: `Joining ${server.name}...` };
  const screen = { title: 'Multiplayer', items: () => [{ type: 'para', text: status.text, center: true },
    { type: 'action', label: 'Cancel', run: () => backToTitle() }] };
  app.menu.push(screen);
  mobile.gameStarting();
  if (settings.fullscreenGames && KEYBOARD_LOCK && fullscreen.supported && !fullscreen.on) { app.autoFullscreen = true; fullscreen.set(true); }
  try {
    app.engine?.stop();
    app.engine = null;
    const bytesOf = async (f) => (f.engine ? { name: f.engine, bytes: new Uint8Array(0) }
      : f.bundled ? { name: f.bundled, bytes: await wadBytes(f.bundled) }
        : { name: f.name, bytes: await library.get(f.sha1) });
    const iw = await bytesOf(iwad);
    const fs = await Promise.all(files.map(bytesOf));
    if (ticket !== app.starting) return;
    touch.starting(files);
    const { connect } = await import('../net/online.js');
    const session = await connect({
      host, server, iwad: iw, files: fs, password, name: settings.playerName,
      socket: link?.socket || null,
      direct: !link && !viaRelay && useDirectUdp(),    // [mobile] the apps: straight to the server over their own UDP
      engineOptions: { ...touch.engineOptions(), ...mobile.engineOptions(), config: { vid_renderer: rendererFor(settings.renderer) === 'opengl' ? 1 : 0 } },
      onEvent: (e) => {
        if (ticket !== app.starting) return;
        if (e.type === 'connecting' || e.type === 'authenticating' || e.type === 'loading') {
          status.text = { connecting: 'Connecting...', authenticating: 'Checking the level...', loading: 'Loading the game...' }[e.type];
          if (app.menu.screen === screen) app.menu.render();
        } else if (e.type === 'connected') {
          setState('game');
          touch.started();
          mobile.started();
          app.engine?.focus?.();
          if (app.engine) padsTo(app.engine);
          app.engine?.command?.('join');      // (servers seat a newcomer as a spectator: straight into the game)
        } else if (e.type === 'resuming' || e.type === 'resumed') {
          // [mobile] the relay's connection dropped (a phone between networks): taken up again
          app.netNote = e.type === 'resuming' ? 'Connection lost: reconnecting...' : null;
          app.engine?.command?.(e.type === 'resuming' ? 'echo "Connection lost: reconnecting..."' : 'echo "Reconnected."');
        } else if (e.type === 'failed') {
          // [mobile] the app's own UDP heard nothing back (a network that drops it): the relay instead
          if (link) { backToTitle(e.kind === 'files' ? 'Your files differ from the host\'s.' : FAILED[e.kind] || e.message || 'Could not join the game.'); return; }
          if (e.kind === 'timeout' && !e.heard && app.session?.transport === 'direct') {
            try { app.session?.close(); } catch { /* gone */ }
            app.session = null;
            if (app.menu.screen === screen) app.menu.pop();
            app.startOnline(server, { iwad, files, password, viaRelay: true });
            return;
          }
          backToTitle(FAILED[e.kind] || e.message || 'Could not join the server.', { reconnect: e.kind === 'relay' || e.kind === 'timeout' });
        } else if (e.type === 'disconnected') {
          backToTitle(e.reason ? `Disconnected: ${e.reason}` : 'Disconnected.', { reconnect: !link });
        }
      },
    });
    if (ticket !== app.starting) { session.close(); return; }
    app.session = session;
    app.engine = session.engine;
  } catch (e) {
    console.error(e);
    backToTitle(`Could not join: ${e.message || e}`);
  }
};
/**
 * Host a LAN or Bluetooth game (screens-lan.js): Zandronum's own server in this page (src/net/local.js)
 * with this player as its one seat, in the whole window, and the room's joiners as its peers.
 * lan: { iwad, files (where the bytes are, as startOnline's), rules (the server's), bots, maxClients,
 * room (lanroom.js), onStarted(session) (the server is up: the room lets everyone in) }.
 * The same release files as the joiners load: nothing of the shell's own (no Doom 1 look).
 */
app.startLanHost = async (lan) => {
  const ticket = ++app.starting;
  app.lastStart = null;
  app.lastOnline = null;
  app.current = { iwad: { theme: 'doom' }, lan: true };
  const status = { text: 'Starting the game...' };
  const screen = { title: 'Multiplayer', items: () => [{ type: 'para', text: status.text, center: true },
    { type: 'action', label: 'Cancel', run: () => backToTitle() }] };
  app.menu.push(screen);
  mobile.gameStarting();
  if (settings.fullscreenGames && KEYBOARD_LOCK && fullscreen.supported && !fullscreen.on) { app.autoFullscreen = true; fullscreen.set(true); }
  try {
    app.engine?.stop();
    app.engine = null;
    const iw = await fileFor(lanSrc(lan.iwad));
    const fs = await Promise.all(lan.files.map((f) => fileFor(lanSrc(f))));
    if (ticket !== app.starting) return;
    touch.starting(lan.files);
    const { startLocal } = await import('../net/local.js');
    let inGame = false;
    const session = await startLocal({
      iwad: iw, files: fs, serverArgs: lan.rules, maxClients: lan.maxClients, configFrom: null,
      seats: [{ host, name: settings.playerName,
        // (a mod's own config, as in Singleplayer: Brutal Doom's keys)
        engine: { ...touch.engineOptions(), ...mobile.engineOptions(), persist: true, profile: lan.profile || null, config: { vid_renderer: rendererFor(settings.renderer) === 'opengl' ? 1 : 0 } } }],
      peers: { send: (addr, bytes) => lan.room.datagram(addr, bytes) },
      onEvent: (e) => {
        if (ticket !== app.starting) return;
        if (e.type === 'seat' && e.state === 'connecting' && !inGame) {
          status.text = 'Joining the game...';
          if (app.menu.screen === screen) app.menu.render();
        } else if (e.type === 'ready' && !inGame) {
          inGame = true;
          setState('game');
          touch.started();
          mobile.started();
          app.engine?.focus?.();
          if (app.engine) padsTo(app.engine);
          app.engine?.command('join');       // (straight into the game, not a spectator)
          if (lan.bots) app.lanSession?.addBots(lan.bots);
        } else if (e.type === 'exit') {
          backToTitle(e.who === 'server' && e.code ? `The game server stopped: ${e.message}` : null);
        }
      },
    });
    if (ticket !== app.starting) { session.close(); return; }
    app.lanSession = session;
    app.engine = session.engines[0];
    lan.onStarted?.(session);
  } catch (e) {
    console.error(e);
    backToTitle(`The game could not start: ${e.message || e}`);
  }
};
// (startOnline's file shapes, for fileFor)
const lanSrc = (f) => (f.engine ? f : f.bundled ? { file: f.bundled } : { sha1: f.sha1, name: f.name });

const FAILED = {
  version: 'The server runs another version of Zandronum.', protocol: 'The server runs another version of Zandronum.',
  files: 'Your files differ from the server\'s.', banned: 'You are banned from this server.', full: 'The server is full.',
  password: 'Wrong password.', ip: 'Too many connections from your address. Try again later.',
  relay: 'The relay is unreachable.', timeout: 'The server did not answer.',
};

function engineExited(eng, code, msg) {
  if (eng !== app.engine) return;
  app.engine = null;
  eng.stop();                          // (frees its canvas: else the next game plays under its last frame)
  // Zandronum restarts itself for some settings: the same game again (the renderer is the shell's,
  // Settings > Renderer, passed at every start)
  if (code === 0 && msg === 'restart' && app.lastStart) {
    app.startGame(...app.lastStart);
    return;
  }
  backToTitle(code ? msg || `The engine stopped (${code}).` : null);
}

function backToTitle(error = null, { reconnect = false } = {}) {
  if (app.session) { try { app.session.close(); } catch { /* gone */ } app.session = null; }
  // a LAN or Bluetooth game (screens-lan.js): its server goes, and the room (hosted: everyone is told)
  if (app.lanSession) { try { app.lanSession.close(); } catch { /* gone */ } app.lanSession = null; }
  try { app.lanEnd?.(); } catch (e) { console.warn(e); }
  if (app.autoFullscreen && fullscreen.on) fullscreen.set(false);   // (only a full screen the game took)
  app.autoFullscreen = false;
  app.pads.stop();
  touch.ended();
  mobile.ended();
  stopLocal();
  app.engine?.stop();
  app.engine = null;
  setState('title');
  app.menu.holdPads?.();             // (the button that quit the game does not pick a menu item)
  app.menu.reset(S.main());
  // an online room's game (lobby/rooms.js): back to the room's lobby, which shows what happened
  if (app.roomBack?.(error)) { app.applyTheme(); return; }
  if (error) {
    // [mobile] after a drop: Reconnect joins the same server again (its password kept)
    const again = reconnect && app.lastOnline;
    app.menu.push({ title: 'Zandronum', items: [{ type: 'para', text: error, center: true },
      ...(again ? [{ type: 'action', label: 'Reconnect', run: () => app.startOnline(...again) }] : [])] });
  }
  app.applyTheme();
}
app.quitToTitle = (message) => backToTitle(typeof message === 'string' ? message : null);
// The game again from the start (a setting it reads only when it starts changed: the renderer).
app.restartGame = () => { if (app.lastStart) app.startGame(...app.lastStart); };

// ---- boot -----------------------------------------------------------------------------------

async function boot() {
  document.documentElement.style.setProperty('--dither', ditherUrl());
  setState('title');
  app.menu.fit();
  await app.applyTheme();
  app.menu.reset(S.main());
  S.inviteFromUrl?.();        // an online room's invite link (?join=CODE)
  document.body.classList.add('ready');
  // [mobile] the installed web app (sw.js: the published site only) and its "new version" notice
  initOffline().keepWads?.();
  initUpdates(app);
  window.__shell = app;   // for tests
}

boot().catch((e) => {
  console.error(e);
  menuEl.textContent = 'Zandronum HTML5 could not start: ' + e.message;
});
