import Particle from "./Particle";
import Vector from "./Vector";
import ColorScale from "./ColorScale";

export default class AnimationBucket {
  private buckets: Particle[][] = [];
  private colorScale: ColorScale;

  constructor(colorScale: ColorScale) {
    this.colorScale = colorScale;
    for (let i = 0; i < colorScale.size; i++) {
      this.buckets.push([]);
    }
  }

  clear() {
    this.buckets.forEach((bucket) => {
      bucket.length = 0;
    });
  }

  add(p: Particle, v: Vector) {
    // Determine which property to use for color scaling
    const variable = p.waveHeight || p.intensity;
    const index = this.colorScale.getColorIndex(variable);

    if (index < 0 || index >= this.buckets.length) {
      return;
    }

    // Store target position for drawing
    p.xt = p.x + v.u;
    p.yt = p.y + v.v;

    this.buckets[index].push(p);
  }

  draw(context2D: CanvasRenderingContext2D) {
    this.buckets.forEach((bucket, i) => {
      if (bucket.length > 0) {
        context2D.beginPath();
        context2D.strokeStyle = this.colorScale.colorAt(i);
        bucket.forEach((p) => {
          context2D.moveTo(p.x, p.y);
          context2D.lineTo(p.xt, p.yt);
          // Advance particle position
          p.x = p.xt;
          p.y = p.yt;
        });
        context2D.stroke();
      }
    });
  }

  getBuckets(): Particle[][] {
    return this.buckets;
  }
}
