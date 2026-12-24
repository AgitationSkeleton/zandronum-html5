// In-game touch controls for Zandronum: ShareDoom's (src/input/touch.js there, which matches id
// Software's Doom Classic for iOS: hud.c, iphone_loop.c, iphone_async.cpp) with ShareQuake's
// additions (the fire stick, buttons each shown or hidden and sized, look speeds across and up/down,
// invert, lookspring, a mod's own buttons as Team Fortress's), and Zandronum's actions: alt fire,
// use, jump, crouch, the weapon picker over DECORATE weapon slots, the map, scores, chat, join and
// votes online.
//
// Same layout as ShareDoom's (a 480x320 virtual screen: positions scale per axis, sizes by the
// smaller ratio), same four schemes (0 single thumbpad, 1 dual thumbpad: the default, 2 direction
// wheel, 3 Modern: a floating move stick and swipe look), same stick maths (centre on touch, edge
// clamping, dead band, ramped turning), same touch ownership rules (fire works under a held
// finger), tap-to-use in the upper middle, the layout editor.
//
// Output (engine.js touch*, engine/src/web/webtouch.cpp): analog forward and side moves, view
// changes straight onto the view as the mouse's (smooth between tics), and the engine's buttons
// held as by a key. That is what a release client makes from a joystick, a mouse and key binds:
// nothing new goes to a server (docs/research/compat.md). Vertical aim (looking up and down by
// touch) is a setting, off by default; the engine still obeys a server's no-freelook.

import { touchSettings, buttonShown } from './touchsettings.js';
import { ModButtons } from './modtouch.js';

const VW = 480, VH = 320;
const BOTTOM = VH - 44;                 // above the status bar
const TURBO = 0x32;                     // iOS TURBOTHRESHOLD (full deflection: Zandronum's run speed)
const DEADBAND = 0.05;
const TILT_DEADBAND = 0.08;
const TURN_DEADBAND = 0.02;
const RAMP_SCALE = 0.01 * Math.pow(1.047, 100) / (Math.pow(1.047, 100) - 1);
const TILT_AVERAGES = 3;
const MODERN_DEADBAND = 0.08;
const PITCH_DEADBAND = 0.12;            // the turn stick's y (vertical aim): wider, so turning does not tilt the view
const UNITS = 65536 / 360;              // the engine's view units (G_AddViewAngle) per degree
const TURN_RATE = 1500 * 35 / UNITS;    // degrees a second the turn stick turns at full tilt, Look speed 5 (ShareDoom's 1500 a tic)
const PITCH_SPEED = 120;                // degrees a second the turn stick looks up or down at full tilt (ShareQuake)
const FIRESTICK_TURN = 160;
const FIRESTICK_PITCH = 100;
const FIRESTICK_DEADBAND = 0.1;
const SWIPE_DEGREES = 360;              // a swipe across the whole width turns this far at Look speed 5 (ShareDoom)
const GS_LEVEL = 0, GS_INTERMISSION = 1, GS_FINALE = 2;
const PST_DEAD = 1;

// st[] (webtouch.cpp zhtml5_touch_status)
const ST = { gamestate: 0, automap: 1, menu: 2, demo: 3, console: 4, playerstate: 5, chat: 6, paused: 7, spectating: 8,
  health: 9, pitch: 10, freelook: 11, jump: 12, crouch: 13, net: 14, textEntry: 15, vote: 16, team: 17, slots: 18,
  slot: 19, crouching: 20, netgame: 21, altfire: 28 };

/** The buttons that hold an engine button while held (engine.js TOUCH_BUTTON names). */
const HELD = { fire: 'attack', altfire: 'altattack', jump: 'jump', scores: 'showscores', reload: 'reload', zoom: 'zoom',
  user1: 'user1', user2: 'user2', user3: 'user3', user4: 'user4' };
/** The buttons that run a command when pressed. */
const TAPS = { next: 'weapnext', prev: 'weapprev', run: 'toggle cl_run', center: 'centerview', taunt: 'taunt' };

/** Control positions for a scheme: centre x, y and size (480x320). */
export function schemeLayout(scheme, wide) {
  const S = wide ? 64 : 128, H = S / 2;
  // ShareDoom's (iOS HudSetForScheme) for what it has: the sticks, Fire, Menu, Map, the scoreboard
  // button beside Map, the weapon picker's spot on the status bar's middle (an invisible target, as
  // on iOS); Zandronum's own buttons beside them (most hidden unless switched on: touchsettings.js)
  const L = {
    weaponSelect: [240, 280, 40],
    run: [24, 72, 40], center: [72, 72, 40],
  };
  if (scheme === 0) {           // single stick: turn on its x axis; Fire bottom right
    Object.assign(L, {
      forwardStick: [H, BOTTOM - H, S], turnStick: [H, BOTTOM - H, S],
      fire: [VW - 40, BOTTOM - H, 80], menu: [VW - 24, 24, 48], map: [24, 24, 48],
      scores: [72, 24, 48], chat: [120, 24, 48], console: [168, 24, 48],
      altfire: [VW - 40, BOTTOM - H - 84, 52], jump: [VW - 104, BOTTOM - 20, 48],
      crouch: [VW - 104, BOTTOM - 76, 44], use: [VW - 76, 24, 48], next: [VW - 128, 24, 44], prev: [VW - 176, 24, 40],
      reload: [VW - 160, BOTTOM - 20, 40], zoom: [VW - 160, BOTTOM - 70, 40],
    });
  } else if (scheme === 3) {    // Modern: floating move stick, swipe look
    Object.assign(L, {
      moveStick: [88, BOTTOM - 80, S],
      fire: [VW - 72, BOTTOM - 84, 88], use: [VW - 160, BOTTOM - 36, 48],
      menu: [48 + 24, 24, 48], map: [24, 24, 48], scores: [120, 24, 48], chat: [168, 24, 48], console: [216, 24, 48],
      altfire: [VW - 160, BOTTOM - 124, 52],
      jump: [VW - 32, BOTTOM - 168, 48], crouch: [VW - 32, BOTTOM - 4, 40], next: [VW - 88, BOTTOM - 176, 44],
      prev: [VW - 140, BOTTOM - 186, 40], reload: [VW - 210, BOTTOM - 36, 40], zoom: [VW - 210, BOTTOM - 84, 40],
    });
  } else {                      // 1 dual stick, 2 direction wheel
    Object.assign(L, {
      forwardStick: [H, BOTTOM - H, S], sideStick: [H, BOTTOM - H, S],
      [scheme === 2 ? 'turnRotor' : 'turnStick']: [VW - H, BOTTOM - H, S], fire: [VW - 40, 40, 80],
      menu: [48 + 24, 24, 48], map: [24, 24, 48], scores: [120, 24, 48], chat: [168, 24, 48], console: [216, 24, 48],
      altfire: [VW - 112, 32, 56], use: [VW - 176, 32, 48],
      jump: [VW - 40, 120, 52], crouch: [VW - 100, 120, 48], next: [VW - 160, 112, 44], prev: [VW - 212, 112, 40],
      reload: [VW - 232, 32, 40], zoom: [VW - 280, 32, 40],
    });
  }
  Object.assign(L, { user1: [300, 150, 36], user2: [340, 150, 36], user3: [300, 190, 36], user4: [340, 190, 36], taunt: [200, 72, 36] });
  return L;
}

/**
 * The fire stick in a layout (touchFireStick): 'extra', a stick of its own left of the right-hand
 * controls; 'swap', in the right stick's place (dual thumbpad's turn stick, the wheel), or Fire's.
 */
export function fireStickLayout(L, s) {
  const mode = s.touchFireStick;
  if (mode !== 'extra' && mode !== 'swap') return L;
  const out = { ...L };
  if (mode === 'extra') { out.fireStick = [290, 190, 96]; return out; }
  const single = L.turnStick && L.forwardStick && L.turnStick[0] === L.forwardStick[0] && L.turnStick[1] === L.forwardStick[1];
  const from = L.turnRotor ? 'turnRotor' : L.turnStick && !single ? 'turnStick' : 'fire';
  const [x, y, size] = L[from];
  const d = Math.max(size, 96), h = d / 2;
  out.fireStick = [Math.min(Math.max(x, h), VW - h), Math.min(Math.max(y, h), BOTTOM - h), d];
  delete out[from];
  return out;
}

/** Doom's weapons as ShareDoom's picker shows them (its WEAPONS: iOS's order and names). */
const STOCK_WEAPONS = new Map([['Fist', 'fist'], ['Pistol', 'pistol'], ['Shotgun', 'shotgun'], ['Chaingun', 'chaingun'],
  ['RocketLauncher', 'rockets'], ['PlasmaRifle', 'plasma'], ['BFG9000', 'BFG'], ['Chainsaw', 'chainsaw'], ['SuperShotgun', 'dblshotgun']]);

const lookH = (s) => s.touchLookH / 5;
const lookV = (s) => s.touchLookV / 5;
const DEAD = -1;

/**
 * The engine's touch calls for the controls (engine.js): held buttons are sent only when they
 * change, and all let go when the controls stop sending.
 */
class TouchSink {
  constructor(engine) { this.engine = engine; this.held = new Map(); this.st = null; }
  get eng() { const e = this.engine(); return e?.running ? e : null; }
  status() { return (this.st = this.eng?.touchStatus() || null); }
  /** forward, side: -1..1; yaw, pitch: degrees this frame (yaw + right, pitch + up). */
  move(forward, side, yaw, pitch) {
    const e = this.eng;
    if (!e) return;
    e.touchAxes(forward, side, 0, 0);
    if (yaw || pitch) e.touchLook(yaw * UNITS, pitch * UNITS);
  }
  hold(name, on) {
    if (!!this.held.get(name) === !!on) return;
    this.held.set(name, !!on);
    this.eng?.touchButton(name, !!on);
  }
  /** A button pressed for a moment (Use, a respawn or intermission tap): the engine holds it for one ticcmd. */
  tap(name) { const e = this.eng; if (!e) return; e.touchButton(name, true); e.touchButton(name, false); this.held.set(name, false); }
  command(text) { this.eng?.command(text); }
  release() {
    this.held.clear();
    this.eng?.touchReset();
  }
}

export class TouchControls {
  /**
   * @param {HTMLElement} host   the game area
   * @param {object} hooks { engine(), smallText(s, opt), onMenu(), onChat(team), onConsole(), sound(name),
   *                         saveLayout(layout), online(), modButtons() (modtouch.js), onState(st) }
   */
  constructor(host, hooks) {
    this.host = host;
    this.hooks = hooks;
    this.sink = new TouchSink(() => hooks.engine());
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'touch-layer';
    host.append(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.touches = new Map();
    this.huds = {};
    this.active = false;
    this.running = false;
    this.weaponSelect = false;
    this.crouchOn = false;
    this.tilt = 0;
    this.tiltHistory = [];
    this.automap = { prev: null, pinch: null };
    this.editing = null;
    this.mods = new ModButtons(this);

    const opt = { passive: false };
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this.down(e), opt);
    c.addEventListener('pointermove', (e) => this.move(e), opt);
    c.addEventListener('pointerup', (e) => this.up(e), opt);
    c.addEventListener('pointercancel', (e) => this.up(e), opt);
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    this.onMotion = (e) => this.motion(e);
    window.addEventListener('devicemotion', this.onMotion);
    // The layer lets pointers through until touch play is on: the first touch is seen here.
    host.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch' || this.active || !this.running) return;
      this.sawTouch = true;
      if (this.wanted()) this.setActive(true);
    }, { capture: true });
    this.frame = this.frame.bind(this);
  }

  settings() { return touchSettings; }

  // ---- lifecycle -----------------------------------------------------------

  /** A game started. Touch controls run if the device or the setting asks. */
  start() {
    this.running = true;
    this.weaponSelect = false;
    this.crouchOn = false;
    this.altfire = null;            // (unknown until the game's level runs: engine status 28)
    this.touches.clear();
    this.mods.reset();
    this.layout(true);
    this.setActive(this.wanted());
    this.loop();
  }

  stop() {
    this.running = false;
    this.setActive(false);
    this.clear();
  }

  /** [split] A splitscreen seat's controls are done with: stopped, their layer gone. */
  destroy() {
    this.stop();
    window.removeEventListener('devicemotion', this.onMotion);
    this.canvas.remove();
  }

  /** Would touch play be on now (the setting, else a touch screen or a touch seen)? */
  wanted() {
    const mode = touchSettings.touchControls;
    if (mode === 'on') return true;
    if (mode === 'off') return false;
    return !!this.sawTouch || matchMedia('(pointer: coarse)').matches;
  }

  setActive(on) {
    this.active = on;
    document.body.classList.toggle('touch-active', on && this.running);
    this.hooks.engine()?.touchAutoUse?.(on && this.running && touchSettings.autoUse);
    if (!on) { this.sink.release(); this.crouchOn = false; this.mods.releaseAll(); this.clear(); }
    this.hooks.onActive?.(on && this.running);
  }

  clear() { this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height); }

  // ---- geometry ------------------------------------------------------------

  layout(force) {
    const r = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (!force && r.width === this.w && r.height === this.h && this.dpr === dpr && this.layoutKey === this.key()) return;
    this.w = r.width; this.h = r.height; this.dpr = dpr; this.layoutKey = this.key();
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    // (the whole layer, as ShareDoom's: iOS's 480x320 geometry over the full screen)
    this.ix = 0; this.iy = 0;
    this.cw = Math.max(1, r.width); this.ch = Math.max(1, r.height);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const s = touchSettings;
    const online = !!this.hooks.online?.();
    const base = fireStickLayout(schemeLayout(s.touchScheme, this.cw >= 1024), s);
    const custom = s.touchLayout && s.touchLayout.scheme === s.touchScheme ? s.touchLayout.spots : {};
    const own = s.touchButtons;
    this.huds = {};
    for (const [name, [cx, cy, size]] of Object.entries(base)) {
      const stick = /Stick$|Rotor$/.test(name) && name !== 'fireStick';
      if (!stick && name !== 'menu' && !buttonShown(name, online, s.touchScheme)) continue;
      // (Alt fire: not offered where no weapon of the game alt-fires; the player's choice for it stays)
      if (name === 'altfire' && this.altfire !== true && !(this.editing && this.altfire === null)) continue;
      const [x, y] = custom[name] || [cx, cy];
      this.huds[name] = this.spot(name, x, y, size * (own[name]?.size || 1));
    }
  }

  key() {
    const s = touchSettings;
    return `${s.touchScheme}|${JSON.stringify(s.touchLayout)}|${JSON.stringify(s.touchButtons)}|${s.touchFireStick}|${!!this.editing}|${!!this.hooks.online?.()}|${this.altfire}`;
  }

  spot(name, vx, vy, size) {
    const xr = this.cw / VW, yr = this.ch / VH, m = Math.min(xr, yr);
    const dw = size * m;
    const old = this.huds[name];
    return {
      name, vx, vy, size,
      x: this.ix + vx * xr - dw / 2, y: this.iy + vy * yr - dw / 2, w: dw, h: dw,
      touch: old?.touch || null, downX: 0, downY: 0, scale: 1, drawState: old?.drawState || 0,
      touchState: null, atLimit: false, originX: old?.originX ?? 0, originY: old?.originY ?? 0,
    };
  }

  vx(x) { return this.ix + (x * this.cw) / VW; }
  vy(y) { return this.iy + (y * this.ch) / VH; }
  vm() { return Math.min(this.cw / VW, this.ch / VH); }

  // ---- pointer tracking ----------------------------------------------------

  point(e) {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  down(e) {
    if (e.pointerType === 'mouse') { this.hooks.mouse?.(); return; }    // (the mouse plays the normal way)
    e.preventDefault();
    if (!this.sawTouch) { this.sawTouch = true; if (this.running && !this.active && this.wanted()) this.setActive(true); }
    try { this.canvas.setPointerCapture?.(e.pointerId); } catch { /* gone */ }
    this.hooks.gesture?.();       // (sound starts on a touch: engine.js audio; the game has the keyboard again)
    const [x, y] = this.point(e);
    this.touches.set(e.pointerId, { id: e.pointerId, x, y, down: true, stateCount: 0, owner: null, startX: x, startY: y });
    if (this.editing) this.editDown(x, y);
  }

  move(e) {
    const t = this.touches.get(e.pointerId);
    if (!t) return;
    e.preventDefault();
    [t.x, t.y] = this.point(e);
    if (this.editing) this.editMove(t);
  }

  up(e) {
    const t = this.touches.get(e.pointerId);
    if (!t) return;
    e.preventDefault();
    t.down = false;
    this.hooks.gesture?.();       // (iOS lets sound start only on a touch's end)
    if (this.editing) { this.editUp(); return; }
    // Chat and Console open a text box: inside the tap itself, so a phone's keyboard comes up
    // (iOS opens it only from the event's own handler, not a frame later)
    for (const [name, run] of [['chat', () => this.hooks.onChat(false)], ['console', () => this.hooks.onConsole?.()]]) {
      const hud = this.huds[name];
      if (!this.active || !hud || this.passing || this.weaponSelect) continue;
      if (inside(t.startX, t.startY, hud.x, hud.y, hud.w, hud.h) && inside(t.x, t.y, hud.x, hud.y, hud.w, hud.h)) {
        t.owner = DEAD; hud.pressed = false;
        run();
      }
    }
  }

  anyTouchIn(x, y, w, h) {
    for (const t of this.touches.values()) if (t.down && inside(t.x, t.y, x, y, w, h)) return t;
    return null;
  }

  touchPressed(vx, vy, vw, vh) {
    const x = this.vx(vx), y = this.vy(vy), w = (vw * this.cw) / VW, h = (vh * this.ch) / VH;
    for (const t of this.touches.values()) {
      if (!t.down || t.owner || t.stateCount !== 1) continue;
      if (inside(t.x, t.y, x, y, w, h)) return t;
    }
    return null;
  }

  /** iOS UpdateHudTouch: a stick claims a touch that went down in its doubled box (never one on a button). */
  updateHud(hud) {
    if (!hud) return null;
    if (hud.touch && !hud.touch.down) hud.touch = null;
    if (!hud.touch) {
      const bx = hud.x - hud.w / 2, by = hud.y - hud.h / 2, cx = hud.x + hud.w / 2, cy = hud.y + hud.h / 2;
      let t = null, best = Infinity;
      for (const c of this.touches.values()) {
        if (c.owner || !c.down || !inside(c.startX, c.startY, bx, by, hud.w * 2, hud.h * 2)) continue;
        if (this.onButton(c) && !inside(c.startX, c.startY, hud.x, hud.y, hud.w, hud.h)) continue;
        const d = Math.hypot(c.startX - cx, c.startY - cy);
        if (d < best) { best = d; t = c; }
      }
      if (t) {
        hud.touch = t;
        t.owner = hud;
        const hw = hud.w / 2, hh = hud.h / 2;
        hud.downX = Math.min(Math.max(t.x, hw), this.w - hw);
        hud.downY = Math.min(Math.max(t.y, hh), this.h - hh);
      }
    }
    return hud.touch;
  }

  /** A touch that went down on a button (Fire's doubled box, the others' own), where sticks leave it alone. */
  onButton(t) {
    const x = t.startX, y = t.startY;
    for (const [name, hud] of Object.entries(this.huds)) {
      if (/Stick$|Rotor$/.test(name) && name !== 'fireStick') continue;
      if (name === 'fire' ? inside(x, y, hud.x - hud.w / 2, hud.y - hud.h / 2, hud.w * 2, hud.h * 2) : inside(x, y, hud.x, hud.y, hud.w, hud.h)) return true;
    }
    return (this.extraHuds || []).some((b) => inside(x, y, b.x, b.y, b.w, b.h));
  }

  /** A touch on any control (else it is free to swipe the view round). */
  onControl(t) {
    if (this.onButton(t)) return true;
    for (const [name, hud] of Object.entries(this.huds)) {
      if (!/Stick$|Rotor$/.test(name) || name === 'fireStick') continue;
      if (inside(t.startX, t.startY, hud.x - hud.w / 2, hud.y - hud.h / 2, hud.w * 2, hud.h * 2)) return true;
    }
    return false;
  }

  /** iOS HandleButton: true when a touch that went down on it is released inside it. */
  button(hud) {
    if (!hud) return false;
    for (const t of this.touches.values()) {
      if (t.owner && t.owner !== hud) continue;
      const on = inside(t.x, t.y, hud.x, hud.y, hud.w, hud.h);
      if (t.down && on) { t.owner = hud; hud.pressed = true; }
      if (!t.down && t.owner === hud) { hud.pressed = false; if (on) return true; }
    }
    if (![...this.touches.values()].some((t) => t.owner === hud && t.down)) hud.pressed = false;
    return false;
  }

  /** A button held by a touch that went down on it, until that touch lifts (it may slide off). hud.fresh: this frame. */
  holdButton(hud) {
    if (!hud) return null;
    hud.fresh = false;
    if (hud.touch && !hud.touch.down) hud.touch = null;
    if (!hud.touch) {
      for (const t of this.touches.values()) {
        if (t.owner || !t.down || t.stateCount !== 1 || !inside(t.x, t.y, hud.x, hud.y, hud.w, hud.h)) continue;
        hud.touch = t; t.owner = hud; hud.fresh = true;
        t.lx = t.x; t.ly = t.y;
        break;
      }
    }
    hud.pressed = !!hud.touch;
    return hud.touch;
  }

  touchFrom(left) {
    for (const t of this.touches.values()) {
      if (t.owner || !t.down) continue;
      if ((t.startX < this.w / 2) === left) return t;
    }
    return null;
  }

  // ---- stick maths -----------------------------------------------------------

  axisHit(hud) {
    if (!hud) return 0;
    hud.atLimit = false;
    const t = hud.touch;
    if (!t) return 0;
    const s = touchSettings;
    const cx = s.centerSticks ? hud.downX : hud.x + hud.w / 2;
    const cy = s.centerSticks ? hud.downY : hud.y + hud.h / 2;
    const w = hud.w * 0.5 * hud.scale, h = hud.h * 0.5 * hud.scale;
    const xAxis = hud !== this.huds.forwardStick;
    let f = xAxis ? (t.x - cx) / w : (t.y - cy) / h;
    const turnHud = hud === this.huds.turnStick;
    const single = turnHud && this.huds.forwardStick && hud.touch === this.huds.forwardStick.touch;
    const dead = turnHud ? (single ? DEADBAND : TURN_DEADBAND) : DEADBAND;
    if (f > dead) f -= dead;
    else if (f < -dead) f += dead;
    else return 0;
    f /= 0.95 - dead;
    if (f > 1) { f = 1; hud.atLimit = true; } else if (f < -1) { f = -1; hud.atLimit = true; }
    if (turnHud && s.rampTurn) {
      const r = (Math.pow(1.047, Math.abs(f) * 100) - 1) * RAMP_SCALE;
      f = f > 0 ? r : -r;
    }
    return f;
  }

  /** The turn stick's y axis (vertical aim): -1..1 (+ down), with its own wider dead band. */
  pitchHit(hud) {
    const t = hud.touch, s = touchSettings;
    const cy = s.centerSticks ? hud.downY : hud.y + hud.h / 2;
    let f = (t.y - cy) / (hud.h * 0.5 * hud.scale);
    if (Math.abs(f) <= PITCH_DEADBAND) return 0;
    f = Math.max(-1, Math.min(1, (f - Math.sign(f) * PITCH_DEADBAND) / (0.95 - PITCH_DEADBAND)));
    if (s.rampTurn) f = Math.sign(f) * (Math.pow(1.047, Math.abs(f) * 100) - 1) * RAMP_SCALE;
    return f;
  }

  rotor(hud) {
    if (!hud) return 0;
    const t = hud.touch;
    if (!t) { hud.touchState = null; return 0; }
    const a = Math.atan2(t.y - (hud.y + hud.h / 2), t.x - (hud.x + hud.w / 2));
    if (hud.touchState === null) { hud.touchState = a; return 0; }
    let d = a - hud.touchState;
    if (d >= Math.PI) d -= 2 * Math.PI; else if (d <= -Math.PI) d += 2 * Math.PI;
    hud.touchState = a;
    hud.drawState += d;
    return d / (2 * Math.PI);
  }

  motion(e) {
    const g = e.accelerationIncludingGravity;
    if (!g || g.y === null) return;
    const angle = screen.orientation?.angle ?? window.orientation ?? 0;
    let v = angle === 90 ? -g.y : angle === 270 || angle === -90 ? g.y : g.x;
    v /= 9.81;
    this.tiltHistory.push(v);
    if (this.tiltHistory.length > TILT_AVERAGES) this.tiltHistory.shift();
    this.tilt = this.tiltHistory.reduce((a, b) => a + b, 0) / this.tiltHistory.length;
  }

  static deadBand(f, d) {
    if (f < 0) return -TouchControls.deadBand(-f, d);
    if (f > 1) return 1;
    if (f < d) return 0;
    return (f - d) / (1 - d);
  }

  // ---- per frame ---------------------------------------------------------------

  loop() {
    if (this.looping) return;
    this.looping = true;
    requestAnimationFrame(this.frame);
  }

  frame() {
    if (!this.running) { this.looping = false; return; }
    requestAnimationFrame(this.frame);
    const op = this.editing ? '1' : String(touchSettings.touchOpacity / 10);
    if (this.canvas.style.opacity !== op) this.canvas.style.opacity = op;
    for (const t of this.touches.values()) t.stateCount++;
    const now = performance.now();
    this.dt = Math.min(0.1, Math.max(0, (now - (this.lastFrame ?? now)) / 1000));
    this.lastFrame = now;
    try {
      if (this.editing) this.drawEditor();
      else if (this.active) this.update();
    } finally {
      for (const [id, t] of this.touches) if (!t.down) this.touches.delete(id);
    }
  }

  /** Nothing to send this frame: let go of everything once. */
  idle() {
    if (this.sending) { this.sink.release(); this.mods.releaseAll(); this.sending = false; }
    this.yaw = this.pitch = 0;
  }

  update() {
    const sink = this.sink;
    const st = sink.status();
    this.st = st;
    this.hooks.onState?.(st);
    // (paused or between games, the shell's own menu over the game: let go, draw nothing)
    if (!st || document.body.dataset.state !== 'game' || document.body.classList.contains('menu-open')) {
      this.idle(); this.clear(); this.passThrough(false);
      return;
    }
    // Zandronum's own menu, the console or a chat line open: taps go to the engine (its mouse
    // path, engine.js): the layer lets them through
    const engineUi = !!st[ST.menu] || st[ST.console] === 1 || st[ST.console] === 2 || !!st[ST.chat];
    this.passThrough(engineUi);
    // does a weapon of this game alt-fire (the engine checks its weapon slots once a level runs)
    if (st[ST.gamestate] === GS_LEVEL && st[22] | st[23]) this.altfire = !!st[ST.altfire];
    this.layout(false);
    this.clear();
    if (engineUi || st[ST.demo]) { this.idle(); return; }
    this.sending = true;
    const s = touchSettings;
    const H = this.huds;

    if (st[ST.gamestate] !== GS_LEVEL) {
      // intermission and text screens: every new tap continues (Use for a tic, as a key does)
      sink.move(0, 0, 0, 0);
      const finale = st[ST.gamestate] === GS_FINALE;
      if ([...this.touches.values()].some((t) => t.down && t.stateCount === 1 && !(finale && inside(t.x, t.y, H.menu.x, H.menu.y, H.menu.w, H.menu.h)))) sink.tap('use');
      if (finale) { this.drawButton(H.menu, 'menu'); if (this.button(H.menu)) this.hooks.onMenu(); }
      return;
    }

    if (st[ST.automap]) {
      sink.move(0, 0, 0, 0);
      this.drawButton(H.map, 'map');
      if (this.button(H.map)) { sink.command('togglemap'); return; }
      this.automapControls();
      return;
    }

    const dead = st[ST.playerstate] === PST_DEAD;
    const spectating = !!st[ST.spectating];
    if (dead && !spectating) {
      sink.move(0, 0, 0, 0);
      for (const n of Object.keys(HELD)) sink.hold(HELD[n], false);
      this.weaponSelect = false;
      if (this.crouchOn) { this.crouchOn = false; sink.hold('crouch', false); }
      this.drawButton(H.menu, 'menu');
      this.drawButton(H.chat, 'chat');
      if (this.button(H.menu)) { this.hooks.onMenu(); return; }
      this.button(H.chat);
      // iOS's respawn button (net games a bit lower): one object from frame to frame (button() knows a press by its owner)
      const m = this.vm();
      const btn = (this.respawnBtn ??= { name: 'respawn' });
      Object.assign(btn, { x: this.vx(240) - 48 * m, y: this.vy(st[ST.netgame] ? 90 : 80), w: 96 * m, h: 96 * m });
      this.drawButton(btn, 'respawn');
      if (this.button(btn)) sink.tap('use');
      return;
    }

    if (this.weaponSelect) {
      sink.move(0, 0, 0, 0);
      for (const n of Object.keys(HELD)) sink.hold(HELD[n], false);
      for (const hud of Object.values(H)) if (hud.touch || hud === H.weaponSelect) this.updateHud(hud);
      const t = H.weaponSelect?.touch;
      if (t && t.down && t.stateCount === 1) {
        // re-tapping the spot closes the picker and cycles to the next weapon (iOS)
        this.weaponSelect = false;
        t.stateCount++;
        sink.command('weapnext');
      } else {
        this.drawWeaponSelect();
        return;
      }
    }

    // a mod's own buttons (modtouch.js): they claim their touches before the sticks and look do
    this.extraHuds = this.mods.update(st);

    if (H.moveStick) { this.modern(st, s); return; }

    // gameplay: the fire stick first (a touch that lands on it is its), then the sticks
    const fsFire = this.fireStick(s);
    this.updateHud(H.forwardStick);
    this.updateHud(H.sideStick);
    this.updateHud(H.turnStick);
    this.updateHud(H.turnRotor);
    for (const other of [H.sideStick, H.turnStick]) {
      if (other && H.forwardStick && other.vx === H.forwardStick.vx && other.vy === H.forwardStick.vy) {
        other.touch = H.forwardStick.touch;
        other.downX = H.forwardStick.downX;
        other.downY = H.forwardStick.downY;
      }
    }
    // Fire never claims a touch (it fires under a held finger)
    const f = H.fire;
    const fireBtn = !!(f && this.anyTouchIn(f.x - f.w / 2, f.y - f.h / 2, f.w * 2, f.h * 2));
    if (f) f.active = fireBtn;

    if (H.forwardStick) H.forwardStick.scale = s.touchMoveSize / 128;
    if (H.sideStick) H.sideStick.scale = s.touchMoveSize / 128;
    if (H.turnStick) H.turnStick.scale = s.touchTurnSize / 128;
    let forward = -this.axisHit(H.forwardStick);
    let side = this.axisHit(H.sideStick);
    const turnAxis = this.axisHit(H.turnStick) * (s.touchInvertX ? -1 : 1);
    this.yaw = (this.yaw || 0) + turnAxis * TURN_RATE * lookH(s) * this.dt;
    const rot = this.rotor(H.turnRotor);
    if (rot) this.yaw += rot * 50000 / UNITS;          // (rotorTurn: 50000 a full circle of the wheel)
    const single = H.turnStick && H.forwardStick && H.turnStick.vx === H.forwardStick.vx && H.turnStick.vy === H.forwardStick.vy;
    this.tiltControls(s, (dSide, dYaw) => { side += dSide; this.yaw += dYaw; });
    // (the buttons claim their touches before a free touch becomes a swipe)
    this.buttons(st, s, fireBtn || fsFire);
    // tap in the upper middle to use (iOS), where no control is
    if (this.touchPressed(140, 0, 240, 200)) sink.tap('use');
    this.lookControls(st, s, single);
    this.sendMove(forward, side);

    if (s.drawControls) {
      this.drawStick(H.forwardStick, single ? 'single' : 'move');
      if (H.turnStick && !single) this.drawStick(H.turnStick, 'turn');
      if (H.turnRotor) this.drawRotor(H.turnRotor);
    }
    this.drawButton(f, 'fire', fireBtn);
    this.drawFireStick(H.fireStick);
  }

  tiltControls(s, add) {
    const tiltMove = s.tiltMove ? 100 + s.tiltMove * 20 : 0;
    const tiltTurn = s.tiltTurn ? 1500 + s.tiltTurn * 200 : 0;
    const b = TouchControls.deadBand(this.tilt, TILT_DEADBAND);
    if (tiltMove || tiltTurn) add((tiltMove * b) / TURBO, (tiltTurn * b * 35 * this.dt) / UNITS);
  }

  sendMove(forward, side) {
    forward = Math.max(-1, Math.min(1, forward));
    side = Math.max(-1, Math.min(1, side));
    const s = touchSettings;
    const aim = this.verticalAim();
    this.sink.move(forward, side, this.yaw || 0, aim ? -(this.pitch || 0) : 0);
    this.yaw = this.pitch = 0;
  }

  /** Look up and down by touch: the setting (off by default) and the server's freelook rule. */
  verticalAim() { return touchSettings.touchVerticalAim && !!this.st?.[ST.freelook]; }

  /**
   * Vertical aim (ShareQuake's): the turn stick's y axis, held; a swipe on free screen and Fire
   * dragged (they turn too); then lookspring. this.pitch is degrees, + down.
   */
  lookControls(st, s, single) {
    const H = this.huds;
    let looking = false;
    const aim = this.verticalAim();
    if (aim && H.turnStick && !single && H.turnStick.touch) {
      const p = this.pitchHit(H.turnStick) * PITCH_SPEED * lookV(s) * this.dt;
      if (p) { this.pitch = (this.pitch || 0) + (s.touchInvertY ? -p : p); looking = true; }
    }
    const lk = (this.lookHud ??= { name: 'look', touch: null });
    if (lk.touch && !lk.touch.down) lk.touch = null;
    if (!lk.touch && aim) {
      for (const t of this.touches.values()) {
        if (t.owner || !t.down || t.stateCount !== 1 || this.onControl(t)) continue;
        // (a tap in the use area stays a tap: it only looks once it moves)
        lk.touch = t; t.owner = lk; t.lx = t.x; t.ly = t.y;
        break;
      }
    }
    if (lk.touch) this.swipe(lk.touch, s);
    const f = aim ? H.fire : null;
    for (const t of f ? this.touches.values() : []) {
      if (t.owner || !t.down || !inside(t.startX, t.startY, f.x - f.w / 2, f.y - f.h / 2, f.w * 2, f.h * 2)) continue;
      if (t.lx === undefined) { t.lx = t.x; t.ly = t.y; }
      this.swipe(t, s);                                      // (Fire and aim)
    }
    if (this.pitch || lk.touch || H.fireStick?.touch) looking = true;
    this.lookspring(s, looking || !aim);
  }

  /** Swipe look: how far a touch moved since last frame, in degrees (yaw + right, pitch + down). */
  swipe(t, s) {
    const dx = t.x - (t.lx ?? t.x), dy = t.y - (t.ly ?? t.y);
    t.lx = t.x; t.ly = t.y;
    const kh = (SWIPE_DEGREES * lookH(s)) / this.w, kv = (SWIPE_DEGREES * 0.5 * lookV(s)) / this.w;
    this.yaw = (this.yaw || 0) + (s.touchInvertX ? -dx : dx) * kh;
    this.pitch = (this.pitch || 0) + (s.touchInvertY ? -dy : dy) * kv;
  }

  /** Lookspring: once nothing has looked up or down for a while, the view eases back to level. */
  lookspring(s, holding) {
    const now = performance.now();
    if (holding || s.touchLookspring === 'off') { this.lastLook = now; return; }
    const delay = s.touchLookspring === 'release' ? 0 : Number(s.touchLookspring) * 1000;
    if (now - (this.lastLook ?? now) < delay) return;
    const pitch = (this.st?.[ST.pitch] || 0) / 100;                 // (degrees, + down)
    if (Math.abs(pitch) < 0.05) return;
    const k = Math.min(1, s.touchSpringSpeed * 1.6 * this.dt);
    this.pitch = (this.pitch || 0) - pitch * k;
  }

  /** A stick that aims and fires (ShareQuake's): fires while held, turns and looks as it is pushed. */
  fireStick(s) {
    const hud = this.huds.fireStick;
    if (!hud) return false;
    hud.atLimit = false;
    if (hud.touch && !hud.touch.down) hud.touch = null;
    if (!hud.touch) {
      for (const t of this.touches.values()) {
        if (t.owner || !t.down || !inside(t.startX, t.startY, hud.x, hud.y, hud.w, hud.h)) continue;
        hud.touch = t; t.owner = hud;
        hud.downX = t.startX; hud.downY = t.startY;
        break;
      }
    }
    const t = hud.touch;
    if (!t) return false;
    const r = hud.w / 2;
    let fx = (t.x - hud.downX) / r, fy = (t.y - hud.downY) / r;
    const len = Math.hypot(fx, fy);
    if (len > 1) { fx /= len; fy /= len; hud.atLimit = true; }
    const m = Math.min(1, len);
    if (m > FIRESTICK_DEADBAND) {
      const k = ((m - FIRESTICK_DEADBAND) / (1 - FIRESTICK_DEADBAND)) ** 2 / m;
      const yaw = fx * k * FIRESTICK_TURN * lookH(s) * this.dt, pitch = fy * k * FIRESTICK_PITCH * lookV(s) * this.dt;
      this.yaw = (this.yaw || 0) + (s.touchInvertX ? -yaw : yaw);
      this.pitch = (this.pitch || 0) + (s.touchInvertY ? -pitch : pitch);
    }
    return true;
  }

  /** Zandronum's buttons, every scheme: held ones held, taps run, the screens opened. */
  buttons(st, s, fire) {
    const H = this.huds, sink = this.sink;
    sink.hold('attack', fire);
    const hold = (name) => { const t = this.holdButton(H[name]); if (H[name]) H[name].active = !!t; return !!t; };
    sink.hold('altattack', hold('altfire'));
    const jumpOk = !!st[ST.jump], crouchOk = !!st[ST.crouch];
    sink.hold('jump', jumpOk && hold('jump'));
    for (const n of ['reload', 'zoom', 'user1', 'user2', 'user3', 'user4']) sink.hold(HELD[n], hold(n));
    sink.hold('showscores', hold('scores'));
    // Crouch: a toggle (a held crouch is awkward with thumbs)
    this.holdButton(H.crouch);
    if (H.crouch?.fresh && crouchOk) { this.crouchOn = !this.crouchOn; }
    if (!crouchOk) this.crouchOn = false;
    sink.hold('crouch', this.crouchOn);
    if (H.crouch) H.crouch.active = this.crouchOn;
    // Use: a tap
    this.holdButton(H.use);
    if (H.use?.fresh) sink.tap('use');
    for (const [name, cmd] of Object.entries(TAPS)) { this.holdButton(H[name]); if (H[name]?.fresh) sink.command(cmd); }

    // the weapon picker: a touch that lands on its spot (the status bar's middle) opens it
    this.updateHud(H.weaponSelect);
    const ws = H.weaponSelect?.touch;
    if (ws && ws.down && ws.stateCount === 1) { this.weaponSelect = true; this.weapons = null; }

    // (Join and the vote buttons come and go with what is on)
    const m = this.vm();
    if (st[ST.spectating] && st[ST.net] === 2) {
      const j = (this.joinBtn ??= { name: 'join' });
      Object.assign(j, { x: this.vx(240) - 40 * m, y: this.vy(150) - 22 * m, w: 80 * m, h: 44 * m });
      this.drawLabel(j, 'JOIN');
      if (this.button(j)) sink.command('join');
    }
    if (st[ST.vote]) {
      const y = (this.voteYes ??= { name: 'voteYes' }), n = (this.voteNo ??= { name: 'voteNo' });
      Object.assign(y, { x: this.vx(240) - 92 * m, y: this.vy(210), w: 84 * m, h: 40 * m });
      Object.assign(n, { x: this.vx(240) + 8 * m, y: this.vy(210), w: 84 * m, h: 40 * m });
      this.drawLabel(y, 'VOTE YES');
      this.drawLabel(n, 'VOTE NO');
      if (this.button(y)) sink.command('vote_yes');
      if (this.button(n)) sink.command('vote_no');
    }

    const menu = this.button(H.menu), map = this.button(H.map), chat = this.button(H.chat), con = this.button(H.console);
    for (const [name, icon] of [['altfire', 'altfire'], ['use', 'use'], ['next', 'next'], ['prev', 'prev'], ['menu', 'menu'],
      ['map', 'map'], ['scores', 'scores'], ['chat', 'chat'], ['console', 'console'], ['run', 'run'], ['center', 'center'],
      ['reload', 'reload'], ['zoom', 'zoom'], ['taunt', 'taunt']]) this.drawButton(H[name], icon, H[name]?.active);
    if (jumpOk) this.drawButton(H.jump, 'jump', H.jump?.active);
    if (crouchOk) this.drawButton(H.crouch, 'crouch', this.crouchOn);
    for (const n of ['user1', 'user2', 'user3', 'user4']) if (H[n]) this.drawLabel(H[n], n.toUpperCase().replace('USER', 'U'), H[n].active);
    if (menu) this.hooks.onMenu();
    if (map) sink.command('togglemap');
    void chat; void con;              // (Chat and Console open in up(), inside the tap)
  }

  // ---- Modern (scheme 3) -------------------------------------------------------------

  modern(st, s) {
    const H = this.huds;
    const fsFire = this.fireStick(s);
    const fireT = this.holdButton(H.fire);
    if (H.fire) H.fire.active = !!fireT;
    const mv = H.moveStick;
    // buttons first: a touch that lands on one is that button's
    this.buttons(st, s, !!fireT || fsFire);
    if (mv.touch && !mv.touch.down) mv.touch = null;
    if (!mv.touch) {
      const t = this.touchFrom(true);
      if (t && !this.onButton(t)) {
        mv.touch = t; t.owner = mv;
        const r = this.moveRadius(s);
        mv.originX = Math.min(Math.max(t.x, r), this.w - r);
        mv.originY = Math.min(Math.max(t.y, r), this.h - r);
      }
    }
    let forward = 0, side = 0;
    mv.atLimit = false;
    if (mv.touch) {
      const r = this.moveRadius(s);
      let dx = mv.touch.x - mv.originX, dy = mv.touch.y - mv.originY;
      const len = Math.hypot(dx, dy);
      if (len > r) {
        mv.originX += (dx * (len - r)) / len; mv.originY += (dy * (len - r)) / len;
        dx = (dx * r) / len; dy = (dy * r) / len;
        mv.atLimit = true;
      }
      const f = len / r;
      if (f > MODERN_DEADBAND) {
        const mag = Math.min(1, (f - MODERN_DEADBAND) / (1 - MODERN_DEADBAND));
        const ux = dx / Math.hypot(dx, dy), uy = dy / Math.hypot(dx, dy);
        const sq = mag / Math.max(Math.abs(ux), Math.abs(uy));
        forward = -Math.max(-1, Math.min(1, uy * sq));
        side = Math.max(-1, Math.min(1, ux * sq));
      }
    }
    const lk = (this.lookHud ??= { name: 'look', touch: null });
    if (lk.touch && !lk.touch.down) lk.touch = null;
    if (!lk.touch) {
      const t = this.touchFrom(false);
      if (t) { lk.touch = t; t.owner = lk; t.lx = t.x; t.ly = t.y; }
    }
    if (lk.touch) this.swipe(lk.touch, s);
    if (fireT) this.swipe(fireT, s);
    this.lookspring(s, !!(this.pitch || lk.touch || fireT || fsFire) || !this.verticalAim());
    this.tiltControls(s, (dSide, dYaw) => { side += dSide; this.yaw = (this.yaw || 0) + dYaw; });
    this.sendMove(forward, side);
    if (s.drawControls) this.drawFloatStick(mv, s);
    this.drawButton(H.fire, 'fire', !!fireT);
    this.drawFireStick(H.fireStick);
  }

  moveRadius(s) { return (s.touchMoveSize / 2) * this.vm(); }

  // ---- the automap: pinch to zoom ------------------------------------------------------

  automapControls() {
    const free = [...this.touches.values()].filter((t) => t.down && (!t.owner || t.owner === DEAD));
    free.forEach((t) => { t.owner = DEAD; });
    const am = this.automap, eng = this.hooks.engine();
    if (free.length !== 1) am.prev = null;
    if (free.length !== 2) am.pinch = null;
    if (free.length === 1) {
      const t = free[0];
      if (am.prev) eng?.automapTouch?.((t.x - am.prev[0]) / this.w, (t.y - am.prev[1]) / this.h, 1);
      am.prev = [t.x, t.y];
    } else if (free.length === 2) {
      const d = Math.hypot(free[1].x - free[0].x, free[1].y - free[0].y);
      if (am.pinch) eng?.automapTouch?.(0, 0, d / am.pinch);
      am.pinch = d;
    }
  }

  // ---- the weapon picker: the player's weapons by slot (webtouch.cpp zhtml5_touch_weapons) ----

  drawWeaponSelect() {
    // ShareDoom's (iOS DrawWeaponSelect): tiles of 120x80 in rows of three over the whole screen,
    // the name on top in the menu font, the weapon as the player holds it below (the game's own
    // picture: engine.weaponIcon), full colour if owned, black if not; a weapon out of ammo on red.
    // Every weapon of the game's slots (a short last row centred); more than nine: smaller rows.
    const g = this.ctx, m = this.vm();
    if (!this.weapons || performance.now() - this.weaponsAt > 500) {
      try { this.weapons = this.hooks.engine()?.touchWeapons() || []; } catch { this.weapons = []; }
      this.weaponsAt = performance.now();
    }
    let list = this.weapons.flatMap((s) => s.weapons.map((w) => ({ ...w, slot: s.slot })));
    // Doom's own weapons only: ShareDoom's (Doom Classic for iOS's) nine tiles, in its order and with
    // its names, the super shotgun's tile there even in Doom 1 (empty, as ShareDoom's); a mod's
    // weapons keep the game's slot order and their own names
    if (list.length && list.every((w) => STOCK_WEAPONS.has(w.class))) {
      const by = new Map(list.map((w) => [w.class, w]));
      list = [...STOCK_WEAPONS].map(([cls, label]) => ({ ...(by.get(cls) || { class: cls, owned: 0, ammo: 0, ready: 0 }), label }));
    }
    const rows = Math.max(1, Math.ceil(list.length / 3));
    const k = Math.min(1, 3.6 / rows);                          // (88 a row: three rows fill the screen)
    const scale = 0.75 * m * k;
    this.tiles = [];
    list.forEach((w, i) => {
      const row = (i / 3) | 0, inRow = Math.min(3, list.length - row * 3);
      const bx = (i % 3) + (3 - inRow) / 2;
      const x = this.vx(bx * 160 + 20), y = this.vy(row * 88 * k), bw = (120 * this.cw) / VW, bh = (80 * k * this.ch) / VH;
      const owned = w.owned !== 0 && w.owned !== false, empty = owned && !w.ammo;
      const pressed = owned && this.anyTouchIn(x, y, bw, bh);
      g.fillStyle = !owned ? 'rgba(50,50,50,.78)' : pressed ? 'rgba(128,128,128,.78)' : empty ? 'rgba(255,0,0,.55)' : 'rgba(255,255,255,.35)';
      roundRect(g, x, y, bw, bh, 8 * m);
      g.fill();
      const label = this.hooks.smallText?.((w.label || w.tag || w.class).toUpperCase());
      if (label) {
        let lh = 8 * m * 1.2 * Math.max(0.7, k), lw = (label.width / label.height) * lh;
        if (lw > bw - 8 * m) { lh *= (bw - 8 * m) / lw; lw = bw - 8 * m; }
        g.imageSmoothingEnabled = false;
        g.globalAlpha = owned && !empty ? 1 : 0.5;
        g.drawImage(label, x + (bw - lw) / 2, y + 6 * m * k, lw, lh);
        g.globalAlpha = 1;
      }
      let pic = null;
      try { pic = this.hooks.engine()?.weaponIcon?.(w.class); } catch { pic = null; }
      if (pic) {
        let sw = pic.width * scale, sh = pic.height * scale;
        const room = bh - 16 * m * k;                            // (a big mod sprite: fitted)
        if (sh > room) { sw *= room / sh; sh = room; }
        if (sw > bw - 4 * m) { sh *= (bw - 4 * m) / sw; sw = bw - 4 * m; }
        g.filter = owned ? 'none' : 'brightness(0)';
        g.globalAlpha = owned ? 1 : 0.7;
        g.imageSmoothingEnabled = false;
        g.drawImage(pic, x + (bw - sw) / 2, y + bh - sh - 2, sw, sh);
        g.globalAlpha = 1;
        g.filter = 'none';
      }
      w.pic = !!pic;
      this.tiles.push({ w, x, y, bw, bh });
      // released on an owned weapon: take it (Zandronum's "use", as its weapon slots would)
      for (const t of this.touches.values()) {
        if (!t.down && owned && inside(t.x, t.y, x, y, bw, bh) && t.owner !== this.huds.weaponSelect) {
          this.weaponSelect = false;
          this.sink.command(`use ${w.class}`);
        }
      }
    });
  }

  /** Small text of the menu's font (the IWAD's), else the canvas's own. */
  text(s, x, y, h, align = 'left', maxW = Infinity, color = 'white') {
    const g = this.ctx;
    const pic = this.hooks.smallText?.(s, color ? { color } : undefined);
    if (pic) {
      let lh = h, lw = (pic.width / pic.height) * lh;
      if (lw > maxW) { lh *= maxW / lw; lw = maxW; }
      g.imageSmoothingEnabled = false;
      g.drawImage(pic, align === 'center' ? x - lw / 2 : x, y, lw, lh);
      return;
    }
    g.fillStyle = '#fff'; g.font = `${Math.round(h)}px sans-serif`; g.textAlign = align; g.textBaseline = 'top';
    g.fillText(s, x, y, maxW === Infinity ? undefined : maxW);
  }

  // ---- drawing -------------------------------------------------------------

  tint(hud, active) {
    if (hud.atLimit) return 'rgba(128,255,128,.75)';
    if (hud.touch || active) return 'rgba(255,128,128,.75)';
    return 'rgba(255,255,255,.45)';
  }

  drawStick(hud, kind) {
    if (!hud) return;
    const s = touchSettings;
    const g = this.ctx;
    const w = hud.w * hud.scale;
    let cx = hud.x + hud.w / 2, cy = hud.y + hud.h / 2;
    if (s.centerSticks && hud.touch) { cx = hud.touch.x; cy = hud.touch.y; }
    const r = w / 2;
    const col = this.tint(hud);
    g.strokeStyle = col; g.fillStyle = col; g.lineWidth = Math.max(2, r * 0.06);
    g.beginPath(); g.arc(cx, cy, r * 0.96, 0, Math.PI * 2); g.stroke();
    const arrow = (ang) => {
      const ax = cx + Math.cos(ang) * r * 0.72, ay = cy + Math.sin(ang) * r * 0.72, a = r * 0.16;
      g.beginPath();
      g.moveTo(ax + Math.cos(ang) * a, ay + Math.sin(ang) * a);
      g.lineTo(ax + Math.cos(ang + 2.3) * a, ay + Math.sin(ang + 2.3) * a);
      g.lineTo(ax + Math.cos(ang - 2.3) * a, ay + Math.sin(ang - 2.3) * a);
      g.closePath(); g.fill();
    };
    if (kind !== 'turn' || this.verticalAim()) { arrow(-Math.PI / 2); arrow(Math.PI / 2); }
    if (kind !== 'move' || this.huds.sideStick) { arrow(0); arrow(Math.PI); }
    if (kind === 'turn' || kind === 'single') {
      g.beginPath(); g.arc(cx, cy, r * 0.45, Math.PI * 0.8, Math.PI * 1.2); g.stroke();
      g.beginPath(); g.arc(cx, cy, r * 0.45, -Math.PI * 0.2, Math.PI * 0.2); g.stroke();
    }
  }

  drawRotor(hud) {
    const g = this.ctx;
    const cx = hud.x + hud.w / 2, cy = hud.y + hud.h / 2, r = hud.w / 2;
    const col = this.tint(hud);
    g.strokeStyle = col; g.fillStyle = col; g.lineWidth = Math.max(2, r * 0.06);
    g.beginPath(); g.arc(cx, cy, r * 0.96, 0, Math.PI * 2); g.stroke();
    for (let i = 0; i < 8; i++) {
      const a = hud.drawState + (i * Math.PI) / 4;
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * r * 0.62, cy + Math.sin(a) * r * 0.62);
      g.lineTo(cx + Math.cos(a) * r * 0.86, cy + Math.sin(a) * r * 0.86);
      g.stroke();
    }
    g.beginPath(); g.arc(cx + Math.cos(hud.drawState) * r * 0.74, cy + Math.sin(hud.drawState) * r * 0.74, r * 0.1, 0, Math.PI * 2); g.fill();
  }

  drawFloatStick(hud, s) {
    if (!hud) return;
    const g = this.ctx;
    const r = this.moveRadius(s);
    const held = !!hud.touch?.down && !this.editing;
    const cx = held ? hud.originX : hud.x + hud.w / 2, cy = held ? hud.originY : hud.y + hud.h / 2;
    const col = this.tint(hud);
    g.save();
    if (!held) g.globalAlpha = 0.6;
    g.strokeStyle = col; g.fillStyle = col; g.lineWidth = Math.max(2, r * 0.06);
    g.beginPath(); g.arc(cx, cy, r * 0.96, 0, Math.PI * 2); g.stroke();
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * r * 0.74, cy + Math.sin(a) * r * 0.74);
      g.lineTo(cx + Math.cos(a) * r * 0.86, cy + Math.sin(a) * r * 0.86);
      g.stroke();
    }
    let kx = cx, ky = cy;
    if (held) {
      const dx = hud.touch.x - cx, dy = hud.touch.y - cy, len = Math.hypot(dx, dy);
      const k = len > r ? r / len : 1;
      kx = cx + dx * k; ky = cy + dy * k;
    }
    g.globalAlpha *= held ? 0.8 : 0.5;
    g.beginPath(); g.arc(kx, ky, r * 0.36, 0, Math.PI * 2); g.fill();
    g.restore();
  }

  drawFireStick(hud) {
    if (!hud) return;
    const g = this.ctx;
    const r = hud.w / 2, held = !!hud.touch?.down && !this.editing;
    const cx = hud.x + r, cy = hud.y + r;
    const col = held ? (hud.atLimit ? 'rgba(128,255,128,.75)' : 'rgba(255,128,128,.8)') : 'rgba(255,255,255,.45)';
    g.save();
    g.strokeStyle = col; g.fillStyle = col; g.lineWidth = Math.max(2, r * 0.06);
    g.beginPath(); g.arc(cx, cy, r * 0.96, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.arc(cx, cy, r * 0.3, 0, Math.PI * 2); g.stroke();
    g.beginPath();
    g.moveTo(cx - r * 0.75, cy); g.lineTo(cx - r * 0.42, cy); g.moveTo(cx + r * 0.42, cy); g.lineTo(cx + r * 0.75, cy);
    g.moveTo(cx, cy - r * 0.75); g.lineTo(cx, cy - r * 0.42); g.moveTo(cx, cy + r * 0.42); g.lineTo(cx, cy + r * 0.75);
    g.stroke();
    if (held) {
      const dx = hud.touch.x - hud.downX, dy = hud.touch.y - hud.downY, len = Math.hypot(dx, dy);
      const k = len > r ? r / len : 1;
      g.globalAlpha = 0.7;
      g.beginPath(); g.arc(cx + dx * k, cy + dy * k, r * 0.3, 0, Math.PI * 2); g.fill();
    }
    g.restore();
  }

  /** A button with a word on it (Join, the votes, a mod's buttons). */
  drawLabel(hud, label, active) {
    const g = this.ctx;
    const col = active || hud.pressed ? 'rgba(255,128,128,.8)' : 'rgba(255,255,255,.45)';
    g.save();
    roundRect(g, hud.x, hud.y, hud.w, hud.h, Math.min(hud.w, hud.h) * 0.18);
    g.fillStyle = 'rgba(0,0,0,.4)'; g.fill();
    g.strokeStyle = col; g.lineWidth = Math.max(2, Math.min(hud.w, hud.h) * 0.05); g.stroke();
    const lh = Math.min(hud.h * 0.32, 9 * this.vm());
    this.text(label, hud.x + hud.w / 2, hud.y + (hud.h - lh) / 2, lh, 'center', hud.w * 0.86);
    g.restore();
  }

  drawButton(hud, icon, active) {
    if (!hud) return;
    const g = this.ctx;
    const { x, y, w, h } = hud;
    const cx = x + w / 2, cy = y + h / 2, r = Math.min(w, h) / 2;
    const col = active || hud.pressed ? 'rgba(255,128,128,.8)' : 'rgba(255,255,255,.45)';
    g.save();
    g.strokeStyle = col; g.fillStyle = col; g.lineWidth = Math.max(2, r * 0.08);
    if (icon === 'fire' || icon === 'altfire') {
      g.beginPath(); g.arc(cx, cy, r * 0.9, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.arc(cx, cy, r * 0.42, 0, Math.PI * 2); g.stroke();
      g.beginPath();
      g.moveTo(cx - r * 0.7, cy); g.lineTo(cx - r * 0.2, cy); g.moveTo(cx + r * 0.2, cy); g.lineTo(cx + r * 0.7, cy);
      g.moveTo(cx, cy - r * 0.7); g.lineTo(cx, cy - r * 0.2); g.moveTo(cx, cy + r * 0.2); g.lineTo(cx, cy + r * 0.7);
      g.stroke();
      if (icon === 'altfire') { g.beginPath(); g.arc(cx, cy, r * 0.12, 0, Math.PI * 2); g.fill(); this.text('2', cx + r * 0.42, cy + r * 0.38, r * 0.4, 'left'); }
      g.restore();
      return;
    }
    roundRect(g, x + w * 0.08, y + h * 0.08, w * 0.84, h * 0.84, r * 0.25);
    g.fillStyle = 'rgba(0,0,0,.35)'; g.fill(); g.stroke();
    g.fillStyle = col;
    const line = (pts) => { g.beginPath(); pts.forEach(([a, b], i) => (i ? g.lineTo(cx + a * r, cy + b * r) : g.moveTo(cx + a * r, cy + b * r))); g.stroke(); };
    if (icon === 'menu') {
      for (let i = -1; i <= 1; i++) g.fillRect(cx - r * 0.42, cy + i * r * 0.3 - r * 0.06, r * 0.84, r * 0.12);
    } else if (icon === 'scores') {
      for (let i = 0; i < 3; i++) {
        const ry = cy + (i - 1) * r * 0.36;
        g.beginPath(); g.moveTo(cx - r * 0.5, ry); g.lineTo(cx + r * 0.15, ry); g.stroke();
        g.beginPath(); g.arc(cx + r * 0.42, ry, r * 0.07, 0, Math.PI * 2); g.fill();
      }
    } else if (icon === 'map') {
      line([[-0.45, -0.35], [-0.15, -0.45], [0.15, -0.35], [0.45, -0.45], [0.45, 0.35], [0.15, 0.45], [-0.15, 0.35], [-0.45, 0.45], [-0.45, -0.35]]);
    } else if (icon === 'use') {
      g.strokeRect(cx - r * 0.3, cy - r * 0.45, r * 0.6, r * 0.9);
      g.beginPath();
      g.moveTo(cx - r * 0.3, cy - r * 0.45); g.lineTo(cx + r * 0.08, cy - r * 0.32);
      g.lineTo(cx + r * 0.08, cy + r * 0.58); g.lineTo(cx - r * 0.3, cy + r * 0.45); g.closePath(); g.fill();
    } else if (icon === 'jump') {
      g.beginPath();
      g.moveTo(cx, cy - r * 0.5); g.lineTo(cx + r * 0.42, cy + r * 0.05); g.lineTo(cx + r * 0.16, cy + r * 0.05);
      g.lineTo(cx + r * 0.16, cy + r * 0.45); g.lineTo(cx - r * 0.16, cy + r * 0.45); g.lineTo(cx - r * 0.16, cy + r * 0.05);
      g.lineTo(cx - r * 0.42, cy + r * 0.05); g.closePath(); g.fill();
    } else if (icon === 'crouch') {
      g.beginPath();
      g.moveTo(cx, cy + r * 0.5); g.lineTo(cx + r * 0.42, cy - r * 0.05); g.lineTo(cx + r * 0.16, cy - r * 0.05);
      g.lineTo(cx + r * 0.16, cy - r * 0.45); g.lineTo(cx - r * 0.16, cy - r * 0.45); g.lineTo(cx - r * 0.16, cy - r * 0.05);
      g.lineTo(cx - r * 0.42, cy - r * 0.05); g.closePath(); g.fill();
    } else if (icon === 'next' || icon === 'prev') {
      const d = icon === 'next' ? 1 : -1;
      for (const ox of [-0.18, 0.14]) line([[d * (ox - 0.14), -0.38], [d * (ox + 0.18), 0], [d * (ox - 0.14), 0.38]]);
    } else if (icon === 'chat') {
      roundRect(g, cx - r * 0.5, cy - r * 0.38, r, r * 0.6, r * 0.12); g.stroke();
      line([[-0.2, 0.22], [-0.32, 0.46], [0.02, 0.22]]);
    } else if (icon === 'console') {
      line([[-0.42, -0.25], [-0.12, 0], [-0.42, 0.25]]); line([[0, 0.28], [0.42, 0.28]]);
    } else if (icon === 'weapons') {
      for (let i = 0; i < 3; i++) g.fillRect(cx - r * 0.5 + i * r * 0.36, cy - r * 0.2, r * 0.28, r * 0.4);
    } else if (icon === 'respawn') {
      g.beginPath(); g.arc(cx, cy, r * 0.5, Math.PI * 0.25, Math.PI * 1.85); g.stroke();
      const a = Math.PI * 0.25, ax = cx + Math.cos(a) * r * 0.5, ay = cy + Math.sin(a) * r * 0.5;
      g.beginPath(); g.moveTo(ax + r * 0.18, ay); g.lineTo(ax - r * 0.05, ay - r * 0.2); g.lineTo(ax - r * 0.08, ay + r * 0.12); g.closePath(); g.fill();
    } else {
      const words = { run: 'RUN', center: 'CTR', reload: 'RLD', zoom: 'ZOOM', taunt: 'TNT' };
      this.text(words[icon] || icon.toUpperCase(), cx, cy - r * 0.2, r * 0.4, 'center', w * 0.8);
    }
    g.restore();
  }

  /** While Zandronum's own screens are up the layer lets taps through to them (engine.js's touch mouse). */
  passThrough(on) {
    if (this.passing === on) return;
    this.passing = on;
    document.body.classList.toggle('touch-passthrough', on);
  }

  // ---- the layout editor (iOS HudEditFrame) ------------------------------------------

  edit(done) {
    this.editing = { done, drag: null, wasRunning: this.running, wasActive: this.active };
    this.running = true;
    this.layout(true);
    document.body.classList.add('touch-editing');
    this.loop();
  }

  editButtons() {
    const m = this.vm();
    return {
      done: { x: this.vx(240) - 70 * m, y: this.vy(160) - 22 * m, w: 64 * m, h: 44 * m },
      reset: { x: this.vx(240) + 6 * m, y: this.vy(160) - 22 * m, w: 64 * m, h: 44 * m },
    };
  }

  editDown(x, y) {
    const b = this.editButtons();
    const hit = (r) => inside(x, y, r.x, r.y, r.w, r.h);
    if (hit(b.done)) return this.closeEditor();
    if (hit(b.reset)) {
      this.hooks.saveLayout(null);
      this.mods.resetPlaces();
      if (this.editing) this.editing.mods = null;
      this.layout(true); this.hooks.sound?.('back'); return;
    }
    for (const hud of [...this.editModBoxes(), ...Object.values(this.huds)]) {
      if (hud.name === 'weaponSelect') continue;
      if (inside(x, y, hud.x, hud.y, hud.w, hud.h)) {
        this.editing.drag = { hud, dx: hud.x - x, dy: hud.y - y };
        this.hooks.sound?.('select');
        return;
      }
    }
  }

  /** The current mod's own buttons, moved in the editor too (their places are touchMods'). */
  editModBoxes() {
    if (!this.editing) return [];
    return (this.editing.mods ??= this.mods.layout().map((b) => ({ ...b, mod: true })));
  }

  editMove(t) {
    const d = this.editing?.drag;
    if (!d) return;
    const hud = d.hud;
    hud.x = Math.min(Math.max(this.ix, t.x + d.dx), this.ix + this.cw - hud.w);
    hud.y = Math.min(Math.max(this.iy, t.y + d.dy), this.iy + this.ch - hud.h);
    const partner = touchSettings.touchScheme === 0 ? this.huds.turnStick : this.huds.sideStick;
    if (hud === this.huds.forwardStick && partner) { partner.x = hud.x; partner.y = hud.y; }
  }

  toVirtual(hud) { return [((hud.x + hud.w / 2 - this.ix) * VW) / this.cw, ((hud.y + hud.h / 2 - this.iy) * VH) / this.ch]; }

  editUp() {
    if (!this.editing?.drag) return;
    const hud = this.editing.drag.hud;
    this.editing.drag = null;
    this.hooks.sound?.('adjust');
    if (hud.mod) { this.mods.savePlace(hud.id, this.toVirtual(hud)); return; }
    const spots = {};
    for (const h of Object.values(this.huds)) spots[h.name] = this.toVirtual(h);
    this.hooks.saveLayout({ scheme: touchSettings.touchScheme, spots });
    this.layoutKey = this.key();
  }

  closeEditor() {
    const ed = this.editing, done = ed?.done;
    this.editing = null;
    document.body.classList.remove('touch-editing');
    this.clear();
    if (ed?.wasRunning && document.body.dataset.state !== 'title') {
      this.running = true;
      this.touches.clear();
      this.layout(true);
      this.setActive(ed.wasActive);
      this.loop();
    } else {
      this.running = false;
    }
    this.hooks.sound?.('back');
    done?.();
  }

  drawEditor() {
    const g = this.ctx;
    this.layout(false);
    this.clear();
    g.fillStyle = 'rgb(32,32,32)';
    g.fillRect(0, 0, this.w, this.h);
    this.text('DRAG THE CONTROLS', this.w / 2, this.vy(14), 8 * this.vm() * 1.5, 'center', Infinity, null);
    g.fillStyle = 'rgba(255,255,255,.08)';
    g.fillRect(0, this.vy(BOTTOM), this.w, this.h - this.vy(BOTTOM));
    const H = this.huds;
    const single = H.turnStick && H.forwardStick && H.turnStick.x === H.forwardStick.x && H.turnStick.y === H.forwardStick.y;
    this.drawStick(H.forwardStick, single ? 'single' : 'move');
    if (H.turnStick && !single) this.drawStick(H.turnStick, 'turn');
    if (H.turnRotor) this.drawRotor(H.turnRotor);
    this.drawFloatStick(H.moveStick, touchSettings);
    this.drawButton(H.fire, 'fire');
    this.drawFireStick(H.fireStick);
    for (const [name, icon] of [['altfire', 'altfire'], ['use', 'use'], ['jump', 'jump'], ['crouch', 'crouch'], ['next', 'next'],
      ['prev', 'prev'], ['menu', 'menu'], ['map', 'map'], ['scores', 'scores'], ['chat', 'chat'], ['console', 'console'],
      ['run', 'run'], ['center', 'center'], ['reload', 'reload'], ['zoom', 'zoom'], ['taunt', 'taunt']]) this.drawButton(H[name], icon);
    for (const n of ['user1', 'user2', 'user3', 'user4']) if (H[n]) this.drawLabel(H[n], n.toUpperCase().replace('USER', 'U'));
    for (const b of this.editModBoxes()) this.drawLabel(b, b.label);
    // Done and Reset as ShareDoom's: a dark box, the label in the menu font's own colour
    for (const [k, r] of Object.entries(this.editButtons())) {
      roundRect(g, r.x, r.y, r.w, r.h, 6); g.fillStyle = 'rgba(0,0,0,.5)'; g.fill();
      g.strokeStyle = 'rgba(255,255,255,.6)'; g.lineWidth = 2; g.stroke();
      const lab = this.hooks.smallText?.(k === 'done' ? 'DONE' : 'RESET');
      if (lab) {
        const lh = r.h * 0.36, lw = (lab.width / lab.height) * lh;
        g.imageSmoothingEnabled = false;
        g.drawImage(lab, r.x + (r.w - lw) / 2, r.y + (r.h - lh) / 2, lw, lh);
      }
    }
  }
}

function inside(px, py, x, y, w, h) { return px >= x && px < x + w && py >= y && py < y + h; }

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  if (g.roundRect) g.roundRect(x, y, w, h, r);
  else g.rect(x, y, w, h);
}
