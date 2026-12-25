import { noiseCategory } from '../map/services/noise-level';
import { SOUND_MS, levelAt } from './sound';

/** Lighter than on the map: they glow on a night background. */
const GLOW = { quiet: '#4ade80', moderate: '#facc15', loud: '#fb923c', intense: '#f87171' };
const SILENT = '#31538f', HALF_KM = 6.5, DEEP_KM = 6, PATH_KM = 2.3, STEP_S = 1 / 60, KEPT = 180;
/** The aircraft crosses the picture in seconds: the sound is made faster by as much, so it trails as far behind as the real one. */
const HURRY = 16;
/** Height of the loudest dots, in km. */
const RISE = 1.5;
const STATIONS = [{ side: -.78, z: 1.2 }, { side: .04, z: 1.7 }, { side: .74, z: 1 }];

/** A landscape of dots that the noise of an aircraft lifts and colours. It flies alone, or where the pointer is. */
export class FlyOver {
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly past: { x: number; y: number }[] = [];
  private at = { x: -HALF_KM, y: .95 };
  private aim: { x: number; y: number } | null = null;
  private way = 1;
  private frame = 0;
  private steps = 0;
  private before = 0;
  private owed = 0;
  private w = 0;
  private h = 0;

  constructor(private readonly canvas: HTMLCanvasElement) { this.ctx = canvas.getContext('2d'); }

  resize(): void {
    const { clientWidth: w, clientHeight: h } = this.canvas, dots = Math.min(devicePixelRatio || 1, 2);
    [this.w, this.h] = [w, h];
    [this.canvas.width, this.canvas.height] = [w * dots, h * dots];
    this.ctx?.setTransform(dots, 0, 0, dots, 0, 0);
    this.draw();
  }

  /** Part of the picture, 0 to 1; null when the pointer leaves. */
  lead(to: { x: number; y: number } | null): void {
    this.aim = to && { x: (to.x * 2 - 1) * this.half(PATH_KM), y: Math.max(.2, Math.min(1.7, 2.1 - to.y * 2.3)) };
  }

  play(): void {
    if (this.frame || !this.ctx) return;
    this.before = performance.now();
    const next = (now: number) => {
      this.owed = Math.min(this.owed + (now - this.before) / 1000, .1);
      this.before = now;
      for (; this.owed >= STEP_S; this.owed -= STEP_S) this.step();
      this.draw();
      this.frame = requestAnimationFrame(next);
    };
    this.frame = requestAnimationFrame(next);
  }
  pause(): void { cancelAnimationFrame(this.frame); this.frame = 0; }

  /** One picture, for those who asked for no motion. */
  still(): void { for (let i = 0; i < 330; i++) this.step(); this.draw(); }

  private step(): void {
    this.steps++;
    const from = this.at.x;
    if (this.aim) {
      this.at.x += (this.aim.x - this.at.x) * .045;
      this.at.y += (this.aim.y - this.at.y) * .06;
      if (Math.abs(this.at.x - from) > .008) this.way = Math.sign(this.at.x - from);
    } else {
      this.way = 1;
      this.at.x += .02;
      this.at.y += (.95 - (this.at.x + this.half(PATH_KM)) * .055 - this.at.y) * .03;
      if (this.at.x > this.half(PATH_KM) + 1.5) { this.at = { x: -this.half(PATH_KM) - 1.5, y: .95 }; this.past.length = 0; }
    }
    this.past.unshift({ ...this.at });
    if (this.past.length > KEPT) this.past.length = KEPT;
  }

  /** What is heard there now left the aircraft a little earlier: its level, and where in the wave it is. Null: nothing has arrived yet. */
  private heard(x: number, z: number): { level: number; wave: number } | null {
    const far = (p: { x: number; y: number }) => Math.hypot(p.x - x, p.y, z - PATH_KM) * 1000;
    const ago = far(this.at) / SOUND_MS / HURRY / STEP_S, then = this.past[Math.round(ago)];
    return then ? { level: levelAt(far(then), 'departure'), wave: Math.sin((this.steps - ago) * .42) } : null;
  }

  /** Pixels of a kilometre at this depth. */
  private sizeAt(z: number): number { return Math.max(this.w, this.h * 1.6) * .62 / (z + 4.2); }
  /** Kilometres seen on each side of the middle. */
  private half(z: number): number { return Math.min(HALF_KM, this.w / 2 / this.sizeAt(z)); }

  private place(x: number, y: number, z: number): [number, number, number] {
    const size = this.sizeAt(z), sky = this.h - (this.w < 700 ? 110 : 50) - 2.3 * this.sizeAt(0);   // the nearest dots are just above the words
    return [this.w / 2 + x * size, sky + (2.3 - y) * size, size];
  }

  private draw(): void {
    const c = this.ctx;
    if (!c || !this.w) return;
    c.clearRect(0, 0, this.w, this.h);
    const across = this.w < 700 ? 64 : 118, deep = 30;
    for (let row = deep; row >= 0; row--) {
      const z = row / deep * DEEP_KM;
      for (let i = 0; i <= across; i++) {
        const x = (i / across * 2 - 1) * (HALF_KM + z * .9), sound = this.heard(x, z), level = sound?.level ?? null;
        const lift = level === null ? 0 : Math.max(0, level - 48) / 48, wave = sound ? sound.wave * lift : 0;
        const [px, py, size] = this.place(x, lift * lift * RISE + wave * .13, z);
        if (px < -4 || px > this.w + 4) continue;
        const side = size * (.013 + lift * .024 + wave * .014);
        c.globalAlpha = level === null || level < 48 ? .55 : Math.min(1, .55 + lift + wave * .5);
        c.fillStyle = level === null || level < 48 ? SILENT : GLOW[noiseCategory(level)];
        c.fillRect(px - side / 2, py - side / 2, side, side);
      }
    }
    c.globalAlpha = 1;
    this.drawStations(c);
    this.drawAircraft(c);
  }

  private drawStations(c: CanvasRenderingContext2D): void {
    c.font = '700 13px "Segoe UI", system-ui, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (const s of STATIONS) {
      const at = s.side * this.half(s.z), level = this.heard(at, s.z)?.level ?? null, lift = level === null ? 0 : Math.max(0, level - 48) / 48;
      const [x, foot] = this.place(at, 0, s.z), y = this.place(at, lift * lift * RISE + .28, s.z)[1];
      const colour = level === null ? '#94a3b8' : GLOW[noiseCategory(level)];
      c.strokeStyle = colour; c.lineWidth = 1.5;
      c.beginPath(); c.moveTo(x, foot); c.lineTo(x, y); c.stroke();
      c.fillStyle = colour;
      c.beginPath(); c.roundRect(x - 31, y - 12, 62, 24, 12); c.fill();
      c.fillStyle = '#0b1530';
      c.fillText(level === null ? '–' : `${Math.round(level)} dB`, x, y + .5);
    }
  }

  private drawAircraft(c: CanvasRenderingContext2D): void {
    const [x, y, size] = this.place(this.at.x, this.at.y, PATH_KM), ground = this.place(this.at.x, 0, PATH_KM)[1];
    c.strokeStyle = 'rgba(191, 219, 254, .45)'; c.lineWidth = 1; c.setLineDash([3, 5]);
    c.beginPath(); c.moveTo(x, y + 8); c.lineTo(x, ground); c.stroke(); c.setLineDash([]);
    this.past.forEach((p, i) => {
      if (i % 3 || i < 8) return;
      const [tx, ty] = this.place(p.x, p.y, PATH_KM);
      c.globalAlpha = .5 * (1 - i / KEPT); c.fillStyle = '#bfdbfe'; c.fillRect(tx - 1, ty - 1, 2, 2);
    });
    c.globalAlpha = 1;
    c.save();
    c.translate(x, y); c.scale(this.way * size / 105, size / 105); c.rotate(this.aim ? 0 : .05);
    c.fillStyle = '#fff';
    c.beginPath();   // from the side: body, fin, wing, tail
    c.moveTo(38, 1); c.quadraticCurveTo(33, -6, 22, -6); c.lineTo(-24, -6); c.lineTo(-37, -20); c.lineTo(-43, -20); c.lineTo(-38, -3); c.quadraticCurveTo(-20, 6, 0, 6); c.lineTo(28, 6); c.quadraticCurveTo(37, 5, 38, 1); c.fill();
    c.fillStyle = '#93c5fd';
    c.beginPath(); c.moveTo(9, 1); c.lineTo(-14, 13); c.lineTo(-20, 13); c.lineTo(-7, 1); c.fill();
    c.beginPath(); c.moveTo(-28, -3); c.lineTo(-41, 2); c.lineTo(-45, 2); c.lineTo(-37, -4); c.fill();
    c.fillStyle = '#1d4ed8'; c.beginPath(); c.roundRect(-7, 6, 14, 6, 3); c.fill();
    c.restore();
  }
}
