// [zhtml5] The engine's small C API for the page (src/engine/engine.js), and
// how it stops. Everything here is exported to JavaScript or called by
// [zhtml5] hooks in the engine.

#include <emscripten.h>
#include <stdio.h>
#include <string.h>

#include "doomtype.h"
#include "doomerrors.h"
#include "c_dispatch.h"
#include "c_console.h"
#include "m_misc.h"
#include "gameconfigfile.h"
#include "version.h"
#include "zhtml5.h"

extern FGameConfigFile *GameConfig;
void I_WebSaveJoystickConfig ();

static bool Exiting;

double zhtml5_last_frame_ms;

// The engine's time for its last frame (game tics, drawing, the canvas), in ms.
extern "C" EMSCRIPTEN_KEEPALIVE double zhtml5_frame_ms (void)
{
	return zhtml5_last_frame_ms;
}

// Write the ini now (the page then syncs its folder to IndexedDB).
extern "C" EMSCRIPTEN_KEEPALIVE int zhtml5_save_config (void)
{
	if (GameConfig == NULL)
		return 0;
	try
	{
		I_WebSaveJoystickConfig ();	// (the Controller options: webjoystick.cpp)
		return M_SaveDefaults (NULL) ? 1 : 0;
	}
	catch (CDoomError &)
	{
		return 0;
	}
}

extern "C" void zhtml5_exit (int code, const char *message)
{
	if (!Exiting)
	{
		Exiting = true;
		zhtml5_save_config ();
		EM_ASM({
			// Silence OpenAL (Web Audio) at once: this instance is done.
			// (Emscripten's libopenal.js keeps its contexts in a Map)
			try { for (const c of (((cs) => cs instanceof Map ? Array.from(cs.values()) : Object.values(cs))((typeof AL !== 'undefined' && AL.contexts) || {}))) if (c && c.audioCtx) c.audioCtx.close(); } catch (e) { }
			if (Module['onEngineExit']) Module['onEngineExit']($0, $1 ? UTF8ToString($1) : '');
		}, code, message);
		emscripten_cancel_main_loop ();
	}
	emscripten_exit_with_live_runtime ();
}

// exit() anywhere in the engine (the quit command, errors at startup) comes
// here instead (linked with -Wl,--wrap=exit): the page must hear about it.
extern "C" void __wrap_exit (int code)
{
	zhtml5_exit (code, code == 0 ? "quit" : "error");
}

// The page stops the game (back to the menu).
extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_stop (void)
{
	zhtml5_exit (0, "stopped");
}

// The sound output (OpenAL's Web Audio context): 0 none, 1 running, 2
// suspended (the browser waits for a click or key), 3 closed. resume != 0
// asks a suspended one to start (call it from a user gesture).
EM_JS (int, zh_audio_state, (int resume), {
	let state = 0;
	try {
		for (const c of (((cs) => cs instanceof Map ? Array.from(cs.values()) : Object.values(cs))((typeof AL !== 'undefined' && AL.contexts) || {}))) {
			const ac = c && c.audioCtx;
			if (!ac) continue;
			if (resume && ac.state === 'suspended') ac.resume();
			state = ac.state === 'running' ? 1 : ac.state === 'suspended' ? 2 : 3;
		}
	} catch (e) { }
	return state;
});

extern "C" EMSCRIPTEN_KEEPALIVE int zhtml5_audio (int resume)
{
	return zh_audio_state (resume);
}

// Diagnostics (tests): how the sound is being rendered. Returns the number of
// sources going through Web Audio's HRTF panner, plus 1000 if the context
// asked for HRTF. With tap != 0, also hangs an AnalyserNode on the output
// (Module.zhAnalyser) so a test can look at the spectrum, and hands the
// OpenAL state to the page (Module.zhAL: tests look at the sources' panners).
EM_JS (int, zh_audio_diag, (int tap), {
	let n = 0;
	try {
		if (tap && typeof AL !== 'undefined') Module['zhAL'] = AL;
		const cs = (typeof AL !== 'undefined' && AL.contexts) || {};
		for (const c of (cs instanceof Map ? Array.from(cs.values()) : Object.values(cs))) {
			if (!c) continue;
			if (c.hrtf) n += 1000;
			for (const src of c.sources.values()) if (src.panner && src.panner.panningModel === 'HRTF') n++;
			if (tap && !Module['zhAnalyser'] && c.gain) {
				const an = c.audioCtx.createAnalyser();
				an.fftSize = 4096;
				an.smoothingTimeConstant = 0;
				c.gain.connect(an);
				Module['zhAnalyser'] = an;
			}
		}
	} catch (e) { }
	return n;
});

extern "C" EMSCRIPTEN_KEEPALIVE int zhtml5_audio_diag (int tap)
{
	return zh_audio_diag (tap);
}

// What the music stream last opened was: "vorbis", "mp3", "flac", "wav",
// or "synth <rate> Hz" (OPL, modules...) (sound/oalsound.cpp; diagnostics).
extern "C" const char *zhtml5_get_music_info (void);
extern "C" EMSCRIPTEN_KEEPALIVE const char *zhtml5_music_info (void)
{
	return zhtml5_get_music_info ();
}

// Times a music stream ran dry (sound/oalsound.cpp).
extern "C" int zhtml5_get_stream_underruns (void);
extern "C" EMSCRIPTEN_KEEPALIVE int zhtml5_stream_underruns (void)
{
	return zhtml5_get_stream_underruns ();
}

// Run a console command, as if typed (e.g. "map MAP01").
extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_command (const char *command)
{
	if (Exiting || command == NULL)
		return;
	try
	{
		FString text = command;	// (AddCommandString edits its text)
		AddCommandString (text.LockBuffer ());
		text.UnlockBuffer ();
	}
	catch (CRecoverableError &error)
	{
		if (error.GetMessage ())
			Printf (PRINT_BOLD, "\n%s\n", error.GetMessage ());
	}
}

// "3.2.1-r250804-2140": what servers compare.
extern "C" EMSCRIPTEN_KEEPALIVE const char *zhtml5_version (void)
{
	return GetVersionStringRev ();
}

// The protocol byte servers compare (NETGAMEVERSION).
extern "C" EMSCRIPTEN_KEEPALIVE int zhtml5_netgame_version (void)
{
	return NETGAMEVERSION;
}

// ---- diagnostics (tests: tools/verify/gamepad.py) ----------------------------------

#include "doomstat.h"
#include "d_player.h"
#include "a_pickups.h"
#include "c_cvars.h"

EXTERN_CVAR (Bool, cl_run)

// The console player now: x, y, z, angle and pitch in degrees, health, the ready weapon's
// slot (-1 none), its ammo (-1 none), cl_run, the last tic's buttons (BT_*), the automap
// open, the menu open, the ready weapon's class name hash... (see zhtml5_player_weapon).
extern "C" EMSCRIPTEN_KEEPALIVE double *zhtml5_player_status (void)
{
	static double s[16];
	memset (s, 0, sizeof(s));
	player_t *p = &players[consoleplayer];
	if (p->mo != NULL)
	{
		s[0] = FIXED2FLOAT (p->mo->x);
		s[1] = FIXED2FLOAT (p->mo->y);
		s[2] = FIXED2FLOAT (p->mo->z);
		s[3] = p->mo->angle * (360.0 / 4294967296.0);
		s[4] = p->mo->pitch * (360.0 / 4294967296.0);
		s[5] = p->mo->health;
	}
	int slot = -1, index = -1;
	if (p->ReadyWeapon == NULL || !p->weapons.LocateWeapon (p->ReadyWeapon->GetClass (), &slot, &index))
		slot = -1;
	s[6] = slot;
	s[7] = (p->ReadyWeapon && p->ReadyWeapon->Ammo1) ? p->ReadyWeapon->Ammo1->Amount : -1;
	s[8] = cl_run ? 1 : 0;
	s[9] = p->cmd.ucmd.buttons;
	s[10] = automapactive ? 1 : 0;
	s[11] = menuactive;
	s[12] = gamestate;
	return s;
}

// The ready weapon's class name ("" none).
extern "C" EMSCRIPTEN_KEEPALIVE const char *zhtml5_player_weapon (void)
{
	player_t *p = &players[consoleplayer];
	return p->ReadyWeapon ? p->ReadyWeapon->GetClass ()->TypeName.GetChars () : "";
}
// ---- local multiplayer (src/net/local.js): each seat's sound -------------------------

// This instance's whole output at gain (0..1) and pan (-1 left .. 1 right): a gain (and stereo
// panner) between OpenAL's output and the speakers, so the engine's own volumes stay as they are.
EM_JS (void, zh_audio_output, (float gain, float pan), {
	try {
		const cs = (typeof AL !== 'undefined' && AL.contexts) || {};
		for (const c of (cs instanceof Map ? Array.from(cs.values()) : Object.values(cs))) {
			if (!c || !c.gain || !c.audioCtx) continue;
			const ac = c.audioCtx;
			if (!c.zhOut) {
				c.zhOut = ac.createGain();
				c.zhPan = ac.createStereoPanner ? ac.createStereoPanner() : null;
				try { c.gain.disconnect(ac.destination); } catch (e) { c.gain.disconnect(); }
				c.gain.connect(c.zhOut);
				if (c.zhPan) { c.zhOut.connect(c.zhPan); c.zhPan.connect(ac.destination); } else c.zhOut.connect(ac.destination);
			}
			c.zhOut.gain.value = gain;
			if (c.zhPan) c.zhPan.pan.value = pan;
		}
	} catch (e) { }
});

extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_audio_output (float gain, float pan)
{
	zh_audio_output (gain, pan);
}
// (tests) The renderer's aspect: WidescreenRatio x 1000 + its row's width (or height) multiplier
// out of 48 (v_video.cpp: any aspect ratio).
#include "r_utility.h"
#include "v_video.h"
extern "C" EMSCRIPTEN_KEEPALIVE int zhtml5_ratio (void)
{
	return WidescreenRatio * 1000 + BaseRatioSizes[WidescreenRatio][3];
}
// [split] A splitscreen view is a crop of the whole window's picture, as ShareDoom's views are: k
// times nearer than this canvas alone would look (1: as usual). Client-only (r_utility.cpp, GL).
extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_view_zoom (float k)
{
	k = k < 0.25f ? 0.25f : k > 8.f ? 8.f : k;
	if (k != zh_viewzoom)
	{
		zh_viewzoom = k;
		setsizeneeded = true;
	}
}
// [split] A seat of a splitscreen game joins from the spectators: on its chosen team in a team game
// ("zh_jointeam 1": the second team), else as "join" does. Only what a release client sends from
// its own Join menu (changeteam / join).
#include "gamemode.h"
CCMD (zh_jointeam)
{
	if (argv.argc () > 1 && (GAMEMODE_GetCurrentFlags () & GMF_PLAYERSONTEAMS))
	{
		FString cmd;
		cmd.Format ("changeteam %d", atoi (argv[1]));
		C_DoCommand (cmd.GetChars ());
	}
	else
		C_DoCommand ("join");
}

// One-shot sounds the engine played again from their start after taking them for cut off
// (s_sound.cpp S_RestartSound; tests: a sound that ended must not be heard twice).
extern int zhtml5_sound_restarts;
extern "C" EMSCRIPTEN_KEEPALIVE int zhtml5_sound_restart_count (void)
{
	return zhtml5_sound_restarts;
}
