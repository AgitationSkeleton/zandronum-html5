// Settings > Touch controls (src/input/touch.js; settings in src/input/touchsettings.js), its Buttons
// and Mod buttons screens. Reached from Settings and from the touch quick menu during a game.

import { touchSettings, updateTouch, TOUCH_BUTTONS, buttonShown } from '../input/touchsettings.js';
import { mods } from '../mods/mods.js';
import { modButtonList } from '../input/modtouch.js';
import { startQuality } from './mobile.js';
import { offline } from '../offline/offline.js';
import { native } from '../offline/native.js';
import { nativeUdp } from '../net/direct.js';

const SIZES = [['0.75', 'Small'], ['1', 'Normal'], ['1.35', 'Large']];
const sizeStep = (px) => Math.round((px - 64) / 8);
const sizePx = (step) => 64 + step * 8;

export function touchScreens(app) {
  const S = {};
  const set = (patch) => { updateTouch(patch); app.menu.render(); };
  const askMotion = async () => {
    // (iOS Safari only reports tilt after asking, from a tap)
    const DM = window.DeviceMotionEvent;
    if (DM?.requestPermission) { try { await DM.requestPermission(); } catch { /* denied */ } }
  };

  S.touch = () => ({
    title: 'Touch Controls',
    items: () => {
      const s = touchSettings;
      return [
        { type: 'choice', label: 'Touch controls', options: [['auto', 'On touch screens'], ['on', 'Always'], ['off', 'Off']],
          get: () => s.touchControls, set: (v) => { set({ touchControls: v }); app.touch?.running && app.touch.setActive(app.touch.wanted()); } },
        { type: 'choice', label: 'Layout', options: [[0, 'Single thumbpad'], [1, 'Dual thumbpad'], [2, 'Direction wheel'], [3, 'Modern (swipe look)']],
          get: () => s.touchScheme, set: (v) => set({ touchScheme: v, touchLayout: null }) },
        // (looking up and down by touch, ShareQuake's: the turn stick's y, swipes, the fire stick)
        { type: 'toggle', label: 'Vertical aim', get: () => s.touchVerticalAim, set: (v) => set({ touchVerticalAim: v }) },
        { type: 'choice', label: 'Fire stick', options: [['off', 'Off'], ['extra', 'Extra'], ['swap', 'As right stick']],
          get: () => s.touchFireStick, set: (v) => set({ touchFireStick: v }) },
        { type: 'action', label: 'Move the controls', run: () => app.editTouchLayout() },
        { type: 'action', label: 'Buttons', run: () => app.menu.push(S.touchButtons()) },
        { type: 'action', label: 'Mod buttons', run: () => app.menu.push(S.modButtons()) },
        { type: 'choice', label: 'HUD with touch', options: [['bar', 'Status bar'], ['full', 'Fullscreen']],
          get: () => s.touchHud, set: (v) => set({ touchHud: v }) },
        { type: 'gap' },
        { type: 'slider', label: 'Move stick size', min: 0, max: 8, get: () => sizeStep(s.touchMoveSize), set: (v) => set({ touchMoveSize: sizePx(v) }) },
        { type: 'slider', label: 'Turn stick size', min: 0, max: 8, disabled: s.touchScheme === 3,
          get: () => sizeStep(s.touchTurnSize), set: (v) => set({ touchTurnSize: sizePx(v) }) },
        { type: 'slider', label: 'Look speed across', min: 1, max: 10, get: () => s.touchLookH, set: (v) => set({ touchLookH: v }) },
        { type: 'slider', label: 'Look speed up/down', min: 1, max: 10, disabled: !s.touchVerticalAim, get: () => s.touchLookV, set: (v) => set({ touchLookV: v }) },
        { type: 'toggle', label: 'Invert across', get: () => s.touchInvertX, set: (v) => set({ touchInvertX: v }) },
        { type: 'toggle', label: 'Invert up/down', disabled: !s.touchVerticalAim, get: () => s.touchInvertY, set: (v) => set({ touchInvertY: v }) },
        { type: 'choice', label: 'Lookspring', disabled: !s.touchVerticalAim, options: [['off', 'Off'], ['release', 'On letting go'], ['1', 'After 1 second'], ['2', 'After 2 seconds']],
          get: () => s.touchLookspring, set: (v) => set({ touchLookspring: v }) },
        { type: 'slider', label: 'Lookspring speed', min: 1, max: 10, disabled: !s.touchVerticalAim || s.touchLookspring === 'off',
          get: () => s.touchSpringSpeed, set: (v) => set({ touchSpringSpeed: v }) },
        { type: 'slider', label: 'Tilt move speed', min: 0, max: 10, get: () => s.tiltMove,
          set: (v) => { if (v && !s.tiltMove) askMotion(); set({ tiltMove: v }); } },
        { type: 'slider', label: 'Tilt turn speed', min: 0, max: 10, get: () => s.tiltTurn,
          set: (v) => { if (v && !s.tiltTurn) askMotion(); set({ tiltTurn: v }); } },
        { type: 'gap' },
        { type: 'toggle', label: 'Center sticks', disabled: s.touchScheme === 3, get: () => s.centerSticks, set: (v) => set({ centerSticks: v }) },
        { type: 'toggle', label: 'Ramp turn', disabled: s.touchScheme === 3, get: () => s.rampTurn, set: (v) => set({ rampTurn: v }) },
        // (ShareDoom's: use by itself facing a door or switch in reach; a tap on it then cancels)
        { type: 'toggle', label: 'Auto use', get: () => s.autoUse, set: (v) => { set({ autoUse: v }); if (app.touch?.running) app.touch.setActive(app.touch.active); } },
        { type: 'toggle', label: 'Show controls', get: () => s.drawControls, set: (v) => set({ drawControls: v }) },
        { type: 'slider', label: 'Controls opacity', min: 1, max: 10, get: () => s.touchOpacity, set: (v) => set({ touchOpacity: v }) },
      ];
    },
  });

  // Phones and tablets (src/shell/mobile.js): how big the engine draws, the frame rate, the screen kept on.
  S.performance = () => ({
    title: 'Performance',
    items: () => {
      const s = touchSettings;
      return [
        { type: 'choice', label: 'Quality', options: [['auto', `Auto (${startQuality() === 'light' ? 'light' : 'full'})`], ['full', 'Full'], ['light', 'Light'], ['lowest', 'Lowest']],
          get: () => s.videoQuality, set: (v) => { set({ videoQuality: v }); app.mobileApply?.(); } },
        { type: 'choice', label: 'Frame rate', options: [['auto', 'Auto'], ['60', '60'], ['35', '35 (saves battery)']],
          get: () => s.frameRate, set: (v) => { set({ frameRate: v }); app.mobileApply?.(); } },
        { type: 'toggle', label: 'Keep the screen on', get: () => s.keepScreenOn, set: (v) => set({ keepScreenOn: v }) },
        { type: 'para', text: 'Light and Lowest draw a smaller picture the screen scales up: faster on phones, the same pixel art. Auto starts Light on phones and steps down when frames run slow.', color: 'gray' },
      ];
    },
  });

  // The installed app (sw.js): install, what is kept for offline play, the iPhone's way.
  S.app = () => ({
    title: 'App',
    items: () => {
      const s = touchSettings;
      const st = offline.status;
      if (offline.enabled && !st) offline.refreshStatus();
      return [
        ...(native() ? [{ type: 'para', text: 'This is the app: everything it needs is inside it.', center: true }] : []),
        // (the apps reach servers straight over UDP, with the player's own address; the relay is the website's way)
        ...(nativeUdp() ? [{ type: 'choice', label: 'Online', options: [[true, 'Straight to servers'], [false, 'Through the relay']],
          get: () => s.onlineDirect, set: (v) => set({ onlineDirect: v }) }] : []),
        ...(offline.prompt ? [{ type: 'action', label: 'Install the app', run: () => offline.install().then(() => app.menu.render()) }] : []),
        ...(!native() && offline.installed ? [{ type: 'para', text: 'Installed.', center: true }] : []),
        ...(!native() && !offline.installed && offline.ios ? [{ type: 'para', text: 'On iPhone and iPad: Share, then Add to Home Screen. It opens full screen, and keeps your WADs (Safari forgets them after a week unused).', center: true }] : []),
        ...(!native() && !offline.installed && !offline.ios && !offline.prompt ? [{ type: 'para', text: offline.enabled ? 'The browser offers to install it from its menu (Install app, or Add to Home screen).' : 'Installing works on the published site.', center: true, color: 'gray' }] : []),
        ...(st ? [{ type: 'para', text: `Offline: ${st.core[0] === st.core[1] && st.wads[0] === st.wads[1] ? 'ready' : `${st.core[0] + st.wads[0]} of ${st.core[1] + st.wads[1]} files kept`}. Single player works without a connection; online needs one.`, center: true, color: 'gray' }] : []),
      ];
    },
  });
  offline.listeners.add(() => app.menu?.render());

  // The controls' own buttons: each shown or hidden, and its size (Menu always shows: the way out).
  S.touchButtons = () => ({
    title: 'Touch Buttons',
    items: () => [
      // (Alt fire only where the game has a weapon that alt-fires: touch.js altfire, from the engine)
      ...TOUCH_BUTTONS.filter(([id]) => id !== 'altfire' || app.touch?.altfire !== false).map(([id, label, def]) => ({
        type: 'choice', label: def === null ? `${label} (online)` : label,
        disabled: id === 'fireStick' && touchSettings.touchFireStick === 'off',
        options: [...(id === 'fireStick' ? [] : [['off', 'Hidden']]), ...SIZES],
        get: () => {
          const b = touchSettings.touchButtons[id] || {};
          return !buttonShown(id, def === null) && id !== 'fireStick' ? 'off' : String(b.size || 1);
        },
        set: (v) => {
          const b = { ...(touchSettings.touchButtons[id] || {}) };
          if (v === 'off') b.on = false; else { b.on = true; b.size = Number(v); }
          set({ touchButtons: { ...touchSettings.touchButtons, [id]: b } });
        },
      })),
      { type: 'gap' },
      { type: 'para', text: 'Scores and Chat show online unless hidden. Place them with Move the controls.', color: 'gray' },
      { type: 'action', label: 'Reset', run: () => set({ touchButtons: {} }) },
    ],
  });

  // A mod's own buttons (src/input/modtouch.js), per mod: the game's own while one runs (its KEYCONF
  // actions too), else the Recommended mods' lists.
  S.modButtons = () => ({
    title: 'Mod Buttons',
    items: () => {
      const cur = app.touchModButtons?.();
      const out = [];
      if (cur) {
        out.push({ type: 'heading', label: cur.title || 'This game', left: true });
        out.push(...cur.buttons.map((b) => modItem(cur.mod, b)));
        if (!cur.buttons.length) out.push({ type: 'para', text: 'This game adds no buttons of its own.', color: 'gray' });
      }
      for (const m of recommended) {
        if (cur && cur.mod === m.mod) continue;
        out.push({ type: 'heading', label: m.title, left: true }, ...m.buttons.map((b) => modItem(m.mod, b)));
      }
      out.push({ type: 'gap' }, { type: 'para', text: 'Place them with Move the controls in a game of that mod. Its other KEYCONF actions are listed while it runs. Doom 4 Vanilla adds none.', color: 'gray' });
      return out;
    },
  });

  const modItem = (mod, b) => ({
    type: 'choice', label: b.title || b.label, options: [['off', 'Hidden'], ...SIZES],
    get: () => {
      const o = touchSettings.touchMods[mod]?.[b.action] || {};
      const on = typeof o.on === 'boolean' ? o.on : !!b.on;
      return on ? String(o.size || 1) : 'off';
    },
    set: (v) => {
      const all = { ...touchSettings.touchMods };
      const own = { ...(all[mod] || {}) };
      const o = { ...(own[b.action] || {}) };
      if (v === 'off') o.on = false; else { o.on = true; o.size = Number(v); }
      own[b.action] = o; all[mod] = own;
      set({ touchMods: all });
    },
  });

  // the Recommended mods' curated lists (mods.json "touch"; Brutal Doom's per release)
  let recommended = [];
  mods.list().then((list) => {
    recommended = [];
    for (const m of list) {
      for (const v of m.versions || [m]) {
        if (!v.touch) continue;
        const id = !m.versions || v === m.versions[0] ? m.id : `${m.id}${v.id}`;
        recommended.push({ mod: id, title: m.versions ? `${m.title} ${v.version}` : m.title, buttons: modButtonList(v.touch) });
      }
    }
  }, () => {});

  return S;
}
