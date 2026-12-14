import Vector from "./Vector";

export default class Grid {
  private data: Vector[];
  private φ0: number;
  private λ0: number;
  private Δλ: number;
  private Δφ: number;
  private height: number;
  private width: number;
  // 1 where the source cell had data. Vector turns missing u/v into 0, so the
  // grid alone cannot tell land from calm water.
  private valid: Uint8Array | null;

  constructor(
    data: Vector[],
    φ0: number,
    λ0: number,
    Δφ: number,
    Δλ: number,
    height: number,
    width: number,
    valid: Uint8Array | null = null
  ) {
    this.data = data;
    this.φ0 = φ0;
    this.λ0 = λ0;
    this.Δλ = Δλ;
    this.Δφ = Δφ;
    this.height = height;
    this.width = width;
    this.valid = valid;
  }

  get valueRange(): number[] {
    if (!this.data.length) {
      return [0, 0];
    }
    let min = this.data[0].intensity;
    let max = this.data[0].intensity;
    this.data.forEach((value: Vector) => {
      min = Math.min(min, value.intensity);
      max = Math.max(max, value.intensity);
    });
    return [min, max];
  }

  /**
   * Get vector at any point
   * @param λ Longitude
   * @param φ Latitude
   */
  get(λ: number, φ: number): Vector {
    const fλ = this.floorMod(λ - this.λ0, 360) / this.Δλ;
    const fφ = (this.φ0 - φ) / this.Δφ;

    const iλ = Math.floor(fλ);
    let jλ = iλ + 1;
    if (jλ >= this.width) {
      jλ = 0; // Wrap around to the first column
    }

    const iφ = Math.floor(fφ);
    let jφ = iφ + 1;
    if (jφ >= this.height) {
      jφ = iφ;
    }

    const vλ = fλ - iλ;
    const vφ = fφ - iφ;

    if (iλ >= 0 && iφ >= 0 && iλ < this.width && iφ < this.height) {
      const g00 = this.data[iλ + iφ * this.width];
      const g10 = this.data[jλ + iφ * this.width];

      if (this.isValue(g00) && this.isValue(g10)) {
        const g01 = this.data[iλ + jφ * this.width];
        const g11 = this.data[jλ + jφ * this.width];
        if (this.isValue(g01) && this.isValue(g11)) {
          return this.interpolation(vλ, vφ, g00, g10, g01, g11);
        }
      }
    }

    return new Vector(0, 0, 0);
  }

  /**
   * Whether the four cells around a point hold data (sea, for waves).
   * @param λ Longitude
   * @param φ Latitude
   */
  has(λ: number, φ: number): boolean {
    const fλ = this.floorMod(λ - this.λ0, 360) / this.Δλ;
    const fφ = (this.φ0 - φ) / this.Δφ;
    const iλ = Math.floor(fλ);
    const iφ = Math.floor(fφ);
    if (iλ < 0 || iφ < 0 || iλ >= this.width || iφ >= this.height) return false;
    const jλ = iλ + 1 >= this.width ? 0 : iλ + 1;
    const jφ = iφ + 1 >= this.height ? iφ : iφ + 1;
    const indices = [iλ + iφ * this.width, jλ + iφ * this.width, iλ + jφ * this.width, jλ + jφ * this.width];
    if (this.valid) return indices.every((i) => this.valid[i] === 1);
    return indices.every((i) => {
      const cell = this.data[i];
      return this.isValue(cell) && !(cell.waveHeight !== undefined && cell.waveHeight < 0);
    });
  }

  /**
   * Interpolate value
   */
  interpolation(
    x: number,
    y: number,
    g00: Vector,
    g10: Vector,
    g01: Vector,
    g11: Vector
  ): Vector {
    const rx = 1 - x;
    const ry = 1 - y;
    const a = rx * ry,
      b = x * ry,
      c = rx * y,
      d = x * y;
    let u = g00.u * a + g10.u * b + g01.u * c + g11.u * d;
    let v = g00.v * a + g10.v * b + g01.v * c + g11.v * d;
    let wh = undefined;

    if (
      g00.waveHeight !== undefined &&
      g10.waveHeight !== undefined &&
      g01.waveHeight !== undefined &&
      g11.waveHeight !== undefined
    ) {
      wh =
        g00.waveHeight * a +
        g10.waveHeight * b +
        g01.waveHeight * c +
        g11.waveHeight * d;

      if (wh < 0) {
        wh = 0;
        // Optimization/Fix from Leaflet version: if no wave height, no velocity
        u = 0;
        v = 0;
      }
    }
    return new Vector(u, v, wh);
  }

  floorMod(a: number, n: number): number {
    return a - n * Math.floor(a / n);
  }

  isValue(x: any): boolean {
    return x !== null && x !== undefined;
  }
}
