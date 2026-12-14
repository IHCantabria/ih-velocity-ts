// Minimal WebGL2 helpers for the GPU renderers. No dependencies.

export interface Program {
  program: WebGLProgram;
  uniforms: { [name: string]: WebGLUniformLocation };
}

const compileShader = (gl: WebGL2RenderingContext, type: number, source: string): WebGLShader => {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("WebGL: could not create a shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`WebGL shader: ${log}`);
  }
  return shader;
};

/** Links a program and returns it with its uniform locations (arrays without "[0]"). */
export const createProgram = (gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string): Program => {
  const program = gl.createProgram();
  if (!program) throw new Error("WebGL: could not create a program");
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  // Linked programs keep working without their shaders.
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`WebGL program: ${log}`);
  }
  const uniforms: { [name: string]: WebGLUniformLocation } = {};
  const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const info = gl.getActiveUniform(program, i);
    if (!info) continue;
    const location = gl.getUniformLocation(program, info.name);
    if (location) uniforms[info.name.replace(/\[0\]$/, "")] = location;
  }
  return { program, uniforms };
};

export interface TextureSpec {
  width: number;
  height: number;
  internalFormat: number;
  format: number;
  type: number;
  filter: number;
  wrapS?: number;
  data?: ArrayBufferView | null;
}

export const createTexture = (gl: WebGL2RenderingContext, spec: TextureSpec): WebGLTexture => {
  const texture = gl.createTexture();
  if (!texture) throw new Error("WebGL: could not create a texture");
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, spec.internalFormat, spec.width, spec.height, 0, spec.format, spec.type, spec.data || null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, spec.filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, spec.filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, spec.wrapS || gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
};

/** Array of `layers` float textures of one size (RGBA32F, nearest), for render targets. */
export const createTextureArray = (gl: WebGL2RenderingContext, width: number, height: number, layers: number): WebGLTexture => {
  const texture = gl.createTexture();
  if (!texture) throw new Error("WebGL: could not create a texture");
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
  gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA32F, width, height, layers, 0, gl.RGBA, gl.FLOAT, null);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
  return texture;
};

/**
 * Framebuffer drawing into `texture` (or into one `layer` of a texture
 * array), or into several textures at once (outputs 0, 1… of the fragment
 * shader); throws when the device cannot render to it.
 */
export const createFramebuffer = (gl: WebGL2RenderingContext, texture: WebGLTexture | WebGLTexture[], layer = -1): WebGLFramebuffer => {
  const framebuffer = gl.createFramebuffer();
  if (!framebuffer) throw new Error("WebGL: could not create a framebuffer");
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  const textures = Array.isArray(texture) ? texture : [texture];
  const attachments = textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i);
  textures.forEach((target, i) => {
    if (layer >= 0) gl.framebufferTextureLayer(gl.FRAMEBUFFER, attachments[i], target, 0, layer);
    else gl.framebufferTexture2D(gl.FRAMEBUFFER, attachments[i], gl.TEXTURE_2D, target, 0);
  });
  // Kept by the framebuffer: set once.
  if (textures.length > 1) gl.drawBuffers(attachments);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    gl.deleteFramebuffer(framebuffer);
    throw new Error(`WebGL: this device cannot render to float textures (framebuffer status 0x${status.toString(16)})`);
  }
  return framebuffer;
};

export const bindTexture = (gl: WebGL2RenderingContext, unit: number, texture: WebGLTexture, location: WebGLUniformLocation) => {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.uniform1i(location, unit);
};

export const bindTextureArray = (gl: WebGL2RenderingContext, unit: number, texture: WebGLTexture, location: WebGLUniformLocation) => {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
  gl.uniform1i(location, unit);
};
