import Windy, { WindyOptions, MapInterface } from "../core/Windy";
import Vector from "../core/Vector";

export interface MapLibreVelocityOptions extends Partial<WindyOptions> {
  id?: string;
  interactive?: boolean;
}

export class MapLibreVelocityLayer implements MapInterface {
  public id: string;
  public type: "custom" = "custom";
  public renderingMode: "2d" = "2d";

  private options: MapLibreVelocityOptions;
  private map: any = null;
  private canvas: HTMLCanvasElement | null = null;
  private windy: Windy | null = null;
  private restartTimeout: any = null;

  constructor(options: MapLibreVelocityOptions = {}) {
    this.id = options.id || `velocity-${Math.random().toString(36).substring(2, 9)}`;
    this.options = {
      interactive: false,
      ...options
    };
  }

  onAdd(map: any, gl: WebGLRenderingContext) {
    this.map = map;

    // Create canvas
    this.canvas = document.createElement("canvas");
    this.updateCanvasSize();
    this.canvas.style.position = "absolute";
    this.canvas.style.top = "0";
    this.canvas.style.left = "0";
    this.canvas.style.pointerEvents = this.options.interactive ? "auto" : "none";
    this.canvas.classList.add("velocity-layer");

    const container = map.getCanvasContainer();
    container.appendChild(this.canvas);

    // Initialize Windy
    this.windy = new Windy({
      ...this.options,
      canvas: this.canvas
    } as WindyOptions, this);
    
    // Bind events
    this.map.on("movestart", this.handleMoveStart);
    this.map.on("zoomstart", this.handleMoveStart);
    this.map.on("moveend", this.handleMoveEnd);
    this.map.on("zoomend", this.handleMoveEnd);
    this.map.on("resize", this.handleResize);

    if (this.options.data) {
        this.windy.start();
    }
  }

  render() {
    if (this.map) {
      this.map.triggerRepaint();
    }
  }

  onRemove() {
    this.stop();
    
    if (this.map) {
      this.map.off("movestart", this.handleMoveStart);
      this.map.off("zoomstart", this.handleMoveStart);
      this.map.off("moveend", this.handleMoveEnd);
      this.map.off("zoomend", this.handleMoveEnd);
      this.map.off("resize", this.handleResize);
    }

    if (this.canvas && this.canvas.parentNode) {
      this.canvas.parentNode.removeChild(this.canvas);
    }

    if (this.restartTimeout) {
      clearTimeout(this.restartTimeout);
    }

    this.map = null;
    this.canvas = null;
    this.windy = null;
  }

  public setData(data: any[]) {
    this.options.data = data;
    if (this.windy) {
      this.windy.setData(data);
      this.restart();
    }
  }

  public setOptions(options: Partial<WindyOptions>) {
    this.options = { ...this.options, ...options };
    if (this.windy) {
      this.windy.setOptions(options);
      if (options.data) {
        this.windy.setData(options.data);
      }
      this.restart();
    }
  }

  private handleMoveStart = () => {
    this.stop();
    this.clearCanvas();
  };

  private handleMoveEnd = () => {
    if (this.restartTimeout) clearTimeout(this.restartTimeout);
    this.restartTimeout = setTimeout(() => {
      this.start();
    }, 100);
  };

  private handleResize = () => {
    this.updateCanvasSize();
    this.restart();
  };

  private updateCanvasSize() {
    if (!this.map || !this.canvas) return;
    const mapCanvas = this.map.getCanvas();
    this.canvas.width = mapCanvas.width;
    this.canvas.height = mapCanvas.height;
  }

  private clearCanvas() {
    if (this.canvas) {
      const ctx = this.canvas.getContext("2d");
      if (ctx) ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  private start() {
    if (this.windy) this.windy.start();
  }

  private stop() {
    if (this.windy) this.windy.stop();
  }

  private restart() {
    this.stop();
    this.clearCanvas();
    this.start();
  }

  // MapInterface implementation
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
    if (!this.windy) return null;
    return this.windy.interpolate(lng, lat);
  }
}

export default MapLibreVelocityLayer;
