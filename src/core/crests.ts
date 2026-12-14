// Rules shared by the Canvas and the WebGL crests, so both renderers look and
// behave alike. The WebGL shaders repeat crestFactor and directionRgb in GLSL:
// keep them in step.

/** Width in px of a mid-height crest: fixed, or by zoom level. */
export type CrestSizeOption = number | ((zoom: number) => number);

export type CrestColorMode = "scale" | "direction";

export const CREST_DEFAULTS = {
  /** px of a mid-height crest */
  size: 18,
  /** distance between crests, in crest widths (smaller = denser) */
  spacing: 1.9,
  /** crest widths travelled per second */
  speed: 1.5,
  /** mean life of a crest, in seconds (each lives 0.5–1.5 times this) */
  life: 7,
  /** wave heights mapped from the smallest to the biggest crest, in m */
  heightRange: [0, 3] as number[],
  /** Canvas frames per second in crest mode */
  frameRate: 60,
  /** whitecaps on big crests and a lighter crest edge: meant for light crests on dark maps */
  foam: true,
  /** thickness of the crest line at its middle, as a share of the crest width (never under 1.3 px) */
  thickness: 0.085,
};

/** Crest line thickness in px at its middle, for a crest `size` px wide. */
export const crestThicknessPx = (size: number, thickness: number): number => Math.max(1.3, thickness * size);

export const resolveCrestSize = (option: CrestSizeOption | undefined, zoom: number): number => {
  const size = typeof option === "function" ? option(zoom) : option;
  return typeof size === "number" && size > 0 ? size : CREST_DEFAULTS.size;
};

/**
 * Size (and speed) factor of a crest: by wave height between `heightRange`
 * when the data has it, else random. `seed` is random 0..1 per crest life.
 */
export const crestFactor = (seed: number, height: number | null, heightRange: number[]): number => {
  if (height === null || !isFinite(height)) return 0.6 + 0.8 * seed;
  const [low, high] = heightRange;
  const t = Math.min(1, Math.max(0, (height - low) / (high - low || 1)));
  return (0.55 + t) * (0.85 + 0.3 * seed);
};

/** Crests that cover an area of `areaPx` px² of which `seaShare` is sea. */
export const crestCount = (areaPx: number, seaShare: number, size: number, spacing: number): number => {
  const cell = Math.max(1e-3, size * spacing);
  return Math.max(0, Math.round((areaPx * seaShare) / (cell * cell)));
};

/**
 * Pastel colour (rgb 0..1) for a direction of travel, in radians clockwise
 * from north, as `atan2(east, north)` gives it. Same as `hue()` in the shader.
 */
export const directionRgb = (angle: number): [number, number, number] => {
  const h = angle / (2 * Math.PI) + 0.5;
  const channel = (offset: number) => {
    const f = h + offset - Math.floor(h + offset);
    const k = Math.min(1, Math.max(0, Math.abs(f * 6 - 3) - 1));
    return 0.4 + 0.6 * k;
  };
  return [channel(0), channel(2 / 3), channel(1 / 3)];
};

/** Direction colours are batched in this many steps on the Canvas. */
export const DIRECTION_COLOR_STEPS = 24;

export const directionStep = (angle: number): number => {
  const turn = angle / (2 * Math.PI) + 0.5;
  const step = Math.round((turn - Math.floor(turn)) * DIRECTION_COLOR_STEPS);
  return step % DIRECTION_COLOR_STEPS;
};

export const directionStepColor = (step: number): string => {
  const angle = (step / DIRECTION_COLOR_STEPS - 0.5) * 2 * Math.PI;
  const [r, g, b] = directionRgb(angle);
  return `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`;
};
