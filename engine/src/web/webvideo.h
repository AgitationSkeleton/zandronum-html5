// [zhtml5] The browser's video: the software renderer's 8-bit frame goes to
// the page's canvas. The page decides the size (zhtml5_resize); the engine's
// own video modes and the stock display menu do not apply.

#ifndef WEBVIDEO_H
#define WEBVIDEO_H

#include "hardware.h"
#include "v_video.h"

class WebVideo : public IVideo
{
public:
	WebVideo (int parm);
	~WebVideo ();

	EDisplayType GetDisplayType () { return DISPLAY_WindowOnly; }
	void SetWindowedScale (float scale) {}

	DFrameBuffer *CreateFrameBuffer (int width, int height, bool fs, DFrameBuffer *old);

	void StartModeIterator (int bits, bool fs);
	bool NextMode (int *width, int *height, bool *letterbox);
	bool SetResolution (int width, int height, int bits);

private:
	int IteratorMode;
	int IteratorBits;
};

// Called at the top of every frame: if the page's size changed, ask for a
// mode change (D_Display applies it).
void WebVideo_CheckResize ();

#endif
