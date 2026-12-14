export type Rgb = [number, number, number];

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

const fromHex = (hex: string): Rgb | null => {
  const digits = hex.slice(1);
  if (/^[0-9a-f]{3,4}$/.test(digits)) {
    return [0, 1, 2].map((i) => parseInt(digits[i] + digits[i], 16) / 255) as Rgb;
  }
  if (/^[0-9a-f]{6}([0-9a-f]{2})?$/.test(digits)) {
    return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16) / 255) as Rgb;
  }
  return null;
};

const fromRgbFunction = (css: string): Rgb | null => {
  const match = /^rgba?\(([^)]*)\)$/.exec(css);
  if (!match) return null;
  const parts = match[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3);
  if (parts.length < 3) return null;
  const values = parts.map((part) => (part.slice(-1) === "%" ? parseFloat(part) / 100 : parseFloat(part) / 255));
  return values.every((value) => isFinite(value)) ? (values.map(clamp01) as Rgb) : null;
};

// Any other CSS colour (names, hsl()...): let the browser normalise it.
const fromBrowser = (css: string): Rgb | null => {
  if (typeof document === "undefined") return null;
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return null;
  context.fillStyle = "#000000";
  context.fillStyle = css;
  const normalised = String(context.fillStyle).toLowerCase();
  return fromHex(normalised) || fromRgbFunction(normalised);
};

/** CSS colour -> rgb in 0..1 (alpha ignored). Unknown colours give white. */
export const parseColor = (css: string): Rgb => {
  const value = String(css).trim().toLowerCase();
  return (value[0] === "#" ? fromHex(value) : fromRgbFunction(value)) || fromBrowser(value) || [1, 1, 1];
};

/**
 * Up to `max` colours of a scale as a flat rgb array of `max` entries (for a
 * shader uniform) and how many are set. An empty scale is white.
 */
export const colorRamp = (scale: string[], max: number): { rgb: Float32Array; size: number } => {
  const colors = (scale && scale.length ? scale : ["#ffffff"]).slice(0, max);
  const rgb = new Float32Array(max * 3);
  colors.forEach((css, i) => rgb.set(parseColor(css), i * 3));
  return { rgb, size: colors.length };
};
