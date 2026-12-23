// Phones and tablets (docs/research/mobile.md §2-§4): how big the engine draws (Light video, stepping
// down by itself when frames run slow), the frame rate (60 on 120 Hz screens, or 35 to save battery),
// the screen kept on during a game, full screen and landscape on the tap that starts one, sound
// brought back after a call or a switch away, a single-player game paused while the page is hidden,
// WebGL lost (a message instead of a black screen), iOS's pinch zoom, and the size, space and
// mobile-data notes before a big download (warn and ask).
//
// The iPhone's silent switch: as ShareDoom, nothing is done about it (Web Audio follows the switch).

import { touchSettings } from '../input/touchsettings.js';
import { gpuInfo } from '../engine/gpu.js';
import { fullscreen } from './fullscreen.js';
import { native, isAndroidApp } from '../offline/native.js';
import { nativeUdp } from '../net/direct.js';

const WIDTH = { full: 0, light: 960, lowest: 640 };
const STEPS = ['full', 'light', 'lowest'];

/** Online straight to servers: the apps (their own UDP: src/net/direct.js), unless set to the relay. */
export const useDirectUdp = () => touchSettings.onlineDirect !== false && !!nativeUdp();

/** A phone or tablet: a touch screen as the main pointer, or a mobile browser. */
export const isMobile = () => matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
const installed = () => matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || navigator.standalone === true || native();

/** The quality a game starts at: the setting, or Auto's (Light on phones and software WebGL). */
export function startQuality() {
  const q = touchSettings.videoQuality;
  if (q !== 'auto') return q;
  return isMobile() || gpuInfo().software ? 'light' : 'full';
}

export function initMobile(app) {
  let wake = null, quality = 'full', slowSince = 0, fastSince = 0, samples = [], refresh = 60;

  // (iOS ignores user-scalable=no: no pinch zoom of the page in a game)
  for (const ev of ['gesturestart', 'gesturechange']) document.addEventListener(ev, (e) => { if (app.state === 'game') e.preventDefault(); }, { passive: false });

  // the screen's refresh rate, measured once (frame cap Auto: 60 on faster screens)
  measureRefresh().then((hz) => { refresh = hz; apply(); });

  const keepOn = async () => {
    const want = app.state === 'game' && touchSettings.keepScreenOn && document.visibilityState === 'visible';
    if (want && !wake && navigator.wakeLock) {
      try { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } catch { wake = null; }
    } else if (!want && wake) { try { await wake.release(); } catch { /* gone */ } wake = null; }
  };

  // the engine's draw size and frame rate, from the settings (and Auto's step)
  function apply() {
    const e = app.engine;
    if (!e?.running) return;
    if (touchSettings.videoQuality !== 'auto') quality = touchSettings.videoQuality;
    e.setMaxWidth?.(WIDTH[quality] || 0);
    const fr = touchSettings.frameRate;
    const n = fr === '35' ? Math.max(1, Math.round(refresh / 35)) : fr === '60' || fr === 'auto' ? Math.max(1, Math.round(refresh / 60)) : 1;
    e.frameCap?.(n);
  }

  // Auto: a step down (Full, Light, Lowest) when frames stay slow, a step back after a long while fast
  setInterval(() => {
    const e = app.engine;
    if (!e?.running || app.state !== 'game' || touchSettings.videoQuality !== 'auto' || document.hidden) { samples = []; return; }
    samples.push(e.frameMs());
    if (samples.length > 10) samples.shift();
    if (samples.length < 10) return;
    const med = [...samples].sort((a, b) => a - b)[5];
    const now = performance.now(), i = STEPS.indexOf(quality);
    if (med > 12) { fastSince = 0; slowSince ||= now; if (now - slowSince > 5000 && i < STEPS.length - 1) { quality = STEPS[i + 1]; slowSince = 0; samples = []; apply(); } }
    else if (med < 5) { slowSince = 0; fastSince ||= now; if (now - fastSince > 30000 && i > STEPS.indexOf(startQuality())) { quality = STEPS[i - 1]; fastSince = 0; samples = []; apply(); } }
    else { slowSince = 0; fastSince = 0; }
  }, 500);

  document.addEventListener('visibilitychange', () => {
    keepOn();
    const e = app.engine;
    if (!e?.running || app.state !== 'game') return;
    if (document.hidden) {
      // a phone: a single-player game waits (the quick menu over it); online it cannot
      if (!app.session && isMobile() && !app.quickMenuOpen) app.openQuickMenu?.();
    } else {
      e.mod._zhtml5_audio(1);            // (iOS: sound after a call or Siri)
    }
  });

  // Android's back gesture (the app, Capacitor's App plugin): Zandronum's own menu goes back a step
  // (Esc), a game opens the quick menu or closes it, the shell's menus go back, and on the main menu
  // the app goes to the background (never quits mid-game)
  const App = isAndroidApp() && window.Capacitor?.Plugins?.App;
  App?.addListener?.('backButton', () => {
    const e = app.engine;
    const st = e?.running ? e.touchStatus() : null;
    if (app.state === 'game' && !app.quickMenuOpen) {
      if (st && (st[2] || st[4] === 1 || st[6])) e.pressKey('Escape');      // (its menu, console or chat line)
      else app.openQuickMenu?.();
    } else if (app.quickMenuOpen && app.menu.stack.length <= 1) app.closeQuickMenu();
    else if (app.menu.stack.length > 1) app.menu.pop();
    else App.minimizeApp?.();
  });

  // the quick menu's line online: the ping (the server's measure) and the way to the server
  app.netLine = () => {
    const ping = app.engine?.running ? app.engine.touchStatus()?.[29] : null;
    const via = app.session?.transport === 'direct' ? 'direct' : 'through the relay';
    return [`Ping ${ping ?? '?'} ms, ${via}.`, app.netNote, 'The game goes on while this menu is open.'].filter(Boolean).join(' ');
  };

  return {
    /** Inside the tap that starts a game (before any await): full screen and landscape on phones. */
    gameStarting() {
      quality = startQuality();
      if (!isMobile() || installed()) { lockLandscape(); return; }
      if (fullscreen.supported && !fullscreen.on) { app.autoFullscreen = true; fullscreen.set(true).then(lockLandscape); } else lockLandscape();
    },
    /** Engine options for a game's start. */
    engineOptions() { return { maxWidth: WIDTH[quality] || 0 }; },
    /** The game runs. */
    started() {
      apply();
      keepOn();
      const c = app.engine?.canvas;
      c?.addEventListener('webglcontextlost', (ev) => {
        ev.preventDefault();
        app.quitToTitle?.('The graphics were reset by the device (it ran short of memory, or the app was in the background). Start the game again; Settings > Renderer > Software uses less.');
      }, { once: true });
    },
    ended() {
      keepOn();
      try { screen.orientation?.unlock?.(); } catch { /* not locked */ }
    },
    apply,
  };
}

function lockLandscape() {
  try { screen.orientation?.lock?.('landscape')?.catch?.(() => {}); } catch { /* not here */ }
}

function measureRefresh() {
  return new Promise((resolve) => {
    const t = [];
    const step = (now) => {
      t.push(now);
      if (t.length < 30) { requestAnimationFrame(step); return; }
      const d = t.slice(1).map((v, i) => v - t[i]).sort((a, b) => a - b);
      const ms = d[d.length >> 1];
      resolve(ms > 0 ? Math.round(1000 / ms) : 60);
    };
    requestAnimationFrame(step);
  });
}

// ---- big downloads -------------------------------------------------------------------------------

let estimate = null;
export function refreshStorage() {
  navigator.storage?.estimate?.().then((e) => { estimate = e; }, () => {});
}
refreshStorage();

/** On mobile data (Chrome says; Safari never does), or asked to save data. */
export function onMobileData() {
  const c = navigator.connection;
  return !!c && (c.type === 'cellular' || c.saveData === true);
}

/**
 * Notes before downloading size bytes: { lines: [text], mobileData, tooBig }. tooBig: it cannot fit
 * in the space the browser gives this site (then the download is refused before it starts).
 */
export function downloadNotes(size) {
  const lines = [];
  const mb = (n) => `${Math.round(n / 1048576)} MB`;
  let tooBig = false;
  if (estimate?.quota) {
    const free = Math.max(0, estimate.quota - (estimate.usage || 0));
    if (size > free) { tooBig = true; lines.push(`Not enough space: it needs ${mb(size)}, about ${mb(free)} is free for this site.`); }
    else if (isMobile()) lines.push(`About ${mb(free)} free for this site.`);
  }
  const mobileData = onMobileData();
  if (mobileData) lines.push(`You are on mobile data: this downloads ${mb(size)}.`);
  if (isMobile() && /iPhone|iPad|iPod/.test(navigator.userAgent) && !installed()) lines.push('On iPhone, add this page to your Home Screen first: files kept in Safari are not there in the Home Screen app, and Safari deletes them after a week unused.');
  return { lines, mobileData, tooBig };
}
