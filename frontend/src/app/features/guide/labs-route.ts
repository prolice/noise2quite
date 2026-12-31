import { ChangeDetectionStrategy, Component, DestroyRef, Input, afterNextRender, computed, inject, signal } from '@angular/core';
import { locale, tenth } from '../../core/i18n/i18n';
import { SOUND_MS, levelAt } from '../docs/sound';
import { fill } from '../docs/sum.component';
import { EBCI, drawn } from '../welcome/airports';
import { GuideText } from './guide-text';
import { IconComponent, IconId } from './icon.component';
import { Join, TURN, TURN_SECONDS, fixes, headwind, pressureShift, rebuilt, runwayFor, truth, worstGap } from './guide-maths';

const whole = (x: number) => Math.round(x).toLocaleString(locale());
const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The five steps, with a signal that runs from the aircraft to the station. */
@Component({
  selector: 'app-guide-pipe',
  standalone: true,
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ol>@for (s of guide.pipe; track s[0]; let i = $index) {
      <li [style.--i]="i"><span><app-icon [name]="icons[i]"/></span><b>{{ s[0] }}</b><small>{{ s[1] }}</small></li>
    }</ol>`,
  styles: `
    ol { position: relative; display: grid; grid-template-columns: repeat(5, 1fr); gap: .6rem; list-style: none; }
    ol::before { content: ''; position: absolute; top: 27px; left: 10%; right: 10%; height: 2px; background: var(--d-line); }
    ol::after { content: ''; position: absolute; top: 22px; left: 10%; width: 12px; height: 12px; margin-left: -6px; border-radius: 50%; background: var(--d-accent); box-shadow: 0 0 0 6px color-mix(in srgb, var(--d-accent) 25%, transparent); animation: run 6s linear infinite; }
    li { position: relative; z-index: 1; display: grid; justify-items: center; gap: .25rem; text-align: center; animation: lit 6s linear infinite; animation-delay: calc(var(--i) * 1.2s); }
    span { display: grid; place-items: center; width: 56px; height: 56px; border: 2px solid var(--d-line); border-radius: 50%; background: var(--d-card); font-size: 1.5rem; }
    b { font-size: .95rem; } small { color: var(--d-soft); font-size: .8rem; line-height: 1.35; }
    @keyframes run { 0% { left: 10%; opacity: 0; } 4%, 94% { opacity: 1; } to { left: 90%; opacity: 0; } }
    @keyframes lit { 0%, 12% { color: var(--d-accent); } 20%, to { color: inherit; } }
    @media (max-width: 620px) {
      ol { grid-template-columns: 1fr; gap: 1rem; } ol::before { top: 28px; bottom: 28px; left: 27px; right: auto; width: 2px; height: auto; }
      ol::after { left: 27px; animation-name: fall; } li { grid-template-columns: 56px 1fr; justify-items: start; text-align: left; column-gap: .9rem; } span { grid-row: span 2; } b { align-self: end; }
    }
    @keyframes fall { 0% { top: 22px; opacity: 0; } 4%, 94% { opacity: 1; } to { top: calc(100% - 34px); opacity: 0; } }
    @media (prefers-reduced-motion: reduce) { ol::after { display: none; } li { animation: none; } }`,
})
export class PipeLabComponent {
  @Input({ required: true }) guide!: GuideText;
  readonly icons: IconId[] = ['antenna', 'route', 'plane', 'sound', 'pin'];
}

const SPAN = TURN.straight + TURN.radius;
const at = (p: { x: number; y: number }) => `${p.x.toFixed(0)} ${(SPAN - p.y).toFixed(0)}`;

/** A departure that turns: what one position now and then leaves of it, and how the dots are joined. */
@Component({
  selector: 'app-guide-track',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="both">
      <svg [attr.viewBox]="'-500 -500 ' + (span + 1000) + ' ' + (span + 1000)" role="img" [attr.aria-label]="guide.track.drawing">
        <path class="real" [attr.d]="real"/>
        @if (join() !== 'dots') { <path class="made" [attr.d]="made()"/> }
        @for (f of list(); track f.t) { <circle class="fix" [attr.cx]="f.x" [attr.cy]="span - f.y" r="95"/> }
        @if (ghost(); as g) { <line class="gap" [attr.x1]="plane().x" [attr.y1]="span - plane().y" [attr.x2]="g.x" [attr.y2]="span - g.y"/><circle class="ghost" [attr.cx]="g.x" [attr.cy]="span - g.y" r="150"/> }
        <circle class="plane" [attr.cx]="plane().x" [attr.cy]="span - plane().y" r="110"/>
      </svg>
      <div class="set">
        <label>{{ guide.track.every }} <output>{{ every() }} s</output>
          <input type="range" min="5" max="60" step="5" [value]="every()" (input)="every.set(+$any($event.target).value)"></label>
        <label>{{ guide.track.first }} <output>{{ first() }} s</output>
          <input type="range" min="0" [max]="every() - 1" [value]="first()" (input)="offset.set(+$any($event.target).value)"></label>
        <div class="pick" role="group" [attr.aria-label]="guide.track.show">
          @for (j of joins; track j) { <button type="button" [attr.aria-pressed]="join() === j" (click)="join.set(j)">{{ guide.track[j] }}</button> }
        </div>
        <p aria-live="polite"><b>{{ guide.track.gap }} {{ gap() }} m</b>@if (join() === 'dots') { <br>{{ guide.track.said }} }</p>
        <ul class="key"><li><i class="k-real"></i>{{ guide.track.real }}</li><li><i class="k-fix"></i>{{ guide.track.received }}</li><li><i class="k-made"></i>{{ guide.track[join()] }}</li></ul>
      </div>
    </div>`,
  styles: `
    .both { display: grid; grid-template-columns: minmax(220px, 340px) minmax(220px, 1fr); gap: 1.6rem; align-items: center; } @media (max-width: 620px) { .both { grid-template-columns: 1fr; } svg { max-width: 320px; margin: 0 auto; } }
    svg { display: block; width: 100%; border-radius: 12px; background: var(--d-sky); }
    path, line { fill: none; vector-effect: non-scaling-stroke; } .real { stroke: var(--d-soft); stroke-width: 2; stroke-dasharray: 2 5; stroke-linecap: round; }
    .made { stroke: var(--d-accent); stroke-width: 3; stroke-linejoin: round; } .fix { fill: var(--d-card); stroke: var(--d-accent); stroke-width: 3; vector-effect: non-scaling-stroke; }
    .plane { fill: var(--d-ink); } .ghost { fill: color-mix(in srgb, var(--d-day) 35%, transparent); stroke: var(--d-day); stroke-width: 2; vector-effect: non-scaling-stroke; } .gap { stroke: var(--d-day); stroke-width: 2; }
    .set { display: grid; gap: 1rem; } p { margin: 0; min-height: 3.2em; }
    .pick { display: flex; flex-wrap: wrap; gap: .4rem; } button { min-height: 38px; padding: 0 .9rem; border: 1px solid var(--d-line); border-radius: 19px; background: var(--d-card); color: var(--d-ink); font: inherit; font-size: .9rem; cursor: pointer; }
    button[aria-pressed='true'] { border-color: var(--d-accent); background: var(--d-accent); color: var(--d-on); font-weight: 600; }
    .key { display: flex; flex-wrap: wrap; gap: .3rem 1rem; list-style: none; color: var(--d-soft); font-size: .84rem; } .key i { display: inline-block; width: 18px; height: 0; margin-right: .4rem; vertical-align: middle; border-top: 3px solid var(--d-accent); }
    .key .k-real { border-top: 2px dotted var(--d-soft); } .key .k-fix { width: 10px; height: 10px; border: 2px solid var(--d-accent); border-radius: 50%; }`,
})
export class TrackLabComponent {
  @Input({ required: true }) guide!: GuideText;
  readonly span = SPAN;
  readonly joins: Join[] = ['dots', 'lines', 'curve'];
  readonly every  = signal(30);
  readonly offset = signal(7);
  readonly join   = signal<Join>('lines');
  readonly first  = computed(() => Math.min(this.offset(), this.every() - 1));
  readonly list   = computed(() => fixes(this.every(), this.first()));
  readonly gap    = computed(() => whole(worstGap(this.list(), this.join())));
  /** Seconds since the start of the flight shown. */
  readonly now    = signal(TURN_SECONDS * .55);
  readonly plane  = computed(() => truth(this.now()));
  readonly ghost  = computed(() => rebuilt(this.list(), this.now(), this.join()));
  readonly real   = 'M' + Array.from({ length: 121 }, (_, i) => at(truth(i / 120 * TURN_SECONDS))).join('L');
  readonly made   = computed(() => {
    const list = this.list(), points: string[] = [];
    for (let t = list[0].t; t <= list.at(-1)!.t + 1e-9; t += this.join() === 'curve' ? 1 : this.every()) { const p = rebuilt(list, Math.min(t, list.at(-1)!.t), this.join()); if (p) points.push(at(p)); }
    return 'M' + points.join('L');
  });

  constructor() {
    const leaving = inject(DestroyRef);
    afterNextRender(() => {
      if (still()) return;
      let frame = 0, before = performance.now();
      const next = (time: number) => {
        this.now.update(t => (t + Math.min(time - before, 100) / 1000 * 12) % TURN_SECONDS);   // the flight in about nine seconds
        before = time;
        frame = requestAnimationFrame(next);
      };
      frame = requestAnimationFrame(next);
      leaving.onDestroy(() => cancelAnimationFrame(frame));
    });
  }
}

const LOW_M = 100, HIGH_M = 3000, W = 600, H = 300, PAD = { l: 44, r: 16, t: 28, b: 34 };
const xOf = (m: number) => PAD.l + (Math.log10(m) - Math.log10(LOW_M)) / (Math.log10(HIGH_M) - Math.log10(LOW_M)) * (W - PAD.l - PAD.r);
const yOf = (dB: number) => PAD.t + (100 - dB) / 60 * (H - PAD.t - PAD.b);
const curve = (flight: 'departure' | 'arrival') => 'M' + Array.from({ length: 60 }, (_, i) => { const m = LOW_M * (HIGH_M / LOW_M) ** (i / 59); return `${xOf(m).toFixed(1)} ${yOf(levelAt(m, flight)).toFixed(1)}`; }).join('L');

/** The loudest level of a pass straight overhead, by height: a take-off and a landing. */
@Component({
  selector: 'app-guide-distance',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul class="key"><li><i></i>{{ guide.distance.departure }}</li><li><i class="arr"></i>{{ guide.distance.arrival }}</li></ul>
    <svg [attr.viewBox]="'0 0 ' + w + ' ' + h" role="img" [attr.aria-label]="guide.distance.drawing" (pointermove)="aim($event)" (pointerdown)="aim($event)">
      @for (d of [40, 60, 80, 100]; track d) { <line class="grid" [attr.x1]="pad.l" [attr.x2]="w - pad.r" [attr.y1]="y(d)" [attr.y2]="y(d)"/><text class="tick" [attr.x]="pad.l - 8" [attr.y]="y(d)" text-anchor="end">{{ d }}</text> }
      @for (m of [100, 300, 1000, 3000]; track m) { <text class="tick" [attr.x]="x(m)" [attr.y]="h - 12" text-anchor="middle">{{ m }}</text> }
      <text class="tick" x="4" y="9">dB(A)</text>
      <line class="at" [attr.x1]="x(height())" [attr.x2]="x(height())" [attr.y1]="pad.t" [attr.y2]="h - pad.b"/>
      <path class="dep" [attr.d]="departures"/><path class="arr" [attr.d]="arrivals"/>
      <circle class="dep" [attr.cx]="x(height())" [attr.cy]="y(departure())" r="6"/><circle class="arr" [attr.cx]="x(height())" [attr.cy]="y(arrival())" r="6"/>
    </svg>
    <p class="axis">{{ guide.distance.axis }}</p>
    <label>{{ guide.distance.height }} <output>{{ whole(height()) }} m</output>
      <input type="range" min="100" max="3000" step="50" [value]="height()" (input)="height.set(+$any($event.target).value)"></label>
    <dl aria-live="polite">
      <div><dt><i></i>{{ guide.distance.departure }}</dt><dd>{{ tenth(departure()) }} dB(A)</dd></div>
      <div><dt><i class="arr"></i>{{ guide.distance.arrival }}</dt><dd>{{ tenth(arrival()) }} dB(A)<small>{{ less() }}</small></dd></div>
      <div><dt>{{ guide.distance.delay }}</dt><dd>{{ tenth(height() / sound) }} s</dd></div>
    </dl>
    <small>{{ guide.common.example }}</small>`,
  styles: `
    svg { display: block; width: 100%; touch-action: pan-y; cursor: crosshair; } .grid { stroke: var(--d-line); stroke-width: 1; } .tick { fill: var(--d-soft); font-size: 12px; dominant-baseline: middle; }
    path { fill: none; stroke-width: 2.5; stroke-linecap: round; } .dep { stroke: var(--d-accent); } .arr { stroke: var(--d-day); } circle { stroke: var(--d-card); stroke-width: 2; } circle.dep { fill: var(--d-accent); } circle.arr { fill: var(--d-day); }
    .at { stroke: var(--d-soft); stroke-width: 1; stroke-dasharray: 3 4; } .axis { margin: -.2rem 0 .8rem; color: var(--d-soft); font-size: .8rem; text-align: center; }
    .key { display: flex; gap: 1.2rem; margin-bottom: .4rem; list-style: none; font-size: .88rem; } i { display: inline-block; width: 12px; height: 12px; margin-right: .45rem; border-radius: 3px; background: var(--d-accent); } i.arr { background: var(--d-day); }
    dl { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: .8rem; margin-top: 1rem; } dt { color: var(--d-soft); font-size: .86rem; } dd { font-size: 1.3rem; font-weight: 700; font-variant-numeric: tabular-nums; } dd small { display: block; color: var(--d-soft); font-size: .8rem; font-weight: 400; }
    @media (max-width: 620px) { dl { grid-template-columns: 1fr 1fr; } dd { font-size: 1.1rem; } }`,
})
export class DistanceLabComponent {
  @Input({ required: true }) guide!: GuideText;
  readonly w = W; readonly h = H; readonly pad = PAD; readonly x = xOf; readonly y = yOf; readonly sound = SOUND_MS; readonly tenth = tenth; readonly whole = whole;
  readonly departures = curve('departure'); readonly arrivals = curve('arrival');
  readonly height    = signal(600);
  readonly departure = computed(() => levelAt(this.height(), 'departure'));
  readonly arrival   = computed(() => levelAt(this.height(), 'arrival'));
  readonly less      = computed(() => fill(this.guide.distance.less, Math.round((this.departure() - this.arrival()) * 10) / 10));

  aim(e: PointerEvent): void {
    if (e.type === 'pointermove' && e.pointerType !== 'mouse' && !e.buttons) return;
    const box = (e.currentTarget as SVGElement).getBoundingClientRect(), part = ((e.clientX - box.left) / box.width * W - PAD.l) / (W - PAD.l - PAD.r);
    this.height.set(Math.round(Math.max(LOW_M, Math.min(HIGH_M, LOW_M * (HIGH_M / LOW_M) ** part)) / 50) * 50);
  }
}

const MAP = drawn(EBCI, 300, 10.5);

/** The wind turns, and the runway of Charleroi changes direction. */
@Component({
  selector: 'app-guide-wind',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="both">
      <svg viewBox="0 0 300 300" role="img" [attr.aria-label]="guide.wind.drawing" (pointerdown)="turn($event)" (pointermove)="$event.buttons && turn($event)">
        <circle class="rim" cx="150" cy="150" r="138"/>
        <text class="card" x="150" y="24">N</text>
        @for (s of stations; track $index) { <circle class="st" [attr.cx]="s.x" [attr.cy]="s.y" r="3.5"/> }
        <g [attr.transform]="'rotate(' + used().bearing + ' 150 150)'">
          <line class="out" x1="150" y1="118" x2="150" y2="42"/><path class="head" d="M150 30l9 16h-18z"/>
          <line class="in" x1="150" y1="262" x2="150" y2="186"/><path class="tip" d="M150 180l7 12h-14z"/>
        </g>
        <line class="runway" [attr.x1]="ends[0].x" [attr.y1]="ends[0].y" [attr.x2]="ends[1].x" [attr.y2]="ends[1].y"/>
        <g class="wind" [attr.transform]="'rotate(' + from() + ' 150 150)'" [style.opacity]="speed() ? 1 : .25">
          @for (x of [128, 150, 172]; track x) { <path [attr.d]="'M' + x + ' 6v' + (14 + speed() * .5) + 'm-5 -8l5 8l5 -8'"/> }
        </g>
      </svg>
      <div class="set">
        <label>{{ guide.wind.from }} <output>{{ from() }}°</output>
          <input type="range" min="0" max="350" step="10" [value]="from()" (input)="from.set(+$any($event.target).value)"></label>
        <label>{{ guide.wind.speed }} <output>{{ speed() }} km/h</output>
          <input type="range" min="0" max="60" step="5" [value]="speed()" (input)="speed.set(+$any($event.target).value)"></label>
        <p aria-live="polite"><b>{{ guide.wind.runway }} {{ used().id }}</b> · {{ said().head }}<br>{{ said().ways }}<br>{{ said().side }}</p>
        <ul class="key"><li><i></i>{{ guide.distance.departure }}</li><li><i class="arr"></i>{{ guide.distance.arrival }}</li></ul>
      </div>
    </div>`,
  styles: `
    .both { display: grid; grid-template-columns: minmax(220px, 300px) minmax(220px, 1fr); gap: 1.6rem; align-items: center; } @media (max-width: 620px) { .both { grid-template-columns: 1fr; } svg { max-width: 300px; margin: 0 auto; } }
    svg { display: block; width: 100%; touch-action: none; cursor: grab; } .rim { fill: var(--d-sky); stroke: var(--d-line); } .card { fill: var(--d-soft); font-size: 13px; font-weight: 700; text-anchor: middle; dominant-baseline: middle; }
    .st { fill: var(--d-soft); opacity: .6; } .runway { stroke: var(--d-ink); stroke-width: 7; stroke-linecap: round; }
    .out { stroke: var(--d-accent); stroke-width: 5; stroke-linecap: round; } .head { fill: var(--d-accent); } .in { stroke: var(--d-day); stroke-width: 3; stroke-dasharray: 5 6; stroke-linecap: round; } .tip { fill: var(--d-day); }
    g { transition: transform .5s cubic-bezier(.3, 1.3, .5, 1); } .wind path { fill: none; stroke: var(--d-evening); stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round; } .wind { transition: transform .15s; }
    .set { display: grid; gap: 1rem; } p { margin: 0; min-height: 6.2em; }
    .key { display: flex; gap: 1.2rem; list-style: none; color: var(--d-soft); font-size: .86rem; } i { display: inline-block; width: 18px; margin-right: .45rem; vertical-align: middle; border-top: 4px solid var(--d-accent); } i.arr { border-top: 3px dashed var(--d-day); }
    @media (prefers-reduced-motion: reduce) { g { transition: none; } }`,
})
export class WindLabComponent {
  @Input({ required: true }) guide!: GuideText;
  readonly ends = MAP.runways[0]; readonly stations = MAP.stations;
  readonly from  = signal(250);
  readonly speed = signal(25);
  readonly used  = computed(() => runwayFor(EBCI.runways[0].ends, this.from()));
  readonly said  = computed(() => {
    const w = this.guide.wind, end = this.used(), head = headwind(this.from(), this.speed(), end.bearing), west = end.bearing > 180;
    return { head: head < 5 ? w.calm : fill(w.head, Math.round(head)),
      ways: `${w.departures.replace('{0}', west ? w.west : w.east)}, ${w.arrivals.replace('{0}', west ? w.east : w.west)}.`, side: w.said.replace('{0}', west ? w.west : w.east) };
  });

  turn(e: PointerEvent): void {
    const box = (e.currentTarget as SVGElement).getBoundingClientRect(), x = e.clientX - box.left - box.width / 2, y = e.clientY - box.top - box.height / 2;
    if (Math.hypot(x, y) < 12) return;
    this.from.set((Math.round(Math.atan2(x, -y) * 18 / Math.PI) * 10 + 360) % 360);
  }
}

/** An altimeter set on the standard pressure, on a day when the pressure is not. */
@Component({
  selector: 'app-guide-pressure',
  standalone: true,
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="both">
      <div class="sky" aria-hidden="true">
        <span class="says" [style.bottom.%]="50"><app-icon name="plane"/>{{ guide.pressure.says }}</span>
        <span class="real" [style.bottom.%]="50 + shift() / 12"><app-icon name="plane"/>{{ guide.pressure.real }}</span>
      </div>
      <div class="set">
        <label>{{ guide.pressure.qnh }} <output>{{ qnh() }} hPa</output>
          <input type="range" min="975" max="1045" step="1" [value]="qnh()" (input)="qnh.set(+$any($event.target).value)"></label>
        <dl aria-live="polite"><div><dt>{{ guide.pressure.says }}</dt><dd>{{ whole(sent) }} m</dd></div><div><dt>{{ guide.pressure.real }}</dt><dd>{{ whole(sent + shift()) }} m</dd></div></dl>
        <p>{{ said() }}</p>
      </div>
    </div>`,
  styles: `
    .both { display: grid; grid-template-columns: minmax(160px, 240px) minmax(220px, 1fr); gap: 1.6rem; align-items: center; } @media (max-width: 620px) { .both { grid-template-columns: 1fr; } }
    .sky { position: relative; height: 190px; border-radius: 12px; background: linear-gradient(var(--d-sky), var(--d-card)); border-bottom: 4px solid var(--d-line); overflow: hidden; }
    .sky span { position: absolute; left: 12px; right: 8px; display: flex; align-items: center; gap: .5rem; font-size: .82rem; transform: translateY(50%); transition: bottom .3s; } .sky app-icon { font-size: 1.5rem; transform: rotate(90deg); }
    .says { color: var(--d-soft); } .says app-icon { opacity: .45; } .real { color: var(--d-accent); font-weight: 700; padding-left: 46%; }
    .set { display: grid; gap: 1rem; } dl { display: grid; grid-template-columns: 1fr 1fr; gap: .8rem; } dt { color: var(--d-soft); font-size: .86rem; } dd { font-size: 1.3rem; font-weight: 700; font-variant-numeric: tabular-nums; } p { margin: 0; }`,
})
export class PressureLabComponent {
  @Input({ required: true }) guide!: GuideText;
  readonly sent = 1000; readonly whole = whole;
  readonly qnh   = signal(993);
  readonly shift = computed(() => Math.round(pressureShift(this.qnh())));
  readonly said  = computed(() => { const p = this.guide.pressure, d = this.shift(); return Math.abs(d) < 3 ? p.same : fill(d < 0 ? p.said : p.higher, Math.abs(d)); });
}
