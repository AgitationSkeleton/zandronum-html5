// [zhtml5] Gamepads from the page (replaces sdl/i_joystick.cpp).
//
// The page (src/input/gamepad.js) reads the Gamepad API and calls zhtml5_pad
// whenever a pad's state changes: its buttons as two masks in the standard
// mapping's order (one for pads with the standard layout, one for pads used by
// their Nintendo labels), and its sticks after the page's dead zone. Here they
// become Zandronum keys and joystick axes, as the XInput backend makes them
// (win32/i_xinput.cpp), so everything goes through the bind table: mods'
// KEYCONF actions, weapon slots, Customize Controls and the menus.
//
//   standard pads   A B X Y -> pad_a pad_b pad_x pad_y
//   Nintendo pads   by label: A joy1, B joy2, X joy3, Y joy4 (menu.cpp takes
//                   joy1 as Enter and joy2 as Back, so A confirms and B goes
//                   back by the labels, as the shell's menus do)
//   both            LB/L lshoulder, RB/R rshoulder, LT/ZL ltrigger, RT/ZR
//                   rtrigger, Back/Minus pad_back, Start/Plus pad_start,
//                   L3 lthumb, R3 rthumb, the D-pad dpad*; a stick pushed past
//                   half way is also lstick*/rstick* (the menus' cursor)
//
// One controller for Zandronum's Controller options, "Gamepad" (identifier
// WebPad: its settings do not depend on which pad is plugged in). Axes: left
// stick X/Y (strafe, move), right stick X/Y (turn, look); the right stick has
// the page's turn curve and speeds (zhtml5_pad_speed).
//
// The default pad binds (the PsyDoomX layout with Zandronum's actions, the
// user's): written once into the ini (zh_padbinds), and by zh_padbinds_reset.

#include <emscripten.h>
#include <math.h>
#include <string.h>

#include "doomtype.h"
#include "doomdef.h"
#include "doomstat.h"
#include "templates.h"
#include "m_joy.h"
#include "c_bind.h"
#include "c_cvars.h"
#include "c_dispatch.h"
#include "d_event.h"
#include "gameconfigfile.h"
#include "cmdlib.h"
#include "v_text.h"

extern FGameConfigFile *GameConfig;

// The pad binds' version in this ini: below PADBINDS_VERSION, the defaults are written.
CVAR (Int, zh_padbinds, 0, CVAR_ARCHIVE|CVAR_GLOBALCONFIG)
static const int PADBINDS_VERSION = 2;   // 2: ShareDoom's layout exactly (1 had jump, crouch, reload, alt fire)

// The sticks run at full tilt and walk at half (g_game.cpp), else they go at the keyboard's speed.
CVAR (Bool, zh_padrun, true, CVAR_ARCHIVE|CVAR_GLOBALCONFIG)

// ---- the controller ----------------------------------------------------------

enum { AXIS_LX, AXIS_LY, AXIS_RX, AXIS_RY, NUM_AXES };

static const char *const AxisNames[NUM_AXES] =
{
	"Left Stick X", "Left Stick Y", "Right Stick X", "Right Stick Y"
};
static const EJoyAxis DefaultAxisMap[NUM_AXES] =
{
	JOYAXIS_Side, JOYAXIS_Forward, JOYAXIS_Yaw, JOYAXIS_Pitch
};

class FWebPad : public IJoystickConfig
{
public:
	FWebPad() { SetDefaultConfig(); }

	FString GetName() { return "Gamepad"; }
	float GetSensitivity() { return Multiplier; }
	void SetSensitivity(float scale) { Multiplier = scale; }

	int GetNumAxes() { return NUM_AXES; }
	float GetAxisDeadZone(int axis) { return Axes[axis].DeadZone; }
	EJoyAxis GetAxisMap(int axis) { return Axes[axis].GameAxis; }
	const char *GetAxisName(int axis) { return AxisNames[axis]; }
	float GetAxisScale(int axis) { return Axes[axis].Multiplier; }

	void SetAxisDeadZone(int axis, float zone) { Axes[axis].DeadZone = clamp(zone, 0.f, 0.9f); }
	void SetAxisMap(int axis, EJoyAxis gameaxis) { Axes[axis].GameAxis = gameaxis; }
	void SetAxisScale(int axis, float scale) { Axes[axis].Multiplier = scale; }

	bool IsSensitivityDefault() { return Multiplier == 1.f; }
	// (the page applies the dead zone: the engine's own stays 0 so the two do not stack)
	bool IsAxisDeadZoneDefault(int axis) { return Axes[axis].DeadZone == 0.f; }
	bool IsAxisMapDefault(int axis) { return Axes[axis].GameAxis == DefaultAxisMap[axis]; }
	bool IsAxisScaleDefault(int axis) { return Axes[axis].Multiplier == 1.f; }

	void SetDefaultConfig()
	{
		Multiplier = 1.f;
		for (int i = 0; i < NUM_AXES; ++i)
		{
			Axes[i].DeadZone = 0.f;
			Axes[i].GameAxis = DefaultAxisMap[i];
			Axes[i].Multiplier = 1.f;
		}
	}
	FString GetIdentifier() { return "WebPad"; }

	// Add the sticks to the game axes (values: right and down positive, as the
	// Gamepad API gives them; the game axes as i_xinput.cpp fills them).
	void AddAxes(float axes[NUM_JOYAXIS], const float *value)
	{
		for (int i = 0; i < NUM_AXES; ++i)
		{
			float v = value[i];
			float m = fabsf(v);
			if (m <= Axes[i].DeadZone)
				continue;
			v = (v < 0 ? -1.f : 1.f) * (m - Axes[i].DeadZone) / (1.f - Axes[i].DeadZone);
			if (Axes[i].GameAxis > JOYAXIS_None && Axes[i].GameAxis < NUM_JOYAXIS)
				axes[Axes[i].GameAxis] -= v * Multiplier * Axes[i].Multiplier;
		}
	}

	struct AxisInfo
	{
		float DeadZone;
		float Multiplier;
		EJoyAxis GameAxis;
	} Axes[NUM_AXES];
	float Multiplier;
};

static FWebPad Pad;
static bool PadConfigLoaded;
static bool PadSeen;			// the page has sent a pad's state at least once

// What the page sent last, and what the engine has posted events for.
static int StdMask, NinMask;
static float Stick[NUM_AXES];
static int PostedStd, PostedNin;
static BYTE PostedLStick, PostedRStick;
static float TurnSpeed = 1.f, LookSpeed = 0.3f;

// Standard mapping buttons 0..15 -> keys (Home, 16, is the browser's/system's)
static const int StdKeys[16] =
{
	KEY_PAD_A, KEY_PAD_B, KEY_PAD_X, KEY_PAD_Y,
	KEY_PAD_LSHOULDER, KEY_PAD_RSHOULDER, KEY_PAD_LTRIGGER, KEY_PAD_RTRIGGER,
	KEY_PAD_BACK, KEY_PAD_START, KEY_PAD_LTHUMB, KEY_PAD_RTHUMB,
	KEY_PAD_DPAD_UP, KEY_PAD_DPAD_DOWN, KEY_PAD_DPAD_LEFT, KEY_PAD_DPAD_RIGHT,
};
// A Nintendo-layout pad by its labels: the face buttons by position are B (bottom), A (right),
// Y (left), X (top); everything else is where a standard pad has it.
static const int NinKeys[16] =
{
	KEY_JOY2, KEY_JOY1, KEY_JOY4, KEY_JOY3,
	KEY_PAD_LSHOULDER, KEY_PAD_RSHOULDER, KEY_PAD_LTRIGGER, KEY_PAD_RTRIGGER,
	KEY_PAD_BACK, KEY_PAD_START, KEY_PAD_LTHUMB, KEY_PAD_RTHUMB,
	KEY_PAD_DPAD_UP, KEY_PAD_DPAD_DOWN, KEY_PAD_DPAD_LEFT, KEY_PAD_DPAD_RIGHT,
};

// A key that both masks can hold (shoulders, D-pad...) is down while either has it.
static void PostKeys (int oldstd, int oldnin, int newstd, int newnin)
{
	BYTE was[NUM_KEYS], now[NUM_KEYS];
	memset (was, 0, sizeof(was));
	memset (now, 0, sizeof(now));
	for (int i = 0; i < 16; ++i)
	{
		if (oldstd & (1 << i)) was[StdKeys[i]] = 1;
		if (oldnin & (1 << i)) was[NinKeys[i]] = 1;
		if (newstd & (1 << i)) now[StdKeys[i]] = 1;
		if (newnin & (1 << i)) now[NinKeys[i]] = 1;
	}
	event_t ev = { 0,0,0,0,0,0,0 };
	for (int k = 0; k < NUM_KEYS; ++k)
	{
		if (was[k] != now[k])
		{
			ev.type = now[k] ? EV_KeyDown : EV_KeyUp;
			ev.data1 = k;
			D_PostEvent (&ev);
		}
	}
}

// A stick pushed past half way is also four direction buttons (lstickright...).
static BYTE StickButtons (float x, float y)
{
	return (x * x + y * y >= 0.25f) ? (BYTE)Joy_XYAxesToButtons (x, y) : 0;
}

// ---- default binds -------------------------------------------------------------

// ShareDoom's layout (the user's PsyDoomX and Doom 64 ports; docs/PLAN.md): Fire RT; Use A, X and
// R3; Use + run (hold) LT; Toggle always run L3; weapons LB/Y and RB/B; the D-pad's weapon pairs (up
// super shotgun/shotgun, down rocket launcher/chainsaw, left BFG/plasma rifle, right chaingun/pistol);
// Back the automap; Start the menu. Nintendo pads by label: A use, B run, Y previous weapon, X next
// weapon, the rest by position as above. Jump, crouch, reload and alt fire are not on a button
// (as in ShareDoom): bindable in Customize Controls.
static const FBinding PadBinds[] =
{
	{ "pad_a",		"+use" },
	{ "pad_b",		"weapnext" },
	{ "pad_x",		"+use" },
	{ "pad_y",		"weapprev" },
	{ "joy1",		"+use" },
	{ "joy2",		"+speed" },
	{ "joy3",		"weapnext" },
	{ "joy4",		"weapprev" },
	{ "lshoulder",	"weapprev" },
	{ "rshoulder",	"weapnext" },
	{ "ltrigger",	"+zh_userun" },
	{ "rtrigger",	"+attack" },
	{ "lthumb",		"toggle cl_run" },
	{ "rthumb",		"+use" },
	{ "dpadup",		"slot 3" },
	{ "dpaddown",	"zh_slotpair 5 1" },
	{ "dpadleft",	"zh_slotpair 7 6" },
	{ "dpadright",	"zh_slotpair 4 2" },
	{ "pad_back",	"togglemap" },
	{ "pad_start",	"menu_main" },
	{ NULL, NULL }
};

static void SetPadBinds ()
{
	// every key a pad can send: its buttons, the generic joy1-4, the stick directions
	for (int k = KEY_PAD_LTHUMB_RIGHT; k <= KEY_PAD_Y; ++k)
	{
		Bindings.SetBind (k, "");
		DoubleBindings.SetBind (k, "");
	}
	for (int k = KEY_JOY1; k <= KEY_JOY4; ++k)
	{
		Bindings.SetBind (k, "");
		DoubleBindings.SetBind (k, "");
	}
	Bindings.SetBinds (PadBinds);
	use_joystick = true;
	zh_padbinds = PADBINDS_VERSION;
}

CCMD (zh_padbinds_reset)
{
	SetPadBinds ();
	Printf ("Gamepad buttons reset.\n");
}

// Use and Reload on one button (X): both pressed and released together.
// (the key that pressed it is passed on, so another key holding +use keeps it held)
static void UseReload (int key, bool down)
{
	char cmd[] = "+use; +reload";
	if (!down)
		cmd[0] = cmd[6] = '-';
	AddCommandString (cmd, key);
}
static void UseReloadDown (FCommandLine &, APlayerPawn *, int key) { UseReload (key, true); }
static void UseReloadUp (FCommandLine &, APlayerPawn *, int key) { UseReload (key, false); }
static FConsoleCommand UseReloadDownCmd ("+zh_usereload", UseReloadDown);
static FConsoleCommand UseReloadUpCmd ("-zh_usereload", UseReloadUp);

// Use + run (hold), ShareDoom's LT: both pressed and released together.
static void UseRun (int key, bool down)
{
	char cmd[] = "+use; +speed";
	if (!down)
		cmd[0] = cmd[6] = '-';
	AddCommandString (cmd, key);
}
static void UseRunDown (FCommandLine &, APlayerPawn *, int key) { UseRun (key, true); }
static void UseRunUp (FCommandLine &, APlayerPawn *, int key) { UseRun (key, false); }
static FConsoleCommand UseRunDownCmd ("+zh_userun", UseRunDown);
static FConsoleCommand UseRunUpCmd ("-zh_userun", UseRunUp);

// ---- the page's calls ---------------------------------------------------------------

// A pad's state: buttons held (standard mapping order, bits 0-15) on standard-layout pads and
// on Nintendo-layout pads, and the sticks (-1..1, right and down positive, after the page's
// dead zone; the right stick also after its look setting and inversion).
extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_pad (int stdmask, int ninmask, float lx, float ly, float rx, float ry)
{
	StdMask = stdmask & 0xffff;
	NinMask = ninmask & 0xffff;
	Stick[AXIS_LX] = clamp (lx, -1.f, 1.f);
	Stick[AXIS_LY] = clamp (ly, -1.f, 1.f);
	Stick[AXIS_RX] = clamp (rx, -1.f, 1.f);
	Stick[AXIS_RY] = clamp (ry, -1.f, 1.f);
	PadSeen = true;
}

// Everything let go (blur, unplugged, the page paused the pads).
extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_pad_reset (void)
{
	zhtml5_pad (0, 0, 0, 0, 0, 0);
}

// The right stick's speeds: turn and look at full stick, as fractions of the engine's
// joystick turn (1280 angle units a tic) and look (2048) at sensitivity 1.
extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_pad_speed (float turn, float look)
{
	TurnSpeed = clamp (turn, 0.f, 4.f);
	LookSpeed = clamp (look, 0.f, 4.f);
}

// ---- the engine's joystick interface --------------------------------------------------

static void LoadPadConfig ()
{
	if (!PadConfigLoaded && GameConfig != NULL)
	{
		M_LoadJoystickConfig (&Pad);
		PadConfigLoaded = true;
	}
}

// (webapi.cpp: before the ini is written)
void I_WebSaveJoystickConfig ()
{
	if (PadConfigLoaded && GameConfig != NULL)
		M_SaveJoystickConfig (&Pad);
}

void I_StartupJoysticks ()
{
}

void I_ShutdownJoysticks ()
{
}

void I_GetJoysticks (TArray<IJoystickConfig *> &sticks)
{
	sticks.Clear ();
	LoadPadConfig ();
	sticks.Push (&Pad);
}

void I_GetAxes (float axes[NUM_JOYAXIS])
{
	for (int i = 0; i < NUM_JOYAXIS; ++i)
	{
		axes[i] = 0;
	}
	if (!use_joystick || !PadSeen)
		return;
	LoadPadConfig ();
	// the right stick: a curve for fine aim near the centre (ShareDoom's), times the speeds
	float v[NUM_AXES];
	v[AXIS_LX] = Stick[AXIS_LX];
	v[AXIS_LY] = Stick[AXIS_LY];
	v[AXIS_RX] = Stick[AXIS_RX] * fabsf (Stick[AXIS_RX]) * TurnSpeed;
	v[AXIS_RY] = Stick[AXIS_RY] * fabsf (Stick[AXIS_RY]) * LookSpeed;
	Pad.AddAxes (axes, v);
}

// (webinput.cpp, every frame before the events are read)
void I_ProcessJoysticks ()
{
	// the default pad binds, once, when the ini and its binds are in (and a mod's KEYCONF)
	if (zh_padbinds < PADBINDS_VERSION && GameConfig != NULL && gamestate != GS_STARTUP)
		SetPadBinds ();
	if (!PadSeen)
		return;
	const bool on = use_joystick;
	const int std = on ? StdMask : 0, nin = on ? NinMask : 0;
	if (std != PostedStd || nin != PostedNin)
	{
		PostKeys (PostedStd, PostedNin, std, nin);
		PostedStd = std;
		PostedNin = nin;
	}
	BYTE l = on ? StickButtons (Stick[AXIS_LX], Stick[AXIS_LY]) : 0;
	BYTE r = on ? StickButtons (Stick[AXIS_RX], Stick[AXIS_RY]) : 0;
	if (l != PostedLStick)
	{
		Joy_GenerateButtonEvents (PostedLStick, l, 4, KEY_PAD_LTHUMB_RIGHT);
		PostedLStick = l;
	}
	if (r != PostedRStick)
	{
		Joy_GenerateButtonEvents (PostedRStick, r, 4, KEY_PAD_RTHUMB_RIGHT);
		PostedRStick = r;
	}
}

IJoystickConfig *I_UpdateDeviceList ()
{
	return NULL;
}
