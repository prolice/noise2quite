import { ChangeDetectionStrategy, Component, Input, computed, model, signal } from '@angular/core';
import { tenth } from '../../core/i18n/i18n';
import { fill } from '../docs/sum.component';
import { GuideText } from './guide-text';
import { WHO, ZONES, annoyedByAircraft, annoyedByRoad, leqOf, levelOfPass, passAt, secondsAbove, selOfPass, sleepDisturbed, zoneOf } from './guide-maths';

const W = 600, H = 260, PAD = { l: 44, r: 14, t: 28, b: 30 }, HALF = 60, LIMIT = 65;
const tx = (t: number) => PAD.l + (t + HALF) / (2 * HALF) * (W - PAD.l - PAD.r);
const ly = (dB: number) => PAD.t + (100 - Math.max(40, dB)) / 60 * (H - PAD.t - PAD.b);

/** One pass, second by second: its loudest second, its whole energy, and the time above a level. */
@Component({
  selector: 'app-guide-pass',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg [attr.viewBox]="'0 0 ' + w + ' ' + h" role="img" [attr.aria-label]="guide.pass.drawing">
      @for (d of [40, 60, 80, 100]; track d) { <line class="grid" [attr.x1]="pad.l" [attr.x2]="w - pad.r" [attr.y1]="y(d)" [attr.y2]="y(d)"/><text class="tick" [attr.x]="pad.l - 8" [attr.y]="y(d)" text-anchor="end">{{ d }}</text> }
      @for (t of [-60, -30, 0, 30, 60]; track t) { <text class="tick" [attr.x]="x(t)" [attr.y]="h - 10" text-anchor="middle">{{ t }}</text> }
      <text class="tick" x="4" y="9">dB(A)</text>
      <path class="all" [attr.d]="area()"/>
      @if (over()) { <path class="over" [attr.d]="over()"/> }
      <path class="line" [attr.d]="line()"/>
      <line class="limit" [attr.x1]="pad.l" [attr.x2]="w - pad.r" [attr.y1]="y(limit)" [attr.y2]="y(limit)"/><text class="tick" [attr.x]="w - pad.r - 4" [attr.y]="y(limit) - 9" text-anchor="end">{{ limit }} dB(A)</text>
      <circle [attr.cx]="x(0)" [attr.cy]="y(pass().max)" r="6"/><text class="peak" [attr.x]="x(0) + 12" [attr.y]="y(pass().max) - 4">LAmax</text>
    </svg>
    <p class="axis">{{ guide.pass.time }}</p>
    <label>{{ guide.pass.height }} <output>{{ height() }} m</output>
      <input type="range" min="150" max="1500" step="50" [value]="height()" (input)="height.set(+$any($event.target).value)"></label>
    <dl aria-live="polite">
      <div><dt>{{ guide.pass.max }}</dt><dd>{{ tenth(pass().max) }} dB(A)</dd></div>
      <div><dt>{{ guide.pass.sel }}</dt><dd>{{ tenth(sel()) }} dB(A)</dd></div>
      <div><dt>{{ guide.pass.above }}</dt><dd>{{ seconds() }}</dd></div>
    </dl>
    <small>{{ guide.common.example }}</small>`,
  styles: `
    svg { display: block; width: 100%; } .grid { stroke: var(--d-line); stroke-width: 1; } .tick { fill: var(--d-soft); font-size: 12px; dominant-baseline: middle; } .peak { fill: var(--d-ink); font-size: 13px; font-weight: 700; }
    .all { fill: color-mix(in srgb, var(--d-accent) 16%, transparent); } .over { fill: color-mix(in srgb, var(--d-day) 45%, transparent); } .line { fill: none; stroke: var(--d-accent); stroke-width: 2.5; stroke-linejoin: round; }
    .limit { stroke: var(--d-day); stroke-width: 1.5; stroke-dasharray: 5 5; } circle { fill: var(--d-accent); stroke: var(--d-card); stroke-width: 2; } .axis { margin: -.2rem 0 .8rem; color: var(--d-soft); font-size: .8rem; text-align: center; }
    dl { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: .8rem; margin-top: 1rem; } dt { color: var(--d-soft); font-size: .86rem; } dd { font-size: 1.3rem; font-weight: 700; font-variant-numeric: tabular-nums; }
    @media (max-width: 620px) { dd { font-size: 1.05rem; } }`,
})
export class PassLabComponent {
  @Input({ required: true }) guide!: GuideText;
  readonly w = W; readonly h = H; readonly pad = PAD; readonly x = tx; readonly y = ly; readonly limit = LIMIT; readonly tenth = tenth;
  readonly height = signal(600);
  readonly pass   = computed(() => passAt(this.height()));
  readonly sel    = computed(() => selOfPass(this.pass()));
  readonly above  = computed(() => secondsAbove(this.pass(), LIMIT));
  readonly seconds = computed(() => fill(this.guide.pass.seconds, Math.round(this.above())));
  private points(from: number, to: number): string {
    const out: string[] = [];
    for (let i = 0; i <= 80; i++) { const t = from + (to - from) * i / 80; out.push(`${tx(t).toFixed(1)} ${ly(levelOfPass(this.pass(), t)).toFixed(1)}`); }
    return out.join('L');
  }
  readonly line = computed(() => 'M' + this.points(-HALF, HALF));
  readonly area = computed(() => `M${tx(-HALF)} ${ly(40)}L${this.points(-HALF, HALF)}L${tx(HALF)} ${ly(40)}Z`);
  readonly over = computed(() => { const half = Math.min(HALF, this.above() / 2); return half > 0 ? `M${tx(-half).toFixed(1)} ${ly(LIMIT)}L${this.points(-half, half)}L${tx(half).toFixed(1)} ${ly(LIMIT)}Z` : ''; });
}

/** Sound energy of each pass of the example (SEL): the same as the dial of the day. */
const SEL = 85;

/** An hour with some passes: what the average says, and the quiet minutes it does not tell. */
@Component({
  selector: 'app-guide-leq',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="hour" aria-hidden="true">@for (m of minutes; track m) { <i [class.on]="loud().has(m)"></i> }</div>
    <label>{{ guide.leq.count }} <output>{{ count() }}</output>
      <input type="range" min="0" max="40" [value]="count()" (input)="count.set(+$any($event.target).value)"></label>
    <p aria-live="polite"><strong>{{ guide.leq.result }} {{ leq() === null ? '–' : tenth(leq()!) + ' dB(A)' }}</strong><br>{{ said() }}</p>
    <small>{{ guide.day.example }}</small>`,
  styles: `
    .hour { display: grid; grid-template-columns: repeat(30, 1fr); gap: 3px; margin-bottom: 1.1rem; } i { height: 22px; border-radius: 3px; background: var(--d-sky); border: 1px solid var(--d-line); transition: background .2s, transform .3s cubic-bezier(.2, .9, .3, 1.6); }
    i.on { background: var(--d-accent); border-color: var(--d-accent); transform: scaleY(1.25); } strong { font-size: 1.35rem; } p { margin: .8rem 0 0; min-height: 4.4em; }
    @media (max-width: 620px) { .hour { grid-template-columns: repeat(20, 1fr); } i { height: 16px; } }`,
})
export class LeqLabComponent {
  @Input({ required: true }) guide!: GuideText;
  readonly tenth = tenth;
  readonly minutes = Array.from({ length: 60 }, (_, i) => i);
  readonly count = signal(4);
  readonly leq   = computed(() => leqOf(SEL, this.count(), 3600));
  /** The minutes with a pass, spread over the hour. */
  readonly loud  = computed(() => new Set(Array.from({ length: this.count() }, (_, i) => Math.floor((i + .5) / this.count() * 60))));
  readonly said  = computed(() => this.count() ? fill(this.guide.leq.said, 60 - this.loud().size) : this.guide.leq.none);
}

const AW = 600, AH = 280, AP = { l: 40, r: 70, t: 14, b: 30 }, FROM = 45, TO = 75, TOP = 70;
const ax = (l: number) => AP.l + (l - FROM) / (TO - FROM) * (AW - AP.l - AP.r);
const ay = (share: number) => AP.t + (TOP - share) / TOP * (AH - AP.t - AP.b);
const shares = (of: (l: number) => number) => 'M' + Array.from({ length: 61 }, (_, i) => { const l = FROM + i / 2; return `${ax(l).toFixed(1)} ${ay(of(l)).toFixed(1)}`; }).join('L');

/** How many people a level annoys, and how many it keeps from sleeping. */
@Component({
  selector: 'app-guide-annoy',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="both">
      <div>
        <svg [attr.viewBox]="'0 0 ' + w + ' ' + h" role="img" [attr.aria-label]="guide.annoy.drawing" (pointerdown)="aim($event)" (pointermove)="aim($event)">
          @for (s of [0, 20, 40, 60]; track s) { <line class="grid" [attr.x1]="pad.l" [attr.x2]="w - pad.r" [attr.y1]="y(s)" [attr.y2]="y(s)"/><text class="tick" [attr.x]="pad.l - 8" [attr.y]="y(s)" text-anchor="end">{{ s }} %</text> }
          @for (l of [45, 55, 65, 75]; track l) { <text class="tick" [attr.x]="x(l)" [attr.y]="h - 10" text-anchor="middle">{{ l }}</text> }
          <line class="at" [attr.x1]="x(lden())" [attr.x2]="x(lden())" [attr.y1]="pad.t" [attr.y2]="h - pad.b"/>
          <path class="road" [attr.d]="roads"/><path class="air" [attr.d]="aircraft"/>
          <text class="name air" [attr.x]="x(75) + 8" [attr.y]="y(end.air)">{{ guide.annoy.aircraft }}</text><text class="name road" [attr.x]="x(75) + 8" [attr.y]="y(end.road)">{{ guide.annoy.road }}</text>
          <circle class="road" [attr.cx]="x(lden())" [attr.cy]="y(byRoad())" r="6"/><circle class="air" [attr.cx]="x(lden())" [attr.cy]="y(byAircraft())" r="6"/>
        </svg>
        <p class="axis">Lden, dB(A)</p>
      </div>
      <div class="people" role="img" [attr.aria-label]="guide.annoy.people">@for (p of hundred; track p) { <i [class.on]="p < filled()"></i> }</div>
    </div>
    <label>{{ guide.annoy.lden }} <output>{{ lden() }} dB(A)</output>
      <input type="range" min="45" max="75" [value]="lden()" (input)="lden.set(+$any($event.target).value)"></label>
    <dl aria-live="polite">
      <div><dt><i></i>{{ guide.annoy.aircraft }}</dt><dd>{{ tenth(byAircraft()) }} <small>{{ guide.annoy.annoyed }}</small></dd></div>
      <div><dt><i class="road"></i>{{ guide.annoy.road }}</dt><dd>{{ tenth(byRoad()) }} <small>{{ guide.annoy.annoyed }}</small></dd></div>
    </dl>
    <p class="who" [class.over]="lden() > who.lden"><b>{{ lden() > who.lden ? '▲' : '●' }} {{ said(who.lden) }}</b> · {{ lden() > who.lden ? guide.annoy.above : guide.annoy.under }}</p>

    <label class="night">{{ guide.annoy.lnight }} <output>{{ lnight() }} dB(A)</output>
      <input type="range" min="40" max="65" [value]="lnight()" (input)="lnight.set(+$any($event.target).value)"></label>
    <div class="bar" aria-hidden="true"><b [style.width.%]="sleep()"></b></div>
    <dl aria-live="polite"><div><dt><i></i>{{ guide.annoy.aircraft }}</dt><dd>{{ tenth(sleep()) }} <small>{{ guide.annoy.sleep }}</small></dd></div></dl>
    <p class="who" [class.over]="lnight() > who.lnight"><b>{{ lnight() > who.lnight ? '▲' : '●' }} {{ said(who.lnight) }}</b> · {{ lnight() > who.lnight ? guide.annoy.above : guide.annoy.under }}</p>
    <small>{{ guide.annoy.source }}</small>`,
  styles: `
    .both { display: grid; grid-template-columns: minmax(0, 1fr) 170px; gap: 1.4rem; align-items: center; margin-bottom: .6rem; } @media (max-width: 620px) { .both { grid-template-columns: 1fr; } .people { max-width: 220px; margin: 0 auto; } }
    svg { display: block; width: 100%; touch-action: pan-y; cursor: crosshair; } .grid { stroke: var(--d-line); stroke-width: 1; } .tick { fill: var(--d-soft); font-size: 12px; dominant-baseline: middle; }
    path { fill: none; stroke-width: 2.5; stroke-linecap: round; } .air { stroke: var(--d-accent); } .road { stroke: var(--d-day); } circle { stroke: var(--d-card); stroke-width: 2; } circle.air { fill: var(--d-accent); } circle.road { fill: var(--d-day); }
    .name { stroke: none; font-size: 13px; font-weight: 700; dominant-baseline: middle; fill: var(--d-ink); } .at { stroke: var(--d-soft); stroke-width: 1; stroke-dasharray: 3 4; } .axis { margin: -.1rem 0 0; color: var(--d-soft); font-size: .8rem; text-align: center; }
    .people { display: grid; grid-template-columns: repeat(10, 1fr); gap: 4px; } .people i { aspect-ratio: 1; border: 1.5px solid var(--d-line); border-radius: 50%; transition: background .25s, border-color .25s; } .people i.on { border-color: var(--d-accent); background: var(--d-accent); }
    dl { display: grid; grid-template-columns: 1fr 1fr; gap: .8rem; margin-top: .9rem; } dt { color: var(--d-soft); font-size: .86rem; } dt i { display: inline-block; width: 12px; height: 12px; margin-right: .45rem; border-radius: 3px; background: var(--d-accent); } dt i.road { background: var(--d-day); }
    dd { font-size: 1.5rem; font-weight: 800; font-variant-numeric: tabular-nums; } dd small { display: block; color: var(--d-soft); font-size: .82rem; font-weight: 400; }
    .who { margin: .8rem 0 0; padding: .6rem .9rem; border-radius: 10px; background: var(--d-sky); font-size: .92rem; } .who.over b { color: var(--d-evening); }
    .night { margin-top: 2rem; padding-top: 1.4rem; border-top: 1px solid var(--d-line); } .bar { height: 14px; margin-top: .6rem; border-radius: 7px; background: var(--d-sky); overflow: hidden; } .bar b { display: block; height: 100%; border-radius: 0 7px 7px 0; background: var(--d-night); transition: width .25s; }`,
})
export class AnnoyLabComponent {
  @Input({ required: true }) guide!: GuideText;
  readonly w = AW; readonly h = AH; readonly pad = AP; readonly x = ax; readonly y = ay; readonly who = WHO; readonly tenth = tenth;
  readonly aircraft = shares(annoyedByAircraft); readonly roads = shares(annoyedByRoad);
  readonly end = { air: annoyedByAircraft(TO), road: annoyedByRoad(TO) };
  readonly hundred = Array.from({ length: 100 }, (_, i) => i);
  /** Shared with the zones below. */
  readonly lden   = model(60);
  readonly lnight = signal(50);
  readonly byAircraft = computed(() => annoyedByAircraft(this.lden()));
  readonly byRoad     = computed(() => annoyedByRoad(this.lden()));
  readonly filled     = computed(() => Math.round(this.byAircraft()));
  readonly sleep      = computed(() => sleepDisturbed(this.lnight()));
  said(limit: number): string { return fill(this.guide.annoy.who, limit); }

  aim(e: PointerEvent): void {
    if (e.type === 'pointermove' && e.pointerType !== 'mouse' && !e.buttons) return;
    const box = (e.currentTarget as SVGElement).getBoundingClientRect(), part = ((e.clientX - box.left) / box.width * AW - AP.l) / (AW - AP.l - AP.r);
    this.lden.set(Math.round(Math.max(FROM, Math.min(TO, FROM + part * (TO - FROM)))));
  }
}

/** The zones of the Walloon plan, and what each one opens. */
@Component({
  selector: 'app-guide-zones',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <label>{{ guide.annoy.lden }} <output>{{ lden() }} dB(A)</output>
      <input type="range" min="45" max="75" [value]="lden()" (input)="lden.set(+$any($event.target).value)"></label>
    <p aria-live="polite"><strong>{{ zone() ? guide.zones.title + ' ' + zone() : guide.zones.none }}</strong></p>
    <ol>@for (z of zones; track z.id; let i = $index) {
      <li [class.on]="zone() === z.id"><b>{{ guide.zones.rows[i][0] }}</b><span>{{ guide.zones.rows[i][1] }}</span></li>
    }</ol>
    <small>{{ guide.zones.source }}</small>`,
  styles: `
    p { margin: .8rem 0; } strong { font-size: 1.2rem; } ol { display: grid; gap: .5rem; list-style: none; }
    li { display: grid; grid-template-columns: 12rem 1fr; gap: .2rem 1rem; padding: .7rem .9rem; border: 1px solid var(--d-line); border-left: 6px solid var(--d-line); border-radius: 10px; color: var(--d-soft); transition: border-color .2s, background .2s; }
    li.on { border-color: var(--d-accent); background: var(--d-sky); color: var(--d-ink); } li b { color: var(--d-ink); } @media (max-width: 620px) { li { grid-template-columns: 1fr; } }`,
})
export class ZonesLabComponent {
  @Input({ required: true }) guide!: GuideText;
  readonly zones = ZONES;
  readonly lden = model(60);
  readonly zone = computed(() => zoneOf(this.lden()));
}
