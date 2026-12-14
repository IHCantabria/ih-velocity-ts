import { bindTexture, createFramebuffer, createProgram, createTexture, Program } from "./gl";
import { DENSITY_FS, DENSITY_SIDE, DENSITY_VS } from "./shaders";

/**
 * A coarse grid over the view (DENSITY_SIDE²) counting the live points of a
 * state texture (x, y, age, seed) per cell, on the GPU, every frame. The
 * update passes read it to thin crowded cells (after zooming out, or where
 * the flow converges) and to spawn where it is sparse.
 */
export default class DensityGrid {
  private program: Program | null = null;
  private texture: WebGLTexture | null = null;
  private framebuffer: WebGLFramebuffer | null = null;

  create(gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, DENSITY_VS, DENSITY_FS);
    // Half float: renderable and blendable with EXT_color_buffer_float.
    this.texture = createTexture(gl, {
      width: DENSITY_SIDE,
      height: DENSITY_SIDE,
      internalFormat: gl.R16F,
      format: gl.RED,
      type: gl.FLOAT,
      filter: gl.LINEAR,
    });
    this.framebuffer = createFramebuffer(gl, this.texture);
  }

  /**
   * Counts the first `active` points of `state` (a side × side texture),
   * remapped into this view. Points in their last `fadeOut` seconds of a
   * life of `life` × (0.5 + seed) do not count. Leaves blending off.
   */
  count(
    gl: WebGL2RenderingContext,
    state: WebGLTexture,
    side: number,
    active: number,
    life: number,
    fadeOut: number,
    remap: [number, number, number, number]
  ) {
    const program = this.program as Program;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.viewport(0, 0, DENSITY_SIDE, DENSITY_SIDE);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (active) {
      const u = program.uniforms;
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(program.program);
      bindTexture(gl, 0, state, u.uState);
      gl.uniform1i(u.uSide, side);
      gl.uniform1f(u.uLife, life);
      gl.uniform1f(u.uFadeOut, fadeOut);
      gl.uniform4f(u.uRemap, remap[0], remap[1], remap[2], remap[3]);
      gl.drawArrays(gl.POINTS, 0, active);
    }
    gl.disable(gl.BLEND);
  }

  bind(gl: WebGL2RenderingContext, unit: number, location: WebGLUniformLocation) {
    bindTexture(gl, unit, this.texture as WebGLTexture, location);
  }

  /** Frees it (nothing to free on a lost context). */
  delete(gl: WebGL2RenderingContext | null) {
    if (gl && !gl.isContextLost()) {
      if (this.texture) gl.deleteTexture(this.texture);
      if (this.framebuffer) gl.deleteFramebuffer(this.framebuffer);
      if (this.program) gl.deleteProgram(this.program.program);
    }
    this.program = null;
    this.texture = null;
    this.framebuffer = null;
  }
}
