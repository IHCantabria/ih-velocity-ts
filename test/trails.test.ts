import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CANVAS_TRAIL_ALPHA,
  dataAreaDeg2,
  fadePerSecond,
  particleCount,
  particleLife,
  particleSpeed,
  TRAIL_DEFAULTS,
  TRAIL_END_ALPHA,
  TRAIL_SECONDS,
  trailSeconds,
  WAVE_DASH_MAX,
  waveDashBow,
  waveDashCount,
  waveDashOffsets,
  zoomDensity,
} from "../src/core/trails";
import { colorRamp } from "../src/core/color";

const close = (actual: number, expected: number, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected}`);

test("speed: the Canvas step per frame, times its frame rate", () => {
  // Canvas (Windy.evolve): velocityScale × (bounds area in deg²)^0.35 degrees per frame.
  const perFrame = 0.01 * Math.pow(100, 0.35);
  close(particleSpeed(0.01, 100, 15), perFrame * 15);
  close(particleSpeed(0.01, 100, 60), perFrame * 60);
  // Zoomed out, particles cover more ground.
  assert.ok(particleSpeed(0.01, 400, 15) > particleSpeed(0.01, 100, 15));
  assert.equal(particleSpeed(0.01, -1, 15), 0);
});

test("life: particleAge frames at the Canvas frame rate", () => {
  close(particleLife(TRAIL_DEFAULTS.particleAge, TRAIL_DEFAULTS.frameRate), 64 / 15);
  close(particleLife(180, 60), 3);
});

test("count: particleMultiplier per px² of the area with data", () => {
  assert.equal(particleCount(1920 * 1080, 1, 1 / 300), 6912);
  assert.equal(particleCount(1920 * 1080, 0.5, 1 / 300), 3456);
  assert.equal(particleCount(1920 * 1080, 0, 1 / 300), 0);
});

test("zoom density: trails cover the screen alike at every zoom", () => {
  // Trail length on screen per unit of speed: px per degree (∝ area^-0.5)
  // times the speed in degrees (∝ area^0.35). Count × length stays put.
  const data = 16;
  const coverage = (viewArea: number) => zoomDensity(viewArea, data) * particleSpeed(1, viewArea, 1) * Math.pow(viewArea, -0.5);
  close(coverage(1), coverage(16), 1e-12);
  close(coverage(0.001), coverage(16), 1e-12);
  // With the whole data in view, or more: as configured.
  assert.equal(zoomDensity(16, data), 1);
  assert.equal(zoomDensity(400, data), 1);
  // Four zoom levels in (area / 256): 256^-0.15 of the particles.
  close(zoomDensity(16 / 256, data), Math.pow(256, -0.15), 1e-12);
  assert.equal(zoomDensity(0, data), 1);
});

test("data area: the grid in deg², within the Mercator latitudes", () => {
  close(dataAreaDeg2({ nx: 131, ny: 51, dx: 0.05, dy: 0.05, la1: 45.475 }), 6.55 * 2.55, 1e-9);
  // A global grid (0.25°, poles included) counts 360 × 2 × 85.05.
  close(dataAreaDeg2({ nx: 1440, ny: 721, dx: 0.25, dy: 0.25, la1: 90 }), 360 * 2 * 85.051129, 1e-6);
});

test("fade: the Canvas keeps fadeOpacity × its stroke alpha per frame", () => {
  // Measured in Chrome: 0.97 with the 0.95 stroke alpha left set, 30 frames: 242 -> 21.
  close(fadePerSecond(0.97, 1), 0.97 * CANVAS_TRAIL_ALPHA);
  close(242 * Math.pow(fadePerSecond(0.97, 15), 2), 21, 0.5);
});

test("trail length: until the Canvas fade leaves TRAIL_END_ALPHA, within limits", () => {
  const seconds = trailSeconds(TRAIL_DEFAULTS.fadeOpacity, TRAIL_DEFAULTS.frameRate);
  close(Math.pow(fadePerSecond(TRAIL_DEFAULTS.fadeOpacity, TRAIL_DEFAULTS.frameRate), seconds), TRAIL_END_ALPHA, 1e-9);
  assert.ok(seconds > TRAIL_SECONDS[0] && seconds < TRAIL_SECONDS[1]);
  // No fade at all: the longest; a very fast one: the shortest.
  assert.equal(trailSeconds(1 / CANVAS_TRAIL_ALPHA, 15), TRAIL_SECONDS[1]);
  assert.equal(trailSeconds(0.2, 60), TRAIL_SECONDS[0]);
  // Faster frames fade faster per second.
  assert.ok(trailSeconds(0.97, 60) < trailSeconds(0.97, 15));
});

test("colour ramp for the shaders: flat rgb, padded, white when empty", () => {
  const ramp = colorRamp(["#ff0000", "rgb(0, 0, 255)"], 4);
  assert.equal(ramp.size, 2);
  assert.equal(ramp.rgb.length, 12);
  assert.deepEqual(Array.from(ramp.rgb.slice(0, 6)), [1, 0, 0, 0, 0, 1]);
  assert.deepEqual(Array.from(ramp.rgb.slice(6)), [0, 0, 0, 0, 0, 0]);
  const empty = colorRamp([], 4);
  assert.equal(empty.size, 1);
  assert.deepEqual(Array.from(empty.rgb.slice(0, 3)), [1, 1, 1]);
  assert.equal(colorRamp(new Array(20).fill("#000"), 16).size, 16);
});

test("wave dashes: the Canvas rules (count by height, offsets, bow)", () => {
  assert.equal(waveDashCount(0), 4);
  assert.equal(waveDashCount(1), 7);
  assert.equal(waveDashCount(3.5), 10);
  assert.equal(waveDashCount(50), WAVE_DASH_MAX);
  assert.deepEqual(waveDashOffsets(4), [-1.5, -0.5, 0.5, 1.5]);
  assert.deepEqual(waveDashOffsets(7), [-3, -2, -1, 0, 1, 2, 3]);
  close(waveDashBow(0), 7);
  close(waveDashBow(3.5), 0, 1e-12);
  close(waveDashBow(-1.75), 7 * Math.SQRT1_2);
});

test("wave dashes fade with the opacity they are stroked at", () => {
  close(fadePerSecond(0.95, 1, 1), 0.95);
  close(fadePerSecond(0.95, 60, 0.8), Math.pow(0.95 * 0.8, 60));
});
