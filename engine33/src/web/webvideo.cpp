// [zhtml5] The browser's video output (replaces sdl/sdlvideo.cpp).
//
// The software renderer draws an 8-bit paletted frame; Update() turns it into
// RGBA with the current palette (gamma and palette flash included) and puts it
// on the page's canvas (Module.canvas, a 2D context). The canvas's backing
// size is the engine's resolution; the page scales it with CSS.
//
// The resolution is the page's: zhtml5_resize() sets the target (CSS size x
// devicePixelRatio, decided by the page), and every mode request (startup,
// vid_setmode, the menus) gets that size instead. So the cvars cannot fight
// the page.

#include <emscripten.h>
#include <string.h>

#include "doomtype.h"
#include "templates.h"
#include "i_system.h"
#include "i_video.h"
#include "v_video.h"
#include "v_pfx.h"
#include "stats.h"
#include "v_palette.h"
#include "webvideo.h"
#include "r_swrenderer.h"
#include "zhtml5.h"

EXTERN_CVAR (Float, Gamma)

extern int NewWidth, NewHeight, NewBits, DisplayBits;
extern bool setmodeneeded;
bool V_DoModeSetup (int width, int height, int bits);

// ---- the page's size ------------------------------------------------------

static int TargetWidth = 640, TargetHeight = 480;

// The software renderer needs at least 320x200 (V_DoModeSetup asserts it) and
// at most MAXWIDTH x MAXHEIGHT; keep widths a multiple of 4 for its column
// drawers. Smaller pages are scaled up by the canvas's CSS.
static void ClampSize (int &w, int &h)
{
	if (w < 320) w = 320;
	if (h < 200) h = 200;
	if (w > 3840) w = 3840;
	if (h > 2400) h = 2400;
	w &= ~3;
}

extern "C" void zhtml5_target_size (int *width, int *height)
{
	*width = TargetWidth;
	*height = TargetHeight;
}

// The page: the game view is now width x height device pixels.
extern "C" EMSCRIPTEN_KEEPALIVE void zhtml5_resize (int width, int height)
{
	ClampSize (width, height);
	TargetWidth = width;
	TargetHeight = height;
}

void WebVideo_CheckResize ()
{
	if (screen == NULL || Video == NULL || setmodeneeded)
		return;
	if (screen->GetWidth () != TargetWidth || screen->GetHeight () != TargetHeight)
	{
		NewWidth = TargetWidth;
		NewHeight = TargetHeight;
		NewBits = 8;
		setmodeneeded = true;
	}
}

// ---- the canvas ------------------------------------------------------------

// Show a w x h RGBA frame on Module.canvas.
EM_JS (void, zh_present, (const void *pixels, int w, int h), {
	const c = Module['canvas'];
	if (!c) return;
	if (c.width !== w || c.height !== h) { c.width = w; c.height = h; Module['zhCtx'] = null; }
	let ctx = Module['zhCtx'];
	if (!ctx) ctx = Module['zhCtx'] = c.getContext('2d', { alpha: false });
	if (!ctx) return;
	ctx.putImageData(new ImageData(new Uint8ClampedArray(HEAPU8.buffer, pixels, w * h * 4), w, h), 0, 0);
	if (Module['onFrame']) Module['onFrame'](w, h);
});

// ---- the frame buffer ------------------------------------------------------

class WebFB : public DFrameBuffer
{
	DECLARE_CLASS(WebFB, DFrameBuffer)
public:
	WebFB (int width, int height);
	~WebFB ();

	bool Lock (bool buffer);
	void Unlock ();
	bool Relock ();
	bool IsValid ();
	void Update ();
	PalEntry *GetPalette ();
	void GetFlashedPalette (PalEntry pal[256]);
	void UpdatePalette ();
	bool SetGamma (float gamma);
	bool SetFlash (PalEntry rgb, int amount);
	void GetFlash (PalEntry &rgb, int &amount);
	int GetPageCount ();
	bool IsFullscreen ();

private:
	PalEntry SourcePalette[256];
	BYTE GammaTable[3][256];
	DWORD Colors[256];		// RGBA, as the canvas wants it in memory
	PalEntry Flash;
	int FlashAmount;
	float Gamma;
	bool UpdatePending;
	bool NeedPalUpdate;
	bool NeedGammaUpdate;
	DWORD *Pixels;

	void UpdateColors ();

	WebFB () {}
};
IMPLEMENT_CLASS(WebFB)

WebFB::WebFB (int width, int height)
	: DFrameBuffer (width, height)
{
	NeedPalUpdate = false;
	NeedGammaUpdate = false;
	UpdatePending = false;
	FlashAmount = 0;
	Gamma = 1.f;
	Pixels = new DWORD[width * height];
	for (int i = 0; i < 256; i++)
	{
		GammaTable[0][i] = GammaTable[1][i] = GammaTable[2][i] = i;
	}
	memcpy (SourcePalette, GPalette.BaseColors, sizeof(PalEntry)*256);
	UpdateColors ();
}

WebFB::~WebFB ()
{
	delete[] Pixels;
}

bool WebFB::IsValid ()
{
	return DFrameBuffer::IsValid() && Pixels != NULL;
}

int WebFB::GetPageCount ()
{
	return 1;
}

bool WebFB::Lock (bool buffered)
{
	return DSimpleCanvas::Lock ();
}

bool WebFB::Relock ()
{
	return DSimpleCanvas::Lock ();
}

void WebFB::Unlock ()
{
	if (UpdatePending && LockCount == 1)
	{
		Update ();
	}
	else if (--LockCount <= 0)
	{
		Buffer = NULL;
		LockCount = 0;
	}
}

void WebFB::Update ()
{
	if (LockCount != 1)
	{
		if (LockCount > 0)
		{
			UpdatePending = true;
			--LockCount;
		}
		return;
	}

	DrawRateStuff ();

	Buffer = NULL;
	LockCount = 0;
	UpdatePending = false;

	if (NeedGammaUpdate)
	{
		NeedGammaUpdate = false;
		CalcGamma (Gamma, GammaTable[0]);
		CalcGamma (Gamma, GammaTable[1]);
		CalcGamma (Gamma, GammaTable[2]);
		NeedPalUpdate = true;
	}
	if (NeedPalUpdate)
	{
		NeedPalUpdate = false;
		UpdateColors ();
	}

	const BYTE *src = MemBuffer;
	DWORD *dst = Pixels;
	for (int y = 0; y < Height; ++y)
	{
		for (int x = 0; x < Width; ++x)
		{
			dst[x] = Colors[src[x]];
		}
		src += Pitch;
		dst += Width;
	}
	zh_present (Pixels, Width, Height);
}

void WebFB::UpdateColors ()
{
	PalEntry palette[256];

	for (int i = 0; i < 256; ++i)
	{
		palette[i].r = GammaTable[0][SourcePalette[i].r];
		palette[i].g = GammaTable[1][SourcePalette[i].g];
		palette[i].b = GammaTable[2][SourcePalette[i].b];
	}
	if (FlashAmount)
	{
		DoBlending (palette, palette,
			256, GammaTable[0][Flash.r], GammaTable[1][Flash.g], GammaTable[2][Flash.b],
			FlashAmount);
	}
	for (int i = 0; i < 256; ++i)
	{
		Colors[i] = palette[i].r | (palette[i].g << 8) | (palette[i].b << 16) | 0xFF000000u;
	}
}

PalEntry *WebFB::GetPalette ()
{
	return SourcePalette;
}

void WebFB::UpdatePalette ()
{
	NeedPalUpdate = true;
}

bool WebFB::SetGamma (float gamma)
{
	Gamma = gamma;
	NeedGammaUpdate = true;
	return true;
}

bool WebFB::SetFlash (PalEntry rgb, int amount)
{
	Flash = rgb;
	FlashAmount = amount;
	NeedPalUpdate = true;
	return true;
}

void WebFB::GetFlash (PalEntry &rgb, int &amount)
{
	rgb = Flash;
	amount = FlashAmount;
}

void WebFB::GetFlashedPalette (PalEntry pal[256])
{
	memcpy (pal, SourcePalette, 256*sizeof(PalEntry));
	if (FlashAmount)
	{
		DoBlending (pal, pal, 256, Flash.r, Flash.g, Flash.b, FlashAmount);
	}
}

bool WebFB::IsFullscreen ()
{
	return false;		// fullscreen is the page's business
}

// ---- the video "driver" ----------------------------------------------------

WebVideo::WebVideo (int parm)
{
	IteratorMode = 0;
	IteratorBits = 0;
}

WebVideo::~WebVideo ()
{
}

// The only mode there is: the page's size.
void WebVideo::StartModeIterator (int bits, bool fs)
{
	IteratorMode = 0;
	IteratorBits = bits;
}

bool WebVideo::NextMode (int *width, int *height, bool *letterbox)
{
	if (IteratorBits != 8 || IteratorMode != 0)
		return false;
	IteratorMode++;
	*width = TargetWidth;
	*height = TargetHeight;
	if (letterbox) *letterbox = false;
	return true;
}

bool WebVideo::SetResolution (int width, int height, int bits)
{
	return V_DoModeSetup (TargetWidth, TargetHeight, 8);
}

DFrameBuffer *WebVideo::CreateFrameBuffer (int width, int height, bool fullscreen, DFrameBuffer *old)
{
	PalEntry flashColor = 0;
	int flashAmount = 0;

	if (old != NULL)
	{
		if (old->GetWidth () == width && old->GetHeight () == height)
			return old;
		old->GetFlash (flashColor, flashAmount);
		old->ObjectFlags |= OF_YesReallyDelete;
		if (screen == old) screen = NULL;
		delete old;
	}

	WebFB *fb = new WebFB (width, height);
	if (!fb->IsValid ())
		I_FatalError ("Could not create the screen (%d x %d)", width, height);
	fb->SetFlash (flashColor, flashAmount);
	return fb;
}
