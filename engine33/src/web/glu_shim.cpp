// [zhtml5] The two GLU functions the GL renderer calls (gl4es has no GLU):
// gluPerspective (gl_scene.cpp) and gluScaleImage (gl_hwtexture.cpp, RGBA
// bytes only: textures resized to a power of two).

#include <math.h>
#include <string.h>
#include "glshim.h"

extern "C" void zh_gluPerspective(GLdouble fovy, GLdouble aspect, GLdouble zNear, GLdouble zFar)
{
	double ymax = zNear * tan(fovy * M_PI / 360.0);
	double xmax = ymax * aspect;
	glFrustum(-xmax, xmax, -ymax, ymax, zNear, zFar);
}

// A box filter for shrinking, nearest for growing, per RGBA channel.
extern "C" GLint zh_gluScaleImage(GLenum format, GLsizei wIn, GLsizei hIn, GLenum typeIn, const void *dataIn,
	GLsizei wOut, GLsizei hOut, GLenum typeOut, void *dataOut)
{
	if (format != GL_RGBA || typeIn != GL_UNSIGNED_BYTE || typeOut != GL_UNSIGNED_BYTE || wIn <= 0 || hIn <= 0)
		return GL_INVALID_ENUM;
	const unsigned char *in = (const unsigned char *)dataIn;
	unsigned char *out = (unsigned char *)dataOut;
	for (int y = 0; y < hOut; ++y)
	{
		int y0 = y * hIn / hOut, y1 = (y + 1) * hIn / hOut;
		if (y1 <= y0) y1 = y0 + 1;
		for (int x = 0; x < wOut; ++x)
		{
			int x0 = x * wIn / wOut, x1 = (x + 1) * wIn / wOut;
			if (x1 <= x0) x1 = x0 + 1;
			unsigned sum[4] = { 0, 0, 0, 0 }, n = 0;
			for (int yy = y0; yy < y1; ++yy)
				for (int xx = x0; xx < x1; ++xx, ++n)
					for (int c = 0; c < 4; ++c)
						sum[c] += in[(yy * wIn + xx) * 4 + c];
			for (int c = 0; c < 4; ++c)
				out[(y * wOut + x) * 4 + c] = (unsigned char)(sum[c] / n);
		}
	}
	return 0;
}
