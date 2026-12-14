import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CREST_DEFAULTS,
  crestCount,
  crestFactor,
  crestThicknessPx,
  DIRECTION_COLOR_STEPS,
  directionRgb,
  directionStep,
  resolveCrestSize,
} from "../src/core/crests";
import { parseColor } from "../src/core/color";

test("crest size: fixed, by zoom or the default", () => {
  assert.equal(resolveCrestSize(24, 10), 24);
  assert.equal(resolveCrestSize((zoom) => zoom * 2, 7), 14);
  assert.equal(resolveCrestSize(undefined, 7), CREST_DEFAULTS.size);
  assert.equal(resolveCrestSize(() => NaN, 7), CREST_DEFAULTS.size);
});

test("crest factor grows with wave height and stays random without it", () => {
  const range = [0, 3];
  assert.ok(crestFactor(0.5, 3, range) > crestFactor(0.5, 0, range));
  assert.equal(crestFactor(0.5, 10, range), crestFactor(0.5, 3, range));
  const random = [0, 0.5, 1].map((seed) => crestFactor(seed, null, range));
  assert.deepEqual(random, [0.6, 1, 1.4]);
});

test("crest count: one per (size × spacing)² of sea", () => {
  assert.equal(crestCount(1000 * 1000, 1, 20, 2), 625);
  assert.equal(crestCount(1000 * 1000, 0.5, 20, 2), 313);
  assert.equal(crestCount(1000 * 1000, 0, 20, 2), 0);
});

test("direction colours follow the shader hue", () => {
  // Same formula as hue() in shaders.ts: h = angle / 2π + 0.5.
  const glslHue = (angle: number) => {
    const h = angle / (2 * Math.PI) + 0.5;
    return [0, 2 / 3, 1 / 3].map((offset) => {
      const f = h + offset - Math.floor(h + offset);
      return 0.4 + 0.6 * Math.min(1, Math.max(0, Math.abs(f * 6 - 3) - 1));
    });
  };
  for (const angle of [-Math.PI, -1, 0, 0.7, 2.5]) assert.deepEqual(directionRgb(angle), glslHue(angle));
  assert.equal(directionStep(-Math.PI), 0);
  assert.equal(directionStep(Math.PI), 0);
  assert.ok(directionStep(0) >= 0 && directionStep(0) < DIRECTION_COLOR_STEPS);
});

test("CSS colours parse to 0..1 rgb", () => {
  assert.deepEqual(parseColor("#ff0000"), [1, 0, 0]);
  assert.deepEqual(parseColor("#0f0"), [0, 1, 0]);
  assert.deepEqual(parseColor("rgb(0, 0, 255)"), [0, 0, 1]);
  assert.deepEqual(parseColor("rgba(255,255,255,0.5)"), [1, 1, 1]);
  assert.deepEqual(parseColor("rgb(128,205,193 )").map((c) => Math.round(c * 255)), [128, 205, 193]);
  // No browser to ask: unknown names fall back to white.
  assert.deepEqual(parseColor("rebeccapurple"), [1, 1, 1]);
});

test("crest thickness: a share of the crest width, never under 1.3 px", () => {
  assert.equal(crestThicknessPx(20, CREST_DEFAULTS.thickness), 1.7000000000000002);
  assert.equal(crestThicknessPx(32, 0.05), 1.6);
  assert.equal(crestThicknessPx(8, 0.05), 1.3);
});
