// The room list: every listed room (public, or with a password; invite-only rooms never are), one
// Durable Object for everyone (ShareDoom's and ShareQuake's lobby.js). Rooms tell it about
// themselves when they change and every 10 s; a room not heard from for CHECK_MS is asked whether it
// is still there with its host in it, and one silent for STALE_MS is gone. A room whose host is not
// connected is never listed (room.js). It also counts the rooms each address makes.
//
//   GET /lobbies[?q=text]   {rooms: [{code, name, hostName, access, inGame, late, game: {title, mod,
//                           mode, map}, players, maxPlayers, bots, hostRtt, created}]}

import { DurableObject } from 'cloudflare:workers';
import { json } from './http.js';

const CHECK_MS = 20000;
const STALE_MS = 30000;
const MAKE_WINDOW_MS = 10 * 60000;
const MAKE_MAX = 12;             // rooms one address (an IPv6 /64) may make in that window

export class Lobby extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.rooms = new Map();
    this.made = new Map();       // address -> [times]
    this.makeMax = Number(env.ROOM_MAKE_MAX) || MAKE_MAX;   // (tests raise it: wrangler dev --var)
    ctx.blockConcurrencyWhile(async () => {
      for (const [code, r] of await ctx.storage.list()) this.rooms.set(code, r);
    });
  }

  async update(entry) {
    if (!entry || typeof entry.code !== 'string') return;
    if (entry.closed) {
      if (this.rooms.delete(entry.code)) await this.ctx.storage.delete(entry.code);
      return;
    }
    const r = { ...entry, seen: Date.now() };
    this.rooms.set(entry.code, r);
    await this.ctx.storage.put(entry.code, r);
  }

  async allowMake(ip) {
    const now = Date.now();
    const times = (this.made.get(ip) || []).filter((t) => now - t < MAKE_WINDOW_MS);
    if (times.length >= this.makeMax) return false;
    times.push(now);
    this.made.set(ip, times);
    if (this.made.size > 5000) for (const [k, v] of this.made) if (!v.some((t) => now - t < MAKE_WINDOW_MS)) this.made.delete(k);
    return true;
  }

  async list(q) {
    const now = Date.now();
    const gone = [], asked = [];
    for (const [code, r] of this.rooms) {
      if (now - r.seen > STALE_MS) gone.push(code);
      else if (now - r.seen > CHECK_MS && now - (r.asked || 0) > CHECK_MS) {
        r.asked = now;
        const stub = this.env.ROOM.get(this.env.ROOM.idFromName(code));
        asked.push(stub.info().then((info) => { if (!info || !info.exists || !info.listed) gone.push(code); }, () => {}));
      }
    }
    await Promise.all(asked);
    for (const code of gone) this.rooms.delete(code);
    if (gone.length) await this.ctx.storage.delete(gone);
    const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    const hay = (r) => [r.name, r.hostName, r.game?.title, r.game?.mod, r.game?.mode, r.game?.map].join(' ').toLowerCase();
    return [...this.rooms.values()].filter((r) => !words.length || words.every((w) => hay(r).includes(w)))
      .sort((a, b) => a.created - b.created).slice(0, 200).map(({ seen, asked, ...r }) => r);
  }
}

export async function handleLobbies(request, env) {
  const stub = env.LOBBY.get(env.LOBBY.idFromName('global'));
  const q = new URL(request.url).searchParams.get('q') || '';
  return json(env, request, { rooms: await stub.list(q.slice(0, 80)) });
}
