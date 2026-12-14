import { sameGrid, VelocityData } from "../core/VelocityData";
import { fieldTexels, gridArea } from "./field";
import { bindTexture, createTexture, Program } from "./gl";

/** Current data and the next data set on the same grid, blended on the GPU. */
export interface FieldPair {
  current: VelocityData;
  next: VelocityData | null;
}

/** The pair to draw, or null. A next data set on another grid is left out (not blended). */
export const fieldPair = (current: VelocityData | null, next: VelocityData | null): FieldPair | null => {
  const pair = current ? { current, next: next && sameGrid(current, next) ? next : null } : null;
  if (next && pair && !pair.next) console.warn("ih-velocity-ts: the next data set is on another grid, not blended");
  return pair;
};

/**
 * The data on the GPU: one RGBA16F texture per data set (u, v, valid flag,
 * height), current and next, blended in the shaders (time interpolation
 * without touching the CPU). Uploads are queued and run inside a frame.
 */
export default class FieldTextures {
  private a: WebGLTexture | null = null;
  private b: WebGLTexture | null = null;
  private pending: FieldPair | null = null;

  /** Queues a pair for the next upload. */
  queue(pair: FieldPair | null) {
    this.pending = pair;
  }

  get ready(): boolean {
    return !!this.a;
  }

  /** Uploads the pair queued since the last frame; throws when the grid is larger than the device's textures. */
  upload(gl: WebGL2RenderingContext) {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    this.delete(gl);
    const { nx, ny } = pending.current;
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    if (nx > max || ny > max) throw new Error(`the data grid (${nx}×${ny}) is larger than this device's textures (${max} px)`);
    const wrapS = gridArea(pending.current).global ? gl.REPEAT : gl.CLAMP_TO_EDGE;
    const texture = (data: VelocityData) =>
      createTexture(gl, { width: nx, height: ny, internalFormat: gl.RGBA16F, format: gl.RGBA, type: gl.FLOAT, filter: gl.LINEAR, wrapS, data: fieldTexels(data) });
    this.a = texture(pending.current);
    this.b = pending.next ? texture(pending.next) : null;
  }

  /** Binds current and next (current again without a next) and sets uMix from `blend`. */
  bind(gl: WebGL2RenderingContext, uniforms: Program["uniforms"], unitA: number, unitB: number, blend: number) {
    bindTexture(gl, unitA, this.a as WebGLTexture, uniforms.uFieldA);
    bindTexture(gl, unitB, (this.b || this.a) as WebGLTexture, uniforms.uFieldB);
    gl.uniform1f(uniforms.uMix, this.b ? blend : 0);
  }

  /** Frees the textures (nothing to free on a lost context). */
  delete(gl: WebGL2RenderingContext | null) {
    if (gl && !gl.isContextLost()) [this.a, this.b].forEach((texture) => texture && gl.deleteTexture(texture));
    this.a = this.b = null;
  }
}
