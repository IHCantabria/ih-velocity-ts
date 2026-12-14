import Windy, { WindyOptions, MapInterface } from "../core/Windy";
import Vector from "../core/Vector";
import { VelocityData } from "../core/VelocityData";
import { CrestSizeOption, resolveCrestSize } from "../core/crests";

export interface CanvasRendererOptions extends Partial<Omit<WindyOptions, "canvas" | "data" | "crestSize">> {
  crestSize?: CrestSizeOption;
  interactive?: boolean;
}

/**
 * The original MapLibre renderer: Windy (Canvas 2D, on the CPU) on its own
 * canvas over the map, with its own animation loop. Works without WebGL2 and
 * draws every style (wind, wave dashes, crests). Stops while the map moves.
 */
export default class CanvasVelocityRenderer implements MapInterface {
  public readonly kind = "canvas" as const;

  private options: CanvasRendererOptions;
  private map: any = null;
  private canvas: HTMLCanvasElement | null = null;
  private windy: Windy | null = null;
  private restartTimeout: any = null;
  private hasData = false;
  private started = false;

  constructor(options: CanvasRendererOptions) {
    this.options = options;
  }

  add(map: any) {
    this.map = map;

    this.canvas = document.createElement("canvas");
    this.updateCanvasSize();
    this.canvas.style.position = "absolute";
    this.canvas.style.top = "0";
    this.canvas.style.left = "0";
    this.canvas.style.pointerEvents = this.options.interactive ? "auto" : "none";
    this.canvas.classList.add("velocity-layer");
    map.getCanvasContainer().appendChild(this.canvas);

    this.windy = new Windy({ ...this.windyOptions(), canvas: this.canvas } as WindyOptions, this);

    this.map.on("movestart", this.handleMoveStart);
    this.map.on("zoomstart", this.handleMoveStart);
    this.map.on("moveend", this.handleMoveEnd);
    this.map.on("zoomend", this.handleMoveEnd);
    this.map.on("resize", this.handleResize);
  }

  remove() {
    this.stop();
    if (this.map) {
      this.map.off("movestart", this.handleMoveStart);
      this.map.off("zoomstart", this.handleMoveStart);
      this.map.off("moveend", this.handleMoveEnd);
      this.map.off("zoomend", this.handleMoveEnd);
      this.map.off("resize", this.handleResize);
    }
    if (this.canvas && this.canvas.parentNode) this.canvas.parentNode.removeChild(this.canvas);
    if (this.restartTimeout) clearTimeout(this.restartTimeout);
    this.map = null;
    this.canvas = null;
    this.windy = null;
    this.started = false;
  }

  // Particles live on their own canvas with their own animation loop: asking
  // MapLibre to repaint every frame would redraw the whole map for nothing.
  render() {}

  setData(current: VelocityData, next: VelocityData | null, blend: number) {
    this.hasData = true;
    if (!this.windy) return;
    this.windy.setVelocityData(current, next, blend);
    // Crests keep their place across data updates; trails start over.
    if (!this.started || !this.crestMode) this.restart();
  }

  setBlend(blend: number) {
    if (this.windy) this.windy.setBlend(blend);
  }

  setOptions(options: CanvasRendererOptions) {
    this.options = { ...this.options, ...options };
    if (!this.windy) return;
    this.windy.setOptions(this.windyOptions());
    if (this.canvas) this.canvas.style.pointerEvents = this.options.interactive ? "auto" : "none";
    this.restart();
  }

  setPlaying(on: boolean) {
    if (this.windy) this.windy.setPlaying(on);
  }

  getCount(): number {
    return this.windy ? this.windy.particleCount : 0;
  }

  private get crestMode(): boolean {
    return !!this.options.waveMode && this.options.waveStyle === "crests";
  }

  // Windy options, with the crest size for the current zoom.
  private windyOptions(): Partial<WindyOptions> {
    const { crestSize, interactive, ...rest } = this.options;
    return { ...rest, crestSize: resolveCrestSize(crestSize, this.map ? this.map.getZoom() : 0) };
  }

  private readonly handleMoveStart = () => {
    this.stop();
    this.clearCanvas();
  };

  private readonly handleMoveEnd = () => {
    if (this.restartTimeout) clearTimeout(this.restartTimeout);
    this.restartTimeout = setTimeout(() => {
      this.start();
    }, 100);
  };

  private readonly handleResize = () => {
    this.updateCanvasSize();
    this.restart();
  };

  private updateCanvasSize() {
    if (!this.map || !this.canvas) return;
    // CSS pixels, as map.project() returns: with the device-pixel size of the
    // map canvas, HiDPI screens spawned particles outside the view.
    const mapCanvas = this.map.getCanvas();
    this.canvas.width = mapCanvas.clientWidth;
    this.canvas.height = mapCanvas.clientHeight;
  }

  private clearCanvas() {
    if (this.canvas) {
      const ctx = this.canvas.getContext("2d");
      if (ctx) ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  private start() {
    if (!this.windy || !this.map || !this.hasData) return;
    // The crest size follows the zoom: refreshed on every (re)start.
    if (typeof this.options.crestSize === "function") {
      this.windy.setOptions({ crestSize: resolveCrestSize(this.options.crestSize, this.map.getZoom()) });
    }
    this.windy.start();
    this.started = true;
  }

  private stop() {
    if (this.windy) this.windy.stop();
  }

  private restart() {
    this.stop();
    this.clearCanvas();
    this.start();
  }

  // MapInterface implementation (Windy works in canvas pixels)
  unproject(x: number, y: number): { lng: number; lat: number } {
    const lngLat = this.map.unproject([x, y]);
    return { lng: lngLat.lng, lat: lngLat.lat };
  }

  project(lng: number, lat: number): { x: number; y: number } {
    const point = this.map.project([lng, lat]);
    return { x: point.x, y: point.y };
  }

  getAreaAdjustment(): number {
    const bounds = this.map.getBounds();
    return (bounds.getNorth() - bounds.getSouth()) * (bounds.getEast() - bounds.getWest());
  }

  public interpolate(lng: number, lat: number): Vector | null {
    return this.windy ? this.windy.interpolate(lng, lat) : null;
  }
}
