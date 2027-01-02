#ifndef NO_GL

// HEADER FILES ------------------------------------------------------------

#include <iostream>

#include "doomtype.h"

#include "templates.h"
#include "i_system.h"
#include "i_video.h"
#include "v_video.h"
#include "v_pfx.h"
#include "stats.h"
#include "version.h"
#include "c_console.h"

#include "sdlglvideo.h"
#include "gl/system/gl_system.h"
#include "r_defs.h"
#include "gl/gl_functions.h"
//#include "gl/gl_intern.h"

#include "gl/renderer/gl_renderer.h"
#include "gl/system/gl_framebuffer.h"
#include "gl/shaders/gl_shader.h"
#include "gl/utility/gl_templates.h"
#include "gl/textures/gl_material.h"
#include "gl/system/gl_cvars.h"

// MACROS ------------------------------------------------------------------

// TYPES -------------------------------------------------------------------

IMPLEMENT_ABSTRACT_CLASS(SDLGLFB)

struct MiniModeInfo
{
	WORD Width, Height;
};

// PUBLIC FUNCTION PROTOTYPES ----------------------------------------------

// PRIVATE FUNCTION PROTOTYPES ---------------------------------------------

// EXTERNAL DATA DECLARATIONS ----------------------------------------------

extern IVideo *Video;
// extern int vid_renderer;

EXTERN_CVAR (Float, Gamma)
EXTERN_CVAR (Int, vid_displaybits)
EXTERN_CVAR (Int, vid_renderer)


// PUBLIC DATA DEFINITIONS -------------------------------------------------

CUSTOM_CVAR(Int, gl_vid_multisample, 0, CVAR_ARCHIVE | CVAR_GLOBALCONFIG | CVAR_NOINITCALL )
{
	Printf("This won't take effect until " GAMENAME " is restarted.\n");
}

// PRIVATE DATA DEFINITIONS ------------------------------------------------

// Dummy screen sizes to pass when windowed
static MiniModeInfo WinModes[] =
{
	{ 320, 200 },
	{ 320, 240 },
	{ 400, 225 },	// 16:9
	{ 400, 300 },
	{ 480, 270 },	// 16:9
	{ 480, 360 },
	{ 512, 288 },	// 16:9
	{ 512, 384 },
	{ 640, 360 },	// 16:9
	{ 640, 400 },
	{ 640, 480 },
	{ 720, 480 },	// 16:10
	{ 720, 540 },
	{ 800, 450 },	// 16:9
	{ 800, 500 },	// 16:10
	{ 800, 600 },
	{ 848, 480 },	// 16:9
	{ 960, 600 },	// 16:10
	{ 960, 720 },
	{ 1024, 576 },	// 16:9
	{ 1024, 600 },	// 17:10
	{ 1024, 640 },	// 16:10
	{ 1024, 768 },
	{ 1088, 612 },	// 16:9
	{ 1152, 648 },	// 16:9
	{ 1152, 720 },	// 16:10
	{ 1152, 864 },
	{ 1280, 720 },	// 16:9
	{ 1280, 800 },	// 16:10
	{ 1280, 960 },
	{ 1344, 756 },  // 16:9
	{ 1360, 768 },	// 16:9
	{ 1400, 787 },	// 16:9
	{ 1400, 875 },	// 16:10
	{ 1440, 900 },
	{ 1400, 1050 },
	{ 1600, 900 },	// 16:9
	{ 1600, 1000 },	// 16:10
	{ 1600, 1200 },
	{ 1680, 1050 }, // 16:10
	{ 1920, 1080 }, // 16:9
	{ 1920, 1200 }, // 16:10
	{ 2054, 1536 },
	{ 2560, 1440 },  // 16:9
	{ 2880, 1800 }  // 16:10
};

// CODE --------------------------------------------------------------------

#ifdef __EMSCRIPTEN__
//==========================================================================
//
// [zhtml5] The GL renderer in the browser: one WebGL 1 context on the page's
// canvas for the engine's whole life, with gl4es (engine/gl4es) turning the
// renderer's OpenGL 1.x/2.x into OpenGL ES 2. The page decides the size
// (zhtml5_resize, as for the software renderer: webvideo.cpp); a new size
// makes a new frame buffer and renderer on the same context.
//
//==========================================================================

#include <emscripten.h>
#include <emscripten/html5.h>
#include "zhtml5.h"

bool V_DoModeSetup (int width, int height, int bits);

static EMSCRIPTEN_WEBGL_CONTEXT_HANDLE WebGLContext;
static bool WebGLFailed;

static void APIENTRY_GL4ES WebGLMainFBSize (int *width, int *height)
{
	emscripten_webgl_get_drawing_buffer_size (WebGLContext, width, height);
}

// Make the WebGL context and start gl4es on it; false if the browser has no WebGL.
bool I_WebGLInit ()
{
	if (WebGLContext > 0) return true;
	if (WebGLFailed) return false;

	EmscriptenWebGLContextAttributes attrs;
	emscripten_webgl_init_context_attributes (&attrs);
	attrs.alpha = false;
	attrs.depth = true;
	attrs.stencil = true;
	attrs.antialias = false;
	attrs.premultipliedAlpha = false;
	// (kept: a screen wipe starts from the frame shown last, which WebGL
	// would otherwise have cleared once it was on the page)
	attrs.preserveDrawingBuffer = true;
	attrs.minorVersion = 0;
	attrs.enableExtensionsByDefault = true;
	// (the page's canvas, whatever its id: Module.canvas)
	EM_ASM({ specialHTMLTargets["!zhcanvas"] = Module["canvas"]; });
	// WebGL 2 where there is one: textures of any size repeat there (sky domes,
	// walls). WebGL 1 cannot repeat a texture that is not a power of two in
	// size (it samples black), so it is only the fallback.
	attrs.majorVersion = 2;
	WebGLContext = emscripten_webgl_create_context ("!zhcanvas", &attrs);
	if (WebGLContext <= 0)
	{
		attrs.majorVersion = 1;
		WebGLContext = emscripten_webgl_create_context ("!zhcanvas", &attrs);
	}
	if (WebGLContext <= 0)
	{
		WebGLFailed = true;
		Printf ("WebGL is not available (%d): using the software renderer.\n", (int)WebGLContext);
		return false;
	}
	emscripten_webgl_make_context_current (WebGLContext);
	Printf ("WebGL %d\n", attrs.majorVersion);
	// gl4es settings (its environment variables): quiet; and tell the engine
	// textures need not be a power of two (gl4es resizes the ones WebGL 1
	// cannot take, repeating ones, itself).
	setenv ("LIBGL_SILENTSTUB", "1", 0);
	setenv ("LIBGL_NPOT", "2", 0);
	setenv ("LIBGL_NOBANNER", "1", 0);
	set_getmainfbsize (WebGLMainFBSize);
	initialize_gl4es ();
	return true;
}

SDLGLVideo::SDLGLVideo (int parm)
{
	IteratorBits = 0;
	IteratorFS = false;
}

SDLGLVideo::~SDLGLVideo ()
{
	if (GLRenderer != NULL) GLRenderer->FlushTextures();
}

void SDLGLVideo::StartModeIterator (int bits, bool fs)
{
	IteratorMode = 0;
	IteratorBits = bits;
	IteratorFS = fs;
}

// The only mode there is: the page's size.
bool SDLGLVideo::NextMode (int *width, int *height, bool *letterbox)
{
	if (IteratorMode != 0)
		return false;
	IteratorMode++;
	zhtml5_target_size (width, height);
	if (letterbox) *letterbox = false;
	return true;
}

DFrameBuffer *SDLGLVideo::CreateFrameBuffer (int width, int height, bool fullscreen, DFrameBuffer *old)
{
	if (old != NULL)
	{
		if (old->GetWidth() == width && old->GetHeight() == height)
			return old;
		old->ObjectFlags |= OF_YesReallyDelete;
		if (screen == old) screen = NULL;
		delete old;
	}
	emscripten_set_canvas_element_size ("!zhcanvas", width, height);
	SDLGLFB *fb = new OpenGLFrameBuffer (0, width, height, 32, 60, false);
	if (!fb->IsValid ())
		I_FatalError ("Could not create the GL screen (%d x %d)", width, height);
	return fb;
}

void SDLGLVideo::SetWindowedScale (float scale)
{
}

bool SDLGLVideo::SetResolution (int width, int height, int bits)
{
	zhtml5_target_size (&width, &height);
	if (GLRenderer != NULL) GLRenderer->FlushTextures();
	return V_DoModeSetup (width, height, 32);
}

bool SDLGLVideo::SetupPixelFormat(bool allowsoftware, int multisample)
{
	return true;
}

bool SDLGLVideo::InitHardware (bool allowsoftware, int multisample)
{
	return I_WebGLInit ();
}

SDLGLFB::SDLGLFB (void *, int width, int height, int, int, bool fullscreen)
	: DFrameBuffer (width, height)
{
	m_Lock = 0;
	UpdatePending = false;
	// [zhtml5] gamma, brightness and contrast: no hardware ramp in a browser, so the page applies
	// the table to the canvas instead (SetGammaTable; src/engine/engine.js setGamma)
	m_supportsGamma = true;
	Screen = I_WebGLInit () ? (void *)&WebGLContext : NULL;
}

SDLGLFB::~SDLGLFB ()
{
}

void SDLGLFB::InitializeState()
{
}

bool SDLGLFB::CanUpdate ()
{
	if (m_Lock != 1)
	{
		if (m_Lock > 0)
		{
			UpdatePending = true;
			--m_Lock;
		}
		return false;
	}
	return true;
}

// [zhtml5] the 3 x 256 ramp (red, green, blue; 0..65535) to the page, which filters the canvas
// with it as a hardware gamma ramp would (identity: no filter)
EM_JS (void, zh_gamma_table, (const unsigned short *tbl), {
	if (Module['zhGamma']) Module['zhGamma'](HEAPU16.slice(tbl >> 1, (tbl >> 1) + 768));
});

void SDLGLFB::SetGammaTable(WORD *tbl)
{
	zh_gamma_table (tbl);
}

bool SDLGLFB::Lock(bool buffered)
{
	m_Lock++;
	Buffer = MemBuffer;
	return true;
}

bool SDLGLFB::Lock ()
{
	return Lock(false);
}

void SDLGLFB::Unlock ()
{
	if (UpdatePending && m_Lock == 1)
	{
		Update ();
	}
	else if (--m_Lock <= 0)
	{
		m_Lock = 0;
	}
}

bool SDLGLFB::IsLocked ()
{
	return m_Lock>0;
}

bool SDLGLFB::IsFullscreen ()
{
	return false;		// fullscreen is the page's business
}

bool SDLGLFB::IsValid ()
{
	return DFrameBuffer::IsValid() && Screen != NULL;
}

void SDLGLFB::SetVSync( bool vsync )
{
}

void SDLGLFB::NewRefreshRate ()
{
}

// The browser shows the canvas when the frame's callback returns: hand gl4es's
// pending work to WebGL now.
void SDLGLFB::SwapBuffers()
{
	gl4es_pre_swap ();
	gl4es_post_swap ();
	EM_ASM({ if (Module['onFrame']) Module['onFrame']($0, $1); }, Width, Height);
}

#else // !__EMSCRIPTEN__

SDLGLVideo::SDLGLVideo (int parm)
{
	IteratorBits = 0;
	IteratorFS = false;
    if( SDL_Init( SDL_INIT_VIDEO ) < 0 ) {
        fprintf( stderr, "Video initialization failed: %s\n",
             SDL_GetError( ) );
    }
#ifndef	_WIN32
	// mouse cursor is visible by default on linux systems, we disable it by default
	SDL_ShowCursor (0);
#endif
}

SDLGLVideo::~SDLGLVideo ()
{
	if (GLRenderer != NULL) GLRenderer->FlushTextures();
}

void SDLGLVideo::StartModeIterator (int bits, bool fs)
{
	IteratorMode = 0;
	IteratorBits = bits;
	IteratorFS = fs;
}

bool SDLGLVideo::NextMode (int *width, int *height, bool *letterbox)
{
	if (IteratorBits != 8)
		return false;
	
	if (!IteratorFS)
	{
		if ((unsigned)IteratorMode < sizeof(WinModes)/sizeof(WinModes[0]))
		{
			*width = WinModes[IteratorMode].Width;
			*height = WinModes[IteratorMode].Height;
			++IteratorMode;
			return true;
		}
	}
	else
	{
		SDL_Rect **modes = SDL_ListModes (NULL, SDL_FULLSCREEN|SDL_HWSURFACE);
		if (modes != NULL && modes[IteratorMode] != NULL)
		{
			*width = modes[IteratorMode]->w;
			*height = modes[IteratorMode]->h;
			++IteratorMode;
			return true;
		}
	}
	return false;
}

DFrameBuffer *SDLGLVideo::CreateFrameBuffer (int width, int height, bool fullscreen, DFrameBuffer *old)
{
	static int retry = 0;
	static int owidth, oheight;
	
	PalEntry flashColor;
//	int flashAmount;

	if (old != NULL)
	{ // Reuse the old framebuffer if its attributes are the same
		SDLGLFB *fb = static_cast<SDLGLFB *> (old);
		if (fb->Width == width &&
			fb->Height == height)
		{
			bool fsnow = (fb->Screen->flags & SDL_FULLSCREEN) != 0;
	
			if (fsnow != fullscreen)
			{
				SDL_WM_ToggleFullScreen (fb->Screen);
			}
			return old;
		}
//		old->GetFlash (flashColor, flashAmount);
		delete old;
	}
	else
	{
		flashColor = 0;
//		flashAmount = 0;
	}
	
	SDLGLFB *fb = new OpenGLFrameBuffer (0, width, height, 32, 60, fullscreen);
	retry = 0;
	
	// If we could not create the framebuffer, try again with slightly
	// different parameters in this order:
	// 1. Try with the closest size
	// 2. Try in the opposite screen mode with the original size
	// 3. Try in the opposite screen mode with the closest size
	// This is a somewhat confusing mass of recursion here.

	while (fb == NULL || !fb->IsValid ())
	{
		if (fb != NULL)
		{
			delete fb;
		}

		switch (retry)
		{
		case 0:
			owidth = width;
			oheight = height;
		case 2:
			// Try a different resolution. Hopefully that will work.
			I_ClosestResolution (&width, &height, 8);
			break;

		case 1:
			// Try changing fullscreen mode. Maybe that will work.
			width = owidth;
			height = oheight;
			fullscreen = !fullscreen;
			break;

		default:
			// I give up!
			I_FatalError ("Could not create new screen (%d x %d)", owidth, oheight);

			fprintf( stderr, "!!! [SDLGLVideo::CreateFrameBuffer] Got beyond I_FatalError !!!" );
			return NULL;	//[C] actually this shouldn't be reached; probably should be replaced with an ASSERT
		}

		++retry;
		fb = static_cast<SDLGLFB *>(CreateFrameBuffer (width, height, fullscreen, NULL));
	}

//	fb->SetFlash (flashColor, flashAmount);
	return fb;
}

void SDLGLVideo::SetWindowedScale (float scale)
{
}

bool SDLGLVideo::SetResolution (int width, int height, int bits)
{
	// FIXME: Is it possible to do this without completely destroying the old
	// interface?
#ifndef NO_GL

	if (GLRenderer != NULL) GLRenderer->FlushTextures();
	I_ShutdownGraphics();

	Video = new SDLGLVideo(0);
	if (Video == NULL) I_FatalError ("Failed to initialize display");

#if (defined(WINDOWS)) || defined(WIN32)
	bits=32;
#else
	bits=24;
#endif
	
	V_DoModeSetup(width, height, bits);
#endif
	return true;	// We must return true because the old video context no longer exists.
}

//==========================================================================
//
// 
//
//==========================================================================

bool SDLGLVideo::SetupPixelFormat(bool allowsoftware, int multisample)
{
	SDL_GL_SetAttribute( SDL_GL_RED_SIZE,  8 );
	SDL_GL_SetAttribute( SDL_GL_GREEN_SIZE,  8 );
	SDL_GL_SetAttribute( SDL_GL_BLUE_SIZE,  8 );
	SDL_GL_SetAttribute( SDL_GL_ALPHA_SIZE,  8 );
	SDL_GL_SetAttribute( SDL_GL_DEPTH_SIZE,  24 );
	SDL_GL_SetAttribute( SDL_GL_STENCIL_SIZE,  8 );
//		SDL_GL_SetAttribute( SDL_GL_DOUBLEBUFFER,  1 );
	if (multisample > 0) {
		SDL_GL_SetAttribute( SDL_GL_MULTISAMPLEBUFFERS, 1 );
		SDL_GL_SetAttribute( SDL_GL_MULTISAMPLESAMPLES, multisample );
	}
	return true;
}

//==========================================================================
//
// 
//
//==========================================================================

bool SDLGLVideo::InitHardware (bool allowsoftware, int multisample)
{
	if (!SetupPixelFormat(allowsoftware, multisample))
	{
		Printf ("R_OPENGL: Reverting to software mode...\n");
		return false;
	}
	return true;
}


// FrameBuffer implementation -----------------------------------------------

SDLGLFB::SDLGLFB (void *, int width, int height, int, int, bool fullscreen)
	: DFrameBuffer (width, height)
{
	static int localmultisample=-1;

	if (localmultisample<0) localmultisample=gl_vid_multisample;

	int i;
	
	m_Lock=0;

	UpdatePending = false;
	
	if (!static_cast<SDLGLVideo*>(Video)->InitHardware(false, localmultisample))
	{
		vid_renderer = 0;
		return;
	}

		
	Screen = SDL_SetVideoMode (width, height,
		32,
		SDL_HWSURFACE|SDL_HWPALETTE|SDL_OPENGL | SDL_GL_DOUBLEBUFFER|SDL_ANYFORMAT|
		(fullscreen ? SDL_FULLSCREEN : 0));

	if (Screen == NULL)
		return;

	m_supportsGamma = -1 != SDL_GetGammaRamp(m_origGamma[0], m_origGamma[1], m_origGamma[2]);
	
#if defined(__APPLE__)
	// Need to set title here because a window is not created yet when calling the same function from main()
	char caption[100];
	mysnprintf(caption, countof(caption), GAMESIG " %s (%s)", GetVersionString(), GetGitTime());
	SDL_WM_SetCaption(caption, NULL);
#endif // __APPLE__
}

SDLGLFB::~SDLGLFB ()
{
	if (m_supportsGamma) 
	{
		SDL_SetGammaRamp(m_origGamma[0], m_origGamma[1], m_origGamma[2]);
	}
}




void SDLGLFB::InitializeState() 
{
}

bool SDLGLFB::CanUpdate ()
{
	if (m_Lock != 1)
	{
		if (m_Lock > 0)
		{
			UpdatePending = true;
			--m_Lock;
		}
		return false;
	}
	return true;
}

void SDLGLFB::SetGammaTable(WORD *tbl)
{
	SDL_SetGammaRamp(&tbl[0], &tbl[256], &tbl[512]);
}

bool SDLGLFB::Lock(bool buffered)
{
	m_Lock++;
	Buffer = MemBuffer;
	return true;
}

bool SDLGLFB::Lock () 
{ 	
	return Lock(false); 
}

void SDLGLFB::Unlock () 	
{ 
	if (UpdatePending && m_Lock == 1)
	{
		Update ();
	}
	else if (--m_Lock <= 0)
	{
		m_Lock = 0;
	}
}

bool SDLGLFB::IsLocked () 
{ 
	return m_Lock>0;// true;
}

bool SDLGLFB::IsFullscreen ()
{
	return (Screen->flags & SDL_FULLSCREEN) != 0;
}


bool SDLGLFB::IsValid ()
{
	return DFrameBuffer::IsValid() && Screen != NULL;
}

void SDLGLFB::SetVSync( bool vsync )
{
#if defined (__APPLE__)
	const GLint value = vsync ? 1 : 0;
	CGLSetParameter( CGLGetCurrentContext(), kCGLCPSwapInterval, &value );
#endif
}

void SDLGLFB::NewRefreshRate ()
{
}

void SDLGLFB::SwapBuffers()
{
	SDL_GL_SwapBuffers ();
}


#endif // !__EMSCRIPTEN__

#endif
