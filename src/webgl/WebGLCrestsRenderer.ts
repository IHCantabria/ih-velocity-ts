import { CrestColorMode, CrestSizeOption, resolveCrestSize } from "../core/crests";
import { colorRamp } from "../core/color";
import { VelocityData } from "../core/VelocityData";
import { DrawPrograms, readCamera, setCameraUniforms, setViewUniforms, TILE_SIZE } from "./camera";
import { STATE_SIDE, webglSupportReason } from "./capabilities";
import DensityGrid from "./DensityGrid";
import { gridArea, seaShare } from "./field";
import FieldTextures, { FieldPair, fieldPair } from "./FieldTextures";
import { bindTexture, createFramebuffer, createProgram, createTexture, Program } from "./gl";
import { GeoView, Rebalance, viewFromBounds, ViewFill, viewRebalance, viewRemap, viewSizePx, viewToData } from "./projection";
import {
  COLOR_MODE,
  DENSITY_SIDE,
  DRAW_FS,
  DRAW_VS_MERCATOR,
  drawVsProjected,
  FADE_OUT_S,
  FULLSCREEN_VS,
  MAX_RAMP_COLORS,
  UPDATE_FS,
} from "./shaders";

// WebGL2 wave crests for a MapLibre custom layer (MapLibre 5+, Mercator and
// globe). The simulation lives on the GPU:
// - Crest state in a float texture (x, y, age, seed), updated with ping-pong
//   framebuffers. Positions in view units, re-expressed in each new view so
//   crests stay on their spot of the sea when panning or zooming.
// - Two field textures (current data, next data) blended in the shader: time
//   interpolation without touching the CPU.
// - The crest count follows the visible sea area, so the on-screen density
//   holds at every zoom. Zoomed out, the extra crests of the previous view
//   fade out quickly and as many are born in the area revealed
//   (GLSL_REBALANCE); a coarse density grid (counted on the GPU every
//   frame) evens out where the flow converges.
// - One instanced quad per crest; its fragment shader paints the wave.
// Setters only queue work: every GL call runs inside prerender/render (or
// add/remove), where MapLibre resyncs its cached GL state afterwards.

/** Look and motion of the crests, resolved by the layer. */
export interface CrestStyle {
  crestSize: CrestSizeOption;
  crestSpacing: number;
  crestSpeed: number;
  crestLife: number;
  crestHeightRange: number[];
  crestColorMode: CrestColorMode;
  /** Whitecaps and a lighter crest edge. */
  crestFoam: boolean;
  /** Line thickness at the middle, as a share of the crest width. */
  crestThickness: number;
  colorScale: string[];
  /** Values mapped from the first to the last colour of the scale. */
  colorRange: number[];
  opacity: number;
}

// The view rectangle grows by this share on each side, so crests enter and
// leave beyond the screen edge.
const VIEW_MARGIN = 0.04;
// Rotated or pitched views cover more map than screen: cap the count there.
const SCREEN_AREA_CAP = 2.2;

interface Frame {
  view: GeoView;
  remap: [number, number, number, number];
  fill: ViewFill;
  rebalance: Rebalance;
  viewToData: [number, number, number, number];
  active: number;
  densityTarget: number;
  baseSize: number;
  worldSize: number;
  pxToView: [number, number];
}

export default class WebGLCrestsRenderer {
  public readonly kind = "webgl" as const;

  private map: any = null;
  private gl: WebGL2RenderingContext | null = null;
  private update: Program | null = null;
  private draws = new DrawPrograms(DRAW_VS_MERCATOR, drawVsProjected, DRAW_FS);
  private density = new DensityGrid();
  private fields = new FieldTextures();
  private vao: WebGLVertexArrayObject | null = null;
  private state: WebGLTexture[] = [];
  private stateFbo: WebGLFramebuffer[] = [];
  private current = 0;

  private style: CrestStyle;
  private ramp = colorRamp([], MAX_RAMP_COLORS);
  private data: FieldPair | null = null;
  private blend = 0;
  private playing = true;
  private lastFrame = 0;
  private readonly clock = Date.now();
  // View the state texture is expressed in, and how full it was; null right
  // after it is rebuilt.
  private stateView: GeoView | null = null;
  private stateFill: ViewFill | null = null;
  private frame: Frame | null = null;

  constructor(style: CrestStyle) {
    this.style = style;
    this.applyColors();
  }

  /** Sets up every GL resource; throws (after cleaning up) when the device cannot run it. */
  add(map: any, gl: WebGL2RenderingContext) {
    const reason = webglSupportReason(gl);
    if (reason) throw new Error(reason);
    this.map = map;
    this.gl = gl;
    try {
      this.density.create(gl);
      this.update = createProgram(gl, FULLSCREEN_VS, UPDATE_FS);
      this.draws.init(gl);
      this.vao = gl.createVertexArray();
      this.createState();
    } catch (error) {
      this.remove();
      throw error;
    }
    // The data in hand goes up with the next frame.
    this.fields.queue(this.data);
    map.triggerRepaint();
  }

  /** Frees every GL resource (nothing to free on a lost context). */
  remove() {
    const gl = this.gl;
    if (gl && !gl.isContextLost()) {
      this.state.forEach((texture) => gl.deleteTexture(texture));
      this.stateFbo.forEach((framebuffer) => gl.deleteFramebuffer(framebuffer));
      if (this.update) gl.deleteProgram(this.update.program);
      if (this.vao) gl.deleteVertexArray(this.vao);
    }
    this.density.delete(gl);
    this.fields.delete(gl);
    this.draws.delete(gl);
    this.update = null;
    this.vao = null;
    this.state = [];
    this.stateFbo = [];
    this.stateView = null;
    this.stateFill = null;
    this.frame = null;
    this.map = null;
    this.gl = null;
  }

  // ─── Data and options ──────────────────────────────────────────────────────

  /** Current data, optional next data on the same grid and the blend between them. */
  setData(current: VelocityData | null, next: VelocityData | null = null, blend = 0) {
    this.data = fieldPair(current, next);
    this.fields.queue(this.data);
    this.blend = blend;
    this.repaint();
  }

  setBlend(blend: number) {
    this.blend = blend;
    this.repaint();
  }

  setStyle(style: CrestStyle) {
    this.style = style;
    this.applyColors();
    this.repaint();
  }

  setPlaying(on: boolean) {
    this.playing = on;
    this.lastFrame = 0;
    this.repaint();
  }

  /** Crests in use for the current view. */
  getCount(): number {
    return this.frame ? this.frame.active : 0;
  }

  // ─── MapLibre custom layer hooks ───────────────────────────────────────────

  /** Advects the crests: render to texture, so it must run here. */
  prerender(gl: WebGL2RenderingContext) {
    if (!this.map || !this.update) return;
    this.fields.upload(gl);
    const frame = this.data && this.fields.ready ? this.computeFrame(this.data.current) : null;
    this.frame = frame;
    if (!frame) return;

    const now = Date.now();
    const dt = this.lastFrame ? Math.min((now - this.lastFrame) / 1000, 1 / 20) : 1 / 60;
    this.lastFrame = now;
    const style = this.style;
    gl.bindVertexArray(this.vao);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);

    // 1. Count live crests per cell of the view grid.
    this.density.count(gl, this.state[this.current], STATE_SIDE, frame.active, style.crestLife, FADE_OUT_S, frame.remap);

    // 2. Re-express, rebalance, advect, thin and respawn into the other state texture.
    const next = 1 - this.current;
    const u = this.update.uniforms;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.stateFbo[next]);
    gl.viewport(0, 0, STATE_SIDE, STATE_SIDE);
    gl.useProgram(this.update.program);
    bindTexture(gl, 0, this.state[this.current], u.uState);
    this.fields.bind(gl, u, 1, 2, this.blend);
    this.density.bind(gl, 3, u.uDensity);
    gl.uniform1f(u.uDensityTarget, frame.densityTarget);
    const { oldView, keep } = frame.rebalance;
    gl.uniform4f(u.uOldView, oldView[0], oldView[1], oldView[2], oldView[3]);
    gl.uniform1f(u.uKeep, keep);
    gl.uniform1f(u.uDt, this.playing ? dt : 0);
    gl.uniform1f(u.uTime, ((now - this.clock) / 1000) % 10000);
    gl.uniform1f(u.uLife, style.crestLife);
    gl.uniform1f(u.uActive, frame.active);
    gl.uniform1f(u.uBaseSize, frame.baseSize);
    gl.uniform1f(u.uSpeed, style.crestSpeed);
    gl.uniform1f(u.uPlaying, this.playing ? 1 : 0);
    gl.uniform1i(u.uSide, STATE_SIDE);
    gl.uniform4f(u.uRemap, frame.remap[0], frame.remap[1], frame.remap[2], frame.remap[3]);
    gl.uniform2f(u.uPxToView, frame.pxToView[0], frame.pxToView[1]);
    this.setViewUniforms(gl, u, frame);
    this.setHeightUniforms(gl, u);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindVertexArray(null);
    this.current = next;
    this.stateView = frame.view;
    this.stateFill = frame.fill;
  }

  /** One instanced quad per crest, projected with the map camera. */
  render(gl: WebGL2RenderingContext, args: any) {
    const frame = this.frame;
    if (!this.map || !frame || !frame.active || !this.fields.ready || !this.state.length) return;
    const camera = readCamera(args);
    const program = this.draws.get(gl, camera);
    const d = program.uniforms;
    const pixelRatio = this.map.getPixelRatio ? this.map.getPixelRatio() : window.devicePixelRatio || 1;

    gl.bindVertexArray(this.vao);
    gl.useProgram(program.program);
    bindTexture(gl, 0, this.state[this.current], d.uState);
    this.fields.bind(gl, d, 1, 2, this.blend);
    gl.uniform1i(d.uSide, STATE_SIDE);
    gl.uniform1f(d.uLife, this.style.crestLife);
    gl.uniform1f(d.uBaseSize, frame.baseSize);
    gl.uniform1f(d.uPixelRatio, pixelRatio);
    gl.uniform2f(d.uViewport, gl.drawingBufferWidth, gl.drawingBufferHeight);
    this.setViewUniforms(gl, d, frame);
    this.setHeightUniforms(gl, d);
    setCameraUniforms(gl, d, camera, frame.view, frame.worldSize);
    gl.uniform1f(d.uOpacity, this.style.opacity);
    gl.uniform1f(d.uFoam, this.style.crestFoam ? 1 : 0);
    gl.uniform1f(d.uThickness, this.style.crestThickness);
    gl.uniform1i(d.uColorMode, this.colorMode());
    gl.uniform3fv(d.uRamp, this.ramp.rgb);
    gl.uniform1i(d.uRampSize, this.ramp.size);
    gl.uniform2f(d.uRampRange, this.style.colorRange[0], this.style.colorRange[1]);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, frame.active);
    gl.bindVertexArray(null);
    if (this.playing) this.map.triggerRepaint();
  }

  // ─── Internals ─────────────────────────────────────────────────────────────

  private repaint() {
    if (this.map) this.map.triggerRepaint();
  }

  private createState() {
    const gl = this.gl as WebGL2RenderingContext;
    const count = STATE_SIDE * STATE_SIDE;
    const texels = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      texels[i * 4] = -1; // dead: spawned on the first update
      texels[i * 4 + 1] = -1;
      texels[i * 4 + 2] = -Math.random() * this.style.crestLife; // start age, see UPDATE_FS
      texels[i * 4 + 3] = Math.random();
    }
    const spec = { width: STATE_SIDE, height: STATE_SIDE, internalFormat: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT, filter: gl.NEAREST };
    this.state = [createTexture(gl, { ...spec, data: texels }), createTexture(gl, spec)];
    this.stateFbo = this.state.map((texture) => createFramebuffer(gl, texture));
    this.current = 0;
    this.stateView = null;
    this.stateFill = null;
  }

  // Visible rectangle, crest size, how many crests fit in it and how the
  // state maps from the previous view.
  private computeFrame(data: VelocityData): Frame | null {
    const map = this.map;
    const bounds = map.getBounds();
    const view = viewFromBounds(bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth(), VIEW_MARGIN);
    if (!view) return null;
    const zoom = map.getZoom();
    const worldSize = TILE_SIZE * Math.pow(2, zoom);
    const style = this.style;
    const baseSize = resolveCrestSize(style.crestSize, zoom);
    const cell = Math.max(1e-3, baseSize * style.crestSpacing);
    const [widthPx, heightPx] = viewSizePx(view, worldSize);
    const canvas = map.getCanvas();
    const screenCap = (canvas.clientWidth * canvas.clientHeight * SCREEN_AREA_CAP) / (cell * cell);
    const share = seaShare(view, data);
    const wanted = (widthPx * heightPx * share) / (cell * cell);
    const active = Math.round(Math.min(STATE_SIDE * STATE_SIDE, wanted, screenCap));
    const degreesPerPx = 360 / worldSize;
    const remap: [number, number, number, number] = this.stateView ? viewRemap(this.stateView, view) : [1, 1, 0, 0];
    const fill = { share, active };
    return {
      view,
      remap,
      fill,
      rebalance: viewRebalance(remap, this.stateFill, fill),
      viewToData: viewToData(view, gridArea(data)),
      active,
      // Crests per sea cell of the density grid. Fading crests are not counted
      // (about FADE_OUT_S of each mean life), so neither are they here.
      densityTarget: share > 0 ? (active * (1 - FADE_OUT_S / style.crestLife)) / (DENSITY_SIDE * DENSITY_SIDE * share) : 0,
      baseSize,
      worldSize,
      pxToView: [degreesPerPx / view.width, degreesPerPx / view.height],
    };
  }

  private setViewUniforms(gl: WebGL2RenderingContext, uniforms: Program["uniforms"], frame: Frame) {
    setViewUniforms(gl, uniforms, frame.view, frame.viewToData, !!this.data && gridArea(this.data.current).global);
  }

  private setHeightUniforms(gl: WebGL2RenderingContext, uniforms: Program["uniforms"]) {
    gl.uniform1f(uniforms.uHasHeight, this.data && this.data.current.hasHeight ? 1 : 0);
    gl.uniform2f(uniforms.uHeightRange, this.style.crestHeightRange[0], this.style.crestHeightRange[1]);
  }

  private colorMode(): number {
    if (this.style.crestColorMode === "direction") return COLOR_MODE.direction;
    return this.ramp.size > 1 ? COLOR_MODE.scale : COLOR_MODE.single;
  }

  private applyColors() {
    this.ramp = colorRamp(this.style.colorScale, MAX_RAMP_COLORS);
  }
}
