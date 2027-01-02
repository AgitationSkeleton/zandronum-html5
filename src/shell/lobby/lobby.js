// An online room's lobby: one screen of Doom boxes (menu.js `panels`), ShareDoom's lobby with
// Zandronum's game.
//
//   players   everyone in the room (up to 16), the host's crown, ready, in game, ping
//   buttons   Start (the host) / Ready / Join game / Leave, and what is going on
//   chat      the room's chat log and a line to type in
//   map       the game: the level, the game and its mod, the mode
//   room      the code, Copy link
//   settings  the game's settings: the host edits them, the others see them
//
// Wide windows get three columns, phones one or two (the menu scrolls).

import { clone } from '../theme.js';
import { COLORS } from '../screens-local.js';
import { MODE_NAME, rulesLine } from './roomgame.js';

const hex = (c, k = 1) => '#' + c.split(' ').map((x) => Math.round(parseInt(x, 16) * k).toString(16).padStart(2, '0')).join('');
export const ACCESS = [['public', 'Public'], ['password', 'Password'], ['invite', 'Invite only']];

/**
 * L: the rooms' state and actions (rooms.js): app, conn (netroom.js), ui, settingItems(), start(),
 * startProblem(), ready(on), joinGame(), joinLabel(), leave(), copyLink(), kick(member),
 * mapLabel(settings) (the level by name: "MAP01 - Entryway")
 */
export function lobbyScreen(L) {
  const { app, ui } = L;

  const layoutOf = () => {
    const w = innerWidth, h = innerHeight;
    const s3 = Math.floor(Math.min(w / 640, h / 330));
    if (s3 >= 2) return { name: 'lobby3', S: Math.min(4, s3) };
    if (w >= 800) return { name: 'lobby2', S: 2 };
    return { name: 'lobby1', S: 2 };
  };
  const innerOf = (lay, id) => {
    if (lay.name === 'lobby3') return { players: 174, chat: 174, map: 128, room: 128, settings: 210, buttons: 360 }[id];   // (the columns less the boxes' frames and padding)
    if (lay.name === 'lobby2') return Math.floor((innerWidth / lay.S - 60) / 2) - 4;
    return Math.floor(innerWidth / lay.S) - 34;
  };

  const screen = {
    get title() { return L.conn?.room?.name || 'Lobby'; },
    roomLobby: true,
    layout: () => layoutOf().name,
    scale: () => layoutOf().S,
    onBack: () => { L.leave(); return false; },
    panels: () => {
      const room = L.conn?.room;
      const lay = layoutOf();
      if (!room) return [{ id: 'players', items: [{ type: 'para', text: 'Connecting...', color: 'gray', center: true }, { type: 'action', label: 'Leave', run: () => L.leave() }] }];
      return [
        { id: 'players', title: `Players ${room.members.length}/${room.maxPlayers}`, inner: innerOf(lay, 'players'), items: playerItems(room) },
        { id: 'buttons', row: true, inner: innerOf(lay, 'buttons'), items: buttonItems(room) },
        { id: 'chat', title: 'Chat', cls: 'chatbox', inner: innerOf(lay, 'chat'), items: chatItems(innerOf(lay, 'chat')) },
        { id: 'map', title: 'Game', inner: innerOf(lay, 'map'), items: gameItems(room) },
        { id: 'room', title: 'Room', tag: ACCESS.find(([a]) => a === room.access)?.[1] || '', row: true, cls: 'roombox', inner: innerOf(lay, 'room'), items: roomItems(room) },
        { id: 'settings', title: 'Settings', inner: innerOf(lay, 'settings'), items: L.settingItems(room) },
      ];
    },
  };

  // ---- players -----------------------------------------------------------------------------------
  function playerItems(room) {
    const rows = room.members.map((m, i) => {
      const kickable = L.conn.isHost && m.id !== L.conn.you;
      return { type: 'custom', cls: 'pslot-row', member: m.id, run: kickable ? () => L.kick(m) : undefined, render: ({ t, S, sel }) => bar(t, S, sel, room, m, i) };
    });
    const bots = Math.min(room.settings.bots || 0, Math.max(0, room.maxPlayers - room.members.length));
    if (bots) rows.push({ type: 'para', text: `+ ${bots} bot${bots > 1 ? 's' : ''}`, color: 'gray' });
    return rows;
  }

  function bar(t, S, sel, room, m, i) {
    const el = document.createElement('div');
    el.className = 'pslot human compact' + (sel ? ' sel' : '');
    el.dataset.member = m.id;
    const c = COLORS[i % COLORS.length][0];
    el.style.setProperty('--pc', hex(c, 0.85));
    el.style.setProperty('--pd', hex(c, 0.35));
    const txt = (s, color) => clone(t.smallText(String(s).toUpperCase(), { color }), S);
    const info = document.createElement('div');
    info.className = 'pinfo';
    const top = document.createElement('div');
    top.className = 'pname';
    top.append(txt(m.name, 'white'));
    if (m.host) top.append(crown(S));
    const tags = document.createElement('div');
    tags.className = 'ptags';
    if (m.host) tags.append(txt('Host', 'gold'));
    else if (room.inGame) tags.append(m.playing ? txt('In game', 'green') : txt('Lobby', 'gray'));
    else if (room.readyUp) tags.append(m.ready ? txt('Ready', 'green') : txt('Not ready', 'gray'));
    if (m.id === L.conn.you) tags.append(txt('You', 'white'));
    if (!m.connected) tags.append(txt('...', 'gray'));
    const rtt = m.id === L.conn.you ? L.conn.rtt : m.rtt;
    if (rtt) tags.append(txt(`${Math.round(rtt)}ms`, 'gray'));
    if (sel && L.conn.isHost && m.id !== L.conn.you) tags.append(txt('Kick', 'red'));
    info.append(top, tags);
    el.append(info);
    return el;
  }

  // ---- chat --------------------------------------------------------------------------------------
  function chatItems(inner) {
    return [
      { type: 'custom', render: ({ t, S }) => chatLog(t, S, inner) },
      { type: 'text', label: '>', wide: true, cls: 'chatline', max: 120, placeholder: 'Say something', id: 'room-chat',
        get: () => ui.chatDraft || '', set: (v) => { ui.chatDraft = v; }, submit: (v) => { ui.chatDraft = ''; L.conn.say(v); } },
    ];
  }

  function chatLog(t, S, inner) {
    const box = document.createElement('div');
    box.className = 'chatlog';
    for (const e of L.conn.chat) {
      const name = e.name ? `${e.name}: ` : '';
      app.menu.wrap(t, name + e.text, inner).forEach((line, k) => {
        const row = document.createElement('div');
        row.className = 'cline' + (e.system ? ' sys' : '');
        let rest = line.toUpperCase();
        if (k === 0 && name && rest.startsWith(name.trim().toUpperCase())) {
          row.append(clone(t.smallText(name.toUpperCase(), { color: 'gold' }), S));
          rest = rest.slice(name.length);
        }
        if (rest) row.append(clone(t.smallText(rest, { color: e.system ? 'gray' : 'white' }), S));
        box.append(row);
      });
    }
    requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
    return box;
  }

  // ---- the game ----------------------------------------------------------------------------------
  function gameItems(room) {
    const s = room.settings;
    const rules = rulesLine(s);
    return [
      { type: 'para', text: L.mapLabel ? L.mapLabel(s) : s.map, color: 'gold', center: true },
      { type: 'para', text: [s.title, s.modTitle].filter(Boolean).join(' + '), center: true },
      { type: 'para', text: `${MODE_NAME[s.mode] || s.mode}${room.inGame ? ', in game' : ''}`, color: 'gray', center: true },
      ...(rules ? [{ type: 'para', text: rules, color: 'gray', center: true }] : []),
    ];
  }

  // ---- room: the code and the invite link -------------------------------------------------------
  function roomItems(room) {
    return [
      { type: 'custom', cls: 'code-row', render: ({ t, S }) => {
        const d = document.createElement('div');
        d.className = 'roomcode';
        d.dataset.code = room.code;
        d.append(clone(t.smallText(room.code, { color: 'red' }), S * 2));
        return d;
      } },
      { type: 'action', label: ui.copied ? 'Link copied' : 'Copy link', run: () => L.copyLink() },
    ];
  }

  // ---- buttons -----------------------------------------------------------------------------------
  function buttonItems(room) {
    const items = [];
    const host = L.conn.isHost;
    const me = L.conn.me;
    if (room.inGame && !host && !ui.playing && (room.late || me?.playing || ui.pending)) items.push({ type: 'action', label: L.joinLabel(), run: () => L.joinGame() });
    if (!room.inGame && host) items.push({ type: 'action', label: 'Start', disabled: !!L.startProblem(), run: () => L.start() });
    if (!room.inGame && !host && room.readyUp) items.push({ type: 'toggle', label: 'Ready', get: () => !!me?.ready, set: (v) => L.ready(v) });
    items.push({ type: 'action', label: 'Leave', run: () => L.leave() });
    const lines = [];
    if (host && !room.inGame && L.startProblem()) lines.push([L.startProblem(), 'gray']);
    if (room.inGame && !ui.playing && !host) lines.push([room.late || me?.playing ? 'A game is under way: you can drop in.' : 'A game is under way. You play the next one.', 'gray']);
    if (!room.inGame && !host && !room.readyUp) lines.push(['The host starts the game.', 'gray']);
    if (ui.progress) lines.push([ui.progress, 'gold']);
    if (ui.status) lines.push([ui.status, 'red']);
    for (const [text, color] of lines) items.push({ type: 'para', text, color, center: true });
    return items;
  }

  return screen;
}

/** A small gold crown for the host (drawn here, not taken from any game). */
function crown(S) {
  const c = document.createElement('canvas');
  const rows = ['1.1.1', '11111', '11111', '22222'];
  c.width = 5; c.height = 4;
  const g = c.getContext('2d');
  rows.forEach((r, y) => [...r].forEach((ch, x) => {
    if (ch === '.') return;
    g.fillStyle = ch === '1' ? '#f0c040' : '#b8740c';
    g.fillRect(x, y, 1, 1);
  }));
  c.className = 'crown';
  c.style.width = 5 * S + 'px';
  c.style.height = 4 * S + 'px';
  return c;
}
