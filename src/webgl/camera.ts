import { createProgram, Program } from "./gl";
import { CUBIC_MAX_ERROR_PX, cubicErrorPx, GeoView, latToMercatorY, lngToMercatorX, mercatorYCubic } from "./projection";

// How the GPU renderers sit on the map: the view rectangle uniforms and
// MapLibre's camera, either our own Mercator relative to the view centre
// (precise at any zoom) or MapLibre's projection (globe). Shared by the crest
// and the trail renderers; the GLSL side is GLSL_VIEW and GLSL_PROJECT.

/** MapLibre world size at zoom 0, in px. */
export const TILE_SIZE = 512;
/** MapLibre's Mercator shader variant: we draw it with our own projection. */
export const MERCATOR_VARIANT = "mercator";

type Uniforms = Program["uniforms"];

/** The custom layer render arguments, read for MapLibre 4 and 5+. */
export interface Camera {
  matrix: ArrayLike<number>;
  /** MapLibre 5+ projection data (null on MapLibre 4). */
  projection: any;
  shaderData: any;
  /** Globe, or a transition to it: drawn with MapLibre's projectTile. */
  projected: boolean;
}

export const readCamera = (args: any): Camera => {
  const projection = args && args.defaultProjectionData ? args.defaultProjectionData : null;
  // MapLibre 4 passes the matrix itself.
  const matrix: ArrayLike<number> = projection ? projection.mainMatrix : args;
  const transition = projection && projection.projectionTransition ? projection.projectionTransition : 0;
  const shaderData = args && args.shaderData;
  return { matrix, projection, shaderData, projected: !!(transition > 0 && shaderData && shaderData.variantName !== MERCATOR_VARIANT) };
};

const toFloat32 = (matrix: ArrayLike<number>) => (matrix instanceof Float32Array ? matrix : new Float32Array(Array.prototype.slice.call(matrix)));

/** The view rectangle and how it maps onto the data grid (GLSL_VIEW, uView). */
export const setViewUniforms = (
  gl: WebGL2RenderingContext,
  uniforms: Uniforms,
  view: GeoView,
  viewToData: [number, number, number, number],
  global: boolean
) => {
  const [ox, oy, sx, sy] = viewToData;
  gl.uniform4f(uniforms.uViewToData, ox, oy, sx, sy);
  gl.uniform1f(uniforms.uGlobal, global ? 1 : 0);
  gl.uniform4f(uniforms.uView, view.west, view.north, view.width, view.height);
};

/** Relative-to-centre Mercator projection, in double precision (GLSL_PROJECT). */
export const setMercatorUniforms = (gl: WebGL2RenderingContext, uniforms: Uniforms, m: ArrayLike<number>, view: GeoView, worldSize: number) => {
  const lat = view.north - view.height / 2;
  const x = lngToMercatorX(view.west + view.width / 2);
  const y = latToMercatorY(lat);
  gl.uniform4f(uniforms.uCentreClip, m[0] * x + m[4] * y + m[12], m[1] * x + m[5] * y + m[13], m[2] * x + m[6] * y + m[14], m[3] * x + m[7] * y + m[15]);
  gl.uniform4f(uniforms.uAxisX, m[0], m[1], m[2], m[3]);
  gl.uniform4f(uniforms.uAxisY, m[4], m[5], m[6], m[7]);
  const [a, b, c] = mercatorYCubic(lat, view.height);
  gl.uniform4f(uniforms.uMercator, view.width / 360, a, b, c);
  const exact = cubicErrorPx(view, worldSize) > CUBIC_MAX_ERROR_PX;
  gl.uniform2f(uniforms.uExactY, exact ? 1 : 0, y);
};

/** MapLibre's projection uniforms (globe), from the custom layer arguments. */
export const setProjectedUniforms = (gl: WebGL2RenderingContext, uniforms: Uniforms, data: any, worldSize: number) => {
  gl.uniformMatrix4fv(uniforms.u_projection_matrix, false, toFloat32(data.mainMatrix));
  if (uniforms.u_projection_fallback_matrix) gl.uniformMatrix4fv(uniforms.u_projection_fallback_matrix, false, toFloat32(data.fallbackMatrix));
  const tile = data.tileMercatorCoords || [0, 0, 1, 1];
  if (uniforms.u_projection_tile_mercator_coords) gl.uniform4f(uniforms.u_projection_tile_mercator_coords, tile[0], tile[1], tile[2], tile[3]);
  const plane = data.clippingPlane || [0, 0, 0, 0];
  if (uniforms.u_projection_clipping_plane) gl.uniform4f(uniforms.u_projection_clipping_plane, plane[0], plane[1], plane[2], plane[3]);
  if (uniforms.u_projection_transition) gl.uniform1f(uniforms.u_projection_transition, data.projectionTransition);
  if (uniforms.uMercatorPerPx) gl.uniform1f(uniforms.uMercatorPerPx, 1 / worldSize);
};

/** Sets the camera uniforms of a draw program from the render arguments. */
export const setCameraUniforms = (gl: WebGL2RenderingContext, uniforms: Uniforms, camera: Camera, view: GeoView, worldSize: number) => {
  if (camera.projected) setProjectedUniforms(gl, uniforms, camera.projection, worldSize);
  else setMercatorUniforms(gl, uniforms, camera.matrix, view, worldSize);
};

/**
 * A draw program per MapLibre projection variant: ours for Mercator, built
 * up front, and one per globe variant, built the first time it shows (a
 * failure is thrown to the layer, which falls back to Canvas).
 */
export class DrawPrograms {
  private programs: { [variant: string]: Program } = {};

  constructor(
    private readonly mercatorVs: string,
    private readonly projectedVs: (define: string, prelude: string) => string,
    private readonly fs: string
  ) {}

  init(gl: WebGL2RenderingContext) {
    this.programs[MERCATOR_VARIANT] = createProgram(gl, this.mercatorVs, this.fs);
  }

  get(gl: WebGL2RenderingContext, camera: Camera): Program {
    if (!camera.projected) return this.programs[MERCATOR_VARIANT];
    const key = camera.shaderData.variantName;
    if (!this.programs[key]) this.programs[key] = createProgram(gl, this.projectedVs(camera.shaderData.define, camera.shaderData.vertexShaderPrelude), this.fs);
    return this.programs[key];
  }

  delete(gl: WebGL2RenderingContext | null) {
    if (gl && !gl.isContextLost()) Object.keys(this.programs).forEach((key) => gl.deleteProgram(this.programs[key].program));
    this.programs = {};
  }
}
