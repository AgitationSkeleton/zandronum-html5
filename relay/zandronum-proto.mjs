// Zandronum's wire formats, as much as the relay needs (docs/research/multiplayer.md §1-2):
// the Huffman framing every datagram uses, the master server's list, and the launcher query
// ("server info") that Doomseeker sends. Node 22.15+ (zstd in node:zlib), no packages. Shared by zandronum-relay.mjs
// and the tests (tools/verify/net*.py run relay/test/*.mjs).
//
// Huffman (src/huffman/huffman.cpp, huffcodec.cpp): byte 0 is the number of padding bits in the
// last byte, or 0xFF for "not encoded, the raw bytes follow". Every decoder accepts 0xFF, so
// nothing here ever needs to encode: what we send is 0xFF + the raw bytes.

import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

// compatible_huffman_tree (huffman.cpp): a node descriptor's bit i set means child i is a leaf
// (the next byte is its value), otherwise a sub-branch follows. Bits are read LSB first.
const TREE = Uint8Array.from([0,0,0,1,128,0,0,0,3,38,34,2,1,80,3,110,144,67,0,2,1,74,3,243,142,37,2,3,124,58,182,0,0,1,36,0,3,221,131,3,245,163,1,35,3,113,85,0,1,41,1,77,3,199,130,0,1,206,3,185,153,3,70,118,0,3,3,5,0,0,1,24,0,2,3,198,190,63,2,3,139,186,75,0,1,44,2,3,240,218,56,3,40,39,0,0,2,2,3,244,247,81,65,0,3,9,125,3,68,60,0,0,1,25,3,191,138,3,86,17,0,1,23,3,220,178,2,3,165,194,14,1,0,2,2,0,0,2,1,208,3,150,157,181,1,222,2,3,216,230,211,0,2,2,3,252,141,10,42,0,2,3,134,135,104,1,103,3,187,225,95,32,0,0,0,0,0,0,1,57,1,61,3,183,237,0,0,3,233,234,3,246,203,2,3,250,147,79,1,129,0,1,7,3,143,136,1,20,3,179,148,0,0,0,3,28,106,3,101,87,1,66,0,3,180,219,3,227,241,0,1,26,1,251,3,229,214,3,54,69,0,0,0,0,0,3,231,212,3,156,176,3,93,83,0,3,96,253,3,30,13,0,0,2,3,175,254,94,3,159,27,2,1,8,3,204,226,78,0,0,0,3,107,88,1,31,3,137,169,2,2,3,215,145,6,4,1,127,0,1,99,3,209,217,0,3,213,238,3,177,170,1,132,0,0,0,2,3,22,12,114,2,2,3,158,197,97,45,0,1,46,1,112,3,174,249,0,3,224,102,2,3,171,151,193,0,0,0,3,15,16,3,2,168,1,49,3,91,146,0,1,48,3,173,29,0,3,19,126,3,92,242,0,0,0,0,0,0,3,205,192,2,3,235,149,255,2,3,223,184,248,0,0,3,108,236,3,111,90,2,3,117,115,71,0,0,3,11,50,0,3,188,119,1,122,3,167,162,1,160,1,133,3,123,21,0,0,2,1,59,2,3,155,154,98,43,0,3,76,51,2,3,201,116,72,2,0,2,3,109,100,121,2,3,195,232,18,1,0,2,0,1,164,2,3,120,189,73,0,1,196,3,239,210,3,64,62,89,0,0,1,33,2,3,228,161,55,2,3,84,152,47,0,0,2,3,207,172,140,3,82,166,0,3,53,105,1,52,3,202,200]);

// The tree as flat arrays: node n's children are kids[2n], kids[2n+1]; >= 0 a node, < 0 a leaf (~byte).
const kids = [];
(function build() {
  let i = 0;
  const node = () => {
    const n = kids.length / 2;
    kids.push(0, 0);
    const desc = TREE[i++];
    for (let b = 0; b < 2; b++) {
      if (desc & (1 << b)) kids[2 * n + b] = ~TREE[i++];
      else kids[2 * n + b] = node();
    }
    return n;
  };
  node();
})();

/** Huffman-framed datagram -> raw bytes (a Buffer/Uint8Array), or null if malformed. max: stop after this many bytes. */
export function huffDecode(pkt, max = Infinity) {
  if (!pkt || !pkt.length) return null;
  if (pkt[0] === 0xff) return pkt.subarray(1, max === Infinity ? pkt.length : 1 + max);
  if (pkt[0] > 7) return null;
  const nbits = (pkt.length - 1) * 8 - pkt[0];
  const out = [];
  let node = 0;
  for (let i = 0; i < nbits && out.length < max; i++) {
    const k = kids[2 * node + ((pkt[1 + (i >> 3)] >> (i & 7)) & 1)];
    if (k < 0) { out.push(~k); node = 0; } else node = k;
  }
  return Uint8Array.from(out);
}

/** Huffman-encode (tests: the relay itself never needs to). Falls back to 0xFF + raw like HUFFMAN_Encode. */
export function huffEncode(bytes) {
  const codes = new Map();
  (function walk(n, code) {
    for (let b = 0; b < 2; b++) {
      const k = kids[2 * n + b];
      if (k < 0) codes.set(~k, code + b); else walk(k, code + b);
    }
  })(0, '');
  let bits = '';
  for (const x of bytes) bits += codes.get(x);
  if (Math.ceil(bits.length / 8) >= bytes.length) return huffRaw(bytes);
  const pad = (8 - (bits.length % 8)) % 8;
  bits += '0'.repeat(pad);
  const out = [pad];
  for (let i = 0; i < bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8).split('').reverse().join(''), 2));
  return Buffer.from(out);
}

/** Raw bytes -> a datagram every Zandronum decoder accepts (0xFF: not encoded). */
export const huffRaw = (bytes) => Buffer.concat([Buffer.from([0xff]), Buffer.from(bytes)]);

// ---- master server (master.zandronum.com:15300) --------------------------------------------
export const MASTER_DEFAULT = 'master.zandronum.com:15300';
export const LAUNCHER_MASTER_CHALLENGE = 5660028;
export const MASTER_SERVER_VERSION = 2;
export const MSC = { IPISBANNED: 3, REQUESTIGNORED: 4, WRONGVERSION: 5, BEGINSERVERLISTPART: 6, ENDSERVERLISTPART: 7, SERVERBLOCK: 8, ENDSERVERLIST: 2 };

export function masterQuery() {
  const b = Buffer.alloc(6);
  b.writeInt32LE(LAUNCHER_MASTER_CHALLENGE, 0);
  b.writeInt16LE(MASTER_SERVER_VERSION, 4);
  return huffRaw(b);
}

/** One master reply part -> { code, part, last, servers: ["ip:port"] } or { code } (an error), or null. */
export function parseMasterPart(pkt) {
  const d = huffDecode(pkt);
  if (!d || d.length < 4) return null;
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const code = v.getInt32(0, true);
  if (code !== MSC.BEGINSERVERLISTPART) return { code };
  let p = 4;
  const part = d[p++];
  const servers = [];
  let marker = d[p++];
  try {
    while (marker === MSC.SERVERBLOCK) {
      let n = d[p++];
      while (n) {
        const ip = `${d[p]}.${d[p + 1]}.${d[p + 2]}.${d[p + 3]}`;
        p += 4;
        for (let k = 0; k < n; k++) { servers.push(`${ip}:${v.getUint16(p, true)}`); p += 2; }
        n = d[p++];
      }
      marker = d[p++];
    }
  } catch (e) { return null; }
  if (marker !== MSC.ENDSERVERLIST && marker !== MSC.ENDSERVERLISTPART) return null;
  return { code, part, last: marker === MSC.ENDSERVERLIST, servers };
}

// ---- launcher query (Doomseeker's "server info"; sv_master.cpp) -----------------------------
export const LAUNCHER_SERVER_CHALLENGE = 199;
export const SERVER_LAUNCHER = { CHALLENGE: 5660023, IGNORING: 5660024, BANNED: 5660025, SEGMENTED: 5660032 };
export const SQF = {
  NAME: 0x1, URL: 0x2, EMAIL: 0x4, MAPNAME: 0x8, MAXCLIENTS: 0x10, MAXPLAYERS: 0x20, PWADS: 0x40,
  GAMETYPE: 0x80, GAMENAME: 0x100, IWAD: 0x200, FORCEPASSWORD: 0x400, FORCEJOINPASSWORD: 0x800,
  GAMESKILL: 0x1000, BOTSKILL: 0x2000, DMFLAGS: 0x4000, LIMITS: 0x10000, TEAMDAMAGE: 0x20000,
  TEAMSCORES: 0x40000, NUMPLAYERS: 0x80000, PLAYERDATA: 0x100000, TEAMINFO_NUMBER: 0x200000,
  TEAMINFO_NAME: 0x400000, TEAMINFO_COLOR: 0x800000, TEAMINFO_SCORE: 0x1000000, TESTING_SERVER: 0x2000000,
  DATA_MD5SUM: 0x4000000, ALL_DMFLAGS: 0x8000000, SECURITY_SETTINGS: 0x10000000, OPTIONAL_WADS: 0x20000000,
  DEH: 0x40000000, EXTENDED_INFO: 0x80000000,
};
export const SQF2 = { PWAD_HASHES: 0x1, COUNTRY: 0x2, GAMEMODE_NAME: 0x4, GAMEMODE_SHORTNAME: 0x8, VOICECHAT: 0x10 };

// What the relay asks for (everything the page's list needs, nothing big).
export const QUERY_FLAGS = (SQF.NAME | SQF.URL | SQF.MAPNAME | SQF.MAXCLIENTS | SQF.MAXPLAYERS | SQF.PWADS | SQF.GAMETYPE
  | SQF.GAMENAME | SQF.IWAD | SQF.FORCEPASSWORD | SQF.FORCEJOINPASSWORD | SQF.GAMESKILL | SQF.BOTSKILL | SQF.LIMITS
  | SQF.NUMPLAYERS | SQF.PLAYERDATA | SQF.TESTING_SERVER | SQF.OPTIONAL_WADS | SQF.DEH | SQF.EXTENDED_INFO) >>> 0;
export const QUERY_FLAGS2 = SQF2.PWAD_HASHES | SQF2.COUNTRY | SQF2.GAMEMODE_NAME | SQF2.GAMEMODE_SHORTNAME;

// GAMEMODE_e (gamemode.h) and which of them put players on teams (GMF_PLAYERSONTEAMS)
export const GAMEMODES = ['cooperative', 'survival', 'invasion', 'deathmatch', 'teamplay', 'duel', 'terminator',
  'lastmanstanding', 'teamlms', 'possession', 'teampossession', 'teamgame', 'ctf', 'oneflagctf', 'skulltag', 'domination'];
const TEAM_MODES = new Set([4, 8, 10, 11, 12, 13, 14, 15]);

/** The 18-byte query (segmented reply asked for). time: echoed back, for the ping. */
export function launcherQuery(time) {
  const b = Buffer.alloc(17);
  b.writeInt32LE(LAUNCHER_SERVER_CHALLENGE, 0);
  b.writeUInt32LE(QUERY_FLAGS, 4);
  b.writeUInt32LE(time >>> 0, 8);
  b.writeUInt32LE(QUERY_FLAGS2, 12);
  b[16] = 2;
  return huffRaw(b);
}

class Reader {
  constructor(d) { this.d = d; this.p = 0; this.v = new DataView(d.buffer, d.byteOffset, d.byteLength); }
  need(n) { if (this.p + n > this.d.length) throw new Error('short'); }
  u8() { this.need(1); return this.d[this.p++]; }
  i16() { this.need(2); const x = this.v.getInt16(this.p, true); this.p += 2; return x; }
  u32() { this.need(4); const x = this.v.getUint32(this.p, true); this.p += 4; return x; }
  i32() { this.need(4); const x = this.v.getInt32(this.p, true); this.p += 4; return x; }
  f32() { this.need(4); const x = this.v.getFloat32(this.p, true); this.p += 4; return x; }
  str() {
    let e = this.p;
    while (e < this.d.length && this.d[e]) e++;
    if (e >= this.d.length) throw new Error('short');
    const s = Buffer.from(this.d.subarray(this.p, e)).toString('latin1');
    this.p = e + 1;
    return s;
  }
}

/** Zandronum's colour codes (\x1c + a letter or [name]) out of a name. */
export const plainName = (s) => String(s).replace(/\x1c(\[[^\]]*\]|.)/g, '').replace(/[\x00-\x1f\x7f]/g, '');

/**
 * Reassembles segmented replies: feed() each decoded datagram from one server; returns the full
 * reply body (starting at the time field, after 5660023) once all segments are in, else null.
 */
export class Segments {
  constructor() { this.parts = new Map(); this.total = -1; this.size = 0; }
  feed(d) {
    const r = new Reader(d);
    if (r.i32() !== SERVER_LAUNCHER.SEGMENTED) return null;
    // (12 bytes: the code, segment number, number of segments, offset, size, total size; sv_master.cpp)
    const seg = r.u8() & 0x7f, num = r.u8();
    const offset = r.i16() & 0xffff, size = r.i16() & 0xffff, total = r.i16() & 0xffff;
    if (size !== d.length - 12 || offset + size > total || !num || num > 64 || seg >= num) return null;
    this.size = total;
    this.total = num;
    this.parts.set(seg, { offset, bytes: d.subarray(12) });
    if (this.total < 0 || this.parts.size < this.total) return null;
    const out = new Uint8Array(total);
    for (const { offset: o, bytes } of this.parts.values()) out.set(bytes, o);
    return out;
  }
}

/**
 * A launcher reply (decoded; a single packet starting with 5660023, or a reassembled segmented
 * body) -> the server's info, or { error: 'ignoring' | 'banned' }, or null.
 */
export function parseServerInfo(d, segmentedBody = false) {
  const r = new Reader(d);
  if (!segmentedBody) {
    const code = r.i32();
    if (code === SERVER_LAUNCHER.IGNORING) return { error: 'ignoring' };
    if (code === SERVER_LAUNCHER.BANNED) return { error: 'banned' };
    if (code !== SERVER_LAUNCHER.CHALLENGE) return null;
  }
  const s = { time: r.u32(), version: r.str() };
  const flags = r.u32();
  try {
    if (flags & SQF.NAME) s.name = r.str();
    if (flags & SQF.URL) s.url = r.str();
    if (flags & SQF.EMAIL) s.email = r.str();
    if (flags & SQF.MAPNAME) s.map = r.str();
    if (flags & SQF.MAXCLIENTS) s.maxClients = r.u8();
    if (flags & SQF.MAXPLAYERS) s.maxPlayers = r.u8();
    if (flags & SQF.PWADS) { const n = r.u8(); s.pwads = []; for (let i = 0; i < n; i++) s.pwads.push({ name: r.str(), md5: null, optional: false }); }
    if (flags & SQF.GAMETYPE) { s.mode = r.u8(); s.instagib = !!r.u8(); s.buckshot = !!r.u8(); }
    if (flags & SQF.GAMENAME) s.gameName = r.str();
    if (flags & SQF.IWAD) s.iwad = r.str();
    if (flags & SQF.FORCEPASSWORD) s.password = !!r.u8();
    if (flags & SQF.FORCEJOINPASSWORD) s.joinPassword = !!r.u8();
    if (flags & SQF.GAMESKILL) s.skill = r.u8();
    if (flags & SQF.BOTSKILL) s.botSkill = r.u8();
    if (flags & SQF.DMFLAGS) { r.u32(); r.u32(); r.u32(); }
    if (flags & SQF.LIMITS) {
      s.fragLimit = r.i16(); s.timeLimit = r.i16();
      if (s.timeLimit) s.timeLeft = r.i16();
      s.duelLimit = r.i16(); s.pointLimit = r.i16(); s.winLimit = r.i16();
    }
    if (flags & SQF.TEAMDAMAGE) s.teamDamage = r.f32();
    if (flags & SQF.TEAMSCORES) { r.i16(); r.i16(); }
    if (flags & SQF.NUMPLAYERS) s.numPlayers = r.u8();
    if (flags & SQF.PLAYERDATA) {
      s.players = [];
      for (let i = 0; i < (s.numPlayers || 0); i++) {
        const p = { name: plainName(r.str()), score: r.i16(), ping: r.i16(), spectator: !!r.u8(), bot: !!r.u8() };
        if (TEAM_MODES.has(s.mode)) p.team = r.u8();
        p.minutes = r.u8();
        s.players.push(p);
      }
    }
    if (flags & SQF.TEAMINFO_NUMBER) s.teams = r.u8();
    if (flags & SQF.TEAMINFO_NAME) for (let i = 0; i < (s.teams || 0); i++) r.str();
    if (flags & SQF.TEAMINFO_COLOR) for (let i = 0; i < (s.teams || 0); i++) r.u32();
    if (flags & SQF.TEAMINFO_SCORE) for (let i = 0; i < (s.teams || 0); i++) r.i16();
    if (flags & SQF.TESTING_SERVER) { s.testing = !!r.u8(); s.testingArchive = r.str(); }
    if (flags & SQF.DATA_MD5SUM) r.str();
    if (flags & SQF.ALL_DMFLAGS) { const n = r.u8(); for (let i = 0; i < n; i++) r.u32(); }
    if (flags & SQF.SECURITY_SETTINGS) s.enforcesMasterBans = !!r.u8();
    if (flags & SQF.OPTIONAL_WADS) { const n = r.u8(); for (let i = 0; i < n; i++) { const k = r.u8(); if (s.pwads?.[k]) s.pwads[k].optional = true; } }
    if (flags & SQF.DEH) { const n = r.u8(); s.deh = []; for (let i = 0; i < n; i++) s.deh.push(r.str()); }
    if (flags & SQF.EXTENDED_INFO) {
      const f2 = r.u32();
      if (f2 & SQF2.PWAD_HASHES) { const n = r.u8(); for (let i = 0; i < n; i++) { const h = r.str(); if (s.pwads?.[i]) s.pwads[i].md5 = h.toLowerCase(); } }
      if (f2 & SQF2.COUNTRY) { r.need(3); s.country = Buffer.from(d.subarray(r.p, r.p + 3)).toString('latin1').replace(/\0/g, ''); r.p += 3; }
      if (f2 & SQF2.GAMEMODE_NAME) s.modeName = r.str();
      if (f2 & SQF2.GAMEMODE_SHORTNAME) s.modeShort = r.str();
      if (f2 & SQF2.VOICECHAT) s.voiceChat = r.u8();
    }
  } catch (e) {
    s.truncated = true;          // (what was read is kept)
  }
  return s;
}

// ---- what a browser may send a game server -------------------------------------------------
// The first decoded byte of a client's datagram (network_enums.h, 3.2.1): CLCC_* 0-2 (connecting),
// CLC_* 3-50 (in game; a server ignores them from anyone who is not its client). Everything else is
// refused: CLC_SRP_* 51-53 (account login; not used, and 52-57 from a non-client are RCON, CLRC_*,
// sv_rcon.h), the launcher query 199 (the relay queries servers itself), and unknown bytes, which make
// a server ignore the sender's whole IP (the relay's: every browser) for 10 s
// (SERVER_DetermineConnectionType).
export const NUM_CLIENT_COMMANDS = 51;
export const CLCC_ATTEMPTCONNECTION = 0;
export const CLC_USERINFO = 3;
export const CLC_QUIT = 4;
// 3.3-alpha (r260925-2352, engine33/src/network_enums.h) adds CLC_ACSUSERINFO = 51 (the SRP
// commands move up to 52), and a connected 3.3 client sends datagrams of 100 bytes or more as
// Zstandard frames against the dictionary in its zandronum.pk3 (zstddict, network.cpp). The relay
// decompresses those with the same dictionary (zstddict-3.3.bin) and filters what is inside.
export const NUM_CLIENT_COMMANDS_33 = 52;
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];
let zstdDict = null;
try { zstdDict = fs.readFileSync(fileURLToPath(new URL('./zstddict-3.3.bin', import.meta.url))); } catch { /* 3.3 frames refused */ }
const isZstd = (pkt) => pkt.length >= 4 && ZSTD_MAGIC.every((b, i) => pkt[i] === b);

/**
 * May a browser send this datagram to a game server? Returns the first command byte, or -1.
 * version: the server's version token as the relay last saw it ('3.3-alpha-...', '3.2.1-...'),
 * or null if not known yet.
 */
export function clientCommand(pkt, version = null) {
  if (!pkt || pkt.length < 2) return -1;
  const is33 = String(version || '').startsWith('3.3');
  let d;
  if (isZstd(pkt)) {
    // (a release 3.2.1 server would take a Zstandard frame for junk and ignore the relay's IP)
    if (!zstdDict || (version && !is33)) return -1;
    try { d = zlib.zstdDecompressSync(pkt, { dictionary: zstdDict, maxOutputLength: 65536 }); } catch { return -1; }
  } else d = huffDecode(pkt, 1);
  if (!d || !d.length) return -1;
  return d[0] < (is33 || isZstd(pkt) ? NUM_CLIENT_COMMANDS_33 : NUM_CLIENT_COMMANDS) ? d[0] : -1;
}
