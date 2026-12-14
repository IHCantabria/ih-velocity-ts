// GLSL (WebGL2) of the GPU renderers: the pieces both share, and the crests.
// The trail shaders are in trailShaders.ts. Ported from the MapasGPU.Lab layer.
//
// Coordinates:
// - View units: 0..1 across the view rectangle (west -> east, north ->
//   south). Positions live in them: float32 stays precise at any zoom.
// - Data units: 0..1 across the data grid, for texture lookups (toData).
// - Drawing: relative to the view centre (RTC) in Mercator, or MapLibre's
//   projectTile on the globe (projectView).

// Seconds a crest takes to fade out at the end of its life.
export const FADE_OUT_S = 1.2;
// Seconds a crest dropped after a zoom out takes to fade out, and one born
// in the area revealed to fade in (GLSL_REBALANCE).
export const LEAVE_FADE_S = 0.25;
// Density grid over the view: coarse, so each cell holds several crests.
export const DENSITY_SIDE = 10;
// Crowding above this ratio to the target starts thinning...
export const DENSITY_TOLERANCE = 1.25;
// ...at up to this rate (per second): zero at the tolerance, growing with crowding.
export const THIN_RATE = 3;
// Colours of the scale the shader can blend.
export const MAX_RAMP_COLORS = 16;
// Colour modes of the draw shaders.
export const COLOR_MODE = { single: 0, direction: 1, scale: 2 };

export const glslFloat = (value: number) => value.toFixed(2);

// Float textures hold positions: never sample them at low precision (the
// default for samplers on some mobile GPUs).
export const GLSL_PRECISION = `
precision highp float;
precision highp int;
precision highp sampler2D;`;

// Fullscreen triangle with no vertex buffer: drawArrays(TRIANGLES, 0, 3).
export const FULLSCREEN_VS = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

// Hash of the bits of p (PCG 2D, Jarzynski & Olano 2020): 24 random bits in
// 0..1. A float hash keeps about 10 bits here, so seeds repeat and spawn
// points snap to a grid.
export const GLSL_HASH = `
float h12(vec2 p) {
  uvec2 v = floatBitsToUint(p) * 1664525u + 1013904223u;
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v ^= v >> 16u;
  v.x += v.y * 1664525u;
  v.y += v.x * 1664525u;
  v ^= v >> 16u;
  return float(v.x >> 8u) * (1.0 / 16777216.0);
}`;

// After the camera moves (both update passes). uOldView: the previous view
// in this one, clipped to it (x0, y0, x1, y1). Zoomed out, every point is
// still inside it, far denser than the view needs: only the share uKeep
// stays, and the rest, with those the camera left out of view, is born
// again in the area just revealed (revealedPoint), so the density is even
// at once instead of after a life.
export const GLSL_REBALANCE = `
uniform vec4 uOldView;
uniform float uKeep;
float revealedArea() {
  return 1.0 - (uOldView.z - uOldView.x) * (uOldView.w - uOldView.y);
}
// Uniform point of the view outside the previous view, from two random
// numbers and a third that picks the strip; the whole view when nothing
// was revealed.
vec2 revealedPoint(vec2 r, float pick) {
  vec4 o = uOldView;
  float left = o.x;
  float right = 1.0 - o.z;
  float top = (o.z - o.x) * o.y;
  float bottom = (o.z - o.x) * (1.0 - o.w);
  float total = left + right + top + bottom;
  if (total < 1e-4) return r;
  float t = pick * total;
  if (t < left) return vec2(r.x * o.x, r.y);
  t -= left;
  if (t < right) return vec2(o.z + r.x * right, r.y);
  t -= right;
  if (t < top) return vec2(o.x + r.x * (o.z - o.x), r.y * o.y);
  return vec2(o.x + r.x * (o.z - o.x), o.w + r.y * (1.0 - o.w));
}`;

// Crest size (and speed) factor: core/crests.ts crestFactor.
const GLSL_CREST_FACTOR = `
uniform float uHasHeight;
uniform vec2 uHeightRange;
float crestFactor(float seed, float height) {
  if (uHasHeight < 0.5) return 0.6 + 0.8 * seed;
  float t = clamp((height - uHeightRange.x) / max(uHeightRange.y - uHeightRange.x, 1e-3), 0.0, 1.0);
  return (0.55 + t) * (0.85 + 0.3 * seed);
}`;

// View units -> data units. A grid around the whole world wraps in x (its
// textures repeat). textureLod everywhere: some lookups sit in non-uniform
// control flow.
export const GLSL_VIEW = `
uniform vec4 uViewToData;
uniform float uGlobal;
vec2 toData(vec2 p) {
  vec2 d = uViewToData.xy + p * uViewToData.zw;
  if (uGlobal > 0.5) d.x = fract(d.x);
  return d;
}`;

// Clip position of a point in view units (needs uView: west, north, width
// and height of the view, in degrees).
// - Mercator, relative to the view centre (RTC): its clip position is
//   computed on the CPU in double precision and each point adds a small
//   offset. Plain float32 Mercator snaps to 1, 2, 4 px at zoom 16, 17, 18.
//   uMercator: world units per view unit in x, cubic of Mercator y per view
//   unit. uExactY: (1, centre y) where the cubic is not precise enough (far
//   zoomed out), so y is computed exactly.
// - Globe: MapLibre's projectTile, in Mercator 0..1. Only used zoomed out,
//   where float32 is precise enough.
export const GLSL_PROJECT = `
const float MAX_LAT = 85.051129;
float mercatorY(float lat) {
  float s = sin(radians(clamp(lat, -MAX_LAT, MAX_LAT)));
  return 0.5 - log((1.0 + s) / (1.0 - s)) / 12.566370614;
}
#ifdef PROJECT_TILE
uniform float uMercatorPerPx;
vec2 toMercator(vec2 p) {
  return vec2((uView.x + p.x * uView.z + 180.0) / 360.0, mercatorY(uView.y - p.y * uView.w));
}
vec4 projectView(vec2 p) {
  return projectTile(toMercator(p));
}
#else
uniform vec4 uCentreClip, uAxisX, uAxisY, uMercator;
uniform vec2 uExactY;
vec4 projectView(vec2 p) {
  vec2 c = p - 0.5;
  float wy = uExactY.x > 0.5
    ? mercatorY(uView.y - p.y * uView.w) - uExactY.y
    : c.y * (uMercator.y + c.y * (uMercator.z + c.y * uMercator.w));
  return uCentreClip + uAxisX * (uMercator.x * c.x) + uAxisY * wy;
}
#endif`;

// The colour scale over uRampRange: blended between its colours
// (rampColor), or the colour of the value's class, as the Canvas picks it
// (rampStep, core/ColorScale.ts getColorIndex).
export const GLSL_RAMP = `
uniform vec3 uRamp[${MAX_RAMP_COLORS}];
uniform int uRampSize;
uniform vec2 uRampRange;
float rampT(float value) {
  return clamp((value - uRampRange.x) / max(uRampRange.y - uRampRange.x, 1e-3), 0.0, 1.0);
}
vec3 rampColor(float value) {
  float x = rampT(value) * float(uRampSize - 1);
  int i = int(floor(x));
  int j = min(i + 1, uRampSize - 1);
  return mix(uRamp[i], uRamp[j], x - float(i));
}
vec3 rampStep(float value) {
  return uRamp[min(int(floor(rampT(value) * float(uRampSize))), uRampSize - 1)];
}`;

/**
 * Vertex shader on top of a MapLibre projection prelude (globe): the
 * `define` and `vertexShaderPrelude` of the custom layer render arguments.
 */
export const projectedVs = (define: string, prelude: string, body: string) => `#version 300 es
${define}
#define PROJECT_TILE
${GLSL_PRECISION}
${prelude}
${body}`;

/** Vertex shader drawn with our own Mercator (RTC) projection. */
export const mercatorVs = (body: string) => `#version 300 es
${GLSL_PRECISION}
${body}`;

// Density pass: every live point adds 1 to its cell of the view grid.
// Points in their last uFadeOut seconds do not count: they are on their way
// out. The seed is the fraction of w (its integer part is a marker).
export const DENSITY_VS = `#version 300 es
${GLSL_PRECISION}
uniform sampler2D uState;
uniform int uSide;
uniform float uLife, uFadeOut;
uniform vec4 uRemap;
void main() {
  vec4 s = texelFetch(uState, ivec2(gl_VertexID % uSide, gl_VertexID / uSide), 0);
  bool counts = s.x >= 0.0 && s.z < uLife * (0.5 + fract(s.w)) - uFadeOut;
  vec2 p = s.xy * uRemap.xy + uRemap.zw;
  gl_Position = counts ? vec4(p * 2.0 - 1.0, 0.0, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
  gl_PointSize = 1.0;
}`;

export const DENSITY_FS = `#version 300 es
precision highp float;
out vec4 o;
void main() {
  o = vec4(1.0, 0.0, 0.0, 0.0);
}`;

// Update pass: one texel per crest (x, y, age, w). Re-expresses it in the
// new view, drops the extra after zooming out, advects it, thins crowded
// cells and respawns the dead ones. w is the seed, plus 1 when the crest
// was born for the camera (in the area revealed) and plus 2 while it is
// leaving (dropped after a zoom out): both fade in LEAVE_FADE_S.
export const UPDATE_FS = `#version 300 es
${GLSL_PRECISION}
out vec4 o;
uniform sampler2D uState, uFieldA, uFieldB, uDensity;
uniform float uMix, uDt, uTime, uLife, uActive, uBaseSize, uSpeed, uPlaying;
// Expected live crests per density cell (0: nothing to compare with).
uniform float uDensityTarget;
uniform int uSide;
// Previous view -> this view: p * xy + zw keeps each crest on its spot of the map.
uniform vec4 uRemap;
// West, north, width and height of the view, in degrees.
uniform vec4 uView;
// View units per CSS pixel (y at the equator: times cos(latitude)).
uniform vec2 uPxToView;
${GLSL_HASH}
${GLSL_CREST_FACTOR}
${GLSL_VIEW}
${GLSL_REBALANCE}

const int SPAWN_TRIES = 8;
const float FADE_OUT = ${glslFloat(FADE_OUT_S)};
const float LEAVE = ${glslFloat(LEAVE_FADE_S)};

float validAt(vec2 p) {
  vec2 d = toData(p);
  if (d.y < 0.0 || d.y > 1.0 || (uGlobal < 0.5 && (d.x < 0.0 || d.x > 1.0))) return 0.0;
  return min(textureLod(uFieldA, d, 0.0).z, textureLod(uFieldB, d, 0.0).z);
}
float densityAt(vec2 p) { return textureLod(uDensity, p, 0.0).r; }
float lifeOf(float seed) { return uLife * (0.5 + seed); }
bool inView(vec2 p) { return all(greaterThanEqual(p, vec2(0.0))) && all(lessThanEqual(p, vec2(1.0))); }

void main() {
  ivec2 texel = ivec2(gl_FragCoord.xy);
  vec4 s = texelFetch(uState, texel, 0);
  // Beyond the active count: parked until the view needs more waves.
  if (float(texel.y * uSide + texel.x) >= uActive) {
    o = vec4(-1.0, -1.0, 0.0, fract(s.w));
    return;
  }

  float age = s.z;
  float seed = fract(s.w);
  bool leaving = s.w >= 2.0;
  bool alive = s.x >= 0.0;
  // Dead (new room in the view) or left out of view by the camera: born
  // again in the area just revealed, if any.
  bool reveal = !alive;
  vec2 p = s.xy;
  if (alive) {
    p = s.xy * uRemap.xy + uRemap.zw;
    reveal = !inView(p);
    age += uDt;
    vec2 d = toData(p);
    vec4 field = mix(textureLod(uFieldA, d, 0.0), textureLod(uFieldB, d, 0.0), uMix);
    float len = length(field.xy);
    // The vector gives the direction; bigger crests travel faster, as longer
    // swell does. View y grows south, so north (+v) moves y down.
    float speedPx = uBaseSize * crestFactor(seed, field.w) * uSpeed;
    float lat = uView.y - p.y * uView.w;
    vec2 pxToView = uPxToView * vec2(1.0, cos(radians(lat)));
    if (len > 1e-6) p += (field.xy / len) * vec2(1.0, -1.0) * speedPx * pxToView * uDt;
  }

  float life = lifeOf(seed);
  bool thinned = false;
  if (alive && inView(p) && age <= life && validAt(p) >= 0.5) {
    // Zoomed out: the share the view does not need leaves, on a short fade
    // from the opacity it has (paused, age stands still: it goes at once).
    float drop = h12(gl_FragCoord.yx + fract(uTime * vec2(0.5113, 0.2711)) * 419.0);
    if (!leaving && drop >= uKeep) {
      if (uPlaying > 0.5) {
        float alpha = smoothstep(0.0, 0.7, age) * (1.0 - smoothstep(life - FADE_OUT, life, age));
        o = vec4(p, life - LEAVE * alpha, seed + 2.0);
        return;
      }
      thinned = true;
      reveal = true;
    }
    // Over-crowded cell (where the flow converges): start the fade-out
    // early, with a chance that grows with the crowding.
    float crowding = uDensityTarget > 0.0 ? densityAt(p) / uDensityTarget : 0.0;
    if (!thinned && age < life - FADE_OUT && crowding > ${glslFloat(DENSITY_TOLERANCE)}) {
      float roll = h12(gl_FragCoord.xy + fract(uTime * vec2(0.3719, 0.7123)) * 613.0);
      if (uPlaying > 0.5) {
        if (roll < (1.0 - ${glslFloat(DENSITY_TOLERANCE)} / crowding) * (1.0 - exp(-${glslFloat(THIN_RATE)} * uDt))) age = life - FADE_OUT;
      } else {
        // Paused: age does not advance, so it cannot fade; move it instead.
        thinned = roll < (1.0 - ${glslFloat(DENSITY_TOLERANCE)} / crowding) * 0.1;
      }
    }
    if (!thinned) {
      o = vec4(p, age, s.w);
      return;
    }
  }

  // Respawn at a random sea point of the view (rejection sampling over the
  // validity flag, so no wave is born on land), preferring sparse cells:
  // accepted with probability (target / density)². In the area just
  // revealed when it applies (empty: no density check), the last tries
  // anywhere. In place of a crest dropped by a zoom out (frames ago): where
  // crests are missing, accepted with probability 1 - density / target, or
  // a share would go back into the old view.
  vec2 r = gl_FragCoord.xy + fract(uTime * vec2(0.6180339, 0.4142135)) * 997.0;
  bool revealed = reveal && revealedArea() > 1e-4;
  bool refill = leaving && !revealed;
  for (int i = 0; i < SPAWN_TRIES; i++) {
    vec2 q = r + float(i) * vec2(17.3, 5.9);
    vec2 candidate = vec2(h12(q), h12(q + 3.7));
    bool fresh = revealed && i < SPAWN_TRIES - 2;
    if (fresh) candidate = revealedPoint(candidate, h12(q + 7.1));
    float crowd = fresh ? 0.0 : densityAt(candidate);
    float roll = h12(q + 9.7);
    bool sparse = refill && i < SPAWN_TRIES - 2
      ? roll * uDensityTarget < uDensityTarget - crowd
      : roll * crowd * crowd <= uDensityTarget * uDensityTarget;
    if (validAt(candidate) >= 0.5 && sparse) {
      float newSeed = h12(r + 11.3);
      // Negative age = first spawn: start at that age so the first waves do not
      // pulse in sync. Paused: start visible, since age will not advance.
      float startAge = s.z < 0.0 ? min(-s.z, 0.8 * lifeOf(newSeed)) : (uPlaying > 0.5 ? 0.0 : 0.4 * lifeOf(newSeed));
      // Born for the camera, or in place of one dropped by it: fades in as
      // fast as the dropped ones fade out.
      bool arriving = (reveal || leaving) && s.z >= 0.0 && uPlaying > 0.5;
      o = vec4(candidate, startAge, newSeed + (arriving ? 1.0 : 0.0));
      return;
    }
  }
  o = vec4(-1.0, -1.0, min(s.z, 0.0), seed);
}`;

// Draw pass, body shared by both projections. projectCrest() returns the clip
// position of a crest and its screen direction of travel (device px).
const DRAW_VS_BODY = `
uniform sampler2D uState, uFieldA, uFieldB;
uniform int uSide;
uniform float uMix, uLife, uBaseSize, uPixelRatio;
uniform vec2 uViewport;
// West, north, width and height of the view, in degrees.
uniform vec4 uView;
out vec2 vLocal;
out float vSize;
out float vAlpha;
out float vAngle;
out float vSeed;
out float vValue;
${GLSL_CREST_FACTOR}
${GLSL_VIEW}
${GLSL_PROJECT}

#ifdef PROJECT_TILE
// Globe: the direction is a 2 px step ahead.
vec4 projectCrest(vec2 p, vec2 dir, out vec2 forward) {
  vec2 mercator = toMercator(p);
  vec4 centre = projectTile(mercator);
  vec4 next = projectTile(mercator + vec2(dir.x, -dir.y) * uMercatorPerPx * 2.0);
  forward = (next.xy / next.w - centre.xy / centre.w) * uViewport;
  return centre;
}
#else
vec4 projectCrest(vec2 p, vec2 dir, out vec2 forward) {
  vec4 centre = projectView(p);
  // Derivative of the projection along the ground direction (Mercator y
  // grows south). Exact with bearing and pitch.
  vec4 ahead = uAxisX * dir.x - uAxisY * dir.y;
  forward = (ahead.xy * centre.w - centre.xy * ahead.w) * uViewport;
  return centre;
}
#endif

void main() {
  vLocal = vec2(0.0);
  vSize = 1.0;
  vAlpha = 0.0;
  vAngle = 0.0;
  vSeed = 0.0;
  vValue = 0.0;
  vec4 s = texelFetch(uState, ivec2(gl_InstanceID % uSide, gl_InstanceID / uSide), 0);
  if (s.x < 0.0) {
    // Dead crest: outside the clip volume, nothing is rasterised.
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  vec2 data = toData(s.xy);
  vec4 field = mix(textureLod(uFieldA, data, 0.0), textureLod(uFieldB, data, 0.0), uMix);
  float len = length(field.xy);
  vec2 dir = len > 1e-6 ? field.xy / len : vec2(0.0, 1.0);
  vAngle = atan(dir.x, dir.y);
  float seed = fract(s.w);
  vSeed = seed;
  // Colour value: wave height when there is one, else speed (as the Canvas).
  vValue = uHasHeight > 0.5 && field.w > 0.0 ? field.w : len;

  float life = uLife * (0.5 + seed);
  float fadeIn = smoothstep(0.0, 0.7, s.z);
  float fadeOut = 1.0 - smoothstep(life - ${glslFloat(FADE_OUT_S)}, life, s.z);
  if (s.w >= 2.0) {
    // Leaving after a zoom out (UPDATE_FS): straight down from its opacity.
    fadeIn = 1.0;
    fadeOut = clamp((life - s.z) / ${glslFloat(LEAVE_FADE_S)}, 0.0, 1.0);
  } else if (s.w >= 1.0) {
    // Born in the area the camera revealed: in as fast.
    fadeIn = smoothstep(0.0, ${glslFloat(LEAVE_FADE_S)}, s.z);
  }
  vAlpha = fadeIn * fadeOut;
  // The crest builds up as it appears and settles as it fades.
  float size = uBaseSize * uPixelRatio * crestFactor(seed, field.w) * (0.7 + 0.3 * min(fadeIn, fadeOut));
  vSize = size;

  vec2 forward;
  vec4 centre = projectCrest(s.xy, dir, forward);
  forward = dot(forward, forward) > 0.0 ? normalize(forward) : vec2(0.0, 1.0);
  vec2 right = vec2(forward.y, -forward.x);

  // Quad in the crest frame (x across the crest, y forward), in device pixels.
  // It reaches further back than forward: the back of the wave trails behind.
  float pad = 2.0 * uPixelRatio;
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  vec2 local = vec2(
    mix(-0.5 * size - pad, 0.5 * size + pad, corner.x),
    mix(-0.48 * size - pad, 0.2 * size + pad, corner.y)
  );
  vLocal = local;
  vec2 offsetPx = right * local.x + forward * local.y;
  gl_Position = vec4(centre.xy + offsetPx * 2.0 / uViewport * centre.w, centre.z, centre.w);
}`;

/** Mercator (RTC) crest vertex shader. */
export const DRAW_VS_MERCATOR = mercatorVs(DRAW_VS_BODY);

/** Crest vertex shader on the globe (MapLibre projection prelude). */
export const drawVsProjected = (define: string, prelude: string) => projectedVs(define, prelude, DRAW_VS_BODY);

export const DRAW_FS = `#version 300 es
precision highp float;
in vec2 vLocal;
in float vSize;
in float vAlpha;
in float vAngle;
in float vSeed;
in float vValue;
uniform float uOpacity, uPixelRatio;
// 1: whitecaps and a lighter crest edge (crestFoam), 0: plain colour
uniform float uFoam;
// Line thickness at the middle, as a share of the crest width (crestThickness)
uniform float uThickness;
// 0 single colour, 1 by direction, 2 by the colour scale
uniform int uColorMode;
${GLSL_RAMP}
out vec4 o;

// Pastel hue by direction: core/crests.ts directionRgb.
vec3 hue(float h) {
  vec3 k = clamp(abs(fract(h + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
  return mix(vec3(1.0), k, 0.6);
}

// Antialiased band of the given width around d = 0.
float band(float d, float width, float aa) {
  return 1.0 - smoothstep(width * 0.5 - aa, width * 0.5 + aa, abs(d));
}

// Whitecaps: up to two streaks along the crest, inside it and pointed at both
// ends, so they never read as dots. Seeded: each wave keeps its own. Same
// layout as the Canvas crests (core/Windy.ts).
float whitecaps(float xn, float d, float thick, float aa, float seed) {
  float foam = 0.0;
  for (int i = 0; i < 2; i++) {
    float h = fract(seed * 7.31 + float(i) * 0.37);
    if (h < 0.35) continue;
    float halfLength = 0.22 + 0.2 * h;
    float centre = i == 0 ? -0.35 : 0.3;
    float lo = max(-0.8, centre - halfLength);
    float hi = min(0.8, centre + halfLength);
    float u = 2.0 * (xn - lo) / (hi - lo) - 1.0;
    float profile = sqrt(max(0.0, 1.0 - u * u)) * (1.0 - 0.4 * u * u);
    foam = max(foam, band(d, 0.55 * thick * profile, aa) * smoothstep(0.0, 0.3, profile));
  }
  return foam;
}

void main() {
  float xn = vLocal.x / (0.5 * vSize);
  float ax = abs(xn);
  if (ax > 1.0) discard;
  float sizeCss = vSize / uPixelRatio;
  float aa = 0.6 * uPixelRatio;

  // Crest line: ahead in the middle, bowed back at the ends, like a swell
  // crest seen from above. d > 0 is in front of it, d < 0 behind.
  float d = (vLocal.y - vSize * (0.12 - 0.2 * xn * xn)) / sqrt(1.0 + 0.64 * xn * xn);
  float taper = 1.0 - 0.75 * xn * xn;
  float ends = 1.0 - smoothstep(0.6, 1.0, ax);
  float thick = max(1.3 * uPixelRatio, uThickness * vSize) * taper;
  float crest = band(d, thick, aa) * ends;

  // More detail the bigger the wave: small ones stay a plain arc.
  float medium = smoothstep(9.0, 20.0, sizeCss);
  float big = smoothstep(14.0, 30.0, sizeCss);
  // Back of the wave: soft shade behind the crest.
  float back = d < 0.0 ? exp(d / (0.14 * vSize)) * ends * taper * 0.42 * medium : 0.0;
  // The next crest of the train, fainter and shorter.
  float second = band(d + 0.24 * vSize, thick * 0.7, aa) * (1.0 - smoothstep(0.35, 0.75, ax)) * 0.45 * big;
  // Whitecaps breaking the crest of the largest waves.
  float foam = big * whitecaps(xn, d, thick, aa, vSeed) * uFoam;

  vec3 base = uColorMode == 1 ? hue(vAngle / 6.2831853 + 0.5) : uColorMode == 2 ? rampColor(vValue) : uRamp[0];
  vec3 crestColor = mix(mix(base, vec3(1.0), 0.25 * uFoam), vec3(1.0), 0.8 * foam);
  float aBack = back * (1.0 - crest);
  float aSecond = second * (1.0 - crest);
  float alpha = clamp(crest + aBack + aSecond, 0.0, 1.0) * vAlpha * uOpacity;
  if (alpha < 0.004) discard;
  vec3 color = (crestColor * crest + base * 0.6 * aBack + base * aSecond) * vAlpha * uOpacity;
  o = vec4(color, alpha);
}`;
