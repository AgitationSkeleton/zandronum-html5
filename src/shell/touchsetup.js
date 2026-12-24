// Touch play in the shell (main.js calls these): the controls (src/input/touch.js), what goes around
// them (touchui.js: the quick menu, chat, console, text fields, Back), the Touch controls screens
// (screens-touch.js), a mod's own buttons (src/input/modtouch.js), and touch's part of a game's
// start: the fullscreen HUD for this game only (engine.js transient: the ini keeps its own).

import { TouchControls } from '../input/touch.js';
import { touchSettings, updateTouch } from '../input/touchsettings.js';
import { modButtonList } from '../input/modtouch.js';
import { TouchUi, quickMenu } from './touchui.js';
import { touchScreens } from './screens-touch.js';
import { mods } from '../mods/mods.js';

export function initTouch(app, host) {
  const ui = new TouchUi(app, host);
  app.touchUi = ui;
  let game = null;          // { mod, title, curated, buttons } for the game on

  const touch = new TouchControls(host, {
    engine: () => app.engine,
    smallText: (s, opt) => app.themeData?.smallText(s, opt),
    online: () => !!app.session,
    onMenu: () => app.openQuickMenu(),
    onChat: () => ui.openChat(),
    onConsole: () => ui.openConsole(),
    onState: (st) => ui.state(st),
    gesture: () => {
      const e = app.engine;
      if (!e?.running) return;
      e.mod._zhtml5_audio(1);
      // (a text box had the keyboard: Zandronum pauses a single-player game that loses it)
      if (document.activeElement !== e.canvas && !app.touchUi.root.contains(document.activeElement)) e.focus();
    },
    sound: (name) => app.uiSound?.(name),
    saveLayout: (layout) => updateTouch({ touchLayout: layout }),
    modButtons: () => app.touchModButtons(),
    // (a mouse on a touch screen: the controls step aside in Auto mode, as ShareDoom's)
    mouse: () => { if (touchSettings.touchControls === 'auto' && touch.active) touch.setActive(false); },
  });
  app.touch = touch;
  Object.assign(app.S, touchScreens(app));

  // A real mouse hides the controls in Auto mode; the next touch brings them back (touch.js).
  window.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && app.state === 'game' && touch.active && touchSettings.touchControls === 'auto') touch.setActive(false);
  }, { capture: true });

  /** The game's own buttons: its curated list (mods.json), then its KEYCONF actions (read once it runs). */
  app.touchModButtons = () => {
    if (!game || !app.engine?.running) return game ? { mod: game.mod, title: game.title, buttons: modButtonList(game.curated) } : null;
    if (!game.buttons) {
      let sections = [];
      try { sections = app.engine.keySections(); } catch { /* none */ }
      game.buttons = modButtonList(game.curated, sections);
    }
    return { mod: game.mod, title: game.title, buttons: game.buttons };
  };

  // ---- the quick menu ------------------------------------------------------------------------

  app.openQuickMenu = () => {
    if (app.state !== 'game' || !app.engine) return;
    app.quickMenuOpen = true;
    // single player pauses (Zandronum's pause); online it cannot
    app.quickPaused = !app.session && !(app.engine.touchStatus()?.[7]);
    app.engine.pagePause?.(true);           // (no engine pause picture under ours)
    if (app.quickPaused) app.engine.command('pause');
    touch.sink.release();
    document.body.classList.add('menu-open');
    app.menu.reset(quickMenu(app));
  };
  app.closeQuickMenu = () => {
    if (!app.quickMenuOpen) return;
    app.quickMenuOpen = false;
    document.body.classList.remove('menu-open');
    if (app.quickPaused && app.engine?.running && app.engine.touchStatus()?.[7]) app.engine.command('pause');
    app.engine?.pagePause?.(false);
    app.quickPaused = false;
    app.engine?.focus?.();
  };

  /** Move the controls: over the title, or over the running game (fromGame: back to the quick menu after). */
  app.editTouchLayout = (fromGame = false) => {
    if (fromGame) document.body.classList.remove('menu-open');
    touch.edit(() => {
      if (fromGame && app.quickMenuOpen) { document.body.classList.add('menu-open'); app.menu.reset(quickMenu(app)); }
      app.menu.render();
    });
  };
  window.addEventListener('keydown', (e) => {
    if (!touch.editing) return;
    if (e.code === 'Escape' || e.code === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); touch.closeEditor(); }
  }, { capture: true });

  // ---- games ---------------------------------------------------------------------------------

  let modList = [];
  mods.list().then((l) => { modList = l; }, () => {});
  /** The Recommended mod a game's files are (an online server's too), for its buttons. */
  const modOf = (files) => {
    const names = new Set((files || []).map((f) => String(f.name || f.file || '').toLowerCase()));
    for (const m of modList) {
      for (const v of m.versions || [m]) {
        if ((v.files || []).some((f) => names.has(f.name.toLowerCase()))) {
          const id = !m.versions || v === m.versions[0] ? m.id : `${m.id}${v.id}`;
          return { mod: id, title: m.title, curated: v.touch || m.touch || [] };
        }
      }
    }
    // a player's own WAD: its KEYCONF actions, kept under its SHA-1
    const own = (files || []).find((f) => f.sha1);
    return own ? { mod: own.sha1.slice(0, 32).toLowerCase(), title: own.title || own.name, curated: [] } : null;
  };

  return {
    /** Engine options touch adds to a game's start: the fullscreen HUD, only while touch plays. */
    engineOptions() {
      return touch.wanted() && touchSettings.touchHud === 'full' ? { transient: { screenblocks: 11 } } : {};
    },
    /** A game is starting with these files (library entries or bundled names). */
    starting(files) { game = modOf(files); },
    /** The game runs (single player: started; online: connected). */
    started() { touch.start(); },
    /** Back to the title. */
    ended() {
      touch.stop();
      ui.hide();
      if (app.quickMenuOpen) { app.quickMenuOpen = false; app.quickPaused = false; }
      if (touch.editing) touch.closeEditor();
      game = null;
    },
  };
}
