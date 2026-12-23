// What draws the picture: a real GPU, or a software renderer (SwiftShader, llvmpipe, Microsoft's
// Basic Render Driver) a browser falls back to on old or blocklisted graphics drivers (ShareDoom's
// gpu.js). Settings > Renderer "Auto" picks Zandronum's OpenGL renderer (on WebGL) only with a real
// GPU; WebGL drawn in software would be far slower than Zandronum's own software renderer.

let probed = null;

/** { webgl, software, renderer } of this browser's WebGL (probed once, on a throwaway canvas). */
export function gpuInfo() {
  if (probed) return probed;
  let renderer = '', software = false, webgl = false;
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl', { failIfMajorPerformanceCaveat: false });
    if (!gl) software = true;
    else {
      webgl = true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      renderer = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) || '');
      software = /swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/i.test(renderer);
      // (a browser that would only give WebGL with a "major performance caveat" is drawing in software too)
      const strict = document.createElement('canvas').getContext('webgl', { failIfMajorPerformanceCaveat: true });
      if (!strict) software = true;
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch (e) { software = true; }
  return (probed = { webgl, software, renderer });
}

// (Auto may pick the OpenGL renderer: it draws as the software one does, verified by smoke.py's
// glmatch, glcolor and glshaders checks; false would make Auto always software)
export const GL_READY = true;

/** The renderer a game starts with: 'opengl' or 'software' (setting: 'auto' | 'opengl' | 'software'). */
export function rendererFor(setting) {
  if (setting === 'opengl' || setting === 'software') return setting;
  const g = gpuInfo();
  // [mobile] phones and tablets: software (gl4es over WebGL costs the CPU they have least of; mobile.md §2.3)
  if (matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches) return 'software';
  return GL_READY && g.webgl && !g.software ? 'opengl' : 'software';
}
