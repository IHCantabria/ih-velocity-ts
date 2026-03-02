import Vector from "../core/Vector";

export interface DisplayOptions {
  velocityType?: string;
  position?: "topleft" | "topright" | "bottomleft" | "bottomright";
  emptyString?: string;
  angleConvention?: string;
  speedUnit?: "kt" | "k/h" | "mph" | "m/s";
  heightUnit?: "ft" | "m";
  heightString?: string;
  directionString?: string;
  speedString?: string;
  showCardinal?: boolean;
  waveMode?: boolean;
}

const DEFAULTS: Required<DisplayOptions> = {
  velocityType: "Velocity",
  position: "bottomleft",
  emptyString: "No velocity data",
  angleConvention: "bearingCCW",
  speedUnit: "m/s",
  heightUnit: "ft",
  heightString: "Height",
  directionString: "Direction",
  speedString: "Speed",
  showCardinal: false,
  waveMode: false,
};

export class MapLibreControlVelocity {
  private options: Required<DisplayOptions>;
  private map: any = null;
  private container: HTMLDivElement | null = null;
  private interpolateFn: ((lng: number, lat: number) => Vector | null) | null = null;
  private mouseMoveHandler: ((e: MouseEvent) => void) | null = null;

  constructor(options: DisplayOptions = {}) {
    this.options = { ...DEFAULTS, ...options };
  }

  setOptions(options: DisplayOptions) {
    this.options = { ...this.options, ...options };
    if (this.container) {
      this.applyPositionStyle();
    }
  }

  setInterpolateFn(fn: (lng: number, lat: number) => Vector | null) {
    this.interpolateFn = fn;
  }

  onAdd(map: any) {
    this.map = map;

    this.container = document.createElement("div");
    this.container.className = "maplibre-velocity-control";
    this.container.innerHTML = this.options.emptyString;

    Object.assign(this.container.style, {
      position: "absolute",
      zIndex: "1000",
      backgroundColor: "rgba(255,255,255,0.7)",
      padding: "4px 8px",
      borderRadius: "4px",
      fontSize: "12px",
      pointerEvents: "none",
      whiteSpace: "nowrap",
    });
    this.applyPositionStyle();

    const mapContainer = map.getContainer();
    mapContainer.appendChild(this.container);

    this.mouseMoveHandler = (e: MouseEvent) => {
      if (!this.map || !this.container || !this.interpolateFn) return;
      const rect = this.map.getCanvas().getBoundingClientRect();
      const lngLat = this.map.unproject([e.clientX - rect.left, e.clientY - rect.top]);
      const gridValue = this.interpolateFn(lngLat.lng, lngLat.lat);
      this.container.innerHTML = this.buildHTML(gridValue);
    };

    mapContainer.addEventListener("mousemove", this.mouseMoveHandler);
  }

  onRemove() {
    if (this.mouseMoveHandler && this.map) {
      this.map.getContainer().removeEventListener("mousemove", this.mouseMoveHandler);
      this.mouseMoveHandler = null;
    }
    this.container?.remove();
    this.container = null;
    this.map = null;
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  private applyPositionStyle() {
    if (!this.container) return;
    // Reset all sides first
    this.container.style.top = "";
    this.container.style.bottom = "";
    this.container.style.left = "";
    this.container.style.right = "";

    switch (this.options.position) {
      case "topleft":     Object.assign(this.container.style, { top: "10px", left: "10px" });   break;
      case "topright":    Object.assign(this.container.style, { top: "10px", right: "10px" });  break;
      case "bottomright": Object.assign(this.container.style, { bottom: "30px", right: "10px" }); break;
      default:            Object.assign(this.container.style, { bottom: "30px", left: "10px" }); break;
    }
  }

  private buildHTML(gridValue: Vector | null): string {
    const opts = this.options;

    if (!gridValue || Number.isNaN(gridValue.u) || Number.isNaN(gridValue.v)) {
      return opts.emptyString;
    }

    const deg = this.vectorToDegrees(gridValue.u, gridValue.v, opts.angleConvention);
    const cardinal = opts.showCardinal ? ` (${this.degreesToCardinal(deg)})` : "";

    if (opts.waveMode) {
      const waveHeight = (gridValue as any).waveHeight;
      const hasHeight = waveHeight != null && waveHeight >= 0;
      const heightVal = hasHeight ? waveHeight.toFixed(2) : "No data";
      const unit = hasHeight ? opts.heightUnit : "";
      return `<strong>${opts.velocityType} ${opts.directionString}:</strong> ${deg.toFixed(2)}°${cardinal}, ` +
             `<strong>${opts.heightString}:</strong> ${heightVal} ${unit}`;
    }

    const speed = this.vectorToSpeed(gridValue.u, gridValue.v, opts.speedUnit).toFixed(2);
    return `<strong>${opts.velocityType} ${opts.directionString}:</strong> ${deg.toFixed(2)}°${cardinal}, ` +
           `<strong>${opts.speedString}:</strong> ${speed} ${opts.speedUnit}`;
  }

  private vectorToSpeed(u: number, v: number, unit: string): number {
    const abs = Math.hypot(u, v);
    if (unit === "k/h") return abs * 3.6;
    if (unit === "kt")  return abs / 0.514;
    if (unit === "mph") return abs * 2.23694;
    return abs;
  }

  private vectorToDegrees(u: number, v: number, convention: string): number {
    let vAdj: number;
    if (convention.endsWith("CCW")) {
      vAdj = v > 0 ? -v : Math.abs(v);
    } else {
      vAdj = v;
    }
    const abs = Math.hypot(u, vAdj);
    let deg = Math.atan2(u / abs, vAdj / abs) * 180 / Math.PI + 180;
    if (convention === "bearingCW" || convention === "meteoCCW") {
      deg += 180;
      if (deg >= 360) deg -= 360;
    }
    return deg;
  }

  private degreesToCardinal(deg: number): string {
    const dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
    return dirs[Math.round(deg / 22.5) % 16];
  }
}

export default MapLibreControlVelocity;
