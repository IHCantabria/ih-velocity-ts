// Rules of the particle trails (wind, currents: waveMode off) shared by the
// Canvas (core/Windy.ts) and the WebGL renderer, so the same options give the
// same look. The options count Canvas frames (`frameRate` per second); the
// WebGL renderer runs at the display rate and turns them into seconds.

import { VelocityData } from "./VelocityData";

export const TRAIL_DEFAULTS = {
  /** degrees per frame per unit of the data (m/s), times the zoom factor below */
  velocityScale: 0.01,
  /** frames a particle lives */
  particleAge: 64,
  /** particles per px² of the view */
  particleMultiplier: 1 / 300,
  /** px */
  lineWidth: 1,
  /** Canvas frames per second: the time unit of the options above */
  frameRate: 15,
  /** opacity a trail keeps from one frame to the next */
  fadeOpacity: 0.97,
};

/**
 * The Canvas strokes trails at this alpha, and its fade (destination-in)
 * runs with that alpha still set: a trail keeps fadeOpacity × 0.95 of its
 * opacity per frame, not fadeOpacity. That is the look apps already have.
 */
export const CANVAS_TRAIL_ALPHA = 0.95;

/** Opacity left where a trail is considered gone. */
export const TRAIL_END_ALPHA = 0.05;
/** Shortest and longest trail drawn by the WebGL renderer, in seconds. */
export const TRAIL_SECONDS = [0.3, 5];

/**
 * The speed grows with the view area (deg²) to this power: particles cover
 * more ground zoomed out.
 */
export const SPEED_AREA_EXPONENT = 0.35;

/**
 * Speed factor in degrees per second per unit of the data (longitude degrees
 * are then divided by cos(latitude)). As the Canvas: `velocityScale` per
 * frame, times the view area in square degrees to SPEED_AREA_EXPONENT.
 */
export const particleSpeed = (velocityScale: number, viewAreaDeg2: number, frameRate: number, exponent = SPEED_AREA_EXPONENT): number =>
  velocityScale * Math.pow(Math.max(0, viewAreaDeg2), exponent) * frameRate;

/** Mean life of a particle in seconds. */
export const particleLife = (particleAge: number, frameRate: number): number => particleAge / Math.max(1e-3, frameRate);

/** Particles over an area of `areaPx` px² of which `dataShare` has data. */
export const particleCount = (areaPx: number, dataShare: number, multiplier: number): number =>
  Math.max(0, Math.round(areaPx * dataShare * multiplier));

/**
 * Share of `particleMultiplier` used at a zoom, so the trails cover about as
 * much of the screen as with the whole data in view. The screen scale grows
 * with the view area to the power 0.5 and the speed only to
 * SPEED_AREA_EXPONENT: zoomed in, every trail is longer on screen, so there
 * are fewer of them. 1 with the whole data (or more) in view.
 */
export const zoomDensity = (viewAreaDeg2: number, dataAreaDeg2: number): number =>
  viewAreaDeg2 > 0 && dataAreaDeg2 > 0 ? Math.min(1, Math.pow(viewAreaDeg2 / dataAreaDeg2, 0.5 - SPEED_AREA_EXPONENT)) : 1;

// Web Mercator latitude limit: what a map can show of a grid.
const MAX_LATITUDE = 85.051129;

/** Area of the data grid in deg², within the latitudes a map shows. */
export const dataAreaDeg2 = (data: Pick<VelocityData, "nx" | "ny" | "dx" | "dy" | "la1">): number => {
  const north = Math.min(MAX_LATITUDE, data.la1 + data.dy / 2);
  const south = Math.max(-MAX_LATITUDE, data.la1 + data.dy / 2 - data.ny * data.dy);
  return Math.min(360, data.nx * data.dx) * Math.max(0, north - south);
};

/**
 * Opacity a trail keeps per second, as on the Canvas: fadeOpacity times the
 * alpha it strokes with (CANVAS_TRAIL_ALPHA; wave dashes: the opacity).
 */
export const fadePerSecond = (fadeOpacity: number, frameRate: number, strokeAlpha = CANVAS_TRAIL_ALPHA): number =>
  Math.pow(Math.min(1, Math.max(1e-6, fadeOpacity * strokeAlpha)), frameRate);

/** Seconds a trail takes to fade to TRAIL_END_ALPHA, within TRAIL_SECONDS. */
export const trailSeconds = (fadeOpacity: number, frameRate: number, strokeAlpha = CANVAS_TRAIL_ALPHA): number => {
  const [shortest, longest] = TRAIL_SECONDS;
  const perSecond = fadePerSecond(fadeOpacity, frameRate, strokeAlpha);
  if (perSecond >= 1) return longest;
  const seconds = Math.log(TRAIL_END_ALPHA) / Math.log(perSecond);
  return Math.min(longest, Math.max(shortest, seconds));
};

// ─── Wave dashes (waveMode, waveStyle "dashes") ────────────────────────────
// Trails too, drawn as a row of short parallel trails per wave, bowed
// forward in the middle. Same rules on the Canvas (core/Windy.ts) and the
// WebGL renderer (trailShaders.ts repeats waveDashCount and the bow).

/** Canvas defaults of wave dashes where they differ from the trails. */
export const WAVE_DASH_DEFAULTS = {
  velocityScale: 0.0045,
  particleAge: 200,
  particleMultiplier: 1 / 7000,
  fadeOpacity: 0.95,
  /** px between the parallel dashes of a wave (wavesParticlesSeparation) */
  separation: 3.5,
};

/** Dashes keep their speed on screen at every zoom: speed ∝ view area^0.5. */
export const DASH_SPEED_AREA_EXPONENT = 0.5;
/** Most dashes a wave can have. */
export const WAVE_DASH_MAX = 14;
/** How far forward (px) the middle dash of a wave sits... */
export const WAVE_DASH_BOW_PX = 7;
/** ...falling to none this many dashes away from the middle (cosine). */
export const WAVE_DASH_BOW_REACH = 3.5;

/** Parallel dashes of a wave by its height in m (0 without height data). */
export const waveDashCount = (height: number): number => {
  const steps = [0.5, 0.7, 1, 1.5, 2, 2.5, 3, 4, 10, 20, 30];
  const counts = [4, 5, 6, 7, 8, 9, 10, 10, 11, 12, 13];
  const i = steps.findIndex((step) => height < step);
  return i < 0 ? WAVE_DASH_MAX : counts[i];
};

/** Offsets of the dashes of a wave across it, in dash separations. */
export const waveDashOffsets = (count: number): number[] => Array.from({ length: count }, (_, i) => i - (count - 1) / 2);

/** How far forward (px) a dash sits, `offset` separations from the middle. */
export const waveDashBow = (offset: number): number =>
  WAVE_DASH_BOW_PX * Math.cos((Math.abs(offset) / WAVE_DASH_BOW_REACH) * (Math.PI / 2));
