// The apps' native connections for LAN and Bluetooth games (docs/LINK.md, "The native layer"): the
// desktop app's (window.zandronumApp.link, client/link.js) or the Android app's (the Capacitor plugin
// ZanLink, LinkPlugin.java), behind one face: every method returns a Promise, data is a Uint8Array
// both ways, and onEvent(f) hears every event. null on the website (no native layer).
// Tests put their own in window.__zanLinkTest (tools/verify/fakelink.js), the Electron shape.
// (ShareDoom's src/online/native-link.js, the same layer.)

import { isAndroidApp } from '../offline/native.js';

function b64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(s) {
  const bin = atob(s || '');
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}

// (every ZanLink method is an ordinary promise method in LinkPlugin.java: none is RETURN_NONE,
// whose bridge call gives back a callback id instead of a promise; Promise.resolve keeps any slip
// from throwing here all the same)
function fromCapacitor(p) {
  const call = (name) => (o = {}) => {
    try { return Promise.resolve(p[name](o)).catch((e) => ({ ok: false, error: e?.message || String(e) })); } catch (e) { return Promise.resolve({ ok: false, error: e?.message || String(e) }); }
  };
  const send = call('send');
  return {
    caps: call('caps'),
    hostStart: call('hostStart'),
    hostAdvert: call('hostAdvert'),
    hostStop: call('hostStop'),
    scanStart: call('scanStart'),
    scanStop: call('scanStop'),
    connect: call('connect'),
    send: ({ conn, data }) => send({ conn, data: b64(data) }),
    close: call('close'),
    onEvent(f) {
      p.addListener('event', (ev) => f(ev.type === 'data' ? { ...ev, data: unb64(ev.data) } : ev));
    },
  };
}

let picked;
export function nativeLink() {
  if (picked !== undefined) return picked;
  const w = typeof window !== 'undefined' ? window : {};
  if (w.__zanLinkTest) return (picked = w.__zanLinkTest);
  if (w.zandronumApp?.link) return (picked = w.zandronumApp.link);
  const P = isAndroidApp() && w.Capacitor?.Plugins?.ZanLink;
  if (P) return (picked = fromCapacitor(P));
  return (picked = null);
}
