import Vector from "./Vector";
import ColorScale from "./ColorScale";
import Particle from "./Particle";
import AnimationBucket from "./AnimationBucket";
import { hasSea, parseVelocityData, sampleVelocity, sameGrid, VelocityData, VelocityRecord } from "./VelocityData";
import {
  CREST_DEFAULTS,
  CrestColorMode,
  crestCount,
  crestFactor,
  crestThicknessPx,
  DIRECTION_COLOR_STEPS,
  directionStep,
  directionStepColor,
} from "./crests";
import {
  DASH_SPEED_AREA_EXPONENT,
  dataAreaDeg2,
  SPEED_AREA_EXPONENT,
  TRAIL_DEFAULTS,
  WAVE_DASH_DEFAULTS,
  waveDashBow,
  waveDashCount,
  waveDashOffsets,
  zoomDensity,
} from "./trails";

export interface WindyOptions {
  canvas: HTMLCanvasElement;
  data?: any[];
  colorScale?: string[];
  maxVelocity?: number;
  minVelocity?: number;
  velocityScale?: number;
  particleAge?: number;
  particleMultiplier?: number;
  particleLineWidth?: number;
  frameRate?: number;
  opacity?: number;
  waveMode?: boolean;
  wavesParticlesSeparation?: number;
  fadeOpacity?: number;
  /** Wave mode look: "dashes" (parallel strokes) or "crests" (shaped crests). */
  waveStyle?: "dashes" | "crests";
  /** Crests: width in px of a mid-height crest. */
  crestSize?: number;
  /** Crests: wave heights mapped from the smallest to the biggest crest. */
  crestHeightRange?: number[];
  /** Crests: distance between crests, in crest widths (smaller = denser). */
  crestSpacing?: number;
  /** Crests: crest widths travelled per second (bigger crests go faster). */
  crestSpeed?: number;
  /** Crests: mean life in seconds (each lives 0.5–1.5 times this). */
  crestLife?: number;
  /** Crests: "scale" (colorScale by wave height or speed) or "direction" (hue). */
  crestColorMode?: CrestColorMode;
  /** Crests: white whitecaps on big crests (off for dark crests on light maps). */
  crestFoam?: boolean;
  /** Crests: line thickness at the middle, as a share of the crest width. */
  crestThickness?: number;
}

type CrestFrame = { x: number; y: number; fx: number; fy: number; size: number };

type CrestGroup = {
  colorIndex: number;
  level: number;
  back: Path2D;
  second: Path2D;
  crest: Path2D;
  foam: Path2D;
};

// Crests are batched by colour and by fade level (one fill per batch).
const CREST_ALPHA_LEVELS = 8;
const CREST_STEPS = 8;
const CREST_SPAWN_TRIES = 8;
const CREST_SEA_SAMPLES = 200;
// Detail appears with size (px): back of the wave, next crest, foam.
const CREST_BACK_MIN_PX = 12;
const CREST_SECOND_MIN_PX = 20;
const CREST_FOAM_MIN_PX = 24;
const CREST_FOAM_COLOR = "rgb(255,255,255)";
// Whitecaps: up to two streaks along the crest, inside it and pointed at both
// ends, so they never read as dots. Centres across the crest (half-widths).
const CREST_FOAM_CENTRES = [-0.35, 0.3];
const CREST_FOAM_WIDTH = 0.55;
const CREST_FOAM_ALPHA = 0.8;
// Longest step a crest takes, in frames: no jump after a stall.
const CREST_MAX_STEP_FRAMES = 3;
const DIRECTION_COLORS = Array.from({ length: DIRECTION_COLOR_STEPS }, (_, step) => directionStepColor(step));

const smoothstep = (edge0: number, edge1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

// Half-width profile of a crest band: pointed ends.
const crestTaper = (u: number) => Math.sqrt(Math.max(0, 1 - u * u)) * (1 - 0.4 * u * u);

/** Point of a crest frame: xn across (half-widths), along forward (px). */
const crestPoint = (frame: CrestFrame, xn: number, along: number): [number, number] => [
  frame.x - frame.fy * xn * (frame.size / 2) + frame.fx * along,
  frame.y + frame.fx * xn * (frame.size / 2) + frame.fy * along,
];

/**
 * Adds a curved band to a path: x across the crest (from..to, in half-widths),
 * centre "ahead" of the particle (in crest widths), bowed back at the ends like
 * a swell crest seen from above. Pointed at both ends.
 */
const addCrestBand = (path: Path2D, frame: CrestFrame, ahead: number, from: number, to: number, width: number) => {
  for (let side = 0; side < 2; side++) {
    for (let k = 0; k <= CREST_STEPS; k++) {
      const i = side === 0 ? k : CREST_STEPS - k;
      const xn = from + ((to - from) * i) / CREST_STEPS;
      const centre = frame.size * (ahead - 0.2 * xn * xn);
      const offset = (width / 2) * crestTaper((2 * i) / CREST_STEPS - 1) * (side === 0 ? 1 : -1);
      const [px, py] = crestPoint(frame, xn, centre + offset);
      if (side === 0 && k === 0) path.moveTo(px, py);
      else path.lineTo(px, py);
    }
  }
  path.closePath();
};

export interface MapInterface {
  unproject(x: number, y: number): { lng: number; lat: number };
  project(lng: number, lat: number): { x: number; y: number };
  getAreaAdjustment(): number; // Replacement for the mapArea logic
}

export default class Windy {
  private data: VelocityData | null = null;
  // Next data set on the same grid, blended in by `blend` (0..1).
  private next: VelocityData | null = null;
  private blend = 0;
  private playing = true;
  // Paused: one frame is drawn, then the canvas is left as it is.
  private pausedFrameDrawn = false;
  private canvas: HTMLCanvasElement;
  private context: CanvasRenderingContext2D;
  private colorScale!: ColorScale;
  private options: Required<WindyOptions>;

  private particles: Particle[] = [];
  private animationBucket: AnimationBucket | null = null;
  private animationLoop: number | null = null;
  private lastFrameTime: number = 0;
  private frameTime: number;
  private hasHeight: boolean = false;

  private map: MapInterface;

  constructor(options: WindyOptions, map: MapInterface) {
    this.canvas = options.canvas;
    const ctx = this.canvas.getContext("2d");
    if (!ctx) throw new Error("Could not get canvas context");
    this.context = ctx;
    this.map = map;
    const crests = !!options.waveMode && options.waveStyle === "crests";

    this.options = {
      canvas: options.canvas,
      data: options.data || [],
      colorScale: options.colorScale || [
        "rgb(36,104, 180)", "rgb(60,157, 194)", "rgb(128,205,193 )",
        "rgb(151,218,168 )", "rgb(198,231,181)", "rgb(238,247,217)",
        "rgb(255,238,159)", "rgb(252,217,125)", "rgb(255,182,100)",
        "rgb(252,150,75)", "rgb(250,112,52)", "rgb(245,64,32)",
        "rgb(237,45,28)", "rgb(220,24,32)", "rgb(180,0,35)",
      ],
      maxVelocity: options.maxVelocity || 10,
      minVelocity: options.minVelocity || 0,
      // Wind and currents: shared with the WebGL trails (core/trails.ts).
      velocityScale: options.velocityScale || TRAIL_DEFAULTS.velocityScale,
      particleAge: options.particleAge || TRAIL_DEFAULTS.particleAge,
      particleMultiplier: options.particleMultiplier || TRAIL_DEFAULTS.particleMultiplier,
      particleLineWidth: options.particleLineWidth || TRAIL_DEFAULTS.lineWidth,
      frameRate: options.frameRate || (crests ? CREST_DEFAULTS.frameRate : TRAIL_DEFAULTS.frameRate),
      opacity: options.opacity !== undefined ? options.opacity : 0.97,
      waveMode: options.waveMode || false,
      wavesParticlesSeparation: options.wavesParticlesSeparation || WAVE_DASH_DEFAULTS.separation,
      fadeOpacity: options.fadeOpacity || (options.waveMode ? WAVE_DASH_DEFAULTS.fadeOpacity : TRAIL_DEFAULTS.fadeOpacity),
      waveStyle: options.waveStyle || "dashes",
      crestSize: options.crestSize || CREST_DEFAULTS.size,
      crestHeightRange: options.crestHeightRange || CREST_DEFAULTS.heightRange,
      crestSpacing: options.crestSpacing || CREST_DEFAULTS.spacing,
      crestSpeed: options.crestSpeed || CREST_DEFAULTS.speed,
      crestLife: options.crestLife || CREST_DEFAULTS.life,
      crestColorMode: options.crestColorMode || "scale",
      crestFoam: options.crestFoam !== undefined ? options.crestFoam : CREST_DEFAULTS.foam,
      crestThickness: options.crestThickness || CREST_DEFAULTS.thickness,
    };

    if (this.options.waveMode) {
        this.options.particleAge = options.particleAge || WAVE_DASH_DEFAULTS.particleAge;
        this.options.particleMultiplier = options.particleMultiplier || WAVE_DASH_DEFAULTS.particleMultiplier;
        if (options.velocityScale === undefined) {
            this.options.velocityScale = WAVE_DASH_DEFAULTS.velocityScale;
        }
    }

    this.frameTime = 1000 / this.options.frameRate;
    this.initColorScale();

    if (this.options.data.length > 0) {
      this.setData(this.options.data);
    }
  }

  private initColorScale() {
    this.colorScale = new ColorScale(
      this.options.minVelocity,
      this.options.maxVelocity,
      this.options.colorScale
    );
  }

  public setOptions(options: Partial<WindyOptions>) {
    this.options = { ...this.options, ...options };
    if (options.minVelocity !== undefined || options.maxVelocity !== undefined || options.colorScale !== undefined) {
        this.initColorScale();
        this.autoColorRange();
    }
    this.frameTime = 1000 / this.options.frameRate;
    this.pausedFrameDrawn = false;
  }

  /** grib2json records; `next` (same grid) is blended in by `blend`, 0..1. */
  public setData(data: VelocityRecord[], next: VelocityRecord[] | null = null, blend = 0) {
    const current = parseVelocityData(data);
    if (!current) return;
    this.setVelocityData(current, next ? parseVelocityData(next) : null, blend);
  }

  /** Same as setData, with data already parsed (shared with other renderers). */
  public setVelocityData(current: VelocityData, next: VelocityData | null = null, blend = 0) {
    this.data = current;
    this.next = next && sameGrid(current, next) ? next : null;
    this.blend = blend;
    this.hasHeight = current.hasHeight;
    this.pausedFrameDrawn = false;
    this.autoColorRange();
  }

  public setBlend(blend: number) {
    this.blend = blend;
    this.pausedFrameDrawn = false;
  }

  /** Paused, particles keep their place and age (the canvas keeps its image). */
  public setPlaying(on: boolean) {
    this.playing = on;
    this.pausedFrameDrawn = false;
  }

  public get particleCount(): number {
    return this.particles.length;
  }

  // Auto color range if not provided
  private autoColorRange() {
    if (this.data && this.options.minVelocity === 0 && this.options.maxVelocity === 10) {
      const [min, max] = this.data.grid.valueRange;
      this.colorScale.setMinMax(min, max);
    }
  }

  public start() {
    if (!this.data) return;

    this.animationBucket = new AnimationBucket(this.colorScale);
    this.particles = [];
    this.pausedFrameDrawn = false;

    const count = this.getParticleCount();
    for (let i = 0; i < count; i++) {
        this.particles.push(this.getRandomParticle());
    }

    this.lastFrameTime = Date.now();
    this.animate();
  }

  public stop() {
    if (this.animationLoop) {
      cancelAnimationFrame(this.animationLoop);
      this.animationLoop = null;
    }
    this.particles = [];
    if (this.animationBucket) {
      this.animationBucket.clear();
    }
  }

  private animate() {
    this.animationLoop = requestAnimationFrame(() => this.animate());
    if (!this.playing && this.pausedFrameDrawn) return;

    const now = Date.now();
    const delta = now - this.lastFrameTime;

    if (delta > this.frameTime) {
      this.lastFrameTime = now - (delta % this.frameTime);
      // Trails cannot be frozen mid-fade: paused, they just stop.
      if (!this.playing && !this.crestMode) return;
      this.evolve(Math.min(delta, CREST_MAX_STEP_FRAMES * this.frameTime) / 1000);
      this.draw();
      if (!this.playing) this.pausedFrameDrawn = true;
    }
  }

  private fieldAt(lng: number, lat: number): Vector {
    return sampleVelocity(this.data as VelocityData, this.next, this.blend, lng, lat);
  }

  private seaAt(lng: number, lat: number): boolean {
    return hasSea(this.data as VelocityData, this.next, lng, lat);
  }

  private evolve(dt: number) {
    if (!this.animationBucket || !this.data) return;

    this.animationBucket.clear();
    const crests = this.crestMode;
    const moving = this.playing;
    const areaAdjustment = this.map.getAreaAdjustment();
    const velocityScale = this.options.waveMode
      ? this.options.velocityScale * Math.pow(areaAdjustment, DASH_SPEED_AREA_EXPONENT)
      : this.options.velocityScale * Math.pow(areaAdjustment, SPEED_AREA_EXPONENT);

    this.particles.forEach((p) => {
      if (moving) {
        p.grow();
        if (p.isDead) {
          this.resetParticle(p);
        }
      }

      const lngLat = this.map.unproject(p.x, p.y);
      // Crests never sit on land: back to a random sea point.
      if (crests && !this.seaAt(lngLat.lng, lngLat.lat)) {
        if (moving) this.resetParticle(p);
        return;
      }
      const wind = this.fieldAt(lngLat.lng, lngLat.lat);
      p.intensity = wind.intensity;
      p.waveHeight = wind.waveHeight || 0;
      p.angle = Math.atan2(wind.u, wind.v);

      if (crests) {
        this.crestStep(p, lngLat.lng, lngLat.lat, wind, dt);
      } else {
        this.distort(lngLat.lng, lngLat.lat, p.x, p.y, velocityScale, wind);
      }
      this.animationBucket!.add(p, wind);
    });
  }

  /**
   * Crests: the vector gives the direction (projected on screen); the step is
   * crestSpeed crest widths per second, bigger crests faster, as longer swell.
   */
  private crestStep(p: Particle, lng: number, lat: number, wind: Vector, dt: number) {
    this.distort(lng, lat, p.x, p.y, 1, wind);
    const mag = Math.hypot(wind.u, wind.v);
    const step = mag ? (this.options.crestSize * this.crestFactor(p) * this.options.crestSpeed * dt) / mag : 0;
    wind.u *= step;
    wind.v *= step;
  }

  private draw() {
    if (this.crestMode) {
      this.drawCrests();
    } else if (this.options.waveMode) {
      this.drawWaves();
    } else {
      this.drawWind();
    }
  }

  private drawWind() {
    this.context.globalCompositeOperation = "destination-in";
    this.context.fillStyle = `rgba(0, 0, 0, ${this.options.fadeOpacity})`;
    this.context.fillRect(0, 0, this.canvas.width, this.canvas.height);
    this.context.globalCompositeOperation = "lighter";
    this.context.globalAlpha = 0.95;
    this.context.lineWidth = this.options.particleLineWidth;
    this.animationBucket?.draw(this.context);
  }

  private drawWaves() {
    const g = this.context;
    g.globalCompositeOperation = "destination-in";
    g.fillStyle = `rgba(0, 0, 0, ${this.options.fadeOpacity})`;
    g.fillRect(0, 0, this.canvas.width, this.canvas.height);
    g.globalCompositeOperation = "lighter";
    g.globalAlpha = this.options.opacity;
    g.lineWidth = this.options.particleLineWidth;

    this.animationBucket?.getBuckets().forEach((bucket, i) => {
      if (bucket.length > 0) {
        g.beginPath();
        g.strokeStyle = this.colorScale.colorAt(i);
        bucket.forEach((p) => {
          const dx = p.xt - p.x;
          const dy = p.yt - p.y;
          const mag = Math.hypot(dx, dy);
          const perpX = mag ? -dy / mag : 0;
          const perpY = mag ? dx / mag : 0;
          const normX = mag ? dx / mag : 0;
          const normY = mag ? dy / mag : 0;

          const offsets = waveDashOffsets(waveDashCount(p.waveHeight));
          const SEPARATION = this.options.wavesParticlesSeparation;

          offsets.forEach((offset) => {
            const shiftX = perpX * offset * SEPARATION;
            const shiftY = perpY * offset * SEPARATION;
            const vOff = waveDashBow(offset);
            const startX = p.x + shiftX + normX * vOff;
            const startY = p.y + shiftY + normY * vOff;
            const endX = p.xt + shiftX + normX * vOff;
            const endY = p.yt + shiftY + normY * vOff;

            g.moveTo(startX, startY);
            g.lineTo(endX, endY);
          });

          p.x = p.xt;
          p.y = p.yt;
        });
        g.stroke();
      }
    });
  }

  /**
   * Crests: one shaped crest per particle (no trails), sized by wave height,
   * fading in and out over its life. Small crests are a plain arc; bigger
   * ones add the back of the wave, the next crest and foam.
   */
  private drawCrests() {
    const g = this.context;
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);

    const byDirection = this.options.crestColorMode === "direction";
    const groups = new Map<number, CrestGroup>();
    this.animationBucket?.getBuckets().forEach((bucket, scaleIndex) => {
      bucket.forEach((p) => {
        const dx = p.xt - p.x;
        const dy = p.yt - p.y;
        const mag = Math.hypot(dx, dy);
        // Paused: drawn where it is, facing where it would go.
        if (this.playing) {
          p.x = p.xt;
          p.y = p.yt;
        }
        if (!mag) return;

        const life = p.age / p.maxAge;
        const fade = smoothstep(0, 0.12, life) * (1 - smoothstep(0.8, 1, life));
        const level = Math.round(fade * CREST_ALPHA_LEVELS);
        if (!level) return;
        const colorIndex = byDirection ? directionStep(p.angle) : scaleIndex;
        const key = colorIndex * (CREST_ALPHA_LEVELS + 1) + level;
        let group = groups.get(key);
        if (!group) {
          group = { colorIndex, level, back: new Path2D(), second: new Path2D(), crest: new Path2D(), foam: new Path2D() };
          groups.set(key, group);
        }
        // The crest builds up as it appears and settles as it fades.
        const size = this.options.crestSize * this.crestFactor(p) * (0.7 + 0.3 * fade);
        this.addCrest(group, { x: p.x, y: p.y, fx: dx / mag, fy: dy / mag, size }, p.seed);
      });
    });

    groups.forEach((group) => {
      const alpha = (group.level / CREST_ALPHA_LEVELS) * this.options.opacity;
      g.fillStyle = byDirection ? DIRECTION_COLORS[group.colorIndex] : this.colorScale.colorAt(group.colorIndex);
      g.globalAlpha = alpha * 0.28;
      g.fill(group.back);
      g.globalAlpha = alpha * 0.5;
      g.fill(group.second);
      g.globalAlpha = alpha;
      g.fill(group.crest);
      g.fillStyle = CREST_FOAM_COLOR;
      g.globalAlpha = alpha * CREST_FOAM_ALPHA;
      g.fill(group.foam);
    });
    g.globalAlpha = 1;
  }

  private addCrest(group: CrestGroup, frame: CrestFrame, seed: number) {
    const { size } = frame;
    const thick = crestThicknessPx(size, this.options.crestThickness || CREST_DEFAULTS.thickness);
    if (size >= CREST_BACK_MIN_PX) addCrestBand(group.back, frame, -0.03, -0.9, 0.9, 0.3 * size);
    if (size >= CREST_SECOND_MIN_PX) addCrestBand(group.second, frame, -0.12, -0.7, 0.7, thick * 0.7);
    addCrestBand(group.crest, frame, 0.12, -1, 1, thick);
    if (size < CREST_FOAM_MIN_PX || !this.options.crestFoam) return;
    CREST_FOAM_CENTRES.forEach((centre, i) => {
      // Seeded: each crest keeps its own whitecaps.
      const hash = (seed * 7.31 + i * 0.37) % 1;
      if (hash < 0.35) return;
      const halfLength = 0.22 + 0.2 * hash;
      const from = Math.max(-0.8, centre - halfLength);
      const to = Math.min(0.8, centre + halfLength);
      addCrestBand(group.foam, frame, 0.12, from, to, thick * CREST_FOAM_WIDTH);
    });
  }

  private get crestMode(): boolean {
    return this.options.waveMode && this.options.waveStyle === "crests";
  }

  /** Crest size (and speed) factor: wave height when there is one, else random. */
  private crestFactor(p: Particle): number {
    return crestFactor(p.seed, this.hasHeight ? p.waveHeight : null, this.options.crestHeightRange);
  }

  /** Share of the canvas over cells with data, so crests only fill the sea. */
  private seaShare(): number {
    if (!this.data) return 0;
    let sea = 0;
    for (let i = 0; i < CREST_SEA_SAMPLES; i++) {
      const lngLat = this.map.unproject(Math.random() * this.canvas.width, Math.random() * this.canvas.height);
      if (this.seaAt(lngLat.lng, lngLat.lat)) sea++;
    }
    return sea / CREST_SEA_SAMPLES;
  }

  private getParticleCount(): number {
    const area = this.canvas.width * this.canvas.height;
    // Crests: one per (size × spacing)² of sea, as the WebGL renderer.
    if (this.crestMode) return crestCount(area, this.seaShare(), this.options.crestSize, this.options.crestSpacing);
    const isMobile = /android|blackberry|iemobile|ipad|iphone|ipod|opera mini|webos/i.test(navigator.userAgent);
    const particleReduction = isMobile ? (Math.pow(window.devicePixelRatio, 1 / 3) || 1.6) : 1;
    // Trails: fewer zoomed in, so they cover the screen alike at every zoom
    // (dashes keep their length on screen: they need no such thing).
    const zoom = this.options.waveMode || !this.data ? 1 : zoomDensity(this.map.getAreaAdjustment(), dataAreaDeg2(this.data));
    return Math.round(area * this.options.particleMultiplier * zoom) * particleReduction;
  }

  /** Random canvas point; crests retry until they land on a cell with data. */
  private randomPosition(): [number, number] {
    const pick = (): [number, number] => [
      Math.round(Math.random() * this.canvas.width),
      Math.round(Math.random() * this.canvas.height),
    ];
    if (!this.crestMode || !this.data) return pick();
    for (let i = 0; i < CREST_SPAWN_TRIES; i++) {
      const point = pick();
      const lngLat = this.map.unproject(point[0], point[1]);
      if (this.seaAt(lngLat.lng, lngLat.lat)) return point;
    }
    return pick();
  }

  /** Crests live 0.5-1.5 times crestLife, so they do not fade in sync. */
  private setLifetime(p: Particle) {
    if (!this.crestMode) return;
    const frames = this.options.crestLife * this.options.frameRate;
    p.maxAge = Math.max(1, Math.round(frames * (0.5 + p.seed)));
  }

  private getRandomParticle(): Particle {
    const [x, y] = this.randomPosition();
    const p = new Particle(x, y, this.options.particleAge);
    this.setLifetime(p);
    p.age = Math.floor(Math.random() * p.maxAge);
    return p;
  }

  private resetParticle(p: Particle) {
    const [x, y] = this.randomPosition();
    p.reset(x, y);
    this.setLifetime(p);
  }

  private distort(λ: number, φ: number, x: number, y: number, scale: number, wind: Vector) {
    const τ = 2 * Math.PI;
    const H = 5;
    const hλ = λ < 0 ? H : -H;
    const hφ = φ < 0 ? H : -H;

    const pλ = this.map.project(λ + hλ, φ);
    const pφ = this.map.project(λ, φ + hφ);

    const k = Math.cos((φ / 360) * τ);
    const d = [
        (pλ.x - x) / hλ / k,
        (pλ.y - y) / hλ / k,
        (pφ.x - x) / hφ,
        (pφ.y - y) / hφ,
    ];

    const u = wind.u * scale;
    const v = wind.v * scale;

    wind.u = d[0] * u + d[2] * v;
    wind.v = d[1] * u + d[3] * v;
  }

  public interpolate(lng: number, lat: number): Vector | null {
    if (!this.data) return null;
    return this.fieldAt(lng, lat);
  }
}
