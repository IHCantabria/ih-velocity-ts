export default class Particle {
  public x: number;
  public y: number;
  public xt: number;
  public yt: number;
  public age: number;
  public maxAge: number;
  public intensity: number;
  public waveHeight: number;
  /** Random 0..1 per life: size, lifetime and foam of a crest. */
  public seed: number;
  /** Direction of travel, radians clockwise from north (crest colours). */
  public angle: number;

  constructor(x: number, y: number, maxAge: number) {
    this.x = x;
    this.y = y;
    this.xt = x;
    this.yt = y;
    this.age = Math.floor(Math.random() * maxAge);
    this.maxAge = maxAge;
    this.intensity = 0;
    this.waveHeight = 0;
    this.seed = Math.random();
    this.angle = 0;
  }

  reset(x: number, y: number) {
    this.x = x;
    this.y = y;
    this.xt = x;
    this.yt = y;
    this.age = 0;
    this.seed = Math.random();
  }

  get isDead(): boolean {
    return this.age > this.maxAge;
  }

  grow() {
    this.age++;
  }
}
