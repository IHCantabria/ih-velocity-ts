// GLSL (WebGL2) of the particle trails (wind, currents). Coordinates and the
// shared pieces are described in shaders.ts.
//
// Each particle has a head, its state texel (x, y, age, w), and up to
// TRAIL_POINTS older points in a history texture array, one layer per write,
// filled as a ring buffer. A point stores (x, y, w, colour value) in the
// view units of the frame it was written in; the CPU sends, per layer, how
// that view maps onto the current one and how old the layer is. A trail is
// drawn as one quad per segment between consecutive points of the same life
// (same w), joined with miters so neighbouring quads share their edge.

import { WAVE_DASH_BOW_PX, WAVE_DASH_BOW_REACH, WAVE_DASH_MAX } from "../core/trails";
import {
  DENSITY_TOLERANCE,
  GLSL_HASH,
  GLSL_PRECISION,
  GLSL_PROJECT,
  GLSL_RAMP,
  GLSL_REBALANCE,
  GLSL_VIEW,
  glslFloat,
  mercatorVs,
  projectedVs,
  THIN_RATE,
} from "./shaders";

/** Points kept per trail behind the head: layers of the history texture. */
export const TRAIL_POINTS = 32;
/**
 * Life numbers before they repeat (integer part of w): at one new life per
 * frame at most, far longer than any trail lasts. Small enough to leave the
 * seed (fraction of w) 14 bits in float32.
 */
export const TRAIL_LIVES = 1024;
/** Cut of a particle never dropped, in seconds: beyond any trail. */
export const TRAIL_NOT_CUT = 1000;

// The data at a point, blending current and next; colour value as the Canvas
// picks it: wave height when there is one, else speed.
const GLSL_FIELD = `
uniform sampler2D uFieldA, uFieldB;
uniform float uMix, uHasHeight;
vec4 fieldAt(vec2 p) {
  vec2 d = toData(p);
  return mix(textureLod(uFieldA, d, 0.0), textureLod(uFieldB, d, 0.0), uMix);
}
float colorValueOf(vec4 field) {
  return uHasHeight > 0.5 && field.w > 0.0 ? field.w : length(field.xy);
}`;

// Update pass: one texel per particle (x, y, age, w), into two targets:
// the state and its cut (below). Re-expresses it in the new view, drops the
// extra after zooming out, moves it with the data, thins crowded cells and
// respawns the dead ones. x < 0: dead (-1: respawns next, WAITING: when its
// life ends).
// w = life number (mod TRAIL_LIVES) + seed: each new life has its own w, so
// its trail never joins the one before (a seed alone can come out again).
// Cut: seconds since the particle was dropped by a zoom out; history points
// older than that are not drawn, so the trails of the dropped go with them.
export const TRAIL_UPDATE_FS = `#version 300 es
${GLSL_PRECISION}
layout(location = 0) out vec4 o;
layout(location = 1) out vec4 oCut;
uniform sampler2D uState, uCut, uDensity;
uniform float uDt, uTime, uLife, uActive, uSpeed, uPlaying;
// Expected live particles per density cell (0: nothing to compare with).
uniform float uDensityTarget;
uniform int uSide;
// Previous view -> this view: p * xy + zw keeps each particle on its spot of the map.
uniform vec4 uRemap;
// West, north, width and height of the view, in degrees.
uniform vec4 uView;
${GLSL_HASH}
${GLSL_VIEW}
${GLSL_FIELD}
${GLSL_REBALANCE}

const int SPAWN_TRIES = 8;

float validAt(vec2 p) {
  vec2 d = toData(p);
  if (d.y < 0.0 || d.y > 1.0 || (uGlobal < 0.5 && (d.x < 0.0 || d.x > 1.0))) return 0.0;
  return min(textureLod(uFieldA, d, 0.0).z, textureLod(uFieldB, d, 0.0).z);
}
float densityAt(vec2 p) { return textureLod(uDensity, p, 0.0).r; }
float lifeOf(float w) { return uLife * (0.5 + fract(w)); }
float nextLife(float w, float seed) { return mod(floor(w) + 1.0, ${glslFloat(TRAIL_LIVES)}) + seed; }
bool inView(vec2 p) { return all(greaterThanEqual(p, vec2(0.0))) && all(lessThanEqual(p, vec2(1.0))); }

// x = WAITING: the particle left the view or the data on its own, and stays
// dead until its life ends, as on the Canvas (where it goes on unseen).
// Respawning it at once would start a new trail every time a fast flow
// crosses the screen: far more trails than the Canvas draws.
const float WAITING = -2.0;

void main() {
  ivec2 texel = ivec2(gl_FragCoord.xy);
  vec4 s = texelFetch(uState, texel, 0);
  oCut = vec4(min(texelFetch(uCut, texel, 0).r + uDt, ${glslFloat(TRAIL_NOT_CUT)}), 0.0, 0.0, 0.0);
  // Beyond the active count: parked until the view needs more particles.
  if (float(texel.y * uSide + texel.x) >= uActive) {
    o = vec4(-1.0, -1.0, 0.0, s.w);
    return;
  }

  float age = s.z;
  float w = s.w;
  float life = lifeOf(w);
  // Dead (new room in the view) or left out of view by the camera: born
  // again in the area just revealed, if any.
  bool reveal = s.x > -1.5 && s.x < 0.0;
  if (s.x < -1.5) {
    age += uDt;
    if (age <= life) {
      o = vec4(WAITING, WAITING, age, w);
      return;
    }
  } else if (s.x >= 0.0) {
    vec2 p = s.xy * uRemap.xy + uRemap.zw;
    float drop = h12(gl_FragCoord.yx + fract(uTime * vec2(0.5113, 0.2711)) * 419.0);
    if (!inView(p)) {
      reveal = true;
    } else if (drop >= uKeep) {
      // Zoomed out: the share the view does not need goes, trail included.
      reveal = true;
      oCut.x = 0.0;
    } else {
      age += uDt;
      // uSpeed degrees per second per unit of the data, as the Canvas moves
      // them: longitude stretched by 1 / cos(latitude). View y grows south.
      vec4 field = fieldAt(p);
      float lat = uView.y - p.y * uView.w;
      float k = max(cos(radians(lat)), 0.01);
      p += vec2(field.x / (k * uView.z), -field.y / uView.w) * uSpeed * uDt;
      if (age <= life) {
        if (!inView(p) || validAt(p) < 0.5) {
          o = vec4(WAITING, WAITING, age, w);
          return;
        }
        // Over-crowded cell (where the flow converges): die early, with a
        // chance that grows with the crowding. Its trail stays and fades as
        // any other. Only beyond chance: a few particles per cell (sparse
        // layers) vary a lot from cell to cell.
        float density = densityAt(p);
        float limit = max(${glslFloat(DENSITY_TOLERANCE)} * uDensityTarget, uDensityTarget + max(3.0 * sqrt(uDensityTarget), 1.5));
        float roll = h12(gl_FragCoord.xy + fract(uTime * vec2(0.3719, 0.7123)) * 613.0);
        bool thinned = uPlaying > 0.5 && uDensityTarget > 0.0 && density > limit
          && roll < (1.0 - limit / density) * (1.0 - exp(-${glslFloat(THIN_RATE)} * uDt));
        if (!thinned) {
          o = vec4(p, age, w);
          return;
        }
      }
    }
  }

  // Respawn at a random point of the view with data (rejection sampling over
  // the validity flag: currents are not born on land), preferring sparse
  // cells: accepted with probability (target / density)². In the area just
  // revealed when it applies (empty: no density check), the last tries
  // anywhere.
  vec2 r = gl_FragCoord.xy + fract(uTime * vec2(0.6180339, 0.4142135)) * 997.0;
  bool revealed = reveal && revealedArea() > 1e-4;
  for (int i = 0; i < SPAWN_TRIES; i++) {
    vec2 q = r + float(i) * vec2(17.3, 5.9);
    vec2 candidate = vec2(h12(q), h12(q + 3.7));
    bool fresh = revealed && i < SPAWN_TRIES - 2;
    if (fresh) candidate = revealedPoint(candidate, h12(q + 7.1));
    float crowd = fresh ? 0.0 : densityAt(candidate);
    if (validAt(candidate) >= 0.5 && h12(q + 9.7) * crowd * crowd <= uDensityTarget * uDensityTarget) {
      float next = nextLife(w, h12(r + 11.3));
      // Negative age = first spawn: start at that age, so the first particles
      // do not all die together. Born for the camera: at a random age too,
      // or the ones kept (mid-life) would die first and empty their area.
      float startAge = s.z < 0.0 ? min(-s.z, 0.8 * lifeOf(next)) : (reveal ? h12(r + 5.3) * 0.8 * lifeOf(next) : 0.0);
      o = vec4(candidate, startAge, next);
      return;
    }
  }
  o = vec4(-1.0, -1.0, min(s.z, 0.0), w);
}`;

// History pass: the new head of every particle into one layer of the history
// (x, y, w, colour value); dead particles leave a break (w -1).
export const TRAIL_HISTORY_FS = `#version 300 es
${GLSL_PRECISION}
out vec4 o;
uniform sampler2D uState;
${GLSL_VIEW}
${GLSL_FIELD}
void main() {
  vec4 s = texelFetch(uState, ivec2(gl_FragCoord.xy), 0);
  o = s.x < 0.0 ? vec4(-1.0, -1.0, -1.0, 0.0) : vec4(s.xy, s.w, colorValueOf(fieldAt(s.xy)));
}`;

// Draw pass, body shared by both projections: one instanced quad per
// segment of a trail (instance = particle + segment), and for wave dashes
// one per parallel copy too (instance = copy + particle + segment).
const TRAIL_DRAW_VS_BODY = `
precision highp sampler2DArray;
uniform sampler2D uState, uCut;
uniform sampler2DArray uHistory;
uniform int uSide, uDrawn, uHead;
// Wave dashes: copies drawn per trail (most a wave can have; 0: plain
// trails) and CSS px between them.
uniform int uDashCopies;
uniform float uDashSeparation;
uniform float uPixelRatio, uLineWidth, uFadePerSecond, uFadeEnd, uOpacity;
uniform vec2 uViewport;
// West, north, width and height of the view, in degrees.
uniform vec4 uView;
// Per history layer: its view -> this view (p * xy + zw), and its age in
// seconds (-1: not written yet).
uniform vec4 uLayerRemap[${TRAIL_POINTS}];
uniform float uLayerAge[${TRAIL_POINTS}];
// 0 single colour, 2 by the colour scale
uniform int uColorMode;
out vec4 vColor;
out float vAcross;
out float vHalfWidth;
${GLSL_VIEW}
${GLSL_FIELD}
${GLSL_RAMP}
${GLSL_PROJECT}

const int POINTS = ${TRAIL_POINTS};
const vec4 HIDDEN = vec4(2.0, 2.0, 2.0, 1.0);
// Seconds since this particle was dropped by a zoom out (TRAIL_UPDATE_FS):
// older points belong to the trail that went with it.
float cutAge;

struct Point {
  vec2 p;
  float w;
  float value;
  float age;
  bool valid;
};

// Point n of a trail: 0 is the head, 1..POINTS the history, newest first.
Point pointAt(ivec2 texel, int n) {
  Point t;
  if (n == 0) {
    vec4 s = texelFetch(uState, texel, 0);
    t.p = s.xy;
    t.w = s.w;
    t.age = 0.0;
    t.valid = s.x >= 0.0;
    t.value = t.valid ? colorValueOf(fieldAt(s.xy)) : 0.0;
    return t;
  }
  int layer = (uHead - n + 1 + POINTS) % POINTS;
  vec4 h = texelFetch(uHistory, ivec3(texel, layer), 0);
  vec4 remap = uLayerRemap[layer];
  t.p = h.xy * remap.xy + remap.zw;
  t.w = h.z;
  t.value = h.w;
  t.age = uLayerAge[layer];
  // 1 ms of slack: layer ages come from the CPU, the cut adds up on the GPU.
  t.valid = t.age >= 0.0 && h.x >= 0.0 && t.age <= cutAge + 1e-3;
  return t;
}

vec2 toScreen(vec4 clip) {
  return clip.xy / clip.w * uViewport * 0.5;
}

// Parallel dashes of a wave by its height (core/trails.ts waveDashCount).
int waveDashCount(float height) {
  if (height < 0.5) return 4;
  if (height < 0.7) return 5;
  if (height < 1.0) return 6;
  if (height < 1.5) return 7;
  if (height < 2.0) return 8;
  if (height < 2.5) return 9;
  if (height < 4.0) return 10;
  if (height < 10.0) return 11;
  if (height < 20.0) return 12;
  if (height < 30.0) return 13;
  return ${WAVE_DASH_MAX};
}

void main() {
  vColor = vec4(0.0);
  vAcross = 0.0;
  vHalfWidth = 1.0;
  int perCopy = uDrawn * POINTS;
  int copy = gl_InstanceID / perCopy;
  int instance = gl_InstanceID - copy * perCopy;
  int particle = instance % uDrawn;
  // Oldest segments first, so the newer ones are drawn over them.
  int j = POINTS - 1 - instance / uDrawn;
  ivec2 texel = ivec2(particle % uSide, particle / uSide);
  cutAge = texelFetch(uCut, texel, 0).r;
  bool atEnd = gl_VertexID >= 2;
  float side = (gl_VertexID & 1) == 1 ? 1.0 : -1.0;

  // Segment from point j (newer) to j + 1 (older), both of the same life.
  Point a = pointAt(texel, j);
  Point b = pointAt(texel, j + 1);
  if (!a.valid || !b.valid || a.w != b.w || a.age >= uFadeEnd) {
    gl_Position = HIDDEN;
    return;
  }
  // Wave dashes, as the Canvas draws them: the trail repeated side by side,
  // as many times as the wave height asks (the colour value is the height
  // when the data has one), the middle ones ahead, so each wave is a bow.
  float across = 0.0;
  float ahead = 0.0;
  if (uDashCopies > 0) {
    int count = waveDashCount(uHasHeight > 0.5 ? a.value : 0.0);
    if (copy >= count) {
      gl_Position = HIDDEN;
      return;
    }
    float offset = float(copy) - 0.5 * float(count - 1);
    across = offset * uDashSeparation;
    ahead = ${glslFloat(WAVE_DASH_BOW_PX)} * cos(abs(offset) / ${glslFloat(WAVE_DASH_BOW_REACH)} * 1.5707963);
  }
  vec4 clipA = projectView(a.p);
  vec4 clipB = projectView(b.p);
  if (clipA.w <= 0.0 || clipB.w <= 0.0) {
    gl_Position = HIDDEN;
    return;
  }
  vec2 screenA = toScreen(clipA);
  vec2 screenB = toScreen(clipB);
  float segmentLength = length(screenB - screenA);
  if (segmentLength < 1e-3) {
    gl_Position = HIDDEN;
    return;
  }
  vec2 dir = (screenB - screenA) / segmentLength;

  // Miter with the neighbouring segment at this end, computed alike by both
  // segments: their quads share the edge, no gap and no joint drawn twice.
  vec2 other = dir;
  int n = atEnd ? j + 2 : j - 1;
  if (n >= 0 && n <= POINTS) {
    Point c = pointAt(texel, n);
    if (c.valid && c.w == a.w) {
      vec4 clipC = projectView(c.p);
      if (clipC.w > 0.0) {
        vec2 d = atEnd ? toScreen(clipC) - screenB : screenA - toScreen(clipC);
        float l = length(d);
        if (l > 1e-3) other = d / l;
      }
    }
  }
  vec2 tangent = dir + other;
  tangent = dot(tangent, tangent) > 1e-6 ? normalize(tangent) : dir;
  vec2 normal = vec2(-tangent.y, tangent.x);
  float miter = 1.0 / max(dot(normal, vec2(-dir.y, dir.x)), 0.5);

  // Device px; one more px on each side for the antialiased edge.
  float widthPx = uLineWidth * uPixelRatio;
  float halfWidth = 0.5 * max(widthPx, 1.0);
  float reach = halfWidth + 1.0;
  // (No ?: on structs in GLSL ES.)
  float age = a.age;
  float value = a.value;
  vec4 clip = clipA;
  if (atEnd) {
    age = b.age;
    value = b.value;
    clip = clipB;
  }
  // The tangent points back along the trail: ahead is against it.
  vec2 offsetPx = normal * side * reach * miter + (normal * across - tangent * ahead) * uPixelRatio;
  gl_Position = vec4(clip.xy + offsetPx * 2.0 / uViewport * clip.w, clip.z, clip.w);
  vAcross = side * reach;
  vHalfWidth = halfWidth;

  // Fades as the Canvas trail does (fadeOpacity per frame), and to nothing
  // before the oldest point. Thinner than a pixel: fainter instead.
  float alpha = pow(uFadePerSecond, age) * (1.0 - smoothstep(0.7 * uFadeEnd, uFadeEnd, age));
  alpha *= uOpacity * min(widthPx, 1.0);
  // A class of the colour scale per value, as the Canvas trails.
  vec3 color = uColorMode == 2 ? rampStep(value) : uRamp[0];
  vColor = vec4(color * alpha, alpha);
}`;

/** Mercator (RTC) trail vertex shader. */
export const TRAIL_DRAW_VS_MERCATOR = mercatorVs(TRAIL_DRAW_VS_BODY);

/** Trail vertex shader on the globe (MapLibre projection prelude). */
export const trailDrawVsProjected = (define: string, prelude: string) => projectedVs(define, prelude, TRAIL_DRAW_VS_BODY);

export const TRAIL_DRAW_FS = `#version 300 es
precision highp float;
in vec4 vColor;
in float vAcross;
in float vHalfWidth;
out vec4 o;
void main() {
  // Antialiased edge: how much of the pixel the line covers.
  float coverage = clamp(vHalfWidth + 0.5 - abs(vAcross), 0.0, 1.0);
  o = vColor * coverage;
  if (o.a < 0.003) discard;
}`;
