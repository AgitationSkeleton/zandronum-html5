// What touch play needs around the game (src/input/touch.js draws the controls themselves):
//
//   - the quick menu (the Menu button): Resume, Zandronum's own menu, Touch controls, Move the
//     controls, Quit to title. Single player pauses under it; online it cannot (it says so).
//   - the chat bar: an HTML text box at the top (enterkeyhint "send"), focused inside the tap so a
//     phone's keyboard opens. Enter sends through the engine's own chat send (engine.chat), never as
//     a console command.
//   - the console bar: a command line for the engine's console (engine.command per line).
//   - a text field in Zandronum's menus (Player Setup's name, a saved game's name): a box the
//     phone's keyboard types into, each character passed on to the engine.
//   - Back over Zandronum's own menus (Esc: they have no other way back by touch).
//   - "Turn your phone sideways" in portrait.
//
// The keyboard must not resize the game: index.html's viewport has interactive-widget=
// overlays-content (Chrome); the bars sit in the visual viewport (iOS scrolls the page instead).

import { touchSettings } from '../input/touchsettings.js';

const ST_MENU = 2, ST_CONSOLE = 4, ST_TEXT = 15, ST_TEAM = 17, ST_NET = 14;

export class TouchUi {
  /** app: the shell (engine, menu, S, quitToTitle, touch). */
  constructor(app, host) {
    this.app = app;
    this.host = host;
    this.root = document.createElement('div');
    this.root.className = 'touch-ui';
    document.body.append(this.root);
    for (const ev of ['pointerdown', 'pointermove', 'pointerup']) this.root.addEventListener(ev, (e) => e.stopPropagation());

    this.back = button('Back', 'touch-back', () => this.app.engine?.pressKey('Escape'));
    this.root.append(this.back);

    // the chat / console bar
    this.bar = document.createElement('form');
    this.bar.className = 'touch-bar';
    this.input = document.createElement('input');
    Object.assign(this.input, { type: 'text', autocomplete: 'off', spellcheck: false, maxLength: 120 });
    this.input.setAttribute('enterkeyhint', 'send');
    this.input.setAttribute('autocapitalize', 'off');
    this.team = button('All', 'touch-team', () => { this.teamOn = !this.teamOn; this.team.textContent = this.teamOn ? 'Team' : 'All'; this.input.focus(); });
    this.send = button('Send', 'touch-send', () => this.submit());
    this.close = button('\u00d7', 'touch-close', () => this.closeBar());
    this.bar.append(this.team, this.input, this.send, this.close);
    this.bar.addEventListener('submit', (e) => { e.preventDefault(); this.submit(); });
    this.input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); this.closeBar(); }
      if (this.mode === 'console' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        this.histAt = Math.max(0, Math.min(this.history.length, (this.histAt ?? this.history.length) + (e.key === 'ArrowUp' ? -1 : 1)));
        this.input.value = this.history[this.histAt] || '';
      }
    });
    this.input.addEventListener('keyup', (e) => e.stopPropagation());
    this.root.append(this.bar);
    this.history = [];

    // a text field of Zandronum's menus: every character typed goes on to the engine
    this.typer = document.createElement('input');
    Object.assign(this.typer, { type: 'text', className: 'touch-typer', autocomplete: 'off', spellcheck: false, value: ' ' });
    this.typer.setAttribute('autocapitalize', 'off');
    this.typer.setAttribute('enterkeyhint', 'done');
    this.typer.placeholder = 'Type here';
    this.typer.addEventListener('input', (e) => this.typed(e));
    this.typer.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); this.app.engine?.pressKey('Enter'); }
      else if (e.key === 'Escape') { e.preventDefault(); this.app.engine?.pressKey('Escape'); }
    });
    this.typer.addEventListener('keyup', (e) => e.stopPropagation());
    this.root.append(this.typer);

    this.rotate = document.createElement('div');
    this.rotate.className = 'touch-rotate';
    this.rotate.textContent = 'Turn your phone sideways';
    this.rotate.addEventListener('pointerup', () => { this.rotateDismissed = true; this.rotate.classList.remove('on'); });
    this.root.append(this.rotate);

    this.onViewport = () => this.place();
    window.visualViewport?.addEventListener('resize', this.onViewport);
    window.visualViewport?.addEventListener('scroll', this.onViewport);
  }

  /** Each frame of touch play (touch.js hooks.onState): Back, the text field, the hint. */
  state(st) {
    const on = !!st && document.body.dataset.state === 'game' && !document.body.classList.contains('menu-open');
    const menu = on && !!st[ST_MENU];
    this.back.classList.toggle('on', menu && !st[ST_TEXT]);
    const text = on && !!st[ST_TEXT];
    if (text !== this.texting) {
      this.texting = text;
      this.typer.classList.toggle('on', text);
      if (text) { this.typer.value = ' '; try { this.typer.focus({ preventScroll: true }); } catch { /* a tap focuses it */ } }
      else if (document.activeElement === this.typer) { this.typer.blur(); this.app.engine?.focus(); }
    }
    if (this.mode === 'console' && on && st[ST_CONSOLE] === 0 && this.bar.classList.contains('on')) this.closeBar(false);
    this.teamGame = on && !!st[ST_TEAM] && st[ST_NET] === 2;
    const portrait = on && innerHeight > innerWidth * 1.1 && matchMedia('(pointer: coarse)').matches;
    this.rotate.classList.toggle('on', portrait && !this.rotateDismissed);
  }

  /** Characters from the phone's keyboard into Zandronum's text field (a space stays in the box, so Backspace always has something to delete). */
  typed(e) {
    const eng = this.app.engine;
    const v = this.typer.value;
    if (e.inputType === 'deleteContentBackward' || v.length < 1) eng?.pressKey('Backspace');
    else if (v.length > 1) eng?.typeText(v.slice(1));
    this.typer.value = ' ';
    try { this.typer.setSelectionRange(1, 1); } catch { /* fine */ }
  }

  // ---- the chat and console bars -------------------------------------------------------------

  /** Opened by the Chat button, inside its tap (touch.js up()): the keyboard opens on phones. */
  openChat() {
    this.mode = 'chat';
    this.teamOn = false;
    this.team.textContent = 'All';
    this.team.style.display = this.teamGame ? '' : 'none';
    this.input.placeholder = 'Say...';
    this.input.setAttribute('enterkeyhint', 'send');
    this.openBar();
  }

  openConsole() {
    this.mode = 'console';
    this.team.style.display = 'none';
    this.input.placeholder = 'Console command';
    this.input.setAttribute('enterkeyhint', 'go');
    this.app.engine?.command('toggleconsole');
    this.histAt = this.history.length;
    this.openBar();
  }

  openBar() {
    this.input.value = '';
    this.bar.classList.add('on');
    this.place();
    this.input.focus({ preventScroll: true });
    this.app.touch?.sink.release();
  }

  closeBar(toggle = true) {
    if (!this.bar.classList.contains('on')) return;
    this.bar.classList.remove('on');
    this.input.blur();
    this.app.engine?.focus();         // (Zandronum pauses a single-player game without the keyboard)
    if (this.mode === 'console' && toggle && this.app.engine?.running) {
      const st = this.app.engine.touchStatus();
      if (st && st[ST_CONSOLE] !== 0) this.app.engine.command('toggleconsole');
    }
    this.mode = null;
  }

  submit() {
    const text = this.input.value.trim();
    const eng = this.app.engine;
    if (this.mode === 'console') {
      if (text) { eng?.command(text); this.history.push(text); this.histAt = this.history.length; }
      this.input.value = '';
      return;
    }
    if (text) eng?.chat(this.teamOn, text);
    this.closeBar();
  }

  /** The bars in the visual viewport (iOS moves the page for its keyboard). */
  place() {
    const vv = window.visualViewport;
    const top = vv ? vv.offsetTop : 0;
    this.bar.style.transform = `translateY(${top}px)`;
    this.typer.style.transform = `translate(-50%, ${top}px)`;
  }

  /** The game ended: everything shut. */
  hide() {
    this.closeBar(false);
    this.back.classList.remove('on');
    this.typer.classList.remove('on');
    this.texting = false;
    this.rotate.classList.remove('on');
  }
}

function button(text, cls, run) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = text;
  b.addEventListener('click', (e) => { e.preventDefault(); run(); });
  return b;
}

/**
 * The touch quick menu (the Menu button): a screen of the shell's menu over the game. Single player
 * pauses under it; online the game goes on (it says so).
 */
export function quickMenu(app) {
  const online = !!app.session;
  const resume = () => app.closeQuickMenu();
  // ShareDoom's pause menu: Paused, Resume, Options, Quit Game (online the game goes on: it says so)
  return {
    titlePic: 'M_PAUSE',
    title: 'Paused',
    big: true,
    onBack: () => { resume(); return false; },
    items: () => [
      { type: 'action', label: 'Resume', run: resume },
      { type: 'action', label: 'Options', run: () => app.menu.push(quickOptions(app)) },
      // (single player: Zandronum's own Load and Save game screens, as ShareDoom's pause menu has them)
      ...(online ? [] : [
        { type: 'action', label: 'Load game', pic: 'M_LOADG', run: () => { app.closeQuickMenu(); app.engine?.command('menu_load'); } },
        { type: 'action', label: 'Save game', pic: 'M_SAVEG', run: () => { app.closeQuickMenu(); app.engine?.command('menu_save'); } },
      ]),
      ...(online ? [{ type: 'action', label: 'Chat', run: () => { app.closeQuickMenu(); app.touchUi.openChat(); } }] : []),
      { type: 'action', label: 'Quit Game', pic: 'M_QUITG', run: () => app.quitToTitle() },
      ...(online ? [{ type: 'gap' }, { type: 'para', text: app.netLine?.() || 'Online: the game goes on while this menu is open.', center: true, color: 'gray' }] : []),
    ],
  };
}

/** The pause menu's Options: Zandronum's own menu (its controls, sound, game options) and the touch controls'. */
function quickOptions(app) {
  return {
    title: 'Options',
    items: () => [
      { type: 'action', label: 'Game options', run: () => { app.closeQuickMenu(); app.engine?.pressKey('Escape'); } },
      { type: 'action', label: 'Touch controls', run: () => app.menu.push(app.S.touch()) },
      { type: 'action', label: 'Move the controls', run: () => app.editTouchLayout(true) },
      { type: 'action', label: 'Performance', run: () => app.menu.push(app.S.performance()) },
      ...(touchSettings.touchControls === 'off' ? [{ type: 'para', text: 'Touch controls are off.', center: true, color: 'gray' }] : []),
    ],
  };
}
