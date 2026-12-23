// [zhtml5] The GL renderer's OpenGL in the browser: gl4es (engine/gl4es, MIT)
// turns OpenGL 1.x/2.x into OpenGL ES 2 on WebGL. Like GLEW on Linux, the
// functions gl_interface.cpp loads at run time (gl/api/gl_api.h) are pointers
// of our own (zh_*), filled from gl4es_GetProcAddress; everything else calls
// gl4es directly.

#ifndef ZHTML5_GLSHIM_H
#define ZHTML5_GLSHIM_H

#include <GL/gl.h>
#include <GL/glext.h>
#include "gl4esinit.h"

#ifdef __cplusplus
extern "C" {
#endif
// gl4es: flush its pending work before the browser shows the frame
void gl4es_pre_swap(void);
void gl4es_post_swap(void);
// The two GLU functions the renderer uses (web/glu_shim.cpp; gl4es has no GLU)
void zh_gluPerspective(GLdouble fovy, GLdouble aspect, GLdouble zNear, GLdouble zFar);
GLint zh_gluScaleImage(GLenum format, GLsizei wIn, GLsizei hIn, GLenum typeIn, const void *dataIn,
	GLsizei wOut, GLsizei hOut, GLenum typeOut, void *dataOut);
#ifdef __cplusplus
}
#endif

#define glBlendEquation zh_glBlendEquation
#define glDeleteShader zh_glDeleteShader
#define glDeleteProgram zh_glDeleteProgram
#define glDetachShader zh_glDetachShader
#define glCreateShader zh_glCreateShader
#define glShaderSource zh_glShaderSource
#define glCompileShader zh_glCompileShader
#define glCreateProgram zh_glCreateProgram
#define glAttachShader zh_glAttachShader
#define glLinkProgram zh_glLinkProgram
#define glUseProgram zh_glUseProgram
#define glValidateProgram zh_glValidateProgram
#define glVertexAttrib1f zh_glVertexAttrib1f
#define glVertexAttrib2f zh_glVertexAttrib2f
#define glVertexAttrib4f zh_glVertexAttrib4f
#define glVertexAttrib2fv zh_glVertexAttrib2fv
#define glVertexAttrib3fv zh_glVertexAttrib3fv
#define glVertexAttrib4fv zh_glVertexAttrib4fv
#define glVertexAttrib4ubv zh_glVertexAttrib4ubv
#define glGetAttribLocation zh_glGetAttribLocation
#define glBindAttribLocation zh_glBindAttribLocation
#define glUniform1f zh_glUniform1f
#define glUniform2f zh_glUniform2f
#define glUniform3f zh_glUniform3f
#define glUniform4f zh_glUniform4f
#define glUniform1i zh_glUniform1i
#define glUniform2i zh_glUniform2i
#define glUniform3i zh_glUniform3i
#define glUniform4i zh_glUniform4i
#define glUniform1fv zh_glUniform1fv
#define glUniform2fv zh_glUniform2fv
#define glUniform3fv zh_glUniform3fv
#define glUniform4fv zh_glUniform4fv
#define glUniform1iv zh_glUniform1iv
#define glUniform2iv zh_glUniform2iv
#define glUniform3iv zh_glUniform3iv
#define glUniform4iv zh_glUniform4iv
#define glUniformMatrix2fv zh_glUniformMatrix2fv
#define glUniformMatrix3fv zh_glUniformMatrix3fv
#define glUniformMatrix4fv zh_glUniformMatrix4fv
#define glGetShaderInfoLog zh_glGetShaderInfoLog
#define glGetProgramInfoLog zh_glGetProgramInfoLog
#define glGetUniformLocation zh_glGetUniformLocation
#define glGetActiveUniform zh_glGetActiveUniform
#define glGetUniformfv zh_glGetUniformfv
#define glGetUniformiv zh_glGetUniformiv
#define glGetShaderSource zh_glGetShaderSource
#define glGetObjectParameteriv zh_glGetObjectParameteriv
#define glGenQueries zh_glGenQueries
#define glDeleteQueries zh_glDeleteQueries
#define glBeginQuery zh_glBeginQuery
#define glEndQuery zh_glEndQuery
#define glGetQueryObjectuiv zh_glGetQueryObjectuiv
#define glActiveTexture zh_glActiveTexture
#define glMultiTexCoord2f zh_glMultiTexCoord2f
#define glMultiTexCoord2fv zh_glMultiTexCoord2fv
#define glBindBuffer zh_glBindBuffer
#define glDeleteBuffers zh_glDeleteBuffers
#define glGenBuffers zh_glGenBuffers
#define glBufferData zh_glBufferData
#define glBufferSubData zh_glBufferSubData
#define glMapBuffer zh_glMapBuffer
#define glUnmapBuffer zh_glUnmapBuffer
#define glEnableVertexAttribArray zh_glEnableVertexAttribArray
#define glDisableVertexAttribArray zh_glDisableVertexAttribArray
#define glVertexAttribPointer zh_glVertexAttribPointer
#define glMapBufferRange zh_glMapBufferRange
#define glFlushMappedBufferRange zh_glFlushMappedBufferRange
#define glGenFramebuffers zh_glGenFramebuffers
#define glDeleteFramebuffers zh_glDeleteFramebuffers
#define glBindFramebuffer zh_glBindFramebuffer
#define glFramebufferTexture2D zh_glFramebufferTexture2D
#define glGenRenderbuffers zh_glGenRenderbuffers
#define glDeleteRenderbuffers zh_glDeleteRenderbuffers
#define glBindRenderbuffer zh_glBindRenderbuffer
#define glRenderbufferStorage zh_glRenderbufferStorage
#define glFramebufferRenderbuffer zh_glFramebufferRenderbuffer
#define glTexBufferARB zh_glTexBufferARB

#define gluPerspective zh_gluPerspective
#define gluScaleImage zh_gluScaleImage

#endif
