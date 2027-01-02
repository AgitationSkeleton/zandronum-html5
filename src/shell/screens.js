// The shell's screens (menu.js draws them). `app` supplies actions and state (main.js).
// Zandronum's own menus run inside a game; these are the front end around it.

import { IWADS, SKILLS, iwadById } from './catalog.js';
import { settings, update, THEMES, TITLE_IWADS } from './settings.js';
import { library, wotd } from '../wads/library.js';
import { fullscreen } from './fullscreen.js';
import { VERSION } from '../version.js';
import { mods } from '../mods/mods.js';
import { onlineScreens } from './screens-online.js';
import { localScreens, localAvailable } from './screens-local.js';
import { lanScreens } from './screens-lan.js';
import { roomScreens } from './lobby/rooms.js';
import { rendererFor } from '../engine/gpu.js';
import { downloadNotes, refreshStorage } from './mobile.js';
import { modMaps, modNames } from './modchoice.js';
import { mapLabel } from './mapnames.js';

const P = (text, extra = {}) => ({ type: 'para', text, ...extra });
const H = (label) => ({ type: 'heading', label, left: true });
const GAP = { type: 'gap' };
const mb = (n) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;

// The IWAD games a library IWAD can stand in for (Zandronum runs them all; Heretic and Hexen too).
const GAME_TITLES = { doom1: 'Doom Shareware', doom: 'Doom', doom2: 'Doom II', freedoom1: 'Freedoom: Phase 1',
  freedoom2: 'Freedoom: Phase 2', freedm: 'FreeDM', heretic: 'Heretic', hexen: 'Hexen' };
const DOOM1_GAMES = ['doom1', 'doom', 'freedoom1'];

export function screens(app) {
  const S = {};

  S.main = () => ({
    logo: true,
    big: true,
    items: [
      { type: 'action', label: 'Singleplayer', run: () => app.menu.push(S.singleplayer()) },
      { type: 'action', label: 'Multiplayer', run: () => app.menu.push(S.multiplayer()) },
      { type: 'action', label: 'Settings', run: () => app.menu.push(S.settings()) },
      { type: 'action', label: 'Credits', run: () => app.menu.push(S.credits()) },
    ],
  });

  // ---- single player ----------------------------------------------------------------------

  // A library IWAD as a game: its file is the library's, under its own name in the engine.
  const libraryIwad = (e) => ({
    id: 'lib:' + e.sha1, game: e.game, sha1: e.sha1, file: e.name.toLowerCase(), title: `${GAME_TITLES[e.game] || e.title} (your copy)`,
    theme: DOOM1_GAMES.includes(e.game) || e.game === 'doom2' ? 'doom' : 'freedoom',
    format: DOOM1_GAMES.includes(e.game) ? 'ExMy' : 'MAPxx',
    episodes: DOOM1_GAMES.includes(e.game) ? [1, 2, 3, 4].filter((n) => e.maps.includes(`E${n}M1`)).map((n) => ({ title: `Episode ${n}`, episode: n })) : [{ title: e.title }],
  });
  const iwadGames = () => [...IWADS, ...library.list({ kind: 'iwad' }).filter((e) => GAME_TITLES[e.game]).map(libraryIwad)];

  S.singleplayer = () => ({
    title: 'Singleplayer',
    items: () => [
      ...iwadGames().map((g) => ({ type: 'action', label: g.title, run: () => S.play(g) })),
      GAP,
      H('Recommended'),
      { type: 'action', label: 'LIMEWAR  by Vio', run: () => S.limewar() },
      ...modList.map((m) => ({ type: 'action', label: m.title, run: () => S.mod(m) })),
      GAP,
      { type: 'action', label: 'Wad of the Day', run: fetchWotd },
      { type: 'action', label: 'Your WADs', run: () => app.menu.push(S.addons()) },
    ],
  });

  // ---- the Wad of the Day (ShareDoom's) -----------------------------------------------------

  // Fetched again on every pick (library.js wotd), replacing the last. Played on the player's own
  // Doom II, else Freedoom: Phase 2; plain, or with Brutal Doom (its version and Doom Metal music, as
  // on its own screen) or Doom 4 Vanilla.
  const WOTD_MODS = ['brutal', 'd4v'];
  const wotdBase = () => iwadGames().find((g) => g.game === 'doom2') || iwadById('freedoom2');
  const wotdMod = () => (settings.wotdMod !== 'none' && modList.find((m) => m.id === settings.wotdMod)) || null;
  let wotdTicket = 0;
  const fetchWotd = () => {
    const ticket = ++wotdTicket;
    const wait = { title: 'Wad of the Day', items: [P('Fetching today\'s Wad of the Day...', { center: true })] };
    app.menu.push(wait);
    wotd.fetch().then((e) => {
      if (ticket !== wotdTicket || app.menu.screen !== wait) return;
      app.menu.pop();
      app.menu.push(S.wotd(e));
    }, (err) => {
      if (ticket !== wotdTicket || app.menu.screen !== wait) return;
      app.menu.pop();
      app.menu.push({ title: 'Wad of the Day', items: [P(err.text || err.message || String(err), { center: true })] });
    });
  };
  S.wotd = (e) => ({
    title: 'Wad of the Day',
    items: () => {
      const base = wotdMod(), parts = base && modParts(base, { levels: false });
      return [
        P(e.title, { center: true }),
        P(`by ${e.author}, on ${wotdBase().title}`, { center: true, color: 'gray' }),
        GAP,
        { type: 'action', label: 'Play', run: () => S.wotdPlay(e) },
        { type: 'choice', label: 'Mod', options: [['none', 'None'], ...modList.filter((m) => WOTD_MODS.includes(m.id)).map((m) => [m.id, m.title])],
          get: () => (wotdMod() ? settings.wotdMod : 'none'), set: (v) => update({ wotdMod: v }) },
        ...(parts ? [...parts.version(), ...parts.toggles()] : []),
        GAP,
        P('Check back daily for a fresh SLIGE-generated Megawad from soulsphere.org!', { center: true, color: 'gray' }),
      ];
    },
  });
  // (with a mod: downloaded first if need be; the day's WAD loads last, so its levels win over a mod's
  // own: D4V carries a MAP07)
  S.wotdPlay = (e) => {
    const g = wotdBase(), base = wotdMod();
    if (!base) return S.play(g, [e]);
    const p = modParts(base, { levels: false });
    return p.have(() => p.withExtras((f) => S.play(g, [...f.engine, ...f.mod, ...f.extras, e], p.prof)));
  };

  // A game: its episode (Doom 1 games), then the skill.
  // A mod's player classes (Brutal Doom's), asked first as Zandronum's New Game menu does: without one
  // Zandronum picks a class at random
  const chooseClass = (extra, then) => {
    if (!extra.classes?.length) return then(extra);
    return app.menu.push({
      title: 'Choose Class',
      items: extra.classes.map(([, name]) => ({ type: 'action', label: name, run: () => then({ ...extra, playerClass: name }) })),   // (Zandronum's playerclass is the display name)
    });
  };

  S.play = (g, files = [], extra0 = {}) => chooseClass(extra0, (extra) => {
    // (FreeDM: a skirmish against bots; its screen: Play, and the deathmatch extras)
    if (g.skirmish) {
      return app.menu.push({
        title: g.title,
        items: () => [
          { type: 'action', label: 'Play', run: () => withOn(dmFor(extra), (more) => app.startGame(g, { files: [...files, ...more], bots: 3, skill: 2, ...extra })) },
          ...dmFor(extra).map(extraToggle),
        ],
      });
    }
    const go = (ep) => app.menu.push(S.skill(g, { episode: ep?.episode || 1, ...(ep?.map ? { map: ep.map } : {}), files, ...extra }));
    if (g.episodes.length > 1) {
      return app.menu.push({
        titlePic: g.theme === 'doom' && !g.sha1 ? 'M_EPISOD' : null,
        title: 'Which Episode?',
        items: g.episodes.map((ep) => ({ type: 'action', label: ep.title, run: () => go(ep) })),
      });
    }
    return go(g.episodes[0]);
  });

  S.skill = (g, opts) => {
    const family = app.theme()?.name === 'doom' ? 'doom' : 'freedoom';
    return {
      titlePic: 'M_SKILL',
      title: 'Choose Skill Level',
      big: true,
      items: SKILLS.map((sk, i) => ({
        type: 'action', pic: sk.pic, label: sk[family],
        run: () => {
          update({ lastGame: { iwad: g.id, episode: (opts.episode || 1) - 1, skill: i } });
          app.startGame(g, { ...opts, skill: i });
        },
      })),
      selectIndex: settings.lastGame.skill,
    };
  };

  // The player's add-ons (PWADs, PK3s): pick one, then the IWAD to play it on.
  S.addons = () => ({
    title: 'Your WADs',
    items: () => {
      const mods = library.list().filter((e) => !e.mod && !e.wotd && (e.kind === 'pwad' || e.kind === 'pk3' || e.kind === 'deh'));
      return [
        ...mods.map((e) => ({ type: 'action', label: e.title.slice(0, 28), run: () => app.menu.push(S.playOn(e)) })),
        ...(mods.length ? [] : [P('No add-ons. Upload one in Manage WADs.', { center: true, color: 'gray' })]),
        GAP,
        { type: 'action', label: 'Manage WADs', run: () => app.menu.push(S.wads()) },
      ];
    },
  });

  S.playOn = (e) => ({
    title: e.title.slice(0, 24),
    items: () => {
      // a PWAD with Doom 1 levels needs a Doom 1 IWAD; MAPxx levels a Doom II one; PK3s: any
      const exmy = e.maps?.some((m) => m.startsWith('E')), mapxx = e.maps?.some((m) => m.startsWith('MAP'));
      const fits = (g) => (exmy ? g.format === 'ExMy' : mapxx ? g.format === 'MAPxx' : true)
        && !(g.id === 'doom1');      // (Zandronum refuses add-ons on the shareware)
      return [H('Play on'), ...iwadGames().filter(fits).map((g) => ({ type: 'action', label: g.title, run: () => S.play(g, [e]) }))];
    },
  });

  // ---- Recommended -------------------------------------------------------------------------

  let modList = [], lwExtras = [], dmExtras = [];
  mods.list().then((l) => { modList = l; app.menu.render(); }, (e) => console.warn('mods', e));
  mods.limewarExtras().then((l) => { lwExtras = l; }, () => {});
  mods.deathmatchExtras().then((l) => { dmExtras = l; }, () => {});
  // the deathmatch extras a game offers: not those the mod over it rules out (Brutal Doom: the skins)
  const dmFor = (extra) => dmExtras.filter((x) => !(extra?.noExtras || []).includes(x.id));
  const lwFor = (extra) => lwExtras.filter((x) => !(extra?.noExtras || []).includes(x.id));   // (Brutal Doom: not LIMEWAR's Extras)
  const extraToggle = (x) => ({ type: 'toggle', label: x.title, get: () => !!settings.modExtras[x.id], set: (v) => update({ modExtras: { ...settings.modExtras, [x.id]: v } }) });
  // the switched-on extras of a list, downloaded first (asked) if need be, then go(their files)
  const withOn = (list, go) => {
    const on = list.filter((x) => settings.modExtras[x.id]);
    const need = on.find((x) => mods.missing(x).length);
    if (need) return ask(need, () => withOn(list, go));
    return go(on.flatMap((x) => mods.files(x)));
  };

  // LIMEWAR (Vio's, the Zandronum version; ships with the page): deathmatch from LIME01 against three
  // of Zandronum's bots, on FreeDM, or the player's own Doom II when they have added it (then asked).
  // mods: files that go before it (Brutal Doom's).
  // Its screen: Play, and its Extras (Vio's extra sounds, sprites and sky: downloaded when first used).
  S.limewar = (before = [], extra = {}) => app.menu.push({
    title: 'LIMEWAR',
    items: () => [
      { type: 'action', label: 'Play', run: () => S.limewarPlay(before, extra) },
      ...[...lwFor(extra), ...dmFor(extra)].map(extraToggle),
    ],
  });
  S.limewarPlay = (before = [], extra0 = {}) => chooseClass(extra0, (extra) => {
    const bases = iwadGames().filter((g) => g.id === 'freedm' || g.game === 'doom2');
    // (LIMEWAR's Extras: its super shotgun frames give way to Freedoom's, keepIwad)
    const keep = () => [...lwFor(extra), ...dmFor(extra)].filter((x) => settings.modExtras[x.id]).flatMap((x) => x.keepIwad || []);
    // load order: Zandronum's own files a mod needs, LIMEWAR and its Extras, then the mod over them (its
    // art and sounds win: D4V's status bar faces, not LIMEWAR's), then the deathmatch extras
    const go = (g) => withOn(lwFor(extra), (lw) => withOn(dmFor(extra), (dm) => {
      const engine = before.filter((f) => f.engine), mod = before.filter((f) => !f.engine);
      return app.startGame(g, { files: [...engine, { file: 'limewar_zandro_v1.wad' }, ...lw, ...mod, ...dm], map: 'LIME01', bots: 3, skill: 2, keepIwad: keep(), ...extra });
    }));
    if (bases.length === 1) return go(bases[0]);
    return app.menu.push({
      title: 'LIMEWAR',
      items: [H('Play on'), ...bases.map((g) => ({ type: 'action', label: g.title, run: () => go(g) }))],
    });
  });

  // A Recommended mod: downloaded once (asked first), then played: Brutal Doom over a game of the
  // player's choosing (its episodes and skills), the others from their own title menus.
  // A mod with releases to choose from (Brutal Doom: Latest or v20b): the chosen one, as a mod of its
  // own (its files, its profile's claimed keys; the profile itself is shared)
  const release = (m) => {
    if (!m.versions) return m;
    const v = m.versions.find((x) => x.id === settings.modVersions[m.id]) || m.versions[0];
    // (a release's own levels and names: Brutal Doom v21's Brutal Deathmatch, Brutal Doom 64's names)
    return { ...m, id: v === m.versions[0] ? m.id : `${m.id}${v.id}`, files: v.files, version: v.version, profile: v.profile, classes: v.classes,
      maps: v.maps || m.maps, addMaps: v.addMaps || m.addMaps, mapNames: v.mapNames || m.mapNames };
  };
  // A mod's chosen release, its own config, and its optional add-ons (S.mod, S.wotd). levels: false
  // leaves out the add-ons with levels of their own (PSX Doom Maps: the Wad of the Day has its own).
  const modParts = (base, { levels = true } = {}) => {
    const m = release(base);
    // (its own config over the main one: Brutal Doom's binds and settings, profiles.js)
    const prof = { mod: base.id, ...(m.profile ? { profile: { name: base.id, ...m.profile } } : {}), ...(m.classes ? { classes: m.classes } : {}), ...(m.noExtras ? { noExtras: m.noExtras } : {}) };
    const extras = (m.extras || []).filter((x) => levels || !x.episodes);
    // (an extra switched on can rule others out: PSX Doom Maps and the Doom Metal music)
    const ruledOut = (x) => extras.some((y) => y !== x && settings.modExtras[y.id] && (y.disables || []).includes(x.id));
    const extrasOn = () => extras.filter((x) => settings.modExtras[x.id] && !ruledOut(x));
    // (switched-on extras come after the mod, so their music and the like win): then({ engine, mod, extras })
    const withExtras = (then) => {
      const need = extrasOn().find((x) => mods.missing(x).length);
      if (!need) return then({ engine: (m.engineFiles || []).map((n) => ({ engine: n })), mod: mods.files(m), extras: extrasOn().flatMap((x) => mods.files(x)) });
      return ask(need, () => withExtras(then));
    };
    // (the release is downloaded when it is first played: the version is chosen on the screen)
    const have = (then) => (mods.missing(m).length ? ask(m, then) : then());
    // a choice of releases (Brutal Doom: Latest or v20b); changed(): after a new one is chosen
    const version = (changed = () => {}) => (base.versions ? [{ type: 'choice', label: 'Version', options: base.versions.map((v) => [v.id, v.title]),
      get: () => (base.versions.find((v) => v.id === settings.modVersions[base.id]) || base.versions[0]).id,
      set: (v) => { update({ modVersions: { ...settings.modVersions, [base.id]: v } }); changed(); } }] : []);
    // optional add-ons (Brutal Doom: the Doom Metal music), downloaded when first used
    const toggles = () => extras.map((x) => ({ type: 'toggle', label: x.title, disabled: ruledOut(x),
      get: () => !!settings.modExtras[x.id] && !ruledOut(x), set: (v) => update({ modExtras: { ...settings.modExtras, [x.id]: v } }) }));
    return { m, prof, extrasOn, withExtras, have, version, toggles };
  };
  S.mod = (base) => {
    const { m, prof, extrasOn, withExtras: parts, have, version, toggles } = modParts(base);
    const withExtras = (then) => parts((p) => then([...p.engine, ...p.mod, ...p.extras]));
    // an extra with its own levels (PSX Doom Maps): only the games it runs on, and its episodes
    const levelsOn = () => extrasOn().find((x) => x.episodes);
    const play = () => {
      const files = mods.files(m);
      if (m.iwad) {
        const iwad = files.find((e) => e.name.toLowerCase() === m.iwad.toLowerCase());
        return app.startGame({ ...iwadById('freedoom2'), id: m.id, theme: 'doom' }, { iwad: { sha1: iwad.sha1, name: iwad.name }, files: files.filter((e) => e !== iwad), title: true });
      }
      // (the PSX TC: Freedoom: Phase 2, or the player's own Doom II; with one of them, no choice)
      const fits = (g) => (m.games ? m.games.includes(g.game || g.id) : m.bases.includes(g.format));
      const bases = () => {
        const lv = levelsOn();
        return iwadGames().filter((g) => fits(g) && (!lv || lv.games.includes(g.game || g.id)))
          .map((g) => (lv ? { ...g, skirmish: false, episodes: lv.episodes.map(([title, map]) => ({ title, map })) } : g));
      };
      if (bases().length === 1 && m.play === 'title' && !m.extras && !base.versions && !m.maps?.deathmatch) return app.startGame(bases()[0], { files, title: true, bareIwad: !!m.bareIwad, keepIwad: m.keepIwad, ...prof });
      return app.menu.push({
        title: m.title,
        items: () => [
          H('Play on'),
          // (a choice of releases: the screen comes back with the other one's files)
          ...(base.versions ? [...version(() => { app.menu.pop(); S.mod(base); }), GAP] : []),
          ...bases().map((g) => ({ type: 'action', label: g.title,
            run: () => have(() => withExtras((all) => (m.play === 'modifier' ? S.play(g, all, prof) : app.startGame(g, { files: all, title: true, bareIwad: !!m.bareIwad, keepIwad: m.keepIwad, ...prof })))) })),
          // (a modifier goes over LIMEWAR too)
          ...(m.play === 'modifier' && !levelsOn() ? [{ type: 'action', label: 'LIMEWAR  by Vio', run: () => have(() => withExtras((all) => S.limewar(all, prof))) }] : []),
          // (a mod with deathmatch levels of its own, Brutal Doom 64's: a skirmish against bots on them)
          ...(m.maps?.deathmatch?.length ? [GAP, H('Deathmatch with bots'), ...bases().map((g, _, all) => ({ type: 'action', label: all.length === 1 ? 'Deathmatch' : `Deathmatch: ${g.title}`,
            run: () => have(() => withExtras((files) => S.modDeathmatch(g, files, m, prof))) }))] : []),
          // optional add-ons (Brutal Doom: the Doom Metal music), downloaded when first used
          ...(m.extras?.length ? [GAP, ...toggles()] : []),
        ],
      });
    };
    if (base.versions || !mods.missing(m).length) return play();
    return ask(m, play);
  };
  // A skirmish on a mod's own deathmatch levels (Brutal Doom 64's Deathmatch episode), never its
  // campaign or title maps: the level, then Play against three bots, with the deathmatch extras
  const dmMap = {};
  S.modDeathmatch = (g, files, m, prof) => chooseClass(prof, (extra) => app.menu.push({
    title: `${m.title} Deathmatch`,
    items: () => {
      const maps = modMaps(m, 'dm') || [];
      const map = maps.includes(dmMap[m.id]) ? dmMap[m.id] : maps[0];
      const names = modNames(m, modList.find((x) => x.id === prof.mod));
      return [
        { type: 'dropdown', label: 'Map', options: maps.map((x) => [x, mapLabel(x, names)]), get: () => map, set: (v) => { dmMap[m.id] = v; app.menu.render(); } },
        { type: 'action', label: 'Play', run: () => withOn(dmFor(extra), (more) => app.startGame(g, { files: [...files, ...more], map, bots: 3, skill: 2,
          bareIwad: !!m.bareIwad, keepIwad: m.keepIwad, ...extra })) },
        ...dmFor(extra).map(extraToggle),
      ];
    },
  }));
  // Download a mod (or an extra) once, asked first with its size.
  const ask = (m, then) => {
    const size = mods.missing(m).reduce((n, f) => n + f.size, 0);
    // [mobile] the space it needs, and mobile data: warned, then asked (mobile.js)
    const note = downloadNotes(size);
    refreshStorage();
    return app.menu.push({
      title: m.title,
      items: [
        P(m.notes, { center: true }),
        P(`by ${m.author}${m.version ? `, ${m.version}` : ''}`, { center: true, color: 'gray' }),
        ...note.lines.map((t) => P(t, { center: true, color: note.tooBig || note.mobileData ? 'red' : 'gray' })),
        GAP,
        ...(note.tooBig ? [] : [{ type: 'action', label: note.mobileData ? `Download on mobile data (${mb(size)})` : `Download (${mb(size)}, once)`, run: () => { app.menu.pop(); download(m, then); } }]),
        { type: 'action', label: 'Cancel', run: () => app.menu.pop() },
      ],
    });
  };
  const download = (m, then) => {
    const st = { text: 'Starting...' };
    const screen = { title: m.title, items: () => [P(st.text, { center: true })] };
    app.menu.push(screen);
    mods.fetch(m, (done, total) => {
      const t = `Downloading: ${Math.floor((100 * done) / total)}% of ${mb(total)}`;
      if (t !== st.text) { st.text = t; if (app.menu.screen === screen) app.menu.render(); }
    }).then(() => {
      if (app.menu.screen !== screen) return;
      app.menu.pop();
      then();
    }, (e) => {
      if (app.menu.screen !== screen) return;
      app.menu.pop();
      app.menu.push({ title: m.title, items: [P(e.text || e.message || String(e), { center: true })] });
    });
  };

  // ---- multiplayer ------------------------------------------------------------------------

  // (the server list and joining: screens-online.js)
  const online = onlineScreens(app);
  // Online rooms first (lobby/rooms.js: Host a game, Find game, Join by code), then the server list;
  // LAN and Bluetooth games (screens-lan.js), then [split] Local multiplayer (screens-local.js, on
  // computers): at the end of the server list
  S.multiplayer = () => {
    const s = online.multiplayer(), list = s.items;
    s.items = () => [...S.roomItems(), GAP, H('Servers'), ...list(), GAP,
      { type: 'action', label: 'LAN', run: () => app.menu.push(S.lan('lan')) },
      { type: 'action', label: 'Bluetooth', run: () => app.menu.push(S.lan('bt')) },
      ...(localAvailable() ? [{ type: 'action', label: 'Local multiplayer', run: () => app.menu.push(S.local()) }] : [])];
    return s;
  };
  // (hosting offers the Singleplayer games and Recommended mods: their pieces from here)
  const X = { iwadGames, modList: () => modList, modParts, ask, extraToggle, withOn, lwFor, dmFor };
  app.X = X;                           // (tests: the setups' pieces)
  localScreens(app, S, iwadGames, X);   // (X: Local multiplayer's Mod choice, modchoice.js)
  lanScreens(app, S, X);
  roomScreens(app, S, X);      // (online rooms: the same games and mods as LAN hosting)
  S.server = online.server;

  // ---- WADs -------------------------------------------------------------------------------

  const task = async (title, fn) => {
    try { await fn(); } catch (e) { app.menu.push({ title, items: [P(e.text || e.message || String(e), { center: true })] }); }
  };
  S.wads = () => ({
    title: 'WADs',
    items: () => {
      const all = library.list().filter((e) => !e.wotd);     // (the Wad of the Day: its own entry, replaced daily)
      return [
        { type: 'action', label: 'Upload WAD / PK3', run: () => task('Upload', () => library.pickFile().then(() => app.menu.render())) },
        GAP,
        ...all.map((e) => ({ type: 'action', label: `${e.title.slice(0, 22)}  ${e.kind.toUpperCase()}  ${mb(e.size)}`, run: () => app.menu.push(S.wad(e)) })),
        ...(all.length ? [] : [P('Your WADs stay in this browser.', { center: true, color: 'gray' })]),
      ];
    },
  });
  S.wad = (e) => ({
    title: e.title.slice(0, 24),
    items: [
      P(`${e.name}, ${mb(e.size)}`, { center: true }),
      P(e.kind === 'iwad' ? `IWAD: ${GAME_TITLES[e.game] || 'unknown game'}` : e.kind === 'pk3' ? 'PK3 add-on' : e.kind === 'deh' ? 'DeHackEd patch' : `Add-on, ${e.maps.length} levels`, { center: true, color: 'gray' }),
      GAP,
      { type: 'action', label: 'Delete', run: () => task('Delete', async () => { await library.remove(e.sha1); app.menu.pop(); }) },
    ],
  });

  // ---- settings ---------------------------------------------------------------------------

  S.settings = () => ({
    title: 'Settings',
    items: () => [
      ...(fullscreen.supported ? [{ type: 'toggle', label: 'Fullscreen', get: () => fullscreen.on, set: (v) => fullscreen.set(v).then(() => app.menu.render()) }] : []),
      // (full screen holds the keyboard: Ctrl+W and the like go to the game, not the browser)
      ...(fullscreen.supported && navigator.keyboard?.lock ? [{ type: 'toggle', label: 'Full screen in games', get: () => settings.fullscreenGames, set: (v) => update({ fullscreenGames: v }) }] : []),
      // (Zandronum's renderer: the next game uses it; OpenGL draws mods made for it, e.g. coloured lighting)
      { type: 'choice', label: 'Renderer', options: [['auto', `Auto (${rendererFor('auto') === 'opengl' ? 'OpenGL' : 'software'})`], ['software', 'Software'], ['opengl', 'OpenGL']], get: () => settings.renderer,
        set: (v) => { update({ renderer: v }); if (app.engine) app.restartGame(); } },
      { type: 'choice', label: 'Menu look', options: THEMES.map((t) => [t, t === 'auto' ? 'Auto' : t === 'freedm' ? 'FreeDM' : t[0].toUpperCase() + t.slice(1)]),
        get: () => settings.theme, set: (v) => { update({ theme: v }); app.applyTheme(); } },
      { type: 'choice', label: 'Title', options: TITLE_IWADS.map((id) => [id, iwadById(id).title]), get: () => settings.titleIwad,
        set: (v) => { update({ titleIwad: v }); app.applyTheme(); } },
      // (Freedoom's levels with the shareware's art, sounds, music and text)
      { type: 'toggle', label: 'Doom 1 look', get: () => settings.doom1Overlay, set: (v) => { update({ doom1Overlay: v }); app.applyTheme(); } },
      { type: 'toggle', label: 'Menu sounds', get: () => settings.uiSounds, set: (v) => update({ uiSounds: v }) },
      { type: 'action', label: 'Touch controls', run: () => app.menu.push(S.touch()) },     // (screens-touch.js)
      { type: 'action', label: 'Performance', run: () => app.menu.push(S.performance()) },
      { type: 'action', label: 'App', run: () => app.menu.push(S.app()) },
      GAP,
      { type: 'action', label: 'Gamepad', run: () => app.menu.push(S.gamepad()) },
      { type: 'action', label: 'WADs', run: () => app.menu.push(S.wads()) },
      P('Controls, sound and game options: the in-game Options menu.', { center: true, color: 'gray' }),
    ],
  });

  // [pads] Settings > Gamepad: the sticks (the shell's); the buttons are Zandronum's binds (its
  // Customize Controls), the defaults webjoystick.cpp's
  S.gamepad = () => ({
    title: 'Gamepad',
    items: () => [
      { type: 'choice', label: 'Layout', options: [['auto', 'Auto'], ['standard', 'Xbox / standard'], ['nintendo', 'Nintendo (by label)']],
        get: () => settings.padType, set: (v) => update({ padType: v }) },
      { type: 'slider', label: 'Turn speed', min: 1, max: 10, get: () => settings.padTurn, set: (v) => update({ padTurn: v }) },
      { type: 'slider', label: 'Look speed', min: 1, max: 10, get: () => settings.padLook, set: (v) => update({ padLook: v }) },
      { type: 'slider', label: 'Stick dead zone', min: 0, max: 10, get: () => settings.padDeadzone, set: (v) => update({ padDeadzone: v }) },
      { type: 'toggle', label: 'Look up/down with right stick', get: () => settings.padLookStick, set: (v) => update({ padLookStick: v }) },
      { type: 'toggle', label: 'Invert look', get: () => settings.padInvertY, set: (v) => update({ padInvertY: v }) },
      GAP,
      { type: 'action', label: settings.padResetBinds ? 'Buttons reset at the next game' : 'Reset gamepad buttons',
        run: () => { update({ padResetBinds: true }); app.menu.render(); } },
      GAP,
      P('RT fire, A/X/R3 use, LT use and run, L3 always run, LB/Y and RB/B weapons, D-pad weapon pairs, Back map, Start menu. Nintendo pads: A use, B run, Y/X weapons.', { color: 'gray' }),
      P('Change buttons in game: Options > Customize Controls.', { color: 'gray' }),
      GAP,
      { type: 'action', label: 'Test gamepads', run: () => app.menu.push(S.padTest()) },
    ],
  });

  // What the browser reports for each pad, live: its name, mapping, buttons held and stick axes
  // (a pad without the standard mapping has its own order; this shows it)
  S.padTest = () => {
    const screen = {
      title: 'Test Gamepads',
      page: true,
      padFree: true,
      items: () => {
        const pads = navigator.getGamepads ? [...navigator.getGamepads()].filter(Boolean) : [];
        if (!pads.length) return [P('No gamepad. Press a button on it.', { center: true, color: 'gray' })];
        const tip = P('Start or Esc to leave.', { center: true, color: 'gray' });
        return pads.flatMap((p) => [
          P(`${p.index + 1}: ${p.id}`),
          P(`Mapping: ${p.mapping || 'none'}, ${p.buttons.length} buttons, ${p.axes.length} axes`, { color: 'gray' }),
          P(`Held: ${p.buttons.map((b, i) => (b.pressed || b.value > 0.5 ? i : -1)).filter((i) => i >= 0).join(' ') || 'none'}`, { color: 'gold' }),
          P(`Axes: ${p.axes.map((v, i) => `${i} ${v >= 0 ? '+' : ''}${v.toFixed(2)}`).join('  ')}`, { color: 'gold' }),
          GAP,
        ]).concat(tip);
      },
    };
    const tick = setInterval(() => { if (app.menu.screen === screen) app.menu.render(); else if (!app.menu.stack.includes(screen)) clearInterval(tick); }, 150);
    return screen;
  };

  // ---- credits ----------------------------------------------------------------------------

  S.credits = () => ({
    title: 'Credits', page: true,
    items: [
      H('Zandronum'),
      P('The Zandronum Development Team, from Skulltag by Carnevil and ZDoom by Randy Heit and the ZDoom team.'),
      P('zandronum.com', { color: 'gray' }),
      H('Doom'),
      P('Doom by id Software. The shareware episode is free to share.'),
      H('Freedoom and FreeDM'),
      P('The Freedoom project. BSD licence. freedoom.github.io', { color: 'gray' }),
      H('Wad of the Day'),
      P('A new SLIGE megawad every day by Simon Howard; SLIGE by David M. Chess.'),
      P('Public domain. soulsphere.org', { color: 'gray' }),
      H('LIMEWAR'),
      P('By Vio. Music: remixes and covers by SilentZorah (ZoraSoft.net).'),
      H('This page'),
      P(`Zandronum HTML5 ${VERSION} by Vio. Menus from ShareDoom. OpenGL through gl4es by ptitSeb.`),
      P('Source: github.com/AgitationSkeleton/zandronum-html5', { color: 'gray' }),
    ],
  });

  return S;
}
