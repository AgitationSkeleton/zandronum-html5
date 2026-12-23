// A mod's own touch buttons (as ShareQuake's Team Fortress buttons, src/input/tftouch.js there):
// the actions a mod adds, each a button that can be shown or hidden, sized (Touch controls > Mod
// buttons) and moved (Move the controls, in a game of that mod). Kept per mod:
// touchSettings.touchMods[modId][action] = { on, size, at: [x, y] }.
//
// Where they come from (main.js hooks.modButtons()):
//   - a Recommended mod's curated list (mods.json "touch": [{ action, label, on }]), so the useful
//     ones are on without setup (Brutal Doom: Kick, Reload, Grenade);
//   - the mod's KEYCONF (addkeysection / addmenukey, what Zandronum's Customize Controls lists:
//     engine.keySections()), every action off until switched on.
// A "+x" action is held: +x on press, -x on release. Any other runs once on press. All go through
// the console as a key bind's would (engine.command): ordinary commands, nothing new online.

import { touchSettings, updateTouch } from './touchsettings.js';

const VW = 480, VH = 320;

export class ModButtons {
  constructor(tc) {
    this.tc = tc;
    this.huds = new Map();        // action -> hud (touch.js holdButton's)
  }

  /** { mod, buttons: [{ action, label, on }] } for the game on, or null. */
  current() { return this.tc.hooks.modButtons?.() || null; }

  reset() { this.releaseAll(); this.huds.clear(); }

  releaseAll() {
    for (const b of this.huds.values()) {
      if (b.held) { b.held = false; this.tc.sink.command(`-${b.action.slice(1)}`); }
      b.touch = null;
    }
  }

  /** The shown buttons with their boxes, in the controls' pixels. Unmoved: two rows across the top middle. */
  layout() {
    const cur = this.current();
    if (!cur) return [];
    const tc = this.tc, own = touchSettings.touchMods[cur.mod] || {};
    const shown = cur.buttons.filter((b) => (typeof own[b.action]?.on === 'boolean' ? own[b.action].on : !!b.on));
    const m = tc.vm(), perRow = 5;
    return shown.map((b, i) => {
      const size = 36 * m * (own[b.action]?.size || 1);
      const row = (i / perRow) | 0, col = i % perRow;
      const [vx, vy] = own[b.action]?.at || [150 + col * 40, 70 + row * 40];
      const x = Math.min(Math.max(tc.ix, tc.vx(vx) - size / 2), tc.ix + tc.cw - size);
      const y = Math.min(Math.max(tc.iy, tc.vy(vy) - size / 2), tc.iy + tc.ch - size);
      return { id: b.action, action: b.action, label: b.label, x, y, w: size, h: size };
    });
  }

  /** Every frame of play: the buttons run and drawn; returns their boxes (the sticks leave them alone). */
  update() {
    const tc = this.tc, list = this.layout();
    const ids = new Set(list.map((b) => b.action));
    for (const [id, b] of this.huds) {
      if (ids.has(id)) continue;
      if (b.held) tc.sink.command(`-${b.action.slice(1)}`);
      this.huds.delete(id);
    }
    const boxes = [];
    for (const l of list) {
      const b = this.huds.get(l.action) || { name: `mod-${l.action}`, touch: null, held: false };
      this.huds.set(l.action, b);
      Object.assign(b, l);
      boxes.push(b);
      const t = tc.holdButton(b);
      if (b.action.startsWith('+')) {
        if (t && !b.held) { b.held = true; tc.sink.command(b.action); }
        else if (!t && b.held) { b.held = false; tc.sink.command(`-${b.action.slice(1)}`); }
      } else if (b.fresh) tc.sink.command(b.action);
      tc.drawLabel(b, b.label, !!t);
    }
    return boxes;
  }

  savePlace(action, at) {
    const cur = this.current();
    if (!cur) return;
    const mods = { ...touchSettings.touchMods };
    const own = { ...(mods[cur.mod] || {}) };
    own[action] = { ...(own[action] || {}), at: [Math.round(at[0] * 10) / 10, Math.round(at[1] * 10) / 10] };
    mods[cur.mod] = own;
    updateTouch({ touchMods: mods });
  }

  resetPlaces() {
    const cur = this.current();
    if (!cur) return;
    const mods = { ...touchSettings.touchMods };
    mods[cur.mod] = Object.fromEntries(Object.entries(mods[cur.mod] || {}).map(([k, v]) => { const o = { ...v }; delete o.at; return [k, o]; }));
    updateTouch({ touchMods: mods });
  }
}

/**
 * A mod's buttons: its curated list first (mods.json "touch"), then every KEYCONF action it adds
 * (engine.keySections()) that the list does not have, off. A short label for each.
 */
export function modButtonList(curated = [], sections = []) {
  const out = curated.map((b) => ({ action: b.action, label: shortLabel(b.short || b.label), on: b.on !== false, title: b.label }));
  const have = new Set(out.map((b) => b.action.toLowerCase()));
  for (const sec of sections || []) {
    for (const a of sec.actions || []) {
      if (!a.action || have.has(a.action.toLowerCase())) continue;
      have.add(a.action.toLowerCase());
      out.push({ action: a.action, label: shortLabel(a.title), on: false, title: a.title, section: sec.title });
    }
  }
  return out.slice(0, 40);
}

/** A button-sized label: upper case, the first words, at most 9 letters. */
export function shortLabel(t) {
  const s = String(t || '').replace(/\$\w+/g, '').replace(/[^A-Za-z0-9 !()\-/]/g, '').trim().toUpperCase();
  if (s.length <= 9) return s || '?';
  const words = s.split(/[\s/]+/).filter(Boolean);
  let out = '';
  for (const w of words) { if ((out + ' ' + w).trim().length > 9) break; out = (out + ' ' + w).trim(); }
  return out || s.slice(0, 9);
}

export { VW, VH };
