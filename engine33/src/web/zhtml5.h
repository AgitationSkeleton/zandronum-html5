// [zhtml5] Zandronum HTML5: the browser platform layer's shared declarations.
//
// The page (src/engine/engine.js) drives the engine through the functions
// marked EMSCRIPTEN_KEEPALIVE in web/*.cpp; the engine talks back through
// Module callbacks (Module.onEngineExit, Module.zhVideo...).

#ifndef ZHTML5_H
#define ZHTML5_H

#ifdef __cplusplus
extern "C" {
#endif

// The engine is done (quit, a fatal error, or the page asked it to stop):
// save the config, tell the page, stop the frame loop and audio. Never returns.
void zhtml5_exit(int code, const char *message);

// The size the page wants the engine to render at (device pixels), set by
// zhtml5_resize(); the video code reads it whenever it picks a mode.
void zhtml5_target_size(int *width, int *height);

// The browser frame loop: one iteration of D_DoomLoop (d_main.cpp).
void D_DoomLoopFrame(void);

// How long the last frame loop iteration took, in milliseconds (diagnostics).
extern double zhtml5_last_frame_ms;

// [touch] Draw every n-th animation frame (web/webtouch.cpp zhtml5_frame_cap); 1 if not capped.
extern int zhtml5_frame_interval;

// [touch] 1 while the page's own pause menu is over the game (webtouch.cpp zhtml5_page_pause): the
// engine's pause picture is not drawn under it.
extern int zhtml5_page_paused;

// [net] 1 while the page is hidden and the loop runs on timers (web/net_web.cpp).
extern int zhtml5_net_hidden;

#ifdef __cplusplus
}
#endif

#endif
