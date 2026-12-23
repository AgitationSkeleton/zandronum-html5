/*
** [zhtml5] The implementations of the single-file decoders the OpenAL backend
** uses in the browser build (FLAC, MP3, Ogg Vorbis): see thirdparty/README.txt.
*/

#define DR_FLAC_IMPLEMENTATION
#define DR_FLAC_NO_STDIO
#include "thirdparty/dr_flac.h"

#define DR_MP3_IMPLEMENTATION
#define DR_MP3_NO_STDIO
#include "thirdparty/dr_mp3.h"

#define STB_VORBIS_NO_STDIO
#define STB_VORBIS_NO_PUSHDATA_API
#include "thirdparty/stb_vorbis.c"
