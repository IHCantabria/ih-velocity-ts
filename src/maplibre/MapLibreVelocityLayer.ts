import { WindyOptions } from "../core/Windy";
import Vector from "../core/Vector";
import { DEFAULT_COLOR_SCALE } from "../core/ColorScale";
import { parseVelocityData, sampleVelocity, VelocityData, VelocityRecord } from "../core/VelocityData";
import { CREST_DEFAULTS, CrestSizeOption } from "../core/crests";
import { TRAIL_DEFAULTS, WAVE_DASH_DEFAULTS } from "../core/trails";
import WebGLCrestsRenderer, { CrestStyle } from "../webgl/WebGLCrestsRenderer";
import WebGLTrailsRenderer, { TrailStyle } from "../webgl/WebGLTrailsRenderer";
import { checkWebGLSupport, WebGLSupport } from "../webgl/capabilities";
import CanvasVelocityRenderer, { CanvasRendererOptions } from "./CanvasVelocityRenderer";
import LayerRestorer from "./LayerRestorer";
import MapLibreControlVelocity, { DisplayOptions } from "./MapLibre.Control.Velocity";
export type { DisplayOptions } from "./MapLibre.Control.Velocity";
export type { WebGLSupport } from "../webgl/capabilities";
export type { CrestSizeOption, CrestColorMode } from "../core/crests";

/** "auto": WebGL when the device can (every style), Canvas otherwise. */
export type RendererPreference = "auto" | "webgl" | "canvas";
export type RendererKind = "webgl" | "canvas";

export interface RendererInfo {
  renderer: RendererKind;
  /** Why the WebGL renderer is not in use; null when it is, or Canvas was asked for. */
  reason: string | null;
}

export interface MapLibreVelocityOptions extends Partial<Omit<WindyOptions, "canvas" | "crestSize">> {
  id?: string;
  interactive?: boolean;
  displayValues?: boolean;
  displayOptions?: DisplayOptions;
  waveMode?: boolean;
  /** Renderer to use (default "auto"): WebGL when the device can, Canvas otherwise. */
  renderer?: RendererPreference;
  /** Crests: width in px of a mid-height crest, or a function of the zoom level. */
  crestSize?: CrestSizeOption;
  /** Called whenever the renderer in use changes (including a fallback to Canvas). */
  onRendererChange?: (info: RendererInfo) => void;
}

/** Why these options rule out the WebGL renderer, or null. */
export const webglOptionsReason = (options: MapLibreVelocityOptions): string | null => {
  if (options.renderer === "canvas") return "the Canvas renderer was requested";
  return null;
};

type WebGLRenderer = WebGLCrestsRenderer | WebGLTrailsRenderer;
type Renderer = CanvasVelocityRenderer | WebGLRenderer;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * MapLibre custom layer for velocity data (wind, currents, waves). Two
 * renderers behind one API:
 * - "webgl": particle trails (wind, currents), wave dashes or wave crests,
 *   simulated and drawn on the GPU, inside the map (keeps animating while
 *   the map moves, honours layer order, globe).
 * - "canvas": Windy on a canvas over the map (CPU), the same styles; the
 *   fallback when WebGL2 or float render targets are missing, or WebGL
 *   fails.
 * The layer survives WebGL context losses: it adds itself back.
 */
export class MapLibreVelocityLayer {
  public id: string;
  public type = "custom" as const;
  public renderingMode = "2d" as const;

  private options: MapLibreVelocityOptions;
  private map: any = null;
  private gl: any = null;
  private renderer: Renderer | null = null;
  private info: RendererInfo | null = null;
  private current: VelocityData | null = null;
  private next: VelocityData | null = null;
  private blend = 0;
  private playing = true;
  private parsed = new WeakMap<VelocityRecord[], VelocityData | null>();
  private velocityControl: MapLibreControlVelocity | null = null;
  private restorer: LayerRestorer;

  constructor(options: MapLibreVelocityOptions = {}) {
    this.id = options.id || `velocity-${Math.random().toString(36).substring(2, 9)}`;
    this.options = {
      displayValues: true,
      waveMode: false,
      interactive: false,
      renderer: "auto",
      ...options,
    };
    this.restorer = new LayerRestorer(this);
    if (this.options.data) this.setData(this.options.data);
  }

  /** Whether this browser can use the WebGL renderer, and why not. */
  static checkWebGLSupport(): WebGLSupport {
    return checkWebGLSupport();
  }

  /** Renderer in use and why WebGL is not; null before the layer is on a map. */
  get rendererInfo(): RendererInfo | null {
    return this.info;
  }

  // ─── MapLibre custom layer hooks ───────────────────────────────────────────

  onAdd(map: any, gl: any) {
    // A style swap drops custom layers without onRemove: start clean.
    this.destroyRenderer();
    this.destroyDisplayControl();
    this.map = map;
    this.gl = gl;
    this.restorer.onAdd(map);
    this.createRenderer();
    if (this.options.displayValues) this.initDisplayControl();
  }

  onRemove(map: any) {
    this.restorer.onRemove(map);
    this.destroyRenderer();
    this.destroyDisplayControl();
    this.map = null;
    this.gl = null;
  }

  prerender(gl: any, args: any) {
    const renderer = this.renderer;
    if (renderer && renderer.kind === "webgl") this.guard(() => renderer.prerender(gl));
  }

  render(gl: any, args: any) {
    const renderer = this.renderer;
    if (renderer && renderer.kind === "webgl") this.guard(() => renderer.render(gl, args));
  }

  // ─── Public API ────────────────────────────────────────────────────────────

  /**
   * grib2json records (see demo/*.json). `next`, on the same grid, is blended
   * in by `blend` (0..1): animate `blend` with setBlend for smooth time steps.
   */
  public setData(data: VelocityRecord[], next: VelocityRecord[] | null = null, blend = 0) {
    this.options.data = data;
    const current = this.parse(data);
    if (!current) return;
    this.current = current;
    this.next = next ? this.parse(next) : null;
    this.blend = blend;
    const renderer = this.renderer;
    if (!renderer) return;
    renderer.setData(current, this.next, blend);
    // The automatic colour range follows the data.
    if (renderer.kind === "webgl") this.applyStyle(renderer);
  }

  /** Blend between the data and the next data set given to setData, 0..1. */
  public setBlend(blend: number) {
    this.blend = blend;
    if (this.renderer) this.renderer.setBlend(blend);
  }

  /** Pause (false) or resume (true) the animation. */
  public setPlaying(on: boolean) {
    this.playing = on;
    if (this.renderer) this.renderer.setPlaying(on);
  }

  public setOptions(options: Partial<MapLibreVelocityOptions>) {
    const previous = this.options;
    this.options = { ...previous, ...options };
    if (options.data) this.setData(options.data);

    const rendererChanged = (["renderer", "waveMode", "waveStyle"] as const).some(
      (key) => options[key] !== undefined && options[key] !== previous[key]
    );
    const renderer = this.renderer;
    if (this.map && rendererChanged) {
      this.destroyRenderer();
      this.createRenderer();
    } else if (renderer && renderer.kind === "webgl") {
      this.applyStyle(renderer);
    } else if (renderer && renderer.kind === "canvas") {
      renderer.setOptions(this.canvasOptions());
    }

    // Re-initialize display control if relevant options changed
    if (options.displayValues !== undefined || options.displayOptions !== undefined) {
      this.destroyDisplayControl();
      if (this.options.displayValues && this.map) {
        this.initDisplayControl();
      }
    } else if (options.waveMode !== undefined && this.velocityControl) {
      this.velocityControl.setOptions({ waveMode: options.waveMode });
    }
  }

  /** Particles (trails) or crests being drawn now. */
  public getParticleCount(): number {
    return this.renderer ? this.renderer.getCount() : 0;
  }

  /** Same as getParticleCount. */
  public getCrestCount(): number {
    return this.getParticleCount();
  }

  public interpolate(lng: number, lat: number): Vector | null {
    return this.current ? sampleVelocity(this.current, this.next, this.blend, lng, lat) : null;
  }

  // ─── Renderers ─────────────────────────────────────────────────────────────

  private createRenderer() {
    if (!this.map) return;
    const optionsReason = webglOptionsReason(this.options);
    let reason = optionsReason;
    if (!reason) {
      const webgl: WebGLRenderer = this.crestMode ? new WebGLCrestsRenderer(this.crestStyle()) : new WebGLTrailsRenderer(this.trailStyle());
      try {
        webgl.add(this.map, this.gl);
        webgl.setPlaying(this.playing);
        if (this.current) webgl.setData(this.current, this.next, this.blend);
        this.use(webgl, null);
        return;
      } catch (error) {
        reason = messageOf(error);
        console.warn(`ih-velocity-ts: WebGL renderer unavailable, using Canvas: ${reason}`);
      }
    }
    this.startCanvas(this.options.renderer === "canvas" ? null : reason);
  }

  private startCanvas(reason: string | null) {
    const canvas = new CanvasVelocityRenderer(this.canvasOptions());
    canvas.add(this.map);
    canvas.setPlaying(this.playing);
    if (this.current) canvas.setData(this.current, this.next, this.blend);
    this.use(canvas, reason);
  }

  // A WebGL failure while drawing: carry on with the Canvas.
  private guard(step: () => void) {
    try {
      step();
    } catch (error) {
      const reason = messageOf(error);
      console.warn(`ih-velocity-ts: WebGL renderer failed, using Canvas: ${reason}`);
      this.destroyRenderer();
      if (this.map) this.startCanvas(reason);
    }
  }

  private use(renderer: Renderer, reason: string | null) {
    this.renderer = renderer;
    const previous = this.info;
    this.info = { renderer: renderer.kind, reason };
    if (!previous || previous.renderer !== this.info.renderer || previous.reason !== reason) {
      if (this.options.onRendererChange) this.options.onRendererChange(this.info);
    }
  }

  private destroyRenderer() {
    if (this.renderer) this.renderer.remove();
    this.renderer = null;
  }

  private parse(records: VelocityRecord[]): VelocityData | null {
    if (!this.parsed.has(records)) this.parsed.set(records, parseVelocityData(records));
    return this.parsed.get(records) || null;
  }

  // Colour range: as given, or the data range when left at the 0–10 defaults (as Windy).
  private colorRange(): number[] {
    const min = this.options.minVelocity || 0;
    const max = this.options.maxVelocity || 10;
    return min === 0 && max === 10 && this.current ? this.current.grid.valueRange : [min, max];
  }

  private get crestMode(): boolean {
    return !!this.options.waveMode && this.options.waveStyle === "crests";
  }

  private applyStyle(renderer: WebGLRenderer) {
    if (renderer instanceof WebGLCrestsRenderer) renderer.setStyle(this.crestStyle());
    else renderer.setStyle(this.trailStyle());
  }

  private colorScale(): string[] {
    const scale = this.options.colorScale;
    return scale && scale.length ? scale : DEFAULT_COLOR_SCALE;
  }

  private opacity(): number {
    return this.options.opacity !== undefined ? this.options.opacity : 0.97;
  }

  private crestStyle(): CrestStyle {
    const o = this.options;
    return {
      crestSize: o.crestSize || CREST_DEFAULTS.size,
      crestSpacing: o.crestSpacing || CREST_DEFAULTS.spacing,
      crestSpeed: o.crestSpeed || CREST_DEFAULTS.speed,
      crestLife: o.crestLife || CREST_DEFAULTS.life,
      crestHeightRange: o.crestHeightRange || CREST_DEFAULTS.heightRange,
      crestColorMode: o.crestColorMode || "scale",
      crestFoam: o.crestFoam !== undefined ? o.crestFoam : CREST_DEFAULTS.foam,
      crestThickness: o.crestThickness || CREST_DEFAULTS.thickness,
      colorScale: this.colorScale(),
      colorRange: this.colorRange(),
      opacity: this.opacity(),
    };
  }

  // The Canvas options and defaults for wind and currents, and for wave
  // dashes (core/trails.ts).
  private trailStyle(): TrailStyle {
    const o = this.options;
    const dashes = !!o.waveMode;
    const defaults = dashes ? { ...TRAIL_DEFAULTS, ...WAVE_DASH_DEFAULTS } : TRAIL_DEFAULTS;
    return {
      velocityScale: o.velocityScale || defaults.velocityScale,
      particleAge: o.particleAge || defaults.particleAge,
      particleMultiplier: o.particleMultiplier || defaults.particleMultiplier,
      lineWidth: o.particleLineWidth || defaults.lineWidth,
      frameRate: o.frameRate || defaults.frameRate,
      fadeOpacity: o.fadeOpacity || defaults.fadeOpacity,
      colorScale: this.colorScale(),
      colorRange: this.colorRange(),
      opacity: this.opacity(),
      dashes: dashes ? { separation: o.wavesParticlesSeparation || WAVE_DASH_DEFAULTS.separation } : null,
    };
  }

  private canvasOptions(): CanvasRendererOptions {
    const { id, data, displayValues, displayOptions, renderer, onRendererChange, ...rest } = this.options;
    return rest;
  }

  // ─── Display control ───────────────────────────────────────────────────────

  private initDisplayControl() {
    if (!this.map || this.velocityControl) return;
    this.velocityControl = new MapLibreControlVelocity({
      ...this.options.displayOptions,
      waveMode: this.options.waveMode,
    });
    this.velocityControl.setInterpolateFn((lng, lat) => this.interpolate(lng, lat));
    this.velocityControl.onAdd(this.map);
  }

  private destroyDisplayControl() {
    if (this.velocityControl) this.velocityControl.onRemove();
    this.velocityControl = null;
  }
}

export default MapLibreVelocityLayer;
