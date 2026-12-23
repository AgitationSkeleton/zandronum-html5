#include "r_defs.h"
#include "r_state.h"
#include "v_video.h"

#include "gl/textures/gl_texture.h"
#include "g_level.h"	// [zhtml5] (the GL renderer's MAPINFO keys, below)

#ifdef NO_GL
// [BB] Having to declare dummy versions of all the dynamic lights is pretty awful...
class ADynamicLight : public AActor
{
	DECLARE_CLASS (ADynamicLight, AActor)
};

class AVavoomLight : public ADynamicLight
{
   DECLARE_CLASS (AVavoomLight, ADynamicLight)
};

class AVavoomLightWhite : public AVavoomLight
{
   DECLARE_CLASS (AVavoomLightWhite, AVavoomLight)
};

class AVavoomLightColor : public AVavoomLight
{
   DECLARE_CLASS (AVavoomLightColor, AVavoomLight)
};

IMPLEMENT_CLASS (ADynamicLight)
IMPLEMENT_CLASS (AVavoomLight)
IMPLEMENT_CLASS (AVavoomLightWhite)
IMPLEMENT_CLASS (AVavoomLightColor)

DEFINE_CLASS_PROPERTY(type, S, DynamicLight)
{
	PROP_STRING_PARM(str, 0);
}

CVAR (Float, vid_brightness, 0.f, CVAR_ARCHIVE|CVAR_GLOBALCONFIG)
CVAR (Float, vid_contrast, 1.f, CVAR_ARCHIVE|CVAR_GLOBALCONFIG)

void FTexture::UncacheGL()
{
}

void gl_CleanLevelData()
{
}

void gl_PreprocessLevel()
{
}

void gl_ParseDefs()
{
}

void gl_InitModels()
{
}

void StartGLMenu (void)
{
}

void FTexture::PrecacheGL()
{
}

FTexture::MiscGLInfo::MiscGLInfo() throw ()
{
}

FTexture::MiscGLInfo::~MiscGLInfo()
{
}

void AddStateLight(FState *, const char *)
{
}

size_t AActor::PropagateMark()
{
	return Super::PropagateMark();
}

//==========================================================================
//
// [zhtml5] The GL renderer's MAPINFO keys (gl/data/gl_data.cpp), read and
// ignored, so that mods written for the desktop's GL renderer load in a build
// without it as they do there: an unknown key is a script error that stops
// the game (the PSX Doom TC's "LightMode = 0", for one). Each consumes exactly
// what the GL version does.
//
//==========================================================================

static void GLMapOptNumber(FMapInfoParser &parse)
{
	parse.ParseAssign();
	parse.sc.MustGetNumber();
}

static void GLMapOptFlag(FMapInfoParser &parse)
{
	if (parse.CheckAssign())
	{
		parse.sc.MustGetNumber();
	}
}

static void GLMapOptVector(FMapInfoParser &parse)
{
	parse.ParseAssign();
	parse.sc.MustGetFloat();
	if (parse.format_type == FMapInfoParser::FMT_New) parse.sc.MustGetStringName(",");
	parse.sc.MustGetFloat();
	if (parse.format_type == FMapInfoParser::FMT_New) parse.sc.MustGetStringName(",");
	parse.sc.MustGetFloat();
}

DEFINE_MAP_OPTION(fogdensity, false) { GLMapOptNumber(parse); }
DEFINE_MAP_OPTION(brightfog, false) { GLMapOptNumber(parse); }
DEFINE_MAP_OPTION(outsidefogdensity, false) { GLMapOptNumber(parse); }
DEFINE_MAP_OPTION(skyfog, false) { GLMapOptNumber(parse); }
DEFINE_MAP_OPTION(lightmode, false) { GLMapOptNumber(parse); }
DEFINE_MAP_OPTION(nocoloredspritelighting, false) { GLMapOptFlag(parse); }
DEFINE_MAP_OPTION(notexturefill, false) { GLMapOptFlag(parse); }
DEFINE_MAP_OPTION(skyrotate, false) { GLMapOptVector(parse); }
DEFINE_MAP_OPTION(skyrotate2, false) { GLMapOptVector(parse); }

#endif
