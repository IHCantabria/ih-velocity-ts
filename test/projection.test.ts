import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CUBIC_MAX_ERROR_PX,
  cubicErrorPx,
  GeoView,
  latToMercatorY,
  lngToMercatorX,
  MAX_LATITUDE,
  mercatorYCubic,
  viewFromBounds,
  viewRebalance,
  viewRemap,
  viewToData,
  wrapDelta,
} from "../src/webgl/projection";

const worldSize = (zoom: number) => 512 * Math.pow(2, zoom);

// A view of `widthPx` × `heightPx` CSS px centred on a point, at a zoom.
const viewAt = (lng: number, lat: number, zoom: number, widthPx = 1600, heightPx = 900): GeoView => {
  const size = worldSize(zoom);
  const width = (widthPx / size) * 360;
  const y = latToMercatorY(lat);
  const toLat = (my: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI;
  const north = toLat(y - heightPx / 2 / size);
  const south = toLat(y + heightPx / 2 / size);
  return { west: lng - width / 2, north, width, height: north - south };
};

const toLngLat = (view: GeoView, p: [number, number]) => [view.west + p[0] * view.width, view.north - p[1] * view.height];

test("Web Mercator basics", () => {
  assert.equal(lngToMercatorX(-180), 0);
  assert.equal(lngToMercatorX(180), 1);
  assert.ok(Math.abs(latToMercatorY(0) - 0.5) < 1e-12);
  // Clamped at the Mercator limit instead of going infinite.
  assert.ok(Number.isFinite(latToMercatorY(90)));
  assert.equal(latToMercatorY(90), latToMercatorY(MAX_LATITUDE));
});

test("wrapDelta brings longitude differences into -180..180", () => {
  assert.equal(wrapDelta(10), 10);
  assert.equal(wrapDelta(350), -10);
  assert.equal(wrapDelta(-361), -1);
});

test("viewFromBounds adds margins and clamps to the Mercator latitudes", () => {
  const view = viewFromBounds(-10, 40, 0, 50, 0.1);
  assert.ok(view);
  assert.ok(Math.abs(view!.west - -11) < 1e-12);
  assert.ok(Math.abs(view!.width - 12) < 1e-12);
  assert.ok(Math.abs(view!.north - 51) < 1e-12);
  assert.ok(Math.abs(view!.height - 12) < 1e-12);
  const world = viewFromBounds(-180, -90, 180, 90, 0.04)!;
  assert.ok(world.north <= MAX_LATITUDE && world.north - world.height >= -MAX_LATITUDE);
  assert.equal(viewFromBounds(0, 0, 0, 1, 0), null);
});

test("viewRemap keeps a point of the map on the same spot", () => {
  const previous: GeoView = { west: -5, north: 45, width: 4, height: 2 };
  const next: GeoView = { west: -4.5, north: 44.6, width: 1, height: 0.5 };
  const [sx, sy, ox, oy] = viewRemap(previous, next);
  const p: [number, number] = [0.6, 0.7];
  const q: [number, number] = [p[0] * sx + ox, p[1] * sy + oy];
  const [lng0, lat0] = toLngLat(previous, p);
  const [lng1, lat1] = toLngLat(next, q);
  assert.ok(Math.abs(lng0 - lng1) < 1e-12);
  assert.ok(Math.abs(lat0 - lat1) < 1e-12);
});

test("viewRemap ignores a jump of the bounds by a whole world", () => {
  // Panning east over the antimeridian: MapLibre may report 179 or -181.
  const previous: GeoView = { west: 178, north: 10, width: 4, height: 4 };
  const next: GeoView = { west: -181.5, north: 10, width: 4, height: 4 };
  const [sx, , ox] = viewRemap(previous, next);
  assert.equal(sx, 1);
  // Half a degree east: crests move half a degree west in view units.
  assert.ok(Math.abs(ox - -0.5 / 4) < 1e-12);
});

test("viewRebalance: zoomed out, keep what matches the new density", () => {
  // Two levels out, all sea: the old view is the centre sixteenth.
  const previous: GeoView = { west: -5, north: 45, width: 4, height: 2 };
  const next: GeoView = { west: -11, north: 48, width: 16, height: 8 };
  const zoomOut = viewRebalance(viewRemap(previous, next), { share: 1, active: 1000 }, { share: 1, active: 1000 });
  assert.ok(Math.abs(zoomOut.keep - 1 / 16) < 1e-12);
  assert.deepEqual(zoomOut.oldView, [0.375, 0.375, 0.625, 0.625]);
  // Half of the new view is land: half as many points, so a share twice as large.
  const coast = viewRebalance(viewRemap(previous, next), { share: 1, active: 1000 }, { share: 0.5, active: 500 });
  assert.ok(Math.abs(coast.keep - 1 / 8) < 1e-12);
  // Zoomed in, or panned onto more sea (more points, born in the strip revealed): keep all.
  assert.equal(viewRebalance(viewRemap(next, previous), { share: 1, active: 1000 }, { share: 1, active: 1000 }).keep, 1);
  const panned: GeoView = { ...previous, west: -4.5 };
  const pan = viewRebalance(viewRemap(previous, panned), { share: 0.5, active: 500 }, { share: 0.6, active: 600 });
  assert.equal(pan.keep, 1);
  assert.deepEqual(pan.oldView, [0, 0, 0.875, 1]);
  // Nothing in common, or right after a rebuild.
  const far: GeoView = { ...previous, west: 20 };
  assert.deepEqual(viewRebalance(viewRemap(previous, far), { share: 1, active: 10 }, { share: 1, active: 10 }).oldView, [0, 0, 0, 0]);
  assert.equal(viewRebalance([1, 1, 0, 0], null, { share: 1, active: 10 }).keep, 1);
});

test("viewToData maps the view onto the grid and picks the nearest world copy", () => {
  const grid = { west: -10, north: 50, width: 20, height: 10, global: false };
  const [ox, oy, sx, sy] = viewToData({ west: -5, north: 48, width: 10, height: 4 }, grid);
  assert.deepEqual([ox, oy, sx, sy], [0.25, 0.2, 0.5, 0.4]);
  // The same view one world east still lands on the grid.
  const [shifted] = viewToData({ west: 355, north: 48, width: 10, height: 4 }, grid);
  assert.ok(Math.abs(shifted - 0.25) < 1e-12);
  // A grid in 0..360 longitudes seen from -180..180.
  const pacific = { west: 200, north: 10, width: 40, height: 20, global: false };
  const [pacificX] = viewToData({ west: -150, north: 5, width: 10, height: 5 }, pacific);
  assert.ok(Math.abs(pacificX - 0.25) < 1e-12);
});

test("the cubic Mercator expansion is sub-pixel where it is used", () => {
  for (const zoom of [9, 12, 16, 19]) {
    const view = viewAt(-3.8, 43.5, zoom);
    assert.ok(cubicErrorPx(view, worldSize(zoom)) < CUBIC_MAX_ERROR_PX, `zoom ${zoom}`);
  }
  // Far zoomed out it is not: the shader switches to the exact formula.
  const world = viewAt(0, 20, 1, 1600, 900);
  assert.ok(cubicErrorPx(world, worldSize(1)) > CUBIC_MAX_ERROR_PX);
});

test("mercatorYCubic matches the exact projection near the centre", () => {
  const [a, b, c] = mercatorYCubic(43.5, 0.2);
  const y0 = latToMercatorY(43.5);
  for (const t of [-0.5, -0.1, 0.3, 0.5]) {
    const exact = latToMercatorY(43.5 - t * 0.2) - y0;
    const cubic = t * (a + t * (b + t * c));
    assert.ok(Math.abs(exact - cubic) < 1e-12, `t ${t}`);
  }
});

// The precision design: crest positions in view units, re-expressed in float32
// every frame. A zoom from 9 to 18 must keep a crest within half a pixel.
test("view-unit positions stay put through a deep zoom in float32", () => {
  const f = Math.fround;
  const lng = -3.81;
  const lat = 43.47;
  const frames = 240;
  let previous = viewAt(lng, lat, 9);
  let p: [number, number] = [f(0.537), f(0.462)];
  const [targetLng, targetLat] = toLngLat(previous, p);
  for (let i = 1; i <= frames; i++) {
    const zoom = 9 + (9 * i) / frames;
    const next = viewAt(lng, lat, zoom);
    const [sx, sy, ox, oy] = viewRemap(previous, next).map(f);
    p = [f(f(p[0] * sx) + ox), f(f(p[1] * sy) + oy)];
    previous = next;
  }
  const [endLng, endLat] = toLngLat(previous, p);
  const size = worldSize(18);
  const errorPx = Math.hypot(
    (lngToMercatorX(endLng) - lngToMercatorX(targetLng)) * size,
    (latToMercatorY(endLat) - latToMercatorY(targetLat)) * size
  );
  assert.ok(errorPx < 0.5, `drift ${errorPx.toFixed(3)} px`);
});
