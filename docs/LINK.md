# LAN and Bluetooth games

Zandronum HTML5 hosts and joins games over the local network (Wi-Fi or wired LAN) and over
Bluetooth, without the internet. It works only in the apps (desktop, Android): a web page can
neither listen for connections nor search the network. On the website, Multiplayer's LAN and
Bluetooth items say so and link to the apps.

The connection layer is ShareDoom's and ShareQuake's (the same stream protocol, native layer,
desktop helpers and Android plugin, with Zandronum's own port, beacon prefix and Bluetooth UUID).
What runs over it differs: the game is Zandronum's own netcode, a real Zandronum server in the
host's page, not ShareDoom's room server.

## How it works

- **The host's page** runs a small room (`src/net/lanroom.js`: the lobby) and, once the host
  presses Start, Zandronum's own server (`src/net/local.js`: the engine with `-host`, as Local
  multiplayer uses it). The host plays on it as an ordinary client, a seat in the same page.
- **Joiners** find the room (`src/net/link.js` `scanRooms`), check their files against the host's,
  join the room's lobby, and when the game starts join the server with an ordinary client
  (`src/net/online.js` `connect()`), whose datagrams go through the room's socket instead of the
  relay: everything the shell does for a server (connecting, loading, failures and the engine's own
  file report) is the same.
- **Datagrams.** Each joiner has a virtual address, `10.77.1.n:10667` (the server is
  `10.77.0.1:10666`, the host's seat `10.77.0.2:10667`). The server's datagrams to a joiner's
  address go down that joiner's room socket; what the joiner's engine sends comes up it into the
  server (`local.js` `peers` and `session.deliver`). The datagrams are the engine's own bytes.
- **Joining a running game.** Before Start, joiners wait in the lobby. Start lets everyone in the
  lobby into the game; anyone who finds the room later goes straight in.
- **Leaving.** The host leaving closes the room (and the server): every joiner is told the host
  left. A joiner leaving sends the engine's disconnect, then closes the room socket.

## Files

The host names every file the game loads, in load order, with its MD5 and where it comes from:
bundled with the page (`b`), a catalog mod from `mods.json` (`c`, its id), or the host's own upload
(`o`). The joiner's room page matches them as a server's PWADs are matched (`online.js`
`filesFor`, the IWAD by name with the Freedoom stand-in rule): bundled files are always there,
catalog files are fetched through our server first ("Download and join"), and a file of the host's
own is never sent between devices: the page names the files the joiner needs. No WAD ever goes
over the link.

Network games load the release files only, as online play does: the plain IWAD (no Doom 1 look,
no generated WADs).

## The room protocol (one WebSocket per joiner, path `/room`)

    text, JSON:  joiner -> host  {t: 'hello', v: 1, name, password}   {t: 'chat', text}
                 host -> joiner  {t: 'welcome', id, room}   {t: 'state', room}   {t: 'start'}
                                 {t: 'chat', from, text}    {t: 'bye', reason}   (then it closes)
    binary:      Zandronum datagrams, both ways (once welcomed; to the server once started)

`room` is `{name, host, players: [{id, name, host?}], max, password (bool), started, game}`. Bye
reasons: `password` (wrong password), `full`, `host-left`, `closed`. `GET /info` answers the room
(the same object) without joining, for the joiner's file check.

`game` is `{title, mod, iwad: {name, md5?, s}, pwads: [{name, md5, s, id?}], mode, map}`.

### The advert

The room as lists show it, at most 1200 bytes (the LAN beacon carries it; Bluetooth answers INFO
with it): `{v: 1, code, name, host, players (a count), max, password, started, game}`. `code` is a
random id, which the page uses to hide its own room from Find. If the game's file list makes the
advert too long it is left out (the room page asks `GET /info` anyway).

## The stream protocol (page to page, over any native connection)

Every native connection is a byte stream. Both ends cut it into frames:

    [u32 LE n][u16 LE chan][u8 op][payload: n - 3 bytes]        n <= 1 MiB + 3

| op | name      | chan | payload |
|----|-----------|------|---------|
| 1  | HELLO     | 0    | JSON `{app: 'zandronum', v: 1}`; both ends send it first; another app or version closes the connection |
| 2  | INFO_REQ  | 0    | empty |
| 3  | INFO      | 0    | JSON: the advert, or `{}` when not hosting |
| 4  | HTTP_REQ  | n    | JSON `{method, path, body}` (body a string or null) |
| 5  | HTTP_RES  | n    | JSON `{status, body}` (body a string) |
| 6  | WS_OPEN   | n    | JSON `{path, protocols: [...]}` |
| 7  | WS_OPENED | n    | JSON `{protocol}` |
| 8  | WS_TEXT   | n    | UTF-8 |
| 9  | WS_BIN    | n    | bytes |
| 10 | WS_CLOSE  | n    | `[u16 LE code][UTF-8 reason]` |

The joiner picks channel numbers (1..65535, never reused on one connection). Closing the native
connection closes all its channels (code 1006). Addresses: `link://<kind>/<target><path>`, kind
`lan` or `bt`, target as the native layer's `found` event named it; `linkFetch` makes the HTTP
requests and `openLinkSocket` the WebSocket-like sockets.

## The native layer, as the page sees it

The page reaches it through `src/net/native-link.js`, which hides which app it is in:
`window.zandronumApp.link` (Electron, `client/preload.js`) or the Capacitor plugin `ZanLink`
(Android). Both have the same methods; every one returns a Promise (none of ZanLink's is
`RETURN_NONE`, whose bridge call returns a callback id, not a promise).

    caps()                      -> {lan: bool, bt: bool, btWhy?: string}   (btWhy: why not, for people)
    hostStart({kind, name})     -> {ok, error?}       listen; LAN: also broadcast the beacon
    hostAdvert({kind, advert})  -> {ok}               advert: a string (JSON, at most 1200 bytes)
    hostStop({kind})            -> {ok}
    scanStart({kind})           -> {ok, error?}       start finding hosts
    scanStop({kind})            -> {ok}
    connect({kind, target})     -> {ok, conn?, error?}
    send({conn, data})          -> {ok}               data: Uint8Array (Electron) / base64 (Android)
    close({conn})               -> {ok}
    onEvent(listener)           (Electron) / addListener('event', listener) (Android)

Events (one listener for all):

    {type: 'found', kind, target, name, advert?}   a host (LAN: advert from its beacon, again on every change)
    {type: 'lost', kind, target}                   not heard from for 6 s (LAN) / gone (Bluetooth)
    {type: 'conn', kind, conn, peer}               a device connected to our host (peer: its address)
    {type: 'data', conn, data}                     bytes, in order (Uint8Array / base64)
    {type: 'close', conn, error?}                  the connection ended (either side)
    {type: 'error', kind, error}                   hosting or scanning stopped working

`conn` numbers are unique across kinds for the app's life. Both native layers also send a `close`
event when the page itself called `close({conn})`, close the connections a host accepted when
`hostStop` is called (the page sends the room's goodbyes first and calls `hostStop` a moment
later, unless it hosts that kind again by then), and answer `caps()` with `lan: true` always.
TCP and RFCOMM are reliable streams: data arrives in order with nothing lost; the page frames it.

### LAN

- The host listens on TCP (any free port, all interfaces) and, every 1.5 s and at once on
  `hostAdvert`, broadcasts a UDP beacon to port **26281**, to 255.255.255.255 and to every IPv4
  interface's own broadcast address: `ZHLAN1 <tcp port> <advert>` (UTF-8, the advert JSON last).
  (ShareQuake uses 26271 and `SQLAN1`, ShareDoom 26261 and `SDLAN1`.)
- Scanning listens on that UDP port (address reuse on, so several apps on one machine can) and
  reports each `<sender address>:<tcp port>` as a target; `found` again whenever its advert
  changes; `lost` after 6 s of silence.
- Android holds a Wi-Fi MulticastLock while scanning (else broadcasts are dropped).

### Bluetooth

Bluetooth Classic RFCOMM. Service UUID `5a1e0c0e-7e1a-4c31-9b3a-51a4ec0de003`, service name
"Zandronum HTML5".

- Hosting publishes the service (SDP) and accepts connections (insecure where the platform has
  that: no pairing asked for), and makes the device discoverable where the platform allows it
  (Android asks the user, for 300 s; Linux sets the adapter discoverable; Windows and macOS are
  discoverable while their Bluetooth settings are open, so the page says so).
- Scanning reports paired devices and devices found by inquiry (the device address,
  `AA:BB:CC:DD:EE:FF`). The page connects to each one and sends INFO_REQ for the room; the
  connection stays open while the list is shown and is reused to join.

### Electron (client/)

`client/link.js` in the main process: LAN with Node's `net` and `dgram`; Bluetooth through a
small helper program per OS (`client/native/`), started when Bluetooth is first used, spoken to
over its stdin/stdout:

    [u32 LE n][u8 type][payload: n - 1 bytes]
    to the helper:   1 caps   2 host {uuid, name} (JSON)   3 hoststop   4 scan   5 scanstop
                     6 connect {id, target} (JSON)   7 send [u32 conn][bytes]   8 close [u32 conn]
    from the helper: 101 caps {bt, why} (JSON)   102 found {target, name}   103 lost {target}
                     104 conn [u32 conn][UTF-8 peer]   105 data [u32 conn][bytes]   106 close [u32 conn][UTF-8 error]
                     107 connected {id, conn, error?} (JSON)   108 error {error} (JSON)   109 log (UTF-8)

The helper gets the service UUID and name on its command line (`<exe> <uuid> <name>`). Helpers:
Windows `bt-win.c` (Winsock AF_BTH + WSASetService), Linux `bt-linux.c` (BlueZ over D-Bus),
macOS `bt-mac.m` (IOBluetooth). `node native/build.js` builds the one for the OS at hand into
`client/native/build/`; the App workflow does it on each OS's runner (continue-on-error) and
`electron-builder.js` ships it as `resources/bthelper/`. A missing or failing helper makes `caps()`
say Bluetooth is not available.

### Android (mobile/)

`LinkPlugin.java` (Capacitor plugin `ZanLink`, registered in `MainActivity.java`): LAN with
ServerSocket / DatagramSocket; Bluetooth with `listenUsingInsecureRfcommWithServiceRecord` and
`createInsecureRfcommSocketToServiceRecord`, discovery with `startDiscovery` plus bonded devices.
Runtime permissions: BLUETOOTH_SCAN, BLUETOOTH_CONNECT, BLUETOOTH_ADVERTISE (Android 12+),
ACCESS_FINE_LOCATION (Android 11 and older, for discovery); asked when Bluetooth is first used.
`LinkBeacon.java` holds the parts with unit tests (the beacon text, found/lost, the UUID check).

## Phones as hosts

A phone can host: it runs the server and its own game, two engines. The host screen says so for
the big Recommended mods (Brutal Doom, D4V, the PSX Doom TC).

## Tests

- `tools/verify/lan.py`: headless pages host, find, join and play over LAN and Bluetooth, with
  `tools/verify/fakelink.js` as their native layer and `tools/verify/linkrelay.mjs` as the network
  (both ends also as the Android plugin's shape); a passworded room, a late joiner, LIMEWAR, the
  PSX Doom TC downloaded by host and joiner, a file of the host's own, the host leaving. `--real` sends LAN through the desktop app's own
  `client/link.js` (TCP and UDP on 127.0.0.1).
- `client/test/link.test.js` (`npm test` in client/): the desktop LAN code, and the Bluetooth
  plumbing against a fake helper.
- `mobile/android/app/src/test/.../LinkBeaconTest.java` (`gradlew testDebugUnitTest`).

Real Bluetooth between devices, and LAN between separate machines, are tested by hand only.
