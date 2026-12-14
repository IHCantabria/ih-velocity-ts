import Grid from "./Grid";
import Vector from "./Vector";

/** The grib2json header fields the layers read. */
export interface VelocityHeader {
  parameterCategory: number;
  parameterNumber: number;
  lo1: number;
  la1: number;
  dx: number;
  dy: number;
  nx: number;
  ny: number;
  [key: string]: any;
}

export interface VelocityRecord {
  header: VelocityHeader;
  data: Array<number | null>;
}

/**
 * One data set, parsed once and shared by both renderers: the grid for the
 * Canvas renderer and the value control, flat arrays for the WebGL textures.
 * Rows run north to south, cell centres at (lo1 + i·dx, la1 − j·dy).
 */
export interface VelocityData {
  grid: Grid;
  hasHeight: boolean;
  nx: number;
  ny: number;
  lo1: number;
  la1: number;
  dx: number;
  dy: number;
  /** 0 where the cell has no data. */
  u: Float32Array;
  v: Float32Array;
  /** Wave height (NaN where missing), or null when the data has none. */
  height: Float32Array | null;
  /** 1 where the cell has data (sea, for waves). */
  valid: Uint8Array;
}

const isNumber = (value: unknown): value is number => typeof value === "number" && isFinite(value);

/**
 * Picks u, v and (optional) wave height from grib2json records: parameter
 * 2/3 of categories 1 and 2 are u/v, any other record is the height.
 */
export const parseVelocityData = (records: VelocityRecord[]): VelocityData | null => {
  let uRecord: VelocityRecord | null = null;
  let vRecord: VelocityRecord | null = null;
  let heightRecord: VelocityRecord | null = null;

  records.forEach((record) => {
    const key = `${record.header.parameterCategory},${record.header.parameterNumber}`;
    switch (key) {
      case "1,2":
      case "2,2":
        uRecord = record;
        break;
      case "1,3":
      case "2,3":
        vRecord = record;
        break;
      default:
        heightRecord = record;
    }
  });

  if (!uRecord || !vRecord) {
    console.warn("Data are not in correct format");
    return null;
  }
  const uSource = (uRecord as VelocityRecord).data;
  const vSource = (vRecord as VelocityRecord).data;
  const heightSource = heightRecord ? (heightRecord as VelocityRecord).data : null;
  const { lo1, la1, dx, dy, nx, ny } = (uRecord as VelocityRecord).header;

  const count = uSource.length;
  const vectors: Vector[] = new Array(count);
  const u = new Float32Array(count);
  const v = new Float32Array(count);
  const height = heightSource ? new Float32Array(count) : null;
  const valid = new Uint8Array(count);

  for (let i = 0; i < count; i++) {
    const ui = uSource[i];
    const vi = vSource[i];
    const hi = heightSource ? heightSource[i] : undefined;
    vectors[i] = new Vector(ui, vi, hi === null ? undefined : hi);
    const hasVector = isNumber(ui) && isNumber(vi);
    // Negative or missing wave height marks land in wave products.
    const heightOk = !heightSource || (isNumber(hi) && hi >= 0);
    valid[i] = hasVector && heightOk ? 1 : 0;
    u[i] = hasVector ? ui : 0;
    v[i] = hasVector ? vi : 0;
    if (height) height[i] = isNumber(hi) ? hi : NaN;
  }

  return {
    grid: new Grid(vectors, la1, lo1, dy, dx, ny, nx, valid),
    hasHeight: heightSource !== null,
    nx,
    ny,
    lo1,
    la1,
    dx,
    dy,
    u,
    v,
    height,
    valid,
  };
};

/** Whether two data sets share the same grid (so they can be blended). */
export const sameGrid = (a: VelocityData, b: VelocityData): boolean =>
  a.nx === b.nx && a.ny === b.ny && a.lo1 === b.lo1 && a.la1 === b.la1 && a.dx === b.dx && a.dy === b.dy;

/** Vector at a point, blending `current` into `next` (same grid) by `blend`, 0..1. */
export const sampleVelocity = (current: VelocityData, next: VelocityData | null, blend: number, lng: number, lat: number): Vector => {
  const a = current.grid.get(lng, lat);
  if (!next || blend <= 0) return a;
  const b = next.grid.get(lng, lat);
  if (blend >= 1) return b;
  const height =
    a.waveHeight !== undefined && b.waveHeight !== undefined ? a.waveHeight + (b.waveHeight - a.waveHeight) * blend : a.waveHeight;
  return new Vector(a.u + (b.u - a.u) * blend, a.v + (b.v - a.v) * blend, height);
};

/** Whether a point is over data (sea) in both data sets being blended. */
export const hasSea = (current: VelocityData, next: VelocityData | null, lng: number, lat: number): boolean =>
  current.grid.has(lng, lat) && (!next || next.grid.has(lng, lat));

/** Value of the colour scale at a point: wave height when there is one, else speed. */
export const colorValue = (vector: Vector): number => vector.waveHeight || vector.intensity;
