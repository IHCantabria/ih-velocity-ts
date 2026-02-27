import Vector from "./Vector";
import Grid from "./Grid";
import ColorScale from "./ColorScale";
import Particle from "./Particle";
import AnimationBucket from "./AnimationBucket";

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
}

export interface MapInterface {
  unproject(x: number, y: number): { lng: number; lat: number };
  project(lng: number, lat: number): { x: number; y: number };
  getAreaAdjustment(): number; // Replacement for the mapArea logic
}

export default class Windy {
  private grid: Grid | null = null;
  private canvas: HTMLCanvasElement;
  private context: CanvasRenderingContext2D;
  private colorScale!: ColorScale;
  private options: Required<WindyOptions>;
  
  private particles: Particle[] = [];
  private animationBucket: AnimationBucket | null = null;
  private animationLoop: number | null = null;
  private lastFrameTime: number = 0;
  private frameTime: number;

  private map: MapInterface;

  constructor(options: WindyOptions, map: MapInterface) {
    this.canvas = options.canvas;
    const ctx = this.canvas.getContext("2d");
    if (!ctx) throw new Error("Could not get canvas context");
    this.context = ctx;
    this.map = map;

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
      velocityScale: options.velocityScale || 0.01,
      particleAge: options.particleAge || 64,
      particleMultiplier: options.particleMultiplier || 1 / 300,
      particleLineWidth: options.particleLineWidth || 1,
      frameRate: options.frameRate || 15,
      opacity: options.opacity !== undefined ? options.opacity : 0.97,
      waveMode: options.waveMode || false,
      wavesParticlesSeparation: options.wavesParticlesSeparation || 3.5,
      fadeOpacity: options.fadeOpacity || (options.waveMode ? 0.95 : 0.97),
    };

    if (this.options.waveMode) {
        this.options.particleAge = options.particleAge || 200;
        this.options.particleMultiplier = options.particleMultiplier || 1 / 7000;
        if (options.velocityScale === undefined) {
            this.options.velocityScale = 0.0045;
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
    }
    this.frameTime = 1000 / this.options.frameRate;
  }

  public setData(data: any[]) {
    let uData: any = null;
    let vData: any = null;
    let waveHeight: any = null;
    const grid: Vector[] = [];

    data.forEach((record) => {
      const key = `${record.header.parameterCategory},${record.header.parameterNumber}`;
      switch (key) {
        case "1,2":
        case "2,2":
          uData = record;
          break;
        case "1,3":
        case "2,3":
          vData = record;
          break;
        default:
          waveHeight = record;
      }
    });

    if (!uData || !vData) {
      console.warn("Data are not in correct format");
      return;
    }

    uData.data.forEach((u: number, index: number) => {
      const wh = waveHeight !== null ? waveHeight.data[index] : undefined;
      grid.push(new Vector(u, vData.data[index], wh));
    });

    this.grid = new Grid(
      grid,
      uData.header.la1,
      uData.header.lo1,
      uData.header.dy,
      uData.header.dx,
      uData.header.ny,
      uData.header.nx
    );

    // Auto color range if not provided
    if (this.options.minVelocity === 0 && this.options.maxVelocity === 10 && this.grid) {
       const [min, max] = this.grid.valueRange;
       this.colorScale.setMinMax(min, max);
    }
  }

  public start() {
    if (!this.grid) return;

    this.animationBucket = new AnimationBucket(this.colorScale);
    this.particles = [];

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

    const now = Date.now();
    const delta = now - this.lastFrameTime;

    if (delta > this.frameTime) {
      this.lastFrameTime = now - (delta % this.frameTime);
      this.evolve();
      this.draw();
    }
  }

  private evolve() {
    if (!this.animationBucket || !this.grid) return;

    this.animationBucket.clear();
    this.particles.forEach((p) => {
      p.grow();
      if (p.isDead) {
        this.resetParticle(p);
      }
      
      const lngLat = this.map.unproject(p.x, p.y);
      const wind = this.grid!.get(lngLat.lng, lngLat.lat);
      p.intensity = wind.intensity;
      p.waveHeight = wind.waveHeight || 0;

      const areaAdjustment = this.map.getAreaAdjustment();
      const velocityScale = this.options.waveMode
        ? this.options.velocityScale * Math.pow(areaAdjustment, 0.5)
        : this.options.velocityScale * Math.pow(areaAdjustment, 0.35);

      this.distort(lngLat.lng, lngLat.lat, p.x, p.y, velocityScale, wind);
      this.animationBucket!.add(p, wind);
    });
  }

  private draw() {
    if (this.options.waveMode) {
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

          const numWaveParticles = this.calculateWaveParticles(p.waveHeight);
          const offsets = this.generateOffsets(numWaveParticles);
          const SEPARATION = this.options.wavesParticlesSeparation;
          const maxOffset = 3.5;

          offsets.forEach((offset) => {
            const shiftX = perpX * offset * SEPARATION;
            const shiftY = perpY * offset * SEPARATION;
            const vOff = 7 * Math.cos((Math.abs(offset) / maxOffset) * (Math.PI / 2));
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

  private getParticleCount(): number {
    const isMobile = /android|blackberry|iemobile|ipad|iphone|ipod|opera mini|webos/i.test(navigator.userAgent);
    const particleReduction = isMobile ? (Math.pow(window.devicePixelRatio, 1 / 3) || 1.6) : 1;
    return Math.round(this.canvas.width * this.canvas.height * this.options.particleMultiplier) * particleReduction;
  }

  private getRandomParticle(): Particle {
    const x = Math.round(Math.random() * this.canvas.width);
    const y = Math.round(Math.random() * this.canvas.height);
    return new Particle(x, y, this.options.particleAge);
  }

  private resetParticle(p: Particle) {
    p.reset(
        Math.round(Math.random() * this.canvas.width),
        Math.round(Math.random() * this.canvas.height)
    );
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

  private calculateWaveParticles(waveHeight: number): number {
    if (waveHeight < 0.5) return 4;
    if (waveHeight < 0.7) return 5;
    if (waveHeight < 1) return 6;
    if (waveHeight < 1.5) return 7;
    if (waveHeight < 2) return 8;
    if (waveHeight < 2.5) return 9;
    if (waveHeight < 3) return 10;
    if (waveHeight < 4) return 10;
    if (waveHeight < 10) return 11;
    if (waveHeight < 20) return 12;
    if (waveHeight < 30) return 13;
    return 14;
  }

  private generateOffsets(count: number): number[] {
    const numDivisions = (count - 1) / 2;
    const offsets = [];
    for (let i = -numDivisions; i <= numDivisions; i++) {
      offsets.push(i);
    }
    return offsets;
  }

  public interpolate(lng: number, lat: number): Vector | null {
    if (!this.grid) return null;
    return this.grid.get(lng, lat);
  }
}
