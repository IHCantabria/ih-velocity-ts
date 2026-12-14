import { colorRamp } from "../core/color";
import {
  CANVAS_TRAIL_ALPHA,
  DASH_SPEED_AREA_EXPONENT,
  dataAreaDeg2,
  fadePerSecond,
  particleCount,
  particleLife,
  particleSpeed,
  SPEED_AREA_EXPONENT,
  trailSeconds,
  waveDashCount,
  zoomDensity,
} from "../core/trails";
import { VelocityData } from "../core/VelocityData";
import { DrawPrograms, readCamera, setCameraUniforms, setViewUniforms, TILE_SIZE } from "./camera";
import { webglSupportReason } from "./capabilities";
import DensityGrid from "./DensityGrid";
import { gridArea, seaShare } from "./field";
import FieldTextures, { FieldPair, fieldPair } from "./FieldTextures";
import { bindTexture, bindTextureArray, createFramebuffer, createProgram, createTexture, createTextureArray, Program } from "./gl";
import { GeoView, Rebalance, viewFromBounds, ViewFill, viewRebalance, viewRemap, viewSizePx, viewToData } from "./projection";
import { COLOR_MODE, DENSITY_SIDE, FULLSCREEN_VS, MAX_RAMP_COLORS } from "./shaders";
import {
  TRAIL_DRAW_FS,
  TRAIL_DRAW_VS_MERCATOR,
  TRAIL_HISTORY_FS,
  TRAIL_NOT_CUT,
  TRAIL_POINTS,
  TRAIL_UPDATE_FS,
  trailDrawVsProjected,
} from "./trailShaders";

// WebGL2 particle trails (wind, currents) for a MapLibre custom layer
// (MapLibre 5+, Mercator and globe). Same options and look as the Canvas
// trails (core/trails.ts), but on the GPU and inside the map:
// - Particle state in a float texture (x, y, age, seed), updated with
//   ping-pong framebuffers, in view units re-expressed in each new view, as
//   the crests (WebGLCrestsRenderer.ts).
// - The trail is not a fading screen image, as on the Canvas, but the last
//   TRAIL_POINTS positions of each particle, kept in a texture array (one
//   layer per write, every trail duration / TRAIL_POINTS seconds). Each layer
//   remembers its view, so trails stay on the map while it pans, zooms,
//   rotates or turns into a globe, and keep animating meanwhile.
// - The count follows the visible area with data (particleMultiplier per
//   px²), lowered when zoomed in so trails cover the screen alike at every
//   zoom (zoomDensity); a coarse density grid on the GPU thins crowded cells.
// - Zoomed out, the extra particles of the previous view go at once, trail
//   included (a cut texture, second output of the update pass), and are
//   born again in the area revealed (GLSL_REBALANCE).
// - One instanced quad per trail segment, mitred and antialiased.
// - Wave dashes (waveMode, waveStyle "dashes") are these same trails, drawn
//   several times side by side per wave in a bow, as the Canvas draws them;
//   their speed keeps its pace on screen at every zoom.
// Setters only queue work: every GL call runs inside prerender/render (or
// add/remove), where MapLibre resyncs its cached GL state afterwards.

/** Look and motion of the trails, resolved by the layer (Canvas units: frames). */
export interface TrailStyle {
  velocityScale: number;
  particleAge: number;
  particleMultiplier: number;
  lineWidth: number;
  frameRate: number;
  fadeOpacity: number;
  colorScale: string[];
  /** Values mapped from the first to the last colour of the scale. */
  colorRange: number[];
  opacity: number;
  /** Wave dashes: px between the parallel dashes of a wave; null for plain trails. */
  dashes: { separation: number } | null;
}

/** Particle state texture side (capacity: side² particles). */
export const TRAIL_STATE_SIDE = 128;
// The view rectangle grows by this share on each side, so particles enter
// and leave beyond the screen edge.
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
  worldSize: number;
  /** degrees per second per unit of the data */
  speed: number;
}

interface Layer {
  view: GeoView;
  /** Simulation time it was written at, in seconds. */
  time: number;
}

export default class WebGLTrailsRenderer {
  public readonly kind = "webgl" as const;

  private map: any = null;
  private gl: WebGL2RenderingContext | null = null;
  private update: Program | null = null;
  private historyProgram: Program | null = null;
  private draws = new DrawPrograms(TRAIL_DRAW_VS_MERCATOR, trailDrawVsProjected, TRAIL_DRAW_FS);
  private density = new DensityGrid();
  private fields = new FieldTextures();
  private vao: WebGLVertexArrayObject | null = null;
  private state: WebGLTexture[] = [];
  // Per particle, seconds since it was dropped by a zoom out (TRAIL_UPDATE_FS).
  private cut: WebGLTexture[] = [];
  private stateFbo: WebGLFramebuffer[] = [];
  private history: WebGLTexture | null = null;
  private historyFbo: WebGLFramebuffer[] = [];
  private current = 0;

  private style: TrailStyle;
  private ramp = colorRamp([], MAX_RAMP_COLORS);
  private data: FieldPair | null = null;
  private blend = 0;
  // Wave dashes: most dashes a wave of this data has (by its tallest wave).
  private dashMax = 0;
  private playing = true;
  private lastFrame = 0;
  private readonly clock = Date.now();
  // Seconds of animation: stands still while paused, so trails freeze.
  private simTime = 0;
  // View the state texture is expressed in, and how full it was; null right
  // after it is rebuilt.
  private stateView: GeoView | null = null;
  private stateFill: ViewFill | null = null;
  private frame: Frame | null = null;
  // History ring buffer: layer written last and what each layer holds.
  private layers: (Layer | null)[] = [];
  private head = TRAIL_POINTS - 1;
  private layerRemaps = new Float32Array(TRAIL_POINTS * 4);
  private layerAges = new Float32Array(TRAIL_POINTS);
  // Particles drawn: when fewer are needed, the parked ones keep their
  // trails until those fade.
  private drawn = 0;
  private drawnUntil = 0;

  constructor(style: TrailStyle) {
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
      this.update = createProgram(gl, FULLSCREEN_VS, TRAIL_UPDATE_FS);
      this.historyProgram = createProgram(gl, FULLSCREEN_VS, TRAIL_HISTORY_FS);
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
      [...this.state, ...this.cut, this.history].forEach((texture) => texture && gl.deleteTexture(texture));
      [...this.stateFbo, ...this.historyFbo].forEach((framebuffer) => gl.deleteFramebuffer(framebuffer));
      [this.update, this.historyProgram].forEach((program) => program && gl.deleteProgram(program.program));
      if (this.vao) gl.deleteVertexArray(this.vao);
    }
    this.density.delete(gl);
    this.fields.delete(gl);
    this.draws.delete(gl);
    this.update = this.historyProgram = null;
    this.vao = null;
    this.state = [];
    this.cut = [];
    this.stateFbo = [];
    this.history = null;
    this.historyFbo = [];
    this.layers = [];
    this.stateView = null;
    this.stateFill = null;
    this.frame = null;
    this.drawn = 0;
    this.map = null;
    this.gl = null;
  }

  // ─── Data and options ──────────────────────────────────────────────────────

  /** Current data, optional next data on the same grid and the blend between them. */
  setData(current: VelocityData | null, next: VelocityData | null = null, blend = 0) {
    this.data = fieldPair(current, next);
    this.dashMax = this.data ? Math.max(...[this.data.current, this.data.next].map((data) => (data ? waveDashCount(tallestWave(data)) : 0))) : 0;
    this.fields.queue(this.data);
    this.blend = blend;
    this.repaint();
  }

  setBlend(blend: number) {
    this.blend = blend;
    this.repaint();
  }

  setStyle(style: TrailStyle) {
    this.style = style;
    this.applyColors();
    this.repaint();
  }

  setPlaying(on: boolean) {
    this.playing = on;
    this.lastFrame = 0;
    this.repaint();
  }

  /** Particles in use for the current view. */
  getCount(): number {
    return this.frame ? this.frame.active : 0;
  }

  // ─── MapLibre custom layer hooks ───────────────────────────────────────────

  /** Moves the particles and records their trails: render to texture, so it must run here. */
  prerender(gl: WebGL2RenderingContext) {
    if (!this.map || !this.update || !this.historyProgram) return;
    this.fields.upload(gl);
    const frame = this.data && this.fields.ready ? this.computeFrame(this.data.current) : null;
    this.frame = frame;
    if (!frame) return;

    const now = Date.now();
    const dt = this.lastFrame ? Math.min((now - this.lastFrame) / 1000, 1 / 20) : 1 / 60;
    this.lastFrame = now;
    if (this.playing) this.simTime += dt;
    const style = this.style;
    const life = particleLife(style.particleAge, style.frameRate);
    gl.bindVertexArray(this.vao);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);

    // 1. Count live particles per cell of the view grid.
    this.density.count(gl, this.state[this.current], TRAIL_STATE_SIDE, frame.active, life, 0, frame.remap);

    // 2. Re-express, rebalance, move, thin and respawn into the other state
    //    and cut textures.
    const next = 1 - this.current;
    const u = this.update.uniforms;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.stateFbo[next]);
    gl.viewport(0, 0, TRAIL_STATE_SIDE, TRAIL_STATE_SIDE);
    gl.useProgram(this.update.program);
    bindTexture(gl, 0, this.state[this.current], u.uState);
    this.fields.bind(gl, u, 1, 2, this.blend);
    this.density.bind(gl, 3, u.uDensity);
    bindTexture(gl, 4, this.cut[this.current], u.uCut);
    gl.uniform1f(u.uDensityTarget, frame.densityTarget);
    const { oldView, keep } = frame.rebalance;
    gl.uniform4f(u.uOldView, oldView[0], oldView[1], oldView[2], oldView[3]);
    gl.uniform1f(u.uKeep, keep);
    gl.uniform1f(u.uDt, this.playing ? dt : 0);
    gl.uniform1f(u.uTime, ((now - this.clock) / 1000) % 10000);
    gl.uniform1f(u.uLife, life);
    gl.uniform1f(u.uActive, frame.active);
    gl.uniform1f(u.uSpeed, frame.speed);
    gl.uniform1f(u.uPlaying, this.playing ? 1 : 0);
    gl.uniform1i(u.uSide, TRAIL_STATE_SIDE);
    gl.uniform4f(u.uRemap, frame.remap[0], frame.remap[1], frame.remap[2], frame.remap[3]);
    this.setViewUniforms(gl, u, frame);
    this.setHeightUniform(gl, u);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.current = next;
    this.stateView = frame.view;
    this.stateFill = frame.fill;

    // 3. Every trail duration / TRAIL_POINTS seconds, the heads go into the history.
    const trail = trailSeconds(style.fadeOpacity, style.frameRate, this.strokeAlpha());
    const last = this.layers[this.head];
    if (!last || this.simTime - last.time >= trail / TRAIL_POINTS) this.writeHistory(gl, frame);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindVertexArray(null);

    this.updateLayerUniforms(frame.view);
    this.updateDrawn(frame.active, trail);
  }

  /** One instanced quad per trail segment, projected with the map camera. */
  render(gl: WebGL2RenderingContext, args: any) {
    const frame = this.frame;
    if (!this.map || !frame || !this.drawn || !this.fields.ready || !this.history) return;
    const camera = readCamera(args);
    const program = this.draws.get(gl, camera);
    const d = program.uniforms;
    const style = this.style;
    const pixelRatio = this.map.getPixelRatio ? this.map.getPixelRatio() : window.devicePixelRatio || 1;
    const trail = trailSeconds(style.fadeOpacity, style.frameRate, this.strokeAlpha());
    const copies = style.dashes ? this.dashMax : 0;

    gl.bindVertexArray(this.vao);
    gl.useProgram(program.program);
    bindTexture(gl, 0, this.state[this.current], d.uState);
    this.fields.bind(gl, d, 1, 2, this.blend);
    bindTextureArray(gl, 3, this.history, d.uHistory);
    bindTexture(gl, 4, this.cut[this.current], d.uCut);
    gl.uniform1i(d.uSide, TRAIL_STATE_SIDE);
    gl.uniform1i(d.uDrawn, this.drawn);
    gl.uniform1i(d.uHead, this.head);
    gl.uniform4fv(d.uLayerRemap, this.layerRemaps);
    gl.uniform1fv(d.uLayerAge, this.layerAges);
    gl.uniform1f(d.uPixelRatio, pixelRatio);
    gl.uniform1f(d.uLineWidth, style.lineWidth);
    gl.uniform1f(d.uFadePerSecond, fadePerSecond(style.fadeOpacity, style.frameRate, this.strokeAlpha()));
    gl.uniform1i(d.uDashCopies, copies);
    gl.uniform1f(d.uDashSeparation, style.dashes ? style.dashes.separation : 0);
    // The oldest point is always at least this old: the trail ends there.
    gl.uniform1f(d.uFadeEnd, (trail * (TRAIL_POINTS - 1)) / TRAIL_POINTS);
    gl.uniform1f(d.uOpacity, style.opacity);
    gl.uniform2f(d.uViewport, gl.drawingBufferWidth, gl.drawingBufferHeight);
    this.setViewUniforms(gl, d, frame);
    this.setHeightUniform(gl, d);
    setCameraUniforms(gl, d, camera, frame.view, frame.worldSize);
    gl.uniform1i(d.uColorMode, this.ramp.size > 1 ? COLOR_MODE.scale : COLOR_MODE.single);
    gl.uniform3fv(d.uRamp, this.ramp.rgb);
    gl.uniform1i(d.uRampSize, this.ramp.size);
    gl.uniform2f(d.uRampRange, style.colorRange[0], style.colorRange[1]);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.drawn * TRAIL_POINTS * Math.max(1, copies));
    gl.bindVertexArray(null);
    if (this.playing) this.map.triggerRepaint();
  }

  // ─── Internals ─────────────────────────────────────────────────────────────

  private repaint() {
    if (this.map) this.map.triggerRepaint();
  }

  // The Canvas fades trails with the alpha it strokes them at: 0.95 for
  // trails, the opacity for wave dashes.
  private strokeAlpha(): number {
    return this.style.dashes ? this.style.opacity : CANVAS_TRAIL_ALPHA;
  }

  private createState() {
    const gl = this.gl as WebGL2RenderingContext;
    const side = TRAIL_STATE_SIDE;
    const life = particleLife(this.style.particleAge, this.style.frameRate);
    const texels = new Float32Array(side * side * 4);
    for (let i = 0; i < side * side; i++) {
      texels[i * 4] = -1; // dead: spawned on the first update
      texels[i * 4 + 1] = -1;
      texels[i * 4 + 2] = -Math.random() * life; // start age, see TRAIL_UPDATE_FS
      texels[i * 4 + 3] = Math.random();
    }
    const spec = { width: side, height: side, internalFormat: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT, filter: gl.NEAREST };
    this.state = [createTexture(gl, { ...spec, data: texels }), createTexture(gl, spec)];
    const cutSpec = { ...spec, internalFormat: gl.R32F, format: gl.RED, data: new Float32Array(side * side).fill(TRAIL_NOT_CUT) };
    this.cut = [createTexture(gl, cutSpec), createTexture(gl, cutSpec)];
    this.stateFbo = this.state.map((texture, i) => createFramebuffer(gl, [texture, this.cut[i]]));
    const history = createTextureArray(gl, side, side, TRAIL_POINTS);
    this.history = history;
    this.historyFbo = [];
    for (let layer = 0; layer < TRAIL_POINTS; layer++) this.historyFbo.push(createFramebuffer(gl, history, layer));
    this.layers = new Array(TRAIL_POINTS).fill(null);
    this.head = TRAIL_POINTS - 1;
    this.current = 0;
    this.stateView = null;
    this.stateFill = null;
  }

  // The heads (state just updated, in this frame's view) into the next layer.
  private writeHistory(gl: WebGL2RenderingContext, frame: Frame) {
    const program = this.historyProgram as Program;
    const layer = (this.head + 1) % TRAIL_POINTS;
    const h = program.uniforms;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.historyFbo[layer]);
    gl.viewport(0, 0, TRAIL_STATE_SIDE, TRAIL_STATE_SIDE);
    gl.useProgram(program.program);
    bindTexture(gl, 0, this.state[this.current], h.uState);
    this.fields.bind(gl, h, 1, 2, this.blend);
    this.setViewUniforms(gl, h, frame);
    this.setHeightUniform(gl, h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.head = layer;
    this.layers[layer] = { view: frame.view, time: this.simTime };
  }

  // Per layer, in double precision: how its view maps onto this one, and its age.
  private updateLayerUniforms(view: GeoView) {
    for (let i = 0; i < TRAIL_POINTS; i++) {
      const layer = this.layers[i];
      const remap = layer ? viewRemap(layer.view, view) : [1, 1, 0, 0];
      this.layerRemaps.set(remap, i * 4);
      this.layerAges[i] = layer ? this.simTime - layer.time : -1;
    }
  }

  // Fewer particles needed (less sea in view, a smaller screen): the parked
  // ones are still drawn until their trails are gone.
  private updateDrawn(active: number, trail: number) {
    if (active >= this.drawn) {
      this.drawn = active;
      this.drawnUntil = 0;
    } else if (!this.drawnUntil) {
      this.drawnUntil = this.simTime + trail;
    } else if (this.simTime >= this.drawnUntil) {
      this.drawn = active;
      this.drawnUntil = 0;
    }
  }

  // Visible rectangle, how many particles fit in it, their speed and how the
  // state maps from the previous view.
  private computeFrame(data: VelocityData): Frame | null {
    const map = this.map;
    const bounds = map.getBounds();
    const west = bounds.getWest();
    const south = bounds.getSouth();
    const east = bounds.getEast();
    const north = bounds.getNorth();
    const view = viewFromBounds(west, south, east, north, VIEW_MARGIN);
    if (!view) return null;
    const worldSize = TILE_SIZE * Math.pow(2, map.getZoom());
    const style = this.style;
    const [widthPx, heightPx] = viewSizePx(view, worldSize);
    const canvas = map.getCanvas();
    const share = seaShare(view, data);
    // Bounds without the margin, in deg², as the Canvas.
    const boundsArea = (north - south) * (east - west);
    // Dashes keep their length on screen: no fewer of them zoomed in.
    const multiplier = style.particleMultiplier * (style.dashes ? 1 : zoomDensity(boundsArea, dataAreaDeg2(data)));
    const capacity = TRAIL_STATE_SIDE * TRAIL_STATE_SIDE;
    const screenCap = particleCount(canvas.clientWidth * canvas.clientHeight * SCREEN_AREA_CAP, 1, multiplier);
    const active = Math.min(capacity, screenCap, particleCount(widthPx * heightPx, share, multiplier));
    const remap: [number, number, number, number] = this.stateView ? viewRemap(this.stateView, view) : [1, 1, 0, 0];
    const fill = { share, active };
    return {
      view,
      remap,
      fill,
      rebalance: viewRebalance(remap, this.stateFill, fill),
      viewToData: viewToData(view, gridArea(data)),
      active,
      densityTarget: share > 0 ? active / (DENSITY_SIDE * DENSITY_SIDE * share) : 0,
      worldSize,
      speed: particleSpeed(style.velocityScale, boundsArea, style.frameRate, style.dashes ? DASH_SPEED_AREA_EXPONENT : SPEED_AREA_EXPONENT),
    };
  }

  private setViewUniforms(gl: WebGL2RenderingContext, uniforms: Program["uniforms"], frame: Frame) {
    setViewUniforms(gl, uniforms, frame.view, frame.viewToData, !!this.data && gridArea(this.data.current).global);
  }

  // Not in every program: the update pass has no colours.
  private setHeightUniform(gl: WebGL2RenderingContext, uniforms: Program["uniforms"]) {
    if (uniforms.uHasHeight) gl.uniform1f(uniforms.uHasHeight, this.data && this.data.current.hasHeight ? 1 : 0);
  }

  private applyColors() {
    this.ramp = colorRamp(this.style.colorScale, MAX_RAMP_COLORS);
  }
}

/** Tallest wave of the data in m, 0 without heights. */
const tallestWave = (data: VelocityData): number => {
  if (!data.height) return 0;
  let tallest = 0;
  for (let i = 0; i < data.height.length; i++) {
    const height = data.height[i];
    if (data.valid[i] && height > tallest) tallest = height;
  }
  return tallest;
};
