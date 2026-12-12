// Shared by the two on-device models.

/** True when WebGL is backed by a software rasterizer (no usable GPU). */
export function softwareGL(): boolean {
  try {
    const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    return /swiftshader|llvmpipe|softpipe|basic render|software/i.test(renderer);
  } catch {
    return true;
  }
}

