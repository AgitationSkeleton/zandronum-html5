// The touch controls' settings (src/input/touch.js), kept in localStorage on their own, apart from
// the shell's settings.js. Touch never writes the engine's ini: a desktop player's binds and
// sensitivities on the same browser are untouched.

const KEY = 'zandronum-html5:touch';

/**
 * The touch controls' own buttons: [name, label, shown by default]. Each can be hidden or sized
 * (Touch buttons) and moved (Move the controls). Menu always shows: it is the way out.
 */
// (ShareDoom's shown set by default: Fire, Map, the picker's spot, Use only in Modern (the other
// layouts use by a tap in the upper middle, and auto-use); Zandronum's own extras off, apart from
// Alt fire where the game has a weapon that alt-fires (touch.js) and Chat online. 'modern': shown
// in the Modern layout only; null: online only.)
export const TOUCH_BUTTONS = [
  ['fire', 'Fire', true], ['altfire', 'Alt fire', true], ['use', 'Use', 'modern'], ['jump', 'Jump', false],
  ['crouch', 'Crouch', false], ['next', 'Next weapon', false], ['prev', 'Previous weapon', false],
  ['weaponSelect', 'Weapon picker', true], ['map', 'Map', true], ['scores', 'Scoreboard', false],
  ['chat', 'Chat', null], ['console', 'Console', false], ['run', 'Run toggle', false],
  ['center', 'Center view', false], ['reload', 'Reload', false], ['zoom', 'Zoom', false],
  ['user1', 'User 1', false], ['user2', 'User 2', false], ['user3', 'User 3', false], ['user4', 'User 4', false],
  ['taunt', 'Taunt', false], ['fireStick', 'Fire stick', true],
];
const BUTTON_IDS = new Set(TOUCH_BUTTONS.map(([id]) => id));
// every place the layout editor can save (the sticks too)
const SPOTS = new Set([...BUTTON_IDS, 'menu', 'forwardStick', 'sideStick', 'turnStick', 'turnRotor', 'moveStick']);

export const DEFAULTS = Object.freeze({
  touchControls: 'auto',      // 'auto' (touch screens), 'on', 'off'
  touchScheme: 1,             // 0 single thumbpad, 1 dual thumbpad (two sticks: the default), 2 direction wheel, 3 modern
  touchVerticalAim: false,    // look up and down by touch (ShareQuake's: the turn stick's y, swipes, the fire stick's y)
  touchFireStick: 'off',      // a stick that aims and fires: 'off', 'extra', 'swap'
  touchMoveSize: 128,         // 64..128
  touchTurnSize: 128,
  touchLookH: 5,              // look speed across, 1..10
  touchLookV: 5,              // look speed up and down, 1..10
  touchInvertX: false,
  touchInvertY: false,
  touchLookspring: 'off',     // 'off', 'release', '1', '2' (seconds)
  touchSpringSpeed: 5,        // 1..10
  tiltMove: 0,                // 0 off, 1..10
  tiltTurn: 0,
  centerSticks: true,
  rampTurn: true,
  drawControls: true,
  touchOpacity: 10,           // tenths
  autoUse: true,              // use by itself when a usable line is in reach (ShareDoom's and iOS's; engine: webtouch.cpp)
  touchHud: 'bar',            // the HUD while touch plays: 'bar' (the status bar: Zandronum's own setting) or 'full' (the fullscreen HUD, this game only)
  touchButtons: {},           // { name: { on, size } }
  touchLayout: null,          // { scheme, spots: { name: [x, y] } } (480x320)
  touchMods: {},              // a mod's own buttons: { modId: { action: { on, size, at: [x, y] } } } (modtouch.js)
  // phones and tablets (src/shell/mobile.js; Settings > Performance)
  videoQuality: 'auto',       // 'auto' (Light on phones and software WebGL, stepping down when slow), 'full', 'light' (~960 px wide), 'lowest' (~640)
  frameRate: 'auto',          // 'auto' (60 on faster screens), '60', '35' (battery saver)
  keepScreenOn: true,         // the screen stays on during a game (Wake Lock)
  onlineDirect: true,         // the apps: online straight to the server over their own UDP (else through the relay, as the website)
});

const bool = (v, d) => (typeof v === 'boolean' ? v : d);
const int = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, Math.round(+v))) : d);
const oneOf = (v, list, d) => (list.includes(v) ? v : d);
const point = (p) => (Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) ? [Math.min(480, Math.max(0, p[0])), Math.min(320, Math.max(0, p[1]))] : null);

function cleanButton(v) {
  if (!v || typeof v !== 'object') return null;
  const o = {};
  if (typeof v.on === 'boolean') o.on = v.on;
  if (Number.isFinite(+v.size)) o.size = Math.min(2, Math.max(0.5, +v.size));
  const at = point(v.at);
  if (at) o.at = at;
  return Object.keys(o).length ? o : null;
}

function cleanButtons(t) {
  const out = {};
  for (const [id, v] of Object.entries(t && typeof t === 'object' ? t : {})) {
    if (!BUTTON_IDS.has(id)) continue;
    const b = cleanButton(v);
    if (b) { delete b.at; if (Object.keys(b).length) out[id] = b; }
  }
  return out;
}

function cleanLayout(l) {
  if (!l || typeof l !== 'object' || ![0, 1, 2, 3].includes(l.scheme) || !l.spots || typeof l.spots !== 'object') return null;
  const spots = {};
  for (const [k, p] of Object.entries(l.spots)) if (SPOTS.has(k) && point(p)) spots[k] = point(p);
  return { scheme: l.scheme, spots };
}

function cleanMods(t) {
  const out = {};
  for (const [mod, acts] of Object.entries(t && typeof t === 'object' ? t : {}).slice(0, 32)) {
    if (!/^[a-z0-9]{1,32}$/.test(mod) || !acts || typeof acts !== 'object') continue;
    const o = {};
    for (const [a, v] of Object.entries(acts).slice(0, 64)) {
      if (typeof a !== 'string' || a.length > 64) continue;
      const b = cleanButton(v);
      if (b) o[a] = b;
    }
    out[mod] = o;
  }
  return out;
}

export function validate(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = DEFAULTS;
  return {
    touchControls: oneOf(r.touchControls, ['auto', 'on', 'off'], d.touchControls),
    touchScheme: int(r.touchScheme, 0, 3, d.touchScheme),
    touchVerticalAim: bool(r.touchVerticalAim, d.touchVerticalAim),
    touchFireStick: oneOf(r.touchFireStick, ['off', 'extra', 'swap'], d.touchFireStick),
    touchMoveSize: int(r.touchMoveSize, 64, 128, d.touchMoveSize),
    touchTurnSize: int(r.touchTurnSize, 64, 128, d.touchTurnSize),
    touchLookH: int(r.touchLookH, 1, 10, d.touchLookH),
    touchLookV: int(r.touchLookV, 1, 10, d.touchLookV),
    touchInvertX: bool(r.touchInvertX, d.touchInvertX),
    touchInvertY: bool(r.touchInvertY, d.touchInvertY),
    touchLookspring: oneOf(r.touchLookspring, ['off', 'release', '1', '2'], d.touchLookspring),
    touchSpringSpeed: int(r.touchSpringSpeed, 1, 10, d.touchSpringSpeed),
    tiltMove: int(r.tiltMove, 0, 10, 0),
    tiltTurn: int(r.tiltTurn, 0, 10, 0),
    centerSticks: bool(r.centerSticks, d.centerSticks),
    rampTurn: bool(r.rampTurn, d.rampTurn),
    drawControls: bool(r.drawControls, d.drawControls),
    touchOpacity: int(r.touchOpacity, 1, 10, d.touchOpacity),
    autoUse: bool(r.autoUse, d.autoUse),
    touchHud: oneOf(r.touchHud, ['full', 'bar'], d.touchHud),
    touchButtons: cleanButtons(r.touchButtons),
    touchLayout: cleanLayout(r.touchLayout),
    touchMods: cleanMods(r.touchMods),
    videoQuality: oneOf(r.videoQuality, ['auto', 'full', 'light', 'lowest'], d.videoQuality),
    frameRate: oneOf(r.frameRate, ['auto', '60', '35'], d.frameRate),
    keepScreenOn: bool(r.keepScreenOn, d.keepScreenOn),
    onlineDirect: bool(r.onlineDirect, d.onlineDirect),
  };
}

function load() {
  try { return validate(JSON.parse(localStorage.getItem(KEY) || '{}')); } catch { return validate({}); }
}

export const touchSettings = load();
export const touchListeners = new Set();

export function updateTouch(patch) {
  Object.assign(touchSettings, validate({ ...touchSettings, ...patch }));
  try { localStorage.setItem(KEY, JSON.stringify(touchSettings)); } catch { /* private mode */ }
  for (const f of touchListeners) f(touchSettings);
}

/** Whether one of the controls' own buttons shows (its setting, else its default; online: Scores, Chat). */
export function buttonShown(id, online, scheme = touchSettings.touchScheme) {
  const own = touchSettings.touchButtons[id];
  if (typeof own?.on === 'boolean') return own.on;
  const def = TOUCH_BUTTONS.find(([n]) => n === id)?.[2];
  if (def === 'modern') return scheme === 3;
  return def === null ? !!online : def !== false;
}
