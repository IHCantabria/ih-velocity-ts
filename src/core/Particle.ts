export default class Particle {
  public x: number;
  public y: number;
  public xt: number;
  public yt: number;
  public age: number;
  public maxAge: number;
  public intensity: number;
  public waveHeight: number;

  constructor(x: number, y: number, maxAge: number) {
    this.x = x;
    this.y = y;
    this.xt = x;
    this.yt = y;
    this.age = Math.floor(Math.random() * maxAge);
    this.maxAge = maxAge;
    this.intensity = 0;
    this.waveHeight = 0;
  }

  reset(x: number, y: number) {
    this.x = x;
    this.y = y;
    this.xt = x;
    this.yt = y;
    this.age = 0;
  }

  get isDead(): boolean {
    return this.age > this.maxAge;
  }

  grow() {
    this.age++;
  }
}
