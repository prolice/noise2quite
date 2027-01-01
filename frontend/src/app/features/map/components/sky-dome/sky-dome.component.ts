import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, computed, inject, input, output, viewChild } from '@angular/core';
import { TextPipe, figure, tr } from '../../../../core/i18n/i18n';
import { FlightAtPlace, HistoryTrack } from '../../../../core/models/history.models';
import { PlaceFound } from '../../services/address-search';
import { airportClock } from '../../services/airport-time';
import { distanceText, sightOf } from '../../services/distance';
import { NoiseCategory, noiseCategory } from '../../services/noise-level';
import { ReplayService, stateAt } from '../../services/replay.service';
import { levelAt, loudestOf, onDome, passOf } from '../../services/sky-pass';
import { darkness, sunAt } from '../../three-d/sun-position';
import { trafficSvg } from '../map/traffic-icon';

/** The colours of the levels, lighter: here they are on a sky. */
export const ON_SKY: Record<NoiseCategory, string> = { quiet: '#4ade80', moderate: '#facc15', loud: '#fb923c', intense: '#f87171' };
const UNHEARD = 'rgba(255,255,255,.45)';
/** Top and horizon of the sky by day, at dusk and at night. */
const SKIES = [[[30, 64, 175], [59, 130, 246]], [[30, 27, 75], [180, 83, 9]], [[2, 6, 23], [30, 41, 59]]];

const HEIGHT = 282, BASE = 154, CURVE_TOP = 231, CURVE_LOW = 264, SIDE = 12;
/** In the tracks of a day the aircraft flies to the moment chosen: time constant (ms). */
const GLIDE_MS = 260;
const TURN = Math.PI * 2;

/**
 * The sky above an address: its dome with the true directions, the pass of a flight on it, and the noise that it makes there.
 * The dome gives directions only; the aircraft is drawn larger when it is closer. The curve below is also the handle of the time.
 */
@Component({
  selector: 'app-sky-dome',
  standalone: true,
  imports: [TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <canvas #picture aria-hidden="true"></canvas>
    <div #aircraft class="aircraft" aria-hidden="true"></div>
    @if (pass(); as p) {
      <input #handle type="range" step="1" [min]="p.from" [max]="p.to" [attr.aria-label]="'Moment of the pass' | t" [title]="'Slide to see another moment of the pass.' | t"
             (input)="moment.emit(+handle.value)">
    }`,
  styles: `
    :host { position: relative; display: block; overflow: hidden; height: ${HEIGHT}px; background: #0f172a; }
    canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
    .aircraft { position: absolute; left: 0; top: 0; width: 40px; height: 40px; margin: -20px 0 0 -20px; pointer-events: none; visibility: hidden; filter: brightness(0) invert(1) drop-shadow(0 0 3px rgba(2,6,23,.9)); }
    input { position: absolute; left: ${SIDE - 8}px; top: ${CURVE_TOP - 6}px; width: calc(100% - ${2 * SIDE - 16}px); height: ${CURVE_LOW - CURVE_TOP + 10}px; margin: 0; opacity: 0; cursor: ew-resize; touch-action: pan-y; }
    :host:has(input:focus-visible)::after { content: ''; position: absolute; inset: ${CURVE_TOP - 6}px 3px 2px; border: 2px solid #93c5fd; border-radius: 6px; pointer-events: none; }`,
})
export class SkyDomeComponent {
  readonly place    = input.required<PlaceFound>();
  readonly flight   = input.required<HistoryTrack | null>();
  readonly heard    = input.required<FlightAtPlace | null>();
  /** The moment to show when nothing plays; null: that of the replay. */
  readonly at       = input<number | null>(null);
  readonly timezone = input.required<string>();
  /** Another moment is asked (Unix seconds). */
  readonly moment   = output<number>();

  private readonly replay   = inject(ReplayService);
  private readonly picture  = viewChild.required<ElementRef<HTMLCanvasElement>>('picture');
  private readonly aircraft = viewChild.required<ElementRef<HTMLElement>>('aircraft');
  private readonly handle   = viewChild<ElementRef<HTMLInputElement>>('handle');
  private readonly calm     = matchMedia('(prefers-reduced-motion: reduce)').matches;

  readonly pass = computed(() => { const f = this.flight(), h = this.heard(); return f && h ? passOf(this.place(), f, h) : null; });
  private readonly loudest = computed(() => { const h = this.heard(); return h && loudestOf(h); });

  private request = 0;
  private before  = 0;
  /** Clock of the waves (s): it stops with the replay. */
  private waves   = 0;
  private drawn: number | null = null;
  private drawnFlight: HistoryTrack | null = null;

  constructor() {
    const left = inject(DestroyRef);
    afterNextRender(() => {
      const next = (now: number) => { this.request = requestAnimationFrame(next); this.draw(now); };
      this.request = requestAnimationFrame(next);
    });
    left.onDestroy(() => cancelAnimationFrame(this.request));
  }

  private draw(now: number): void {
    const canvas = this.picture().nativeElement, pen = canvas.getContext('2d'), width = canvas.clientWidth;
    if (!pen || !width) return;
    const sharp = Math.min(3, devicePixelRatio || 1), passed = Math.min(100, now - this.before);
    this.before = now;
    if (canvas.width !== Math.round(width * sharp)) { canvas.width = Math.round(width * sharp); canvas.height = Math.round(HEIGHT * sharp); }
    pen.setTransform(sharp, 0, 0, sharp, 0, 0);

    const utc = this.glide(passed), flight = this.flight(), heard = this.heard(), place = this.place(), pass = this.pass();
    if (!this.calm && (this.at() !== null || this.replay.playing())) this.waves += passed / 1000;
    const cx = width / 2, r = Math.min(126, width / 2 - 26);
    const spot = (bearing: number, angle: number, far = 1) => { const p = onDome(bearing, angle); return { x: cx + p.x * r * far, y: BASE + p.y * r * far }; };
    const line = (points: { x: number; y: number }[], colour: string, size: number, dash: number[] = []) => {
      pen.beginPath(); points.forEach((p, i) => i ? pen.lineTo(p.x, p.y) : pen.moveTo(p.x, p.y));
      pen.strokeStyle = colour; pen.lineWidth = size; pen.setLineDash(dash); pen.stroke(); pen.setLineDash([]);
    };
    const disc = (x: number, y: number, size: number, colour: string) => { pen.beginPath(); pen.arc(x, y, size, 0, TURN); pen.fillStyle = colour; pen.fill(); };
    const ring = (angle: number, far = 1) => Array.from({ length: 73 }, (_, i) => spot(i * 5, angle, far));
    const say  = (text: string, x: number, y: number, colour = '#fff', size = 10.5) => {
      pen.font = `700 ${size}px -apple-system, 'Segoe UI', Roboto, sans-serif`; pen.textAlign = 'center'; pen.textBaseline = 'middle';
      pen.lineWidth = 3; pen.lineJoin = 'round'; pen.strokeStyle = 'rgba(2,6,23,.75)'; pen.strokeText(text, x, y); pen.fillStyle = colour; pen.fillText(text, x, y);
    };

    // The sky of that hour.
    const dark = darkness(sunAt(utc, place.lat, place.lon).altitude), k = Math.min(1, Math.floor(dark)), part = dark - k;
    const tone = (i: number) => `rgb(${SKIES[k][i].map((v, c) => Math.round(v + (SKIES[k + 1][i][c] - v) * part)).join()})`;
    const sky = pen.createLinearGradient(0, 0, 0, BASE + 20);
    sky.addColorStop(0, tone(0)); sky.addColorStop(1, tone(1));
    pen.fillStyle = sky; pen.fillRect(0, 0, width, HEIGHT);
    if (dark > 1) for (let i = 0; i < 46; i++) disc((i * 97.3) % width, (i * 53.7) % (BASE - 20), i % 5 ? .6 : 1.1, `rgba(255,255,255,${(dark - 1) * (.35 + .25 * Math.sin(this.waves * 1.5 + i))})`);

    // The ground.
    pen.beginPath(); ring(0).forEach(p => pen.lineTo(p.x, p.y)); pen.closePath();
    const ground = pen.createRadialGradient(cx, BASE, 4, cx, BASE, r);
    ground.addColorStop(0, 'rgba(15,23,42,.5)'); ground.addColorStop(1, 'rgba(15,23,42,.85)');
    pen.fillStyle = ground; pen.fill();
    line(ring(0), 'rgba(255,255,255,.75)', 1.3);
    line(ring(0, .5), 'rgba(255,255,255,.16)', 1);
    line([spot(0, 0), spot(180, 0)], 'rgba(255,255,255,.16)', 1);
    line([spot(90, 0), spot(270, 0)], 'rgba(255,255,255,.16)', 1);
    // The dome: 30° and 60° above the horizon, and its edge.
    line(ring(30), 'rgba(255,255,255,.2)', 1); line(ring(60), 'rgba(255,255,255,.2)', 1);
    pen.beginPath(); pen.arc(cx, BASE, r, Math.PI, TURN);
    const shell = pen.createRadialGradient(cx - r * .4, BASE - r * .7, 6, cx, BASE, r);
    shell.addColorStop(0, 'rgba(255,255,255,.16)'); shell.addColorStop(1, 'rgba(255,255,255,.02)');
    pen.fillStyle = shell; pen.fill(); pen.strokeStyle = 'rgba(255,255,255,.3)'; pen.lineWidth = 1; pen.stroke();
    [tr('N'), tr('E'), tr('S'), tr('W')].forEach((name, i) => { const p = spot(i * 90, 0, 1.1); say(name, p.x, p.y + (i === 2 ? 3 : 0), i ? '#cbd5e1' : '#fca5a5', 11); });

    const state = flight && stateAt(flight, utc), sight = state && heard && sightOf(place, state, state.baroAltitude, heard.groundM);
    const level = heard && levelAt(heard, utc), tint = level == null ? null : ON_SKY[noiseCategory(level)];

    // Its way through the sky: thin where it will go, bright where it went.
    const points = pass?.points ?? [];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i], gone = b.utc <= utc, colour = b.level === null ? UNHEARD : ON_SKY[noiseCategory(b.level)], ends = [spot(a.bearing, a.angle), spot(b.bearing, b.angle)];
      if (gone && b.level !== null) { pen.globalAlpha = .22; line(ends, colour, 8); }
      pen.globalAlpha = gone ? 1 : .5;
      line(ends, colour, gone ? 2.6 : 1.4);
    }
    pen.globalAlpha = 1;

    // The noise arrives: circles on the ground around the house.
    if (level != null && tint) {
      const reach = Math.min(1, Math.max(.25, (level - 25) / 55));
      for (let i = 0; i < 3; i++) {
        const age = this.calm ? (i + 1) / 3 : (this.waves * .55 + i / 3) % 1;
        pen.globalAlpha = (1 - age) * .85 + (this.calm ? .2 : 0);
        line(ring(0, .1 + age * reach * .8), tint, 1 + 2 * reach);
      }
      pen.globalAlpha = 1;
    }

    const plane = this.aircraft().nativeElement;
    if (sight?.up && flight && state) {
      const { bearing_deg: to, up } = sight, top = spot(to, up.angle_deg), foot = spot(to, 0, Math.cos(up.angle_deg * Math.PI / 180)), house = { x: cx, y: BASE };
      line([house, foot], 'rgba(255,255,255,.55)', 1.2, [3, 3]);
      line([top, foot], 'rgba(255,255,255,.55)', 1.2, [3, 3]);
      const arc = Array.from({ length: 13 }, (_, i) => spot(to, up.angle_deg * i / 12, .36));
      pen.beginPath(); pen.moveTo(cx, BASE); arc.forEach(p => pen.lineTo(p.x, p.y)); pen.closePath(); pen.fillStyle = 'rgba(147,197,253,.3)'; pen.fill();
      line(arc, '#bfdbfe', 1.5);
      line([house, top], tint ?? 'rgba(255,255,255,.8)', 1.8);
      // Waves from the aircraft to the house.
      if (tint && !this.calm) {
        const way = Math.atan2(house.y - top.y, house.x - top.x), long = Math.hypot(house.x - top.x, house.y - top.y);
        for (let i = 0; i < 4; i++) {
          const far = (this.waves * .7 + i / 4) % 1;
          pen.beginPath(); pen.arc(top.x, top.y, 16 + far * Math.max(0, long - 22), way - .2, way + .2);
          pen.globalAlpha = Math.sin(far * Math.PI); pen.strokeStyle = tint; pen.lineWidth = 2.4; pen.stroke();
        }
        pen.globalAlpha = 1;
      }
      this.house(pen, cx, BASE, dark);
      const middle = spot(to, up.angle_deg, .66), side = top.x < cx ? 1 : -1;
      say(distanceText(up.direct_m), middle.x + side * 27, middle.y + 3);
      const half = spot(to, up.angle_deg / 2, .36);
      if (up.angle_deg >= 4) say(`${figure(Math.round(up.angle_deg))}°`, half.x - side * 13, half.y + (up.angle_deg < 20 ? 11 : 1), '#dbeafe');

      if (this.drawnFlight !== flight) { this.drawnFlight = flight; plane.innerHTML = trafficSvg(flight.traffic ?? 'Jet', 0, false, 40); }
      const size = Math.min(1.25, Math.max(.5, Math.sqrt(1200 / Math.max(300, up.direct_m)))), h = state.heading * Math.PI / 180, flat = .55;   // lying in the sky, seen from the side
      plane.style.transform = `translate(${top.x}px,${top.y}px) matrix(${[Math.cos(h) * size, Math.sin(h) * flat * size, -Math.sin(h) * size, Math.cos(h) * flat * size, 0, 0].map(v => v.toFixed(4)).join()})`;
      plane.style.visibility = 'visible';
    } else {
      plane.style.visibility = 'hidden';
      this.house(pen, cx, BASE, dark);
    }

    this.curve(pen, width, utc, say);
  }

  /** The moment of the picture. In the tracks the aircraft flies there; in the replay it is the time shown. */
  private glide(passed: number): number {
    const at = this.at(), pass = this.pass();
    if (at === null) return this.drawn = this.replay.now();
    if (!pass || this.calm) { this.drawn = pass ? at : null; return at; }
    if (this.drawn === null || this.drawnFlight !== this.flight()) this.drawn = pass.from;
    this.drawn += (at - this.drawn) * (1 - Math.exp(-passed / GLIDE_MS));
    return this.drawn;
  }

  private house(pen: CanvasRenderingContext2D, x: number, y: number, dark: number): void {
    const shape = (colour: string, ...p: number[]) => { pen.beginPath(); for (let i = 0; i < p.length; i += 2) pen.lineTo(x + p[i], y + p[i + 1]); pen.closePath(); pen.fillStyle = colour; pen.fill(); };
    shape('#e2e8f0', -9, 4, -9, -6, 2, -6, 2, 4);
    shape('#94a3b8', 2, 4, 2, -6, 6.5, -12, 11, -6, 11, 1);
    shape('#be185d', -11, -6, -6, -14, 6.5, -14, 2, -6);
    shape(dark > .6 ? '#fde047' : '#475569', -6.5, -3.5, -2.5, -3.5, -2.5, .5, -6.5, .5);
  }

  /** The level of each second of the pass, and the moment shown. */
  private curve(pen: CanvasRenderingContext2D, width: number, utc: number, say: (text: string, x: number, y: number, colour?: string, size?: number) => void): void {
    pen.fillStyle = '#0f172a'; pen.fillRect(0, CURVE_TOP - 12, width, HEIGHT);
    const pass = this.pass(), heard = this.heard(), top = this.loudest();
    if (!pass || !heard) return;
    const x = (t: number) => SIDE + (t - pass.from) / (pass.to - pass.from) * (width - 2 * SIDE);
    const low = Math.min(40, ...heard.runs.flatMap(r => r.lp_dB)) - 3, high = Math.max(60, top?.level ?? 0);
    const y = (dB: number) => CURVE_LOW - (dB - low) / (high - low) * (CURVE_LOW - CURVE_TOP);
    pen.fillStyle = 'rgba(255,255,255,.25)'; pen.fillRect(SIDE, CURVE_LOW, width - 2 * SIDE, 1);
    for (const run of heard.runs) run.lp_dB.forEach((dB, i) => {
      const t = heard.startUtc + run.first + i, left = Math.floor(x(t)), wide = Math.max(1, Math.floor(x(t + 1)) - left);   // whole pixels: no seam between two seconds
      pen.fillStyle = ON_SKY[noiseCategory(dB)];
      pen.globalAlpha = t <= utc ? .6 : .2; pen.fillRect(left, y(dB), wide, CURVE_LOW - y(dB));
      pen.globalAlpha = t <= utc ? 1 : .6;  pen.fillRect(left, y(dB) - 1, wide, 2);
    });
    pen.globalAlpha = 1;
    if (top) { pen.beginPath(); pen.arc(x(top.utc), y(top.level), 3.2, 0, TURN); pen.fillStyle = '#fff'; pen.fill(); }
    const clock = (t: number) => airportClock(t, this.timezone());
    say(clock(pass.from), SIDE + 21, HEIGHT - 8, '#cbd5e1', 10); say(clock(pass.to), width - SIDE - 21, HEIGHT - 8, '#cbd5e1', 10);
    const handle = this.handle()?.nativeElement, inside = Math.min(pass.to, Math.max(pass.from, utc));
    if (handle && this.at() === null) handle.value = String(Math.round(inside));
    else if (handle && document.activeElement !== handle) handle.value = String(Math.round(this.at()!));
    handle?.setAttribute('aria-valuetext', clock(+handle.value));
    if (utc < pass.from || utc > pass.to) return;
    pen.fillStyle = '#fff'; pen.fillRect(x(utc) - .75, CURVE_TOP - 6, 1.5, CURVE_LOW - CURVE_TOP + 7);
    pen.beginPath(); pen.arc(x(utc), CURVE_LOW, 5, 0, TURN); pen.fill();
  }
}
