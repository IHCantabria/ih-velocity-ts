import { VelocityData } from "../core/VelocityData";
import { GeoView, GridArea, viewToData } from "./projection";

// Height channel of cells with no height (or no data).
export const NO_HEIGHT = -1;
// Points sampled across the view to estimate how much of it is sea.
const SEA_SAMPLES_SIDE = 64;

/** The grid as an area in degrees, from the outer edges of its cells. */
export const gridArea = (data: VelocityData): GridArea => {
  const width = data.nx * data.dx;
  return {
    west: data.lo1 - data.dx / 2,
    north: data.la1 + data.dy / 2,
    width,
    height: data.ny * data.dy,
    global: width >= 360 - 1e-6,
  };
};

/**
 * Field texture texels, RGBA per cell: u, v, valid flag and wave height
 * (NO_HEIGHT when there is none). Row 0 is the northern edge, as in the data.
 */
export const fieldTexels = (data: VelocityData): Float32Array => {
  const count = data.nx * data.ny;
  const texels = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const valid = data.valid[i] === 1;
    texels[i * 4] = valid ? data.u[i] : 0;
    texels[i * 4 + 1] = valid ? data.v[i] : 0;
    texels[i * 4 + 2] = valid ? 1 : 0;
    const height = data.height ? data.height[i] : NaN;
    texels[i * 4 + 3] = valid && isFinite(height) ? height : NO_HEIGHT;
  }
  return texels;
};

/** Share of a view over cells with data (outside the grid counts as land). */
export const seaShare = (view: GeoView, data: VelocityData): number => {
  const grid = gridArea(data);
  const [ox, oy, sx, sy] = viewToData(view, grid);
  let sea = 0;
  for (let j = 0; j < SEA_SAMPLES_SIDE; j++) {
    const y = oy + ((j + 0.5) / SEA_SAMPLES_SIDE) * sy;
    if (y < 0 || y >= 1) continue;
    const row = Math.floor(y * data.ny) * data.nx;
    for (let i = 0; i < SEA_SAMPLES_SIDE; i++) {
      let x = ox + ((i + 0.5) / SEA_SAMPLES_SIDE) * sx;
      if (grid.global) x -= Math.floor(x);
      if (x >= 0 && x < 1 && data.valid[row + Math.floor(x * data.nx)]) sea++;
    }
  }
  return sea / (SEA_SAMPLES_SIDE * SEA_SAMPLES_SIDE);
};
