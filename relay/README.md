# Zandronum HTML5 relay

Browsers can't send UDP, and Zandronum speaks only UDP. The browser game sends its datagrams over a
WebSocket to this relay, which passes them to the game server and carries the answers back. Each
browser gets its own UDP socket, so a server sees an ordinary Zandronum client.

The relay is `zandronum-relay.mjs`, plus `zandronum-proto.mjs` for the wire formats. No npm
packages.

- **Node 22.15 or later.** 3.3 servers' clients send Zstandard-compressed datagrams, which the
  relay unpacks (`node:zlib` has Zstandard from 22.15) to check what is inside. On an older Node the
  relay still runs, but refuses every 3.3 datagram, so only 3.2.1 servers work.
- **Both Zandronum builds** go through the same relay: the page picks the 3.2.1 or 3.3 engine from
  the server's version, and the relay reads both protocols (`zstddict-3.3.bin` is 3.3's dictionary,
  from its `zandronum.pk3`).

```
cp relay/servers.example.json relay/servers.json   # then edit it (below)
node relay/zandronum-relay.mjs                      # ws://0.0.0.0:8791
node relay/zandronum-relay.mjs --help
node relay/test/relay-test.mjs                      # the safety checks (local only)
node relay/test/master-test.mjs                     # the master-list mode and unlisted servers
```

## Choosing the servers

The relay is never an open proxy. It sends only to the servers in `servers.json` and, if you turn
it on, the servers on the Zandronum master server's list. Anything else is refused.

```json
{ "master": "master.zandronum.com:15300",
  "servers": [ { "addr": "play.example.org:10666" },
               { "addr": "203.0.113.10:10667", "via": "192.0.2.10:10667" },
               { "addr": "203.0.113.10:10668", "unlisted": true } ],
  "masterServers": false,
  "bannedIps": [] }
```

- **Particular servers:** one entry per server in `servers`.
  - `addr` is what the page connects to (an IP or host name, with the port). The page shows the
    server's own name; `note` is only for you.
  - `via` (optional) is where the relay actually sends, for a relay inside the servers' own network:
    sending to the network's own public IP from inside needs NAT hairpinning, which many routers
    lack.
  - `unlisted: true` (optional): the server can be joined, but the page leaves it out of its list.
  - `realIpPort` (optional): see [Real player addresses](#real-player-addresses).
- **Any server:** `"masterServers": true` adds every server the master server lists (up to 1000),
  as `ip:port`. They are queried like the others, and those that answer are listed after your own.
  The master's list is fetched every `--master-poll` seconds (default 300).
- `master: ""` turns the master off (no `listed` flags, no master servers).
- `bannedIps`: browser addresses the relay refuses (a ban here keeps the relay's own address off a
  server's ban list).
- Edit the file, then restart the relay (`pm2 restart zanrelay`), or send it `SIGHUP` (not on
  Windows).

The relay only forwards Zandronum client commands, whatever the server: connection and game
commands pass; RCON, account login, launcher queries, master-server packets, malformed or unknown
data are dropped (the page gets `{"error":"filtered"}`). This matters because a release server that
gets junk from an address ignores that whole address for 10 seconds, and every browser player shares
the relay's address.

## What servers see

Every browser player arrives from the relay's address, each on its own UDP port. For a server
that is the same as several players behind one home router:

- **`sv_maxclientsperip`** (default 2) counts all of the relay's players together. On servers you
  run, set it to `0` (no limit) or to the number of browser players you expect. On other people's
  servers, at most that many players from one relay can join.
- **Bans** by address ban the relay, and with it every browser player. Ban players in `bannedIps`
  instead.
- **A refused connect** (wrong password, missing files, a full server) makes a release server ignore
  the sender's address for 10 seconds. While it lasts, no other browser can start joining that
  server through the same relay. Players already in the game are not affected.
- If the relay's address lands on the master server's ban list, servers with
  `sv_enforcemasterbanlist` (the default) refuse it.

Only use the master-list mode on a relay whose address you are happy to have every server see.

## Real player addresses

The relay knows each player's real address; the server only sees the relay's. A server can be told
it, without any change to release servers:

- Give the server's entry a `realIpPort` and give the relay a secret: the `ZAN_RELAY_SECRET`
  environment variable or a `realip.secret` file next to `servers.json` (git ignores it).
- Whenever a player's relay socket starts talking to that server (and every 30 s while it does),
  the relay sends one extra datagram **from that same socket** to the server's host on
  `realIpPort`, a separate port, **never the game port** (a release server would treat an unknown
  datagram on its game port as junk and ignore the relay for 10 s):
  ```
  "ZHRIP1"   u8 family (4 or 6)   4 or 16 bytes: the player's address
  u32 Unix time (big-endian)       16 bytes: HMAC-SHA256(secret, everything before), truncated
  ```
- Release servers listen on no such port, so nothing changes for them.
- A server patched to listen on `realIpPort` would accept a notice only from the relay's address,
  with a valid HMAC and a time within ±60 s, and map (relay address, the notice's source port) to
  the real address, since the source port is the player's game socket. It could then apply
  `sv_maxclientsperip`, bans and GeoIP to the real address. No such server patch is included here.

## HTTP

- **`GET /servers`**: the servers, queried by the relay itself every `--poll` seconds (default 20;
  a server answers one address once per 10 s): name, map, IWAD, PWADs with their MD5s and optional
  flags, game mode, players, limits, version, and `ping` (the relay's round trip). A server that
  has not answered recently is listed with `online: false`; `listed` says whether the master server
  lists it.
  ```json
  { "now": 0, "relay": "zandronum-relay 1", "servers": [ {
      "addr": "play.example.org:10666", "note": "", "online": true, "listed": true,
      "name": "Example Deathmatch", "map": "MAP01", "iwad": "DOOM2.WAD",
      "pwads": [ { "name": "example.wad", "md5": "…", "optional": false } ],
      "mode": "deathmatch", "modeName": "Deathmatch", "modeShort": "DM",
      "players": [ { "name": "…", "score": 0, "ping": 50, "spectator": false, "bot": false, "team": null, "minutes": 3 } ],
      "numPlayers": 1, "humans": 1, "bots": 0, "maxClients": 8, "maxPlayers": 8,
      "password": false, "joinPassword": false, "version": "3.2.1-r250804-2140", "ping": 38 } ] }
  ```
- **`GET /health`** returns `ok`.

## Frames

Binary WebSocket messages, both ways:

```
[n: u8][n bytes: address, ASCII "host:port"][UDP payload]
```

- **Browser to relay:** send the payload to that address.
- **Relay to browser:** a datagram from that address, tagged with the text the browser used.
- **`n = 0`:** a control message from the relay, as JSON. On connect:
  `{"hello":{"maxPayload":8448,"session":"<token>","resumed":false}}`; later
  `{"error":"denied"|"rate"|"size"|"resolve"|"filtered","addr":"host:port"}`.

**Session resume:** a phone moving between Wi-Fi and mobile data loses its WebSocket without a close
frame. The relay keeps that page's UDP socket for `--resume` seconds (default 20); the page
reconnects to `/?resume=<token>` and gets the same socket back, so the game server never notices.

The engine side is `engine/src/web/net_web.cpp`; the page side is `src/net/online.js`.

## Limits

| Limit | Default | Option |
|---|---|---|
| Destinations | `servers.json` (and the master's list with `masterServers`) | — |
| Datagram payload | 8448 bytes | — |
| Datagram content | client commands only | — |
| Rate per connection, browser to server | 200 datagrams/s, 200 KB/s (2x burst); a client sends about 35/s | `--pps`, `--bps` |
| Server to browser | not rate-limited; dropped while 4 MB wait unread, cut at 8 MB | — |
| Idle timeout | 120 s without a frame | `--idle` |
| Origins | `https://zandronum.viosarcade.xyz`, `https://doom.viosarcade.xyz`, `http://localhost:*`, `http://127.0.0.1:*`, `https://localhost[:*]`, `app://game` | `--origins`, `--add-origin`, env `RELAY_ORIGINS` |
| Connections | 64 total, 8 per IP (an IPv6 /64 counts as one) | `--max-conns`, `--max-per-ip` |

`https://localhost` is the Android app's page and `app://game` the desktop app's.

## Running your own

The site is https, so browsers open only **wss://** sockets: the relay needs a TLS name. Cloudflare
Tunnel gives it one without opening a port (the relay needs only outbound UDP):

1. `set ZANRELAY_HOST=relay.example.org`, then `setup-tunnel.bat` (once): installs cloudflared if
   missing, signs in (pick your domain), creates the tunnel `zanrelay` and its DNS name.
2. `setup-relay-pm2.bat`: installs pm2 if missing and (re)starts the relay on `127.0.0.1:8791` with
   `--trust-proxy` (`zanrelay`) and the tunnel (`zantunnel`), then `pm2 save`.
3. A shortcut to `start-relay.bat` in the startup folder brings both back after a reboot.
4. Check that `https://relay.example.org/servers` loads.

`setup.bat` runs steps 1 and 2; `run-relay.bat` runs the relay in the foreground. On Linux or macOS,
run `node zandronum-relay.mjs --host 127.0.0.1 --trust-proxy` under any process manager behind
`cloudflared tunnel run --url http://127.0.0.1:8791 <tunnel>`, or behind any TLS reverse proxy that
passes WebSocket upgrades.

**`--trust-proxy`** makes the per-IP cap, `bannedIps` and the real-address notice use
`CF-Connecting-IP` (or `X-Forwarded-For`), believed only from loopback peers.

**Using it from the page:** the site connects to `RELAY_DEFAULT` in `src/net/online.js`. A site of
your own sets it to your relay's `wss://` address, and the relay's `--origins` (or `--add-origin`)
must name the site's origin. A page served from `localhost` can also try another relay with
`?relay=ws://127.0.0.1:8791`.

## Tests

- `node relay/test/relay-test.mjs`: forwarding and tagging, denied destinations, the command filter,
  oversize datagrams, the real-address notice, Origin, the per-IP cap, `/servers`, session resume.
  Local only; on a busy machine its timings can make it time out.
- `node relay/test/master-test.mjs`: the master-list mode (a fake master on loopback) and
  `unlisted`.
- `node relay/test/proto33-test.mjs`: 3.3's Zstandard frames.
- `tools/verify/net.py` and `net33.py`: end to end, with release Zandronum 3.2.1 and 3.3 servers on
  127.0.0.1 and headless browser pages joining through this relay.
