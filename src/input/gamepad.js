// Gamepads during play (Gamepad API) -> the engine's joystick (engine/src/web/webjoystick.cpp).
// ShareDoom's GamepadInput, front half: which pads belong to which player, the hat-switch D-pad of
// pads without the standard mapping, sticks that count only once seen at rest (phones list sensors
// as pads), the radial dead zone, buttons held when play starts counting only after release, and
// the Nintendo layout by label. The engine gets each player's buttons and sticks; Zandronum's own
// bind table does the rest (the default binds are webjoystick.cpp's: the PsyDoomX layout with
// Zandronum's actions), so its menus, Customize Controls and mods' keys all work with a pad.
//
//   const pads = new GamepadInput({ engine(local), playing(), settings(), onActivity?(local), onLost?(local), onSeen?(),
//                                   onHoldBack?(local) (Back held 2 s) });
//   pads.start(['any'])      single player: every pad drives player 1; splitscreen: a pad index per player
//   pads.resume()            buttons held now count only after release (play resumed)
//   pads.stop()

import { nintendoPad } from '../shell/keys.js';

const CENTRED = 0.15;        // an axis counts once seen within this of its centre (liveAxes)
const BUTTONS = 16;          // standard mapping 0-15 (16, Home, is the system's)

const pressed = (b) => !!b && (b.pressed || b.value > 0.5);

// Hat switch (POV) positions of a pad without the standard mapping (Chrome on Windows: axis 9,
// -1 up then clockwise in steps of 2/7, above 1 when centred) -> [up, down, left, right]
function hat(v) {
  if (!(v >= -1.05 && v <= 1.05)) return null;
  const k = Math.round((v + 1) * 3.5) % 8;            // 0 up, 1 up-right, 2 right ... 7 up-left
  return [k === 7 || k <= 1, k >= 3 && k <= 5, k >= 5 && k <= 7, k >= 1 && k <= 3];
}

/** Which buttons are down, standard mapping order; a hat switch stands in for a missing D-pad. */
function buttonStates(p) {
  const on = p.buttons.map(pressed);
  if (p.mapping !== 'standard' && p.axes.length > 9) {
    const h = hat(p.axes[9]);
    if (h) h.forEach((d, k) => { on[12 + k] = !!on[12 + k] || d; });
  }
  return on;
}

function axis(v, dz) {
  const m = Math.abs(v);
  return m <= dz ? 0 : Math.sign(v) * Math.min(1, (m - dz) / (1 - dz));
}

function radial(x, y, dz) {
  const m = Math.hypot(x, y);
  if (m <= dz) return [0, 0];
  const k = Math.min(1, (m - dz) / (1 - dz)) / m;
  return [x * k, y * k];
}

/**
 * The right stick's speeds for the engine (webjoystick.cpp squares the stick, then scales):
 * both at full stick as ShareDoom's: turn 300 + 130 x setting angle units a tic, over the engine's 1280;
 * look 16 + 12 x setting of Crispy's lookdir a tic (lookdir / 8 pixels at a focal length of 173:
 * 7.54 of Zandronum's pitch units each, near the centre), over the engine's 2048.
 */
export const padSpeeds = (s) => [(300 + s.padTurn * 130) / 1280, ((16 + s.padLook * 12) * 7.54) / 2048];

export class GamepadInput {
  constructor(hooks) {
    this.hooks = hooks;
    this.owners = [];          // local player -> pad index, 'any', or null
    this.running = false;
    this.blocked = new Set();  // 'pad:button' held when play (re)started
    this.centred = new Map();  // "index:id" -> stick axes seen at rest (liveAxes)
    this.sent = [];            // last values sent per local player
    this.speeds = [];          // last speeds sent per local player
    this.seen = false;
    this.backSince = [];       // when Back went down, per local player
    this.frame = this.frame.bind(this);
    window.addEventListener('gamepaddisconnected', (e) => {
      const local = this.owners.findIndex((o) => o === e.gamepad.index || (o === 'any' && !GamepadInput.pads().length));
      if (this.running && local >= 0) { this.release(local); this.hooks.onLost?.(local); }
    });
  }

  static pads() {
    return navigator.getGamepads ? [...navigator.getGamepads()].filter((p) => p && p.connected !== false) : [];
  }

  /** A pad's layout: 'nintendo' or 'standard' (settings.padType, or detected from its id). */
  static kind(pad, s) {
    if (s.padType && s.padType !== 'auto') return s.padType;
    return pad && nintendoPad(pad.id) ? 'nintendo' : 'standard';
  }

  /** A game started: owners[local] = pad index, 'any' (all pads), or null. */
  start(owners) {
    this.owners = owners;
    this.sent = [];
    this.speeds = [];
    this.resume();
    if (!this.running) { this.running = true; requestAnimationFrame(this.frame); }
  }

  stop() {
    if (this.running) this.owners.forEach((_, local) => this.release(local));
    this.running = false;
    this.owners = [];
  }

  /** Play goes on: buttons held right now count only after they are let go. */
  resume() {
    this.blocked.clear();
    for (const p of GamepadInput.pads()) buttonStates(p).forEach((on, i) => { if (on) this.blocked.add(p.index + ':' + i); });
  }

  release(local) {
    if (this.sent[local]) this.hooks.engine(local)?.padReset();
    this.sent[local] = null;
  }

  frame() {
    if (!this.running) return;
    requestAnimationFrame(this.frame);
    if (!this.hooks.playing()) { this.owners.forEach((_, local) => this.release(local)); return; }
    const pads = GamepadInput.pads();
    if (pads.length && !this.seen) { this.seen = true; this.hooks.onSeen?.(); }
    this.owners.forEach((owner, local) => {
      if (owner === null || owner === undefined) return;
      this.update(local, owner === 'any' ? pads : pads.filter((p) => p.index === owner));
    });
  }

  /**
   * A pad's stick axes 0-3, each 0 until it has been seen at rest near the centre. Phones list
   * built-in devices as pads (Android: sensors, keys) whose axes can sit at one end for good, and
   * an axis that never centres is no stick: it moved the player on its own (strafing right).
   */
  liveAxes(p) {
    const key = p.index + ':' + p.id;
    let seen = this.centred.get(key);
    if (!seen) this.centred.set(key, (seen = new Set()));
    const out = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) {
      const v = p.axes[i] || 0;
      if (!seen.has(i) && Math.abs(v) < CENTRED) seen.add(i);
      if (seen.has(i)) out[i] = v;
    }
    return out;
  }

  /** Read a player's pad(s) and send what changed. */
  update(local, pads) {
    const s = this.hooks.settings();
    const eng = this.hooks.engine(local);
    if (!eng) return;
    const dz = s.padDeadzone * 0.03;

    // buttons: each pad's into the mask of its layout (Nintendo pads' face buttons go by label)
    let std = 0, nin = 0;
    for (const p of pads) {
      const n = GamepadInput.kind(p, s) === 'nintendo';
      buttonStates(p).forEach((on, i) => {
        const key = p.index + ':' + i;
        if (!on) { this.blocked.delete(key); return; }
        if (this.blocked.has(key) || i >= BUTTONS) return;
        if (n) nin |= 1 << i; else std |= 1 << i;
      });
    }

    // sticks: the strongest of the player's pads
    let lx = 0, ly = 0, rx = 0, ry = 0;
    for (const p of pads) {
      const a = this.liveAxes(p);
      if (Math.hypot(a[0], a[1]) > Math.hypot(lx, ly)) { lx = a[0]; ly = a[1]; }
      if (Math.abs(a[2]) > Math.abs(rx)) rx = a[2];
      if (Math.abs(a[3]) > Math.abs(ry)) ry = a[3];
    }
    [lx, ly] = radial(lx, ly, dz);
    rx = axis(rx, dz);
    ry = s.padLookStick ? axis(ry, dz) * (s.padInvertY ? -1 : 1) : 0;
    const r = (v) => Math.round(v * 1000) / 1000;
    const now = [std, nin, r(lx), r(ly), r(rx), r(ry)];

    const sp = padSpeeds(s), had = this.speeds[local];
    if (!had || had[0] !== sp[0] || had[1] !== sp[1]) { eng.padSpeed(...sp); this.speeds[local] = sp; }
    const prev = this.sent[local];
    if (!prev || now.some((v, i) => v !== prev[i])) {
      eng.padState(...now);
      this.sent[local] = now;
    }
    if (std || nin || lx || ly || rx || ry) this.hooks.onActivity?.(local);

    // Back held for 2 s (local multiplayer: the shell's pause screen; pads have no Esc)
    const back = (std | nin) & (1 << 8);
    if (!back) this.backSince[local] = 0;
    else if (!this.backSince[local]) this.backSince[local] = performance.now();
    else if (this.backSince[local] > 0 && performance.now() - this.backSince[local] > 2000) { this.backSince[local] = -1; this.hooks.onHoldBack?.(local); }
  }
}
