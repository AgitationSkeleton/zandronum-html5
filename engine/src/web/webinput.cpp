// [zhtml5] Keyboard and mouse from the page (replaces sdl/i_input.cpp).
//
// The page (src/engine/engine.js) listens on the canvas and calls the
// zhtml5_* functions below with DirectInput scan codes (the engine's key
// numbers, dikeys.h) and pointer-lock mouse deltas. They are queued here and
// turned into engine events in I_StartTic, as the SDL code did, so whether a
// key goes to the game or to the menus/console is decided at the same moment.
//
// The engine says when it wants the mouse (zhtml5_wants_mouse): in a level,
// with no menu, console or chat open. The page then takes pointer lock on the
// next click; it never takes it on its own.

#include <emscripten.h>
#include <ctype.h>
#include <string.h>

#include "doomtype.h"
#include "c_dispatch.h"
#include "doomdef.h"
#include "doomstat.h"
#include "m_argv.h"
#include "i_input.h"
#include "v_video.h"
#include "d_main.h"
#include "d_event.h"
#include "d_gui.h"
#include "c_console.h"
#include "c_cvars.h"
#include "i_system.h"
#include "dikeys.h"
#include "templates.h"
#include "s_sound.h"
#include "chat.h"
#include "network.h"

bool GUICapture;
static bool NativeMouse = true;

extern int paused;

// (the same cvars as the SDL build, so configs and menus carry over)
CVAR (Bool,  use_mouse,				true, CVAR_ARCHIVE|CVAR_GLOBALCONFIG)
CVAR (Bool,  m_noprescale,			false, CVAR_ARCHIVE|CVAR_GLOBALCONFIG)
CVAR (Bool,	 m_filter,				false, CVAR_ARCHIVE|CVAR_GLOBALCONFIG)
CVAR (Bool,  sdl_nokeyrepeat,		false, CVAR_ARCHIVE|CVAR_GLOBALCONFIG)
CVAR (Bool,	 cl_soundwhennotactive, true, CVAR_ARCHIVE|CVAR_GLOBALCONFIG)

CUSTOM_CVAR(Int, mouse_capturemode, 1, CVAR_GLOBALCONFIG|CVAR_ARCHIVE)
{
	if (self < 0) self = 0;
	else if (self > 2) self = 2;
}

extern constate_e ConsoleState;

void I_ProcessJoysticks ();

// ---- the queue -------------------------------------------------------------

enum { Q_KEY, Q_MOVE, Q_BUTTON, Q_WHEEL, Q_POS, Q_FOCUS };

struct WebInput
{
	int what, a, b, c, d;
};

static WebInput Queue[256];
static int QHead, QTail;
static int MouseDX, MouseDY;	// pointer-lock motion since the last tic
static int PointerX, PointerY;	// the menu pointer, in screen pixels
static int Modifiers;			// GKM_* as the page last saw them
static bool HasFocus = true;

static void Push (int what, int a = 0, int b = 0, int c = 0, int d = 0)
{
	int next = (QHead + 1) & 255;
	if (next == QTail)
		return;		// full: drop (the page cannot type this fast)
	Queue[QHead].what = what;
	Queue[QHead].a = a;
	Queue[QHead].b = b;
	Queue[QHead].c = c;
	Queue[QHead].d = d;
	QHead = next;
}

// A key: down/up, its scan code (dikeys.h), the character it types (0 if
// none), whether it is the browser's auto-repeat, and GKM_* modifiers.
extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_key (int down, int dik, int ch, int repeat, int mods)
{
	Modifiers = mods;
	if (dik > 0 && dik < 256)
		Push (Q_KEY, down, dik, ch, repeat);
}

// Pointer-locked motion, in CSS pixels (browser movementX/Y).
extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_mouse_move (int dx, int dy)
{
	MouseDX += dx;
	MouseDY += dy;
}

// 1 left, 2 right, 3 middle, 4 and 5 the side buttons.
extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_mouse_button (int button, int down, int mods)
{
	Modifiers = mods;
	Push (Q_BUTTON, button, down);
}

extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_mouse_wheel (int up, int mods)
{
	Modifiers = mods;
	Push (Q_WHEEL, up);
}

// The pointer over the canvas (menus), in engine screen pixels.
extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_mouse_pos (int x, int y)
{
	Push (Q_POS, x, y);
}

// The page gained or lost the keyboard (blur, tab switch): drop held keys.
extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_focus (int focused)
{
	Push (Q_FOCUS, focused);
}

// 1 while the game wants relative mouse look (the page may take pointer lock).
extern "C" EMSCRIPTEN_KEEPALIVE int zhtml5_wants_mouse (void)
{
	return !NativeMouse;
}

// ---- scan codes for the menus and console ------------------------------------

// The character a key types without shift (as SDL's keysyms gave it), or a GK_
// code for the keys the menus know by name.
static int GUIKey (int dik)
{
	static const char plain[256] =
	{
		0, 0, '1', '2', '3', '4', '5', '6',
		'7', '8', '9', '0', '-', '=', 0, 0,
		'q', 'w', 'e', 'r', 't', 'y', 'u', 'i',
		'o', 'p', '[', ']', 0, 0, 'a', 's',
		'd', 'f', 'g', 'h', 'j', 'k', 'l', ';',
		'\'', '`', 0, '\\', 'z', 'x', 'c', 'v',
		'b', 'n', 'm', ',', '.', '/', 0, '*',
		0, ' ',
	};
	switch (dik)
	{
	case DIK_ESCAPE:	return GK_ESCAPE;
	case DIK_BACK:		return GK_BACKSPACE;
	case DIK_TAB:		return GK_TAB;
	case DIK_RETURN:
	case DIK_NUMPADENTER: return GK_RETURN;
	case DIK_PRIOR:		return GK_PGUP;
	case DIK_NEXT:		return GK_PGDN;
	case DIK_END:		return GK_END;
	case DIK_HOME:		return GK_HOME;
	case DIK_LEFT:		return GK_LEFT;
	case DIK_RIGHT:		return GK_RIGHT;
	case DIK_UP:		return GK_UP;
	case DIK_DOWN:		return GK_DOWN;
	case DIK_DELETE:	return GK_DEL;
	case DIK_F1:		return GK_F1;
	case DIK_F2:		return GK_F2;
	case DIK_F3:		return GK_F3;
	case DIK_F4:		return GK_F4;
	case DIK_F5:		return GK_F5;
	case DIK_F6:		return GK_F6;
	case DIK_F7:		return GK_F7;
	case DIK_F8:		return GK_F8;
	case DIK_F9:		return GK_F9;
	case DIK_F10:		return GK_F10;
	case DIK_F11:		return GK_F11;
	case DIK_F12:		return GK_F12;
	}
	return (dik >= 0 && dik < 256) ? (unsigned char)plain[dik] : 0;
}

static BYTE KeyDown[256];

static void ReleaseAllKeys ()
{
	event_t event = { 0,0,0,0,0,0,0 };
	for (int i = 0; i < 256; ++i)
	{
		if (KeyDown[i])
		{
			KeyDown[i] = 0;
			event.type = EV_KeyUp;
			event.data1 = i;
			D_PostEvent (&event);
		}
	}
}

// ---- capture state, as sdl/i_input.cpp decided it ---------------------------

static void I_CheckGUICapture ()
{
	bool wantCapt;

	if (menuactive == MENU_Off)
	{
		wantCapt = ConsoleState == c_down || ConsoleState == c_falling || CHAT_GetChatMode();
	}
	else
	{
		wantCapt = (menuactive == MENU_On || menuactive == MENU_OnNoPause);
	}

	if (wantCapt != GUICapture)
	{
		GUICapture = wantCapt;
		ReleaseAllKeys ();
	}
}

static bool inGame()
{
	switch (mouse_capturemode)
	{
	default:
	case 0:
		return gamestate == GS_LEVEL;
	case 1:
		return gamestate == GS_LEVEL || gamestate == GS_INTERMISSION || gamestate == GS_FINALE;
	case 2:
		return true;
	}
}

static void I_CheckNativeMouse ()
{
	bool wantNative = !HasFocus || (!use_mouse || GUICapture || paused || demoplayback || !inGame());

	if (wantNative != NativeMouse)
	{
		NativeMouse = wantNative;
		MouseDX = MouseDY = 0;
		EM_ASM({ if (Module['onMouseWanted']) Module['onMouseWanted']($0); }, !NativeMouse);
	}
}

void I_SetMouseCapture()
{
}

void I_ReleaseMouseCapture()
{
}

// ---- events ----------------------------------------------------------------

static void PostMouseMove (int x, int y)
{
	static int lastx = 0, lasty = 0;
	event_t ev = { 0,0,0,0,0,0,0 };

	if (m_filter)
	{
		ev.x = (x + lastx) / 2;
		ev.y = (y + lasty) / 2;
	}
	else
	{
		ev.x = x;
		ev.y = y;
	}
	lastx = x;
	lasty = y;
	if (ev.x | ev.y)
	{
		ev.type = EV_Mouse;
		D_PostEvent (&ev);
	}
}

static void KeyEvent (const WebInput &in)
{
	event_t event = { 0,0,0,0,0,0,0 };
	const bool down = in.a != 0;
	const int dik = in.b, ch = in.c;
	const bool repeat = in.d != 0;

	if (!GUICapture)
	{
		if (repeat)
			return;			// the game sees held keys, not the browser's repeats
		if (down == (KeyDown[dik] != 0))
			return;
		KeyDown[dik] = down;
		event.type = down ? EV_KeyDown : EV_KeyUp;
		event.data1 = dik;
		int sym = GUIKey (dik);
		if (sym >= 32 && sym < 128)
			event.data2 = sym;
		D_PostEvent (&event);
		return;
	}

	if (repeat && sdl_nokeyrepeat)
		return;
	event.type = EV_GUI_Event;
	event.subtype = down ? (repeat ? EV_GUI_KeyRepeat : EV_GUI_KeyDown) : EV_GUI_KeyUp;
	event.data3 = Modifiers;
	event.data1 = GUIKey (dik);
	event.data2 = ch & 0xff;
	if (event.data1 != 0 && event.data1 < 128)
	{
		event.data1 = toupper (event.data1);
		D_PostEvent (&event);
	}
	if (ch >= 32 && ch < 256 && ch != 127 && event.subtype != EV_GUI_KeyUp)
	{
		event.subtype = EV_GUI_Char;
		event.data1 = ch;
		event.data2 = (Modifiers & GKM_ALT) != 0;
		event.data3 = 0;
		D_PostEvent (&event);
	}
}

static void ButtonEvent (const WebInput &in)
{
	event_t event = { 0,0,0,0,0,0,0 };
	const int button = in.a;
	const bool down = in.b != 0;

	if (!GUICapture)
	{
		switch (button)
		{
		case 1: event.data1 = KEY_MOUSE1; break;
		case 2: event.data1 = KEY_MOUSE2; break;
		case 3: event.data1 = KEY_MOUSE3; break;
		case 4: event.data1 = KEY_MOUSE4; break;
		case 5: event.data1 = KEY_MOUSE5; break;
		default: return;
		}
		event.type = down ? EV_KeyDown : EV_KeyUp;
		D_PostEvent (&event);
	}
	else if (button >= 1 && button <= 3)
	{
		event.type = EV_GUI_Event;
		event.data1 = PointerX;
		event.data2 = PointerY;
		event.data3 = Modifiers;
		// (EV_GUI_LButtonDown, then +3 per button: left, middle, right as SDL numbered them)
		static const int sdlbutton[4] = { 0, 1, 3, 2 };
		event.subtype = (down ? EV_GUI_LButtonDown : EV_GUI_LButtonUp) + (sdlbutton[button] - 1) * 3;
		D_PostEvent (&event);
	}
}

static void WheelEvent (const WebInput &in)
{
	event_t event = { 0,0,0,0,0,0,0 };
	const int key = in.a ? KEY_MWHEELUP : KEY_MWHEELDOWN;

	if (GUICapture)
	{
		event.type = EV_GUI_Event;
		event.subtype = in.a ? EV_GUI_WheelUp : EV_GUI_WheelDown;
		event.data3 = Modifiers;
		D_PostEvent (&event);
	}
	else
	{
		// (a wheel notch is a press and a release, as SDL's buttons 4 and 5 were)
		event.type = EV_KeyDown;
		event.data1 = key;
		D_PostEvent (&event);
		event.type = EV_KeyUp;
		D_PostEvent (&event);
	}
}

void I_GetEvent ()
{
	while (QTail != QHead)
	{
		WebInput in = Queue[QTail];
		QTail = (QTail + 1) & 255;
		switch (in.what)
		{
		case Q_KEY:		KeyEvent (in); break;
		case Q_BUTTON:	ButtonEvent (in); break;
		case Q_WHEEL:	WheelEvent (in); break;
		case Q_POS:
			PointerX = in.a;
			PointerY = in.b;
			if (GUICapture)
			{
				event_t event = { 0,0,0,0,0,0,0 };
				event.type = EV_GUI_Event;
				event.subtype = EV_GUI_MouseMove;
				event.data1 = PointerX;
				event.data2 = PointerY;
				event.data3 = Modifiers;
				D_PostEvent (&event);
			}
			break;
		case Q_FOCUS:
			HasFocus = in.a != 0;
			if (!HasFocus)
				ReleaseAllKeys ();
			if (( NETWORK_GetState() != NETSTATE_CLIENT ) || ( cl_soundwhennotactive == false ))
				S_SetSoundPaused (HasFocus);
			break;
		}
	}

	if (use_mouse && !NativeMouse)
	{
		int x = MouseDX, y = MouseDY;
		MouseDX = MouseDY = 0;
		if (!m_noprescale)
		{
			x *= 3;
			y *= 2;
		}
		PostMouseMove (x, -y);
	}
	else
	{
		MouseDX = MouseDY = 0;
	}
}

void I_StartTic ()
{
	I_CheckGUICapture ();
	I_CheckNativeMouse ();
	I_ProcessJoysticks ();	// (webjoystick.cpp: the page's gamepads, read as often as the keys)
	I_GetEvent ();
}

void I_StartFrame ()
{
}
