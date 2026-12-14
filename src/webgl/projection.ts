// Geometry of the WebGL crests, on the CPU in double precision: the view
// rectangle crests live in, how it maps onto the data grid and onto Web
// Mercator. Pure functions, covered by test/projection.test.ts.

export const DEG = Math.PI / 180;
// Web Mercator limit: views and grids are clamped to it.
export const MAX_LATITUDE = 85.051129;
// Cubic Mercator error (px) above which the shader computes y exactly.
export const CUBIC_MAX_ERROR_PX = 0.05;

export const clampLat = (lat: number) => Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, lat));

/** Web Mercator in MapLibre's 0..1 world units. */
export const lngToMercatorX = (lng: number) => (lng + 180) / 360;
export const latToMercatorY = (lat: number) => {
  const s = Math.sin(clampLat(lat) * DEG);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};

/** A view rectangle in degrees: west and north edges, width and height. */
export interface GeoView {
  west: number;
  north: number;
  width: number;
  height: number;
}

/** A data grid as an area in degrees, from edge to edge of its cells. */
export interface GridArea extends GeoView {
  /** It covers every longitude, so it wraps around. */
  global: boolean;
}

/** Longitude difference brought into -180..180. */
export const wrapDelta = (delta: number) => delta - 360 * Math.round(delta / 360);

/**
 * View rectangle from MapLibre bounds (unwrapped longitudes), grown by
 * `margin` of its size on each side and clamped to the Mercator latitudes.
 */
export const viewFromBounds = (west: number, south: number, east: number, north: number, margin: number): GeoView | null => {
  const width = east - west;
  const height = north - south;
  if (!(width > 0) || !(height > 0)) return null;
  const top = clampLat(north + height * margin);
  const bottom = clampLat(south - height * margin);
  if (!(top > bottom)) return null;
  return { west: west - width * margin, north: top, width: width * (1 + 2 * margin), height: top - bottom };
};

/**
 * Previous view -> next view, as p' = p * [sx, sy] + [ox, oy] in view units:
 * keeps each crest on its spot of the map. Longitudes are compared modulo
 * 360, so a jump of the bounds by a whole world (panning over the
 * antimeridian) does not move the crests.
 */
export const viewRemap = (previous: GeoView, next: GeoView): [number, number, number, number] => {
  const shift = wrapDelta(next.west - previous.west);
  return [
    previous.width / next.width,
    previous.height / next.height,
    -shift / next.width,
    (next.north - previous.north) / next.height,
  ];
};

/** Points of a view: the share of it with data and how many are in use. */
export interface ViewFill {
  share: number;
  active: number;
}

/** How the points of the previous view fit the next one (GLSL_REBALANCE). */
export interface Rebalance {
  /** The previous view in this one, clipped to it: x0, y0, x1, y1 in view units (all 0: none of it). */
  oldView: [number, number, number, number];
  /** Share of the points inside it that stay, 0..1. */
  keep: number;
}

/**
 * After zooming out every point is still inside the previous view, far
 * denser than the next view needs: keep the share that matches its density
 * (the others are born again in the area revealed). `remap` is
 * viewRemap(previous, next); `previous` null right after a rebuild.
 */
export const viewRebalance = (remap: [number, number, number, number], previous: ViewFill | null, next: ViewFill): Rebalance => {
  const [sx, sy, ox, oy] = remap;
  const clip = (value: number) => Math.max(0, Math.min(1, value));
  let oldView: [number, number, number, number] = [clip(ox), clip(oy), clip(ox + sx), clip(oy + sy)];
  if (!(oldView[2] > oldView[0] && oldView[3] > oldView[1])) oldView = [0, 0, 0, 0];
  if (!previous || !(previous.active > 0) || !(previous.share > 0) || !(next.share > 0)) return { oldView, keep: 1 };
  // Points per view unit² of data, in the next view's units: what the live
  // points of the previous view give (new ones are born in the revealed
  // area) and what the next view wants.
  const before = Math.min(previous.active, next.active) / (previous.share * sx * sy);
  const wanted = next.active / next.share;
  return { oldView, keep: before > wanted ? wanted / before : 1 };
};

/**
 * View units -> data units (0..1 over the grid) as [ox, oy, sx, sy]. A grid
 * that does not wrap is moved by whole worlds to the copy nearest the view.
 */
export const viewToData = (view: GeoView, grid: GridArea): [number, number, number, number] => {
  let west = grid.west;
  if (!grid.global) {
    const gap = view.west + view.width / 2 - (grid.west + grid.width / 2);
    west += 360 * Math.round(gap / 360);
  }
  return [(view.west - west) / grid.width, (grid.north - view.north) / grid.height, view.width / grid.width, view.height / grid.height];
};

/**
 * Cubic expansion of Mercator y around a latitude, per view unit of a view
 * whose y runs north -> south over `heightDeg` degrees. Lets the shader work
 * with small offsets from the view centre, precise in float32 at any zoom.
 */
export const mercatorYCubic = (latDeg: number, heightDeg: number): [number, number, number] => {
  const sec = 1 / Math.cos(latDeg * DEG);
  const tan = Math.tan(latDeg * DEG);
  const h = heightDeg * DEG;
  return [(h * sec) / (2 * Math.PI), (-h * h * sec * tan) / (4 * Math.PI), (h * h * h * (sec * tan * tan + sec * sec * sec)) / (12 * Math.PI)];
};

/** Largest error (px) of the cubic over the view, at a world size in px. */
export const cubicErrorPx = (view: GeoView, worldSize: number): number => {
  const centre = view.north - view.height / 2;
  const [a, b, c] = mercatorYCubic(centre, view.height);
  const y0 = latToMercatorY(centre);
  let error = 0;
  [-0.5, 0.5].forEach((t) => {
    const exact = latToMercatorY(centre - t * view.height) - y0;
    const cubic = t * (a + t * (b + t * c));
    error = Math.max(error, Math.abs(exact - cubic) * worldSize);
  });
  return error;
};

/** Size of the view in Mercator px at a world size. */
export const viewSizePx = (view: GeoView, worldSize: number): [number, number] => [
  (view.width / 360) * worldSize,
  (latToMercatorY(view.north - view.height) - latToMercatorY(view.north)) * worldSize,
];
