import { test } from "node:test";
import assert from "node:assert/strict";
import { webglSupportReason } from "../src/webgl/capabilities";
import { webglOptionsReason } from "../src/maplibre/MapLibreVelocityLayer";

// Just enough of a WebGL context for the capability check.
const fakeGl = ({ webgl2 = true, floatTargets = true, lost = false, maxTexture = 4096 } = {}) => ({
  MAX_TEXTURE_SIZE: 0x0d33,
  drawArraysInstanced: webgl2 ? () => {} : undefined,
  texStorage2D: webgl2 ? () => {} : undefined,
  isContextLost: () => lost,
  getExtension: (name: string) => (name === "EXT_color_buffer_float" && floatTargets ? {} : null),
  getParameter: () => maxTexture,
});

test("a WebGL2 context with float render targets can run the WebGL renderers", () => {
  assert.equal(webglSupportReason(fakeGl()), null);
});

test("anything less says why", () => {
  assert.match(webglSupportReason(null)!, /no WebGL/);
  assert.match(webglSupportReason(fakeGl({ webgl2: false }))!, /WebGL2/);
  assert.match(webglSupportReason(fakeGl({ floatTargets: false }))!, /EXT_color_buffer_float/);
  assert.match(webglSupportReason(fakeGl({ lost: true }))!, /lost/);
  assert.match(webglSupportReason(fakeGl({ maxTexture: 128 }))!, /128/);
});

test("WebGL draws every style: trails (wind, currents), wave dashes and crests", () => {
  assert.equal(webglOptionsReason({}), null);
  assert.equal(webglOptionsReason({ waveMode: false }), null);
  assert.equal(webglOptionsReason({ waveMode: true, waveStyle: "crests" }), null);
  assert.equal(webglOptionsReason({ renderer: "webgl", waveMode: true, waveStyle: "crests" }), null);
  assert.equal(webglOptionsReason({ waveMode: true, waveStyle: "dashes" }), null);
  assert.equal(webglOptionsReason({ waveMode: true }), null);
});

test("asking for Canvas rules WebGL out for every style", () => {
  assert.match(webglOptionsReason({ renderer: "canvas" })!, /Canvas/);
  assert.match(webglOptionsReason({ renderer: "canvas", waveMode: true, waveStyle: "crests" })!, /Canvas/);
});
