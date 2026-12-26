// The apps' own UDP: the desktop app (client/main.js, Node's dgram, through client/preload.js) and
// the Android app (mobile/: the ZanUdp plugin, Java's DatagramSocket) send the engine's datagrams
// straight to the game server, with the player's own address, as the desktop Zandronum does. The
// website cannot (browsers have no UDP) and keeps using the relay (online.js RelaySocket).
//
// DirectSocket has RelaySocket's shape (open, send, close, onPacket, onControl, onClose, onState),
// so online.js connect() uses either. The datagrams are the engine's own bytes, unchanged.

import { isAndroidApp } from '../offline/native.js';

/** The app's UDP, or null in a browser: { open() -> id, send(id, addr, bytes), close(id), onMessage(f(id, addr, bytes)) }. */
export function nativeUdp() {
  const dt = globalThis.zandronumApp?.udp;
  if (dt) return dt;
  const P = isAndroidApp() && globalThis.Capacitor?.Plugins?.ZanUdp;
  if (!P) return null;
  return androidUdp ||= {
    async open() { return (await P.open()).id; },
    // (send is RETURN_NONE in UdpPlugin.java: Capacitor's bridge then gives back a callback id, not a
    // promise, so no .catch here: calling one threw a TypeError into the engine's first datagram
    // out, and the app never joined a server)
    send(id, addr, bytes) { try { P.send({ id, addr, data: toBase64(bytes) }); } catch { /* the engine resends */ } },
    close(id) { try { Promise.resolve(P.close({ id })).catch(() => {}); } catch { /* closed */ } },
    onMessage(f) { P.addListener('packet', (e) => f(e.id, e.addr, fromBase64(e.data))); },
  };
}
let androidUdp = null;

let listening = null;
const sockets = new Map();       // id -> DirectSocket

export class DirectSocket {
  constructor(udp = nativeUdp()) {
    this.udp = udp;
    this.id = null;
    this.onPacket = null;
    this.onControl = null;
    this.onClose = null;
    this.onState = null;
    this.direct = true;
  }

  async open() {
    if (!this.udp) throw new Error('no UDP here');
    if (!listening) {
      listening = true;
      this.udp.onMessage((id, addr, bytes) => sockets.get(id)?.onPacket?.(addr, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)));
    }
    this.id = await this.udp.open();
    sockets.set(this.id, this);
    return this;
  }

  send(addr, bytes) {
    if (this.id === null) return false;
    this.udp.send(this.id, String(addr), bytes.slice());
    return true;
  }

  close() {
    if (this.id === null) return;
    sockets.delete(this.id);
    this.udp.close(this.id);
    this.id = null;
  }
}

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64) {
  const s = atob(b64 || '');
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
