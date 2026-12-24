// [zhtml5] Touch controls from the page (src/input/touch.js), and what the page needs to know
// to draw them (zhtml5_touch_status).
//
// Everything here ends up as ordinary input, exactly what a release client makes from a
// joystick, a mouse and key binds: analog forward and side moves, view angle and pitch changes,
// and buttons held as if by a key. Nothing new goes on the wire (docs/research/compat.md):
//
//   zhtml5_touch_axes    held stick values: G_BuildTiccmd adds them as it adds a joystick's
//                        (zhtml5_touch_ticcmd), the turn and look rates through G_AddViewAngle /
//                        G_AddViewPitch (which obeys the server's no-freelook)
//   zhtml5_touch_look    a swipe: straight onto the view, as the mouse does (G_AddViewAngle with
//                        mouse = true)
//   zhtml5_touch_button  holds a button (+attack, +use...) by a key number no keyboard has, so a
//                        key and a touch on the same button never let go of each other; a press
//                        and release inside one tic still reaches one ticcmd
//   zhtml5_chat          a chat line from the page's own text box, through chat.cpp's own send
//                        (never parsed as console commands)
//   zhtml5_touch_autouse auto-use, as Doom Classic for iOS and ShareDoom: while touch plays, Use is
//                        held in the ticcmd whenever a line the player could use is in reach (the
//                        checks of P_UseTraverse, read only); the game then uses it once, as a held
//                        Use key does. A Use tap then lets go of it for that tic (a bad auto-use)
//   zhtml5_automap_touch a drag pans the automap, a pinch zooms it (am_map.cpp AM_TouchPan)
//
// `local` is the local player (0 until there is splitscreen).

#include <emscripten.h>
#include <math.h>
#include <string.h>

#include "doomtype.h"
#include "templates.h"
#include "doomdef.h"
#include "doomstat.h"
#include "d_player.h"
#include "c_dispatch.h"
#include "c_console.h"
#include "c_bind.h"
#include "g_game.h"
#include "g_level.h"
#include "gi.h"
#include "menu/menu.h"
#include "p_local.h"
#include "p_lnspec.h"
#include "r_defs.h"
#include "d_ticcmd.h"
#include "chat.h"
#include "network.h"
#include "callvote.h"
#include "gamemode.h"
#include "cl_demo.h"
#include "a_pickups.h"
#include "r_state.h"
#include "r_data/sprites.h"
#include "textures/textures.h"
#include "textures/bitmap.h"
#include "zhtml5.h"

extern int paused;
extern bool automapactive;
void chat_SendMessage( ULONG ulMode, const char *pszString );

// ---- buttons ---------------------------------------------------------------------------------

// The page's button ids (touch.js TOUCH_BUTTON): the engine's own buttons (c_dispatch.cpp).
static FButtonStatus *const Buttons[] =
{
	&Button_Attack, &Button_AltAttack, &Button_Use, &Button_Jump, &Button_Crouch,
	&Button_Speed, &Button_ShowScores, &Button_Reload, &Button_Zoom,
	&Button_User1, &Button_User2, &Button_User3, &Button_User4,
	&Button_Klook, &Button_MoveUp, &Button_MoveDown,
	&Button_AM_ZoomIn, &Button_AM_ZoomOut,
};
enum { NUM_TOUCH_BUTTONS = sizeof(Buttons) / sizeof(Buttons[0]) };

// (key numbers no keyboard, mouse or pad has: below KEY_DBLCLICKED, above every real key)
static const int TOUCH_KEY = 0x7000;

static bool Held[NUM_TOUCH_BUTTONS];		// the page holds it
static bool Pressed[NUM_TOUCH_BUTTONS];		// the engine has it down for us
static bool Seen[NUM_TOUCH_BUTTONS];		// a ticcmd was built while it was down

extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_touch_button (int local, int id, int down)
{
	if (local != 0 || id < 0 || id >= NUM_TOUCH_BUTTONS)
		return;
	Held[id] = down != 0;
	if (down && !Pressed[id])
	{
		Buttons[id]->PressKey (TOUCH_KEY + id);
		Pressed[id] = true;
		Seen[id] = false;
	}
	// (a release waits for a ticcmd with the button in it: zhtml5_touch_ticcmd)
	else if (!down && Pressed[id] && Seen[id])
	{
		Buttons[id]->ReleaseKey (TOUCH_KEY + id);
		Pressed[id] = false;
	}
}

// ---- sticks and look -------------------------------------------------------------------------

static float AxisForward, AxisSide;		// -1..1 (forward +, right +): a full push runs
static float RateYaw, RatePitch;		// view change a tic, G_AddViewAngle / G_AddViewPitch units
static double CarryYaw, CarryPitch;

extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_touch_axes (int local, float forward, float side, float yaw, float pitch)
{
	if (local != 0)
		return;
	AxisForward = clamp (forward, -1.f, 1.f);
	AxisSide = clamp (side, -1.f, 1.f);
	RateYaw = yaw;
	RatePitch = pitch;
}

// A swipe: dyaw + turns right, dpitch + looks up, in G_AddViewAngle units (65536 a full turn).
extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_touch_look (int local, float dyaw, float dpitch)
{
	if (local != 0 || gamestate != GS_LEVEL)
		return;
	CarryYaw += dyaw;
	CarryPitch += dpitch;
	int y = (int)CarryYaw, p = (int)CarryPitch;
	CarryYaw -= y;
	CarryPitch -= p;
	if (y)
		G_AddViewAngle (y, true);
	if (p)
		G_AddViewPitch (p, true);
}

// Let go of everything (touch play off, a menu up, the game over).
extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_touch_reset (int local)
{
	if (local != 0)
		return;
	AxisForward = AxisSide = RateYaw = RatePitch = 0;
	CarryYaw = CarryPitch = 0;
	for (int i = 0; i < NUM_TOUCH_BUTTONS; ++i)
	{
		Held[i] = false;
		if (Pressed[i])
		{
			Buttons[i]->ReleaseKey (TOUCH_KEY + i);
			Pressed[i] = false;
		}
	}
}

static inline int touchint (double val)
{
	return val >= 0 ? int(ceil(val)) : int(floor(val));
}

// ---- auto-use ----------------------------------------------------------------------------------

static bool AutoUse;		// the page's setting, while touch plays (zhtml5_touch_autouse)

extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_touch_autouse (int local, int on)
{
	if (local == 0)
		AutoUse = on != 0;
}

// Would Use in front of the player do something (P_UseLines / P_UseTraverse's line checks: the
// player's UseRange, a line with a use special used from a side it allows, never through a wall
// or a closed opening)? Read only: nothing is activated, no sound.
static bool TestUseLines (APlayerPawn *mo)
{
	angle_t angle = mo->angle >> ANGLETOFINESHIFT;
	fixed_t x1 = mo->x + FixedMul (mo->UseRange, finecosine[angle]);
	fixed_t y1 = mo->y + FixedMul (mo->UseRange, finesine[angle]);
	FPathTraverse it (mo->x, mo->y, x1, y1, PT_ADDLINES);
	intercept_t *in;

	while ((in = it.Next ()))
	{
		line_t *ld = in->d.line;
		const int use = SPAC_Use | SPAC_UseThrough | SPAC_UseBack;
		if (ld->special != 0 && (ld->activation & use))
		{
			if (P_PointOnLineSide (mo->x, mo->y, ld) == 1)
			{
				if (ld->activation & SPAC_UseBack)
					return true;
			}
			else if ((ld->activation & use) != SPAC_UseBack)
			{
				return true;
			}
		}
		// not usable from here: on through an opening, stopped by a wall
		if (ld->flags & (ML_BLOCKEVERYTHING | ML_BLOCKUSE))
			return false;
		FLineOpening open;
		P_LineOpening (open, NULL, ld, it.Trace ().x + FixedMul (it.Trace ().dx, in->frac),
			it.Trace ().y + FixedMul (it.Trace ().dy, in->frac));
		if (open.range <= 0)
			return false;
	}
	return false;
}

static bool AutoUseNow ()
{
	if (!AutoUse || gamestate != GS_LEVEL || menuactive != MENU_Off || ConsoleState != c_up || CHAT_GetChatMode () != 0 || automapactive)
		return false;
	if (consoleplayer < 0 || consoleplayer >= MAXPLAYERS)
		return false;
	player_t *p = &players[consoleplayer];
	if (p->mo == NULL || p->playerstate != PST_LIVE || p->bSpectating)
		return false;
	return TestUseLines (p->mo);
}

// G_BuildTiccmd (g_game.cpp), after the joystick: the sticks, as a joystick's axes add.
void zhtml5_touch_ticcmd (ticcmd_t *cmd, int *forward, int *side, const int *forwardmove, const int *sidemove)
{
	// (Use: the touch button's own press this tic, before the loop below lets go of it)
	const bool tapped = Pressed[2];
	if (AutoUseNow ())
	{
		if (tapped)
			cmd->ucmd.buttons &= ~BT_USE;
		else
			cmd->ucmd.buttons |= BT_USE;
	}

	if (AxisForward != 0)
		*forward += touchint (AxisForward * forwardmove[1]);
	if (AxisSide != 0)
		*side += touchint (AxisSide * sidemove[1]);
	if (RateYaw != 0)
		G_AddViewAngle (touchint (RateYaw), false);
	if (RatePitch != 0)
		G_AddViewPitch (touchint (RatePitch), false);

	// buttons the page let go of while the engine waited for this ticcmd
	for (int i = 0; i < NUM_TOUCH_BUTTONS; ++i)
	{
		if (!Pressed[i])
			continue;
		Seen[i] = true;
		if (!Held[i])
		{
			Buttons[i]->ReleaseKey (TOUCH_KEY + i);
			Pressed[i] = false;
		}
	}
}

// ---- chat ------------------------------------------------------------------------------------

// mode: 0 everyone, 1 the team. The text goes through chat.cpp's own send path (as Enter in the
// engine's chat line does).
extern "C" EMSCRIPTEN_KEEPALIVE int zhtml5_chat (int mode, const char *text)
{
	if (text == NULL || *text == 0 || CLIENTDEMO_IsPlaying ())
		return 0;
	if (mode == 1 && CHAT_CanUseTeamChat (consoleplayer, true) == false)
		return 0;
	chat_SendMessage (mode == 1 ? CHATMODE_TEAM : CHATMODE_GLOBAL, text);
	return 1;
}

// ---- what the page needs to draw the controls ------------------------------------------------

// Does any weapon this game can give (the player's weapon slots: the game's own weapons, a mod's
// DECORATE and KEYCONF setslot) have an AltFire state of its own (not the base Weapon's)?
static int HasAltFire (player_t *p)
{
	FState *base = RUNTIME_CLASS(AWeapon)->ActorInfo ? RUNTIME_CLASS(AWeapon)->ActorInfo->FindState (NAME_AltFire) : NULL;
	for (int s = 0; s < NUM_WEAPON_SLOTS; ++s)
	{
		for (int i = 0; i < p->weapons.Slots[s].Size (); ++i)
		{
			const PClass *type = p->weapons.Slots[s].GetWeapon (i);
			if (type == NULL || type->ActorInfo == NULL)
				continue;
			FState *alt = type->ActorInfo->FindState (NAME_AltFire);
			if (alt != NULL && alt != base)
				return 1;
		}
	}
	return 0;
}

// Fills out[0..31] (touch.js reads it each frame):
//   0 gamestate, 1 automap, 2 menu, 3 demo playback, 4 console state (c_up..c_rising),
//   5 player state (PST_*), 6 chat mode, 7 paused, 8 spectating, 9 health,
//   10 view pitch (hundredths of a degree, + down), 11 freelook allowed, 12 jump allowed,
//   13 crouch allowed, 14 net state (NETSTATE_*), 15 text entry open (a menu's text field),
//   16 a vote running, 17 team game, 18 slots with a weapon the player has (bit n: slot n),
//   19 the ready weapon's slot (-1 none), 20 crouching (the player's own crouch), 21 net game,
//   22..24 the player's x, y, z (map units), 25 angle (hundredths of a degree), 26 the ready
//   weapon's ammo (-1 none), 27 the view height (map units; tests: crouching),
//   28 a weapon this game gives has an AltFire state (the page offers Alt fire only then),
//   29 the player's ping to the server (ms, online; the server measures it),
//   30 auto-use would press Use now (a usable line in reach, the setting on)
extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_touch_status (int *out)
{
	memset (out, 0, 32 * sizeof(int));
	out[0] = gamestate;
	out[1] = automapactive;
	out[2] = menuactive;
	out[3] = demoplayback || CLIENTDEMO_IsPlaying ();
	out[4] = ConsoleState;
	out[6] = CHAT_GetChatMode ();
	out[7] = paused;
	out[14] = NETWORK_GetState ();
	out[15] = DMenu::CurrentMenu != NULL && DMenu::CurrentMenu->IsKindOf (RUNTIME_CLASS(DTextEnterMenu));
	out[16] = CALLVOTE_GetVoteState () == VOTESTATE_INVOTE;
	out[17] = (GAMEMODE_GetCurrentFlags () & GMF_PLAYERSONTEAMS) != 0;
	out[21] = NETWORK_GetState () != NETSTATE_SINGLE;
	out[19] = -1;
	if (gamestate == GS_LEVEL)
	{
		out[11] = level.IsFreelookAllowed ();
		out[12] = level.IsJumpingAllowed ();
		out[13] = level.IsCrouchingAllowed ();
	}
	if (consoleplayer < 0 || consoleplayer >= MAXPLAYERS)
		return;
	player_t *p = &players[consoleplayer];
	out[5] = p->playerstate;
	out[8] = p->bSpectating;
	out[9] = p->health;
	if (p->mo != NULL)
	{
		out[10] = (int)((double)(int)p->mo->pitch * (36000.0 / 4294967296.0));
		out[20] = p->crouchdir > 0 || p->crouchfactor < FRACUNIT;
		int bits = 0;
		for (int s = 0; s < NUM_WEAPON_SLOTS; ++s)
		{
			for (int i = 0; i < p->weapons.Slots[s].Size (); ++i)
			{
				const PClass *type = p->weapons.Slots[s].GetWeapon (i);
				if (type != NULL && p->mo->FindInventory (type) != NULL)
				{
					bits |= 1 << s;
					break;
				}
			}
		}
		out[18] = bits;
		out[22] = p->mo->x >> FRACBITS;
		out[23] = p->mo->y >> FRACBITS;
		out[24] = p->mo->z >> FRACBITS;
		out[25] = (int)((double)p->mo->angle * (36000.0 / 4294967296.0));
		out[26] = (p->ReadyWeapon != NULL && p->ReadyWeapon->Ammo1 != NULL) ? p->ReadyWeapon->Ammo1->Amount : -1;
		out[27] = p->viewheight >> FRACBITS;
		out[28] = HasAltFire (p);
		out[29] = (int)p->ulPing;
		out[30] = AutoUseNow ();
		if (p->ReadyWeapon != NULL)
		{
			int slot, index;
			if (p->weapons.LocateWeapon (p->ReadyWeapon->GetClass (), &slot, &index))
				out[19] = slot;
		}
	}
}

// ---- JSON for the page ------------------------------------------------------------------------

static FString JsonOut;

static void JsonString (FString &out, const char *s)
{
	out += '"';
	for (; s != NULL && *s; ++s)
	{
		unsigned char c = *s;
		if (c == '"' || c == '\\') { out += '\\'; out += c; }
		else if (c < 32 || c >= 127) out.AppendFormat ("\\u%04x", c);
		else out += c;
	}
	out += '"';
}

// The mod's KEYCONF actions (addkeysection / addmenukey: what Customize Controls lists for it):
// [{ "title", "section", "actions": [{ "title", "action" }] }]
extern "C" EMSCRIPTEN_KEEPALIVE const char *zhtml5_key_sections (void)
{
	JsonOut = "[";
	for (unsigned i = 0; i < KeySections.Size (); ++i)
	{
		if (i) JsonOut += ',';
		JsonOut += "{\"title\":";
		JsonString (JsonOut, KeySections[i].mTitle);
		JsonOut += ",\"section\":";
		JsonString (JsonOut, KeySections[i].mSection);
		JsonOut += ",\"actions\":[";
		for (unsigned j = 0; j < KeySections[i].mActions.Size (); ++j)
		{
			if (j) JsonOut += ',';
			JsonOut += "{\"title\":";
			JsonString (JsonOut, KeySections[i].mActions[j].mTitle);
			JsonOut += ",\"action\":";
			JsonString (JsonOut, KeySections[i].mActions[j].mAction);
			JsonOut += '}';
		}
		JsonOut += "]}";
	}
	JsonOut += ']';
	return JsonOut.GetChars ();
}

// The player's weapons by slot (the touch weapon strip): [{ "slot", "weapons": [{ "class",
// "tag", "owned", "ammo" (1: enough to fire), "ready" }] }]: every weapon of every slot.
extern "C" EMSCRIPTEN_KEEPALIVE const char *zhtml5_touch_weapons (void)
{
	JsonOut = "[";
	if (consoleplayer >= 0 && consoleplayer < MAXPLAYERS && players[consoleplayer].mo != NULL)
	{
		player_t *p = &players[consoleplayer];
		bool first = true;
		for (int s = 0; s < NUM_WEAPON_SLOTS; ++s)
		{
			FString list;
			for (int i = 0; i < p->weapons.Slots[s].Size (); ++i)
			{
				const PClass *type = p->weapons.Slots[s].GetWeapon (i);
				if (type == NULL)
					continue;
				// (every weapon of the slot: one the player lacks shows black, as ShareDoom's picker)
				AWeapon *w = static_cast<AWeapon *>(p->mo->FindInventory (type));
				if (list.Len ()) list += ',';
				list += "{\"class\":";
				JsonString (list, type->TypeName.GetChars ());
				list += ",\"tag\":";
				JsonString (list, w ? w->GetTag () : GetDefaultByType (type)->GetTag (type->TypeName.GetChars ()));
				list.AppendFormat (",\"owned\":%d,\"ammo\":%d,\"ready\":%d}", w != NULL, w != NULL && w->CheckAmmo (AWeapon::EitherFire, false) ? 1 : 0, w != NULL && p->ReadyWeapon == w ? 1 : 0);
			}
			if (list.Len () == 0)
				continue;
			if (!first) JsonOut += ',';
			first = false;
			JsonOut.AppendFormat ("{\"slot\":%d,\"weapons\":[", s);
			JsonOut += list;
			JsonOut += "]}";
		}
	}
	JsonOut += ']';
	return JsonOut.GetChars ();
}

// ---- the page's pause menu ----------------------------------------------------------------------

int zhtml5_page_paused;

extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_page_pause (int on)
{
	zhtml5_page_paused = on != 0;
}

// ---- the automap by touch -------------------------------------------------------------------------

void AM_TouchPan (double dx, double dy, double zoom);

extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_automap_touch (float dx, float dy, float zoom)
{
	AM_TouchPan (dx, dy, zoom);
}

// ---- the frame rate --------------------------------------------------------------------------

// Draw every n-th animation frame (1 every frame; 2: 60 on a 120 Hz screen). Game tics stay 35
// a second whatever this is: only the drawing between them changes.
int zhtml5_frame_interval = 1;

extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_frame_cap (int n)
{
	zhtml5_frame_interval = n < 1 ? 1 : n > 4 ? 4 : n;
	if (!zhtml5_net_hidden)
		emscripten_set_main_loop_timing (EM_TIMING_RAF, zhtml5_frame_interval);
}

// ---- weapon pictures (the touch weapon picker) ------------------------------------------------

static TArray<BYTE> IconPixels;

// A state's sprite picture (none for TNT1, the empty sprite: then the next few states are tried).
static FTextureID StatePicture (FState *st)
{
	FTextureID none;
	none.SetInvalid ();
	for (int n = 0; st != NULL && n < 8; ++n, st = st->GetNextState ())
	{
		if (st->sprite >= sprites.Size ())
			break;
		spritedef_t &sd = sprites[st->sprite];
		if (strnicmp (sd.name, "TNT1", 4) == 0)
			continue;
		// (the sprite's first frame, as ShareDoom's and iOS's pictures: SAWGA0 for the chainsaw, whose
		// Ready state shows SAWG C)
		if (sd.numframes > 0 && SpriteFrames[sd.spriteframes].Texture[0].isValid ())
			return SpriteFrames[sd.spriteframes].Texture[0];
		if (st->GetFrame () < sd.numframes)
			return SpriteFrames[sd.spriteframes + st->GetFrame ()].Texture[0];
		break;
	}
	return none;
}

// A weapon class's picture as BGRA pixels: the weapon as the player holds it (its Ready state's
// sprite, as ShareDoom's and Doom Classic for iOS's weapon picker show it), else its
// Inventory.Icon, else its pickup sprite. wh[0], wh[1] get its size; NULL if it has none.
extern "C" EMSCRIPTEN_KEEPALIVE BYTE *zhtml5_weapon_icon (const char *cls, int *wh)
{
	const PClass *type = cls ? PClass::FindClass (cls) : NULL;
	if (type == NULL || !type->IsDescendantOf (RUNTIME_CLASS(AWeapon)))
		return NULL;
	AWeapon *def = static_cast<AWeapon *>(GetDefaultByType (type));
	FTextureID id = StatePicture (type->ActorInfo ? type->ActorInfo->FindState (NAME_Ready) : NULL);	// (a default object has no class of its own to ask)
	if (!id.isValid ())
		id = def->Icon;
	if (!id.isValid ())
		id = StatePicture (def->SpawnState);
	if (!id.isValid ())
		return NULL;
	FTexture *tex = TexMan[id];
	if (tex == NULL)
		return NULL;
	int w = tex->GetWidth (), h = tex->GetHeight ();
	if (w <= 0 || h <= 0 || w > 512 || h > 512)
		return NULL;
	IconPixels.Resize (w * h * 4);
	memset (&IconPixels[0], 0, w * h * 4);
	FBitmap bmp (&IconPixels[0], w * 4, w, h);
	tex->CopyTrueColorPixels (&bmp, 0, 0);
	wh[0] = w;
	wh[1] = h;
	return &IconPixels[0];
}
