// What the WebGL renderers (crests and trails) need from the device, checked
// before using them so the layer can fall back to the Canvas renderer instead
// of drawing nothing.

/** Crest state texture side (capacity: side² crests). */
export const STATE_SIDE = 256;

export interface WebGLSupport {
  supported: boolean;
  /** Why not, in plain words; null when supported. */
  reason: string | null;
}

/** null when `gl` can run the WebGL renderers, else the reason it cannot. */
export const webglSupportReason = (gl: any): string | null => {
  if (!gl) return "no WebGL context";
  // Duck typing: WebGL2RenderingContext may not exist as a global.
  if (typeof gl.drawArraysInstanced !== "function" || typeof gl.texStorage2D !== "function") return "WebGL2 is not available";
  if (typeof gl.isContextLost === "function" && gl.isContextLost()) return "the WebGL context is lost";
  if (!gl.getExtension("EXT_color_buffer_float")) return "the device cannot render to float textures (EXT_color_buffer_float)";
  const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  if (typeof maxTexture === "number" && maxTexture < STATE_SIDE) return `textures are limited to ${maxTexture} px`;
  return null;
};

/**
 * Whether this browser can use the WebGL renderer, without a map: a throwaway
 * WebGL2 context is created, checked and released. Handy for support pages
 * and device testing.
 */
export const checkWebGLSupport = (): WebGLSupport => {
  if (typeof document === "undefined") return { supported: false, reason: "not running in a browser" };
  const canvas = document.createElement("canvas");
  let gl: any = null;
  try {
    gl = canvas.getContext("webgl2");
  } catch (error) {
    gl = null;
  }
  const reason = gl ? webglSupportReason(gl) : "WebGL2 is not available (disabled, blocked or unsupported GPU)";
  const lose = gl && gl.getExtension("WEBGL_lose_context");
  if (lose) lose.loseContext();
  return { supported: reason === null, reason };
};
