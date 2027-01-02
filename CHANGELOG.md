# Changelog

## v1.0.9

### New
- **Mods on the Doom shareware** in Local, LAN and online games: Brutal Doom and Doom 4 Vanilla, as in Singleplayer.
- **Level names** in every map list: "E1M1 - Hangar", "MAP01 - Entryway", Freedoom's own names, and the mods'.
- **Every level of a mod** to pick: all 90 of the PSX Doom TC's (with its episodes), LIMEWAR's extra levels, and Brutal Doom's deathmatch levels.

### Fixes
- Game, mod and level names are no longer cut off in the setup screens.
- An online room's Rules fit on one screen, by category.

## v1.0.8

### New
- **Online rooms with room codes** (Multiplayer > Host a game, Find game, Join by code), on Zandronum's own netcode: host a game from your browser or app and share its code or invite link; up to 16 players. ShareDoom's lobby: players, chat, the game's settings (Zandronum's modes, limits, lives, teams, bots and rules), Ready and Start. Play the bundled games or a Recommended mod (the others download it first); join a game under way; public, password or invite-only rooms.

### Fixes
- Brutal Doom 64 plays its own music on every level (its music file was missing, so levels kept the last track).
- Switching a mod between its versions no longer downloads a file they share again.

## v1.0.7

### New
- Brutal Doom 64 in the Recommended mods, with its own keys and settings and a Version choice (the latest, or the first available). Its Deathmatch maps can be played with bots in Singleplayer, and in Local and LAN games; deathmatch offers only those.

### Fixes
- Brightness, gamma and contrast now work with the OpenGL renderer (they did nothing there before), so dark mods like the PSX Doom TC can be brightened as with the software renderer.
- Title maps are never offered as a level to pick.

## v1.0.6

### New
- Local multiplayer (splitscreen) now has a Mod choice: Brutal Doom (with its version and Doom Metal music), Doom 4 Vanilla or the PSX Doom TC, downloaded first if needed. Each player gets the mod's own keys, as in Singleplayer.

### Fixes
- Hosting a LAN or Bluetooth game with Brutal Doom now uses Brutal Doom's own keys for the host.

## v1.0.5

### New
- LAN and Bluetooth games in the apps (Multiplayer > LAN / Bluetooth): host a game on your own device and play with people nearby, no internet needed. Pick the game, a Recommended mod (Brutal Doom with its version and Doom Metal music, Doom 4 Vanilla, the PSX Doom TC), the mode, map and bots, with an optional password. Others see it under Find game and join without a code, before or after it starts. It runs on Zandronum's own netcode. Recommended mods download by themselves; a WAD you added yourself has to be added by each player. On the website these tabs link to the apps.

### Fixes
- The Android app can join servers again. It also waits longer for a server while it loads a big mod, and uses the relay by itself when the network blocks its direct connection.

## v1.0.4

### New
- Wad of the Day (Singleplayer, above Your WADs): a fresh SLIGE-generated megawad from soulsphere.org every day, as in ShareDoom. Play it plain or with Brutal Doom (with its version and Doom Metal music) or Doom 4 Vanilla, on Freedoom: Phase 2, or on Doom II if you have added it.

## v1.0.3

### Fixes
- Brutal Doom's own keys work from the very first game: G throws a grenade (it dropped the weapon), and Q, R and F do what the mod says. Keys you bound yourself still win, and the mod's keys stay out of other games.
- No more thin lines (often yellow) down the sides of the status bar on some window sizes.

## v1.0.2

### Touch controls
- They now match ShareDoom's: the same buttons in the same places, with the two sticks, Fire, Map and Menu shown by default. Jump, Crouch, Use and the weapon arrows can be switched back on.
- The weapon picker looks and works like ShareDoom's: tap the middle of the status bar. Each weapon is shown as you hold it, greyed out when you don't have it or are out of ammo.
- Auto use: doors and switches in front of you open by themselves (Settings > Touch controls > Auto use).
- One finger pans the automap and two fingers zoom it.
- The pause menu, the death screen and the editor for moving the controls are ShareDoom's too.

## v1.0.1

### Fixes
- Brutal Doom, Doom 4 Vanilla and the other Recommended mods no longer play Freedoom's jump and "oof" sounds. Doom's own IWADs have none, and neither do these mods.

## v1.0.0

The first public release. Play in the browser at https://zandronum.viosarcade.xyz, or install one of the apps below.

### Play
- Zandronum 3.2.1 and 3.3 as WebAssembly, filling the window at any aspect ratio.
- Bundled: Doom Shareware, Freedoom: Phase 1 and 2, FreeDM, and LIMEWAR by Vio (deathmatch against 3 bots, with its Extras).
- Add your own IWADs, PWADs and PK3s. They never leave your device.
- Doom 1 look: Freedoom with the shareware's sprites, sounds, menus and music (on by default).
- Recommended mods: Brutal Doom, Doom 4 Vanilla, PSX Doom TC and Mega Man 8-Bit Deathmatch, downloaded when first picked.
- Software or OpenGL renderer.

### Multiplayer
- A server list with players, ping and the files each server needs; missing files the page knows are downloaded.
- The page picks the 3.2.1 or 3.3 engine to match each server.
- Browsers play through a WebSocket relay; the desktop and Android apps connect straight over UDP.
- Splitscreen for 2 to 4 players with bots, in co-op, survival, deathmatch, team deathmatch or last man standing. Splitscreen players can join a server together.

### Controls
- Zandronum's keyboard and mouse controls, all rebindable.
- Gamepads with ShareDoom's layout, up to 4 for splitscreen; Nintendo-style pads follow their labels.
- Touch controls: two sticks, a weapon picker, a layout editor and extra buttons for mods.
