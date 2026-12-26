<p align="center">
  <img src="docs/media/zandronum-title@2x.png" alt="Zandronum HTML5" width="660">
</p>

<p align="center">Zandronum, the multiplayer Doom port, in the browser.</p>

<p align="center"><a href="https://zandronum.viosarcade.xyz"><b>Play at zandronum.viosarcade.xyz</b></a> · <a href="../../releases/latest">Downloads</a></p>

Zandronum HTML5 runs Zandronum 3.2.1 and 3.3 as WebAssembly, with Doom-styled menus around them.
It plays on real Zandronum servers, has splitscreen for up to 4 players, gamepad and touch
controls, and installs on PC and Android.

![Freedoom: Phase 2](docs/media/play-freedoom2.png)

## Play

- **Bundled:** Doom Shareware, Freedoom: Phase 1 and 2, FreeDM, and LIMEWAR by Vio (deathmatch
  against 3 bots, with its optional Extras).
- **Your own WADs:** add Doom, Doom II, Final Doom or any PWAD or PK3 under Settings > WADs.
  They stay in the browser and are never uploaded.
- **Doom 1 look:** plays Freedoom with the shareware's sprites, sounds, menus and music, built
  at load time from the unmodified doom1.wad. On by default; Settings turns it off.
- **Recommended mods:** Brutal Doom, Doom 4 Vanilla, PSX Doom TC and Mega Man 8-Bit Deathmatch,
  downloaded when first picked and kept in the browser. They are not part of this repository:
  the page fetches them from their host.
- **Wad of the Day:** a fresh SLIGE-generated megawad from soulsphere.org every day, played plain
  or with Brutal Doom or Doom 4 Vanilla, on Freedoom: Phase 2 or your own Doom II.
- **Renderers:** software or OpenGL (WebGL through gl4es), at any aspect ratio.

<p>
  <img src="docs/media/menu-main.png" width="49%" alt="Main menu">
  <img src="docs/media/menu-singleplayer.png" width="49%" alt="Singleplayer">
</p>
<p>
  <img src="docs/media/play-limewar.png" width="49%" alt="LIMEWAR">
  <img src="docs/media/play-freedm.png" width="49%" alt="FreeDM">
</p>

## Multiplayer

- **Servers:** Multiplayer lists the servers the relay knows, with players, ping and the files
  each needs. The page picks the 3.2.1 or 3.3 engine to match the server. Missing PWADs that the
  page knows are downloaded; your own files are matched by MD5, as Zandronum servers require.
- **The relay:** browsers can't send UDP, so the game's packets go over a WebSocket to a small
  relay (`relay/`), which talks to the servers. The apps connect straight over UDP.
- **LAN and Bluetooth (apps):** Multiplayer > LAN or Bluetooth: host a game on your Wi-Fi or
  for nearby devices, with any of the games and Recommended mods, or find one and join. The
  host's app runs the Zandronum server. See [docs/LINK.md](docs/LINK.md).
- **Splitscreen:** Multiplayer > Local multiplayer: 2 to 4 players on one screen, each with a
  gamepad or keyboard and mouse, in co-op, survival, deathmatch, team deathmatch or last man
  standing, with bots. Splitscreen players
  can also join a server together.

## Install

- **Web:** your browser's Install / Add to Home Screen (Settings > App). On iPhone and iPad:
  Safari, Share, Add to Home Screen. Once installed, single player works offline.
- **Windows, macOS, Linux:** the desktop app from the [releases page](../../releases/latest).
  The Windows installer and the AppImage update themselves.
- **Android:** the APK from the releases page. The app tells you when a new version is out.

## Controls

- **Keyboard and mouse:** Zandronum's own: WASD to move, the mouse to turn and look, left click
  to fire, right click for alt fire, E to use, Space to jump, Ctrl to crouch, Shift to run, R to
  reload, 1-0 or the wheel for weapons, Enter for the automap, Tab for scores, T to chat, Esc for
  the menu. Everything can be rebound in Zandronum's Options.
- **Gamepad:** ShareDoom's layout. Sticks move and turn, RT fires, A, X or R3 use, LT is use and
  run, L3 toggles always run, LB/Y and RB/B pick the previous and next weapon, the D-pad picks
  weapon pairs, Back opens the automap, Start the menu. Nintendo-style pads follow their button
  labels. Settings > Gamepad has look speed, dead zone, up/down look and a pad tester.
- **Touch:** two sticks, with fire, alt fire, use, jump and crouch buttons and a weapon picker;
  more buttons, a layout editor, optional vertical aim, and extra buttons for mods that need them.

## Building

You need [emsdk](https://emscripten.org/docs/getting_started/downloads.html) (7.0.3, as in CI),
CMake, Ninja, a native C/C++ compiler and Python 3.13 or later.

```
sh tools/build_engine.sh Release                    # dist/engine/ (3.2.1) and dist/engine33/ (3.3), emsdk_env.sh sourced
powershell -ExecutionPolicy Bypass -File tools/build_engine.ps1 [-Version 3.3]   # the same on Windows
python tools/build_site.py                          # build/site/: what Pages and the apps ship
python -m http.server 8000                          # the repository's own page at http://localhost:8000
```

- **Desktop app** (Electron): `client/`, see [client/README.md](client/README.md).
- **Android app** (Capacitor): `mobile/`, see [mobile/README.md](mobile/README.md).
- **Server** (Cloudflare Worker, the mods' pass-through and the website's domain): `server/`, see
  [server/README.md](server/README.md).
- **Relay** (Node, no packages): `relay/`, see [relay/README.md](relay/README.md). It explains how
  to run a relay of your own that reaches any server.
- **Releases:** pushing a `v*` tag builds every app and publishes a release
  (`.github/workflows/app.yml`); `pages.yml` deploys the website.
- **Tests:** headless browser checks in `tools/verify/` (Playwright).

The engines are Zandronum's sources (`engine/`: 3.2.1, `engine33/`: 3.3-alpha r260925-2352) with
the browser port in `engine/src/web/` and `engine33/src/web/`; the menus and the rest of the page
are in `src/`.

## Credits

- **Zandronum** by the Zandronum Development Team ([zandronum.com](https://zandronum.com)), from
  Skulltag by Carnevil and the Skulltag team, and ZDoom and GZDoom by Randy Heit, Christoph
  Oelckers and the ZDoom team.
- **Doom** by id Software. Doom Shareware (doom1.wad) is included unmodified, as its license allows.
- **Freedoom and FreeDM** by the [Freedoom project](https://freedoom.github.io), BSD license.
- **LIMEWAR** by Vio. Music: remixes and covers by SilentZorah ([ZoraSoft.net](https://zorasoft.net)).
- **gl4es** by ptitSeb (Sebastien Chevalier) and contributors, MIT license: OpenGL on WebGL.
- **Menus** from ShareDoom by Vio.
- **Recommended mods**, not included, fetched from their host when picked:
  [Brutal Doom](https://www.moddb.com/mods/brutal-doom) by Sgt. Mark IV,
  [Doom 4 Vanilla](https://www.moddb.com/mods/doom-4-vanilla) by Noiser,
  [PSX Doom TC](https://www.doomworld.com/psxdoom/) by the PSX Doom TC team,
  [Mega Man 8-Bit Deathmatch](https://cutstuff.net/mm8bdm/) by the MM8BDM team, and the Doom
  Metal music, 150 Skins and Quake III announcer packs by their authors.
- **Wad of the Day:** a new [SLIGE](https://soulsphere.org/hacks/slige/) megawad every day by Simon
  Howard; SLIGE by David M. Chess. Public domain, fetched from soulsphere.org.

## License

Zandronum HTML5 is made by Vio. Its own code outside the engines (the menus, relay, server,
apps and tools) is licensed under the GNU GPL version 3 (`LICENSE`). The engines in `engine/` and
`engine33/`, including their web layer, keep Zandronum's terms (`engine/LICENSE.txt`,
`engine/README.md`):

- Zandronum's own code is under its 4-clause license, based on the Sleepycat License with the
  "no endorsement" clause of the BSD license. Any distribution must say where to get the complete
  source code: this repository.
- Code that Zandronum takes from ZDoom, Doom and Build keeps its own terms, which the source files
  carry: notably the Doom Source License (`engine/docs/doomlic.txt`) and the Build license
  (`engine/docs/BUILDLIC.TXT`), which allow only free, non-commercial distribution. The built game
  is therefore free to share but not to sell.
- The game data in `wads/` keeps its own licenses (see Credits).
