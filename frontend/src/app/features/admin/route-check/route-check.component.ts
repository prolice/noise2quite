import { fromServer } from '../shared/server-texts';
import { DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, computed, effect, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { language, LANGUAGES, locale, TextPipe, tr, figure } from '../../../core/i18n/i18n';
import { HistoryDay } from '../../../core/models/history.models';
import { CorridorSettings, RouteCheckFlight, RouteChecks, RouteVerdict } from '../../../core/models/route-check.models';
import { ApiService } from '../../../core/services/api.service';
import { refusalMessage } from '../../../core/services/refusal-message';
import { ThemeService } from '../../../core/theme.service';
import { airportClock, airportTime, fullTime } from '../../map/services/airport-time';
import { landReturnText } from '../../map/services/land-return';
import {
  VERDICTS, VERDICT_NAME, VERDICT_SIGN, bins, byHour, byRoute, confidenceOf, explain, followedShare, groups, median, operatorOf, routeName, severity, tally, ticks, toCsv, whyAssigned,
} from './route-check-figures';
import { LandReturnReportComponent } from './land-return-report.component';
import { AdminBarComponent } from '../shared/admin-bar.component';

type Filter = 'all' | 'low-return' | RouteVerdict;
type Kind = 'all' | 'Departure' | 'Arrival';
interface Box { w: number; h: number; l: number; r: number; t: number; b: number; }
const LATERAL: Box = { w: 760, h: 230, l: 46, r: 14, t: 16, b: 30 }, VERTICAL: Box = { w: 760, h: 200, l: 46, r: 14, t: 14, b: 30 }, PLAN = { w: 360, h: 330, pad: 26 };
/** Offsets beyond this are drawn at the edge of the day picture. */
/** The map of the report draws this many flights at most: each one is read from the server. */
const MAP_FLIGHTS = 60;
const FAN_NM = 2.5;

/** Half-width of the corridor at a distance, margin included: the same rule as the server, for the picture of the day. */
function limitAt(s: CorridorSettings, departure: boolean, nm: number): number {
  return s.marginNm + (departure ? Math.min(s.halfWidthNm, s.startHalfWidthNm + s.splay * nm)
    : Math.min(s.halfWidthNm, Math.max(.1, nm * Math.tan(s.coneDeg * Math.PI / 180) + s.coneBaseNm)));
}
/** Only the farthest stay is named on the chart: the others keep their dot, and are all in the sentences. */
function named<T extends { over: number; text: string }>(marks: T[]): T[] {
  const top = Math.max(...marks.map(m => m.over));
  return marks.map(m => m.over === top ? m : { ...m, text: '' });
}
const line = (points: [number, number][]) => points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
/** The stretches of a line whose positions pass a test, each as a path of its own. */
function stretches<T>(rows: T[], inside: (row: T) => boolean, at: (row: T) => [number, number]): string {
  let out = '', run: [number, number][] = [];
  const close = () => { if (run.length) out += line(run.length > 1 ? run : [run[0], [run[0][0] + .1, run[0][1]]]); run = []; };
  for (const row of rows) inside(row) ? run.push(at(row)) : close();
  close();
  return out;
}

/**
 * How the departures and arrivals of a day followed the published routes: the day at a glance, what was detected and why,
 * what could not be judged and why, the route each flight is taken to have flown, and one flight position by position.
 * The published routes themselves are never drawn: only the flights, laid along the route they are nearest to.
 */
@Component({
  selector: 'app-admin-route-check',
  standalone: true,
  imports: [AdminBarComponent, DecimalPipe, LandReturnReportComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './route-check.component.html',
  styleUrls: ['../_admin-shared.scss', '../measures/measures.component.scss', './route-check.component.scss'],
  host: { '[attr.data-look]': 'theme.theme()', '(document:keydown.escape)': 'pick(null)' },
})
export class AdminRouteCheckComponent {
  private readonly api = inject(ApiService);
  readonly theme = inject(ThemeService);
  private readonly fan = viewChild<ElementRef<HTMLCanvasElement>>('fan');
  private readonly detailBox = viewChild<ElementRef<HTMLElement>>('detailBox');

  readonly verdicts = VERDICTS; readonly verdictName = VERDICT_NAME; readonly sign = VERDICT_SIGN;
  readonly routeName = routeName; readonly confidenceOf = confidenceOf; readonly confidenceWords = { high: tr('high'), medium: tr('medium'), low: tr('low') }; readonly lateralBox = LATERAL; readonly verticalBox = VERTICAL; readonly planBox = PLAN;

  readonly days    = signal<HistoryDay[]>([]);
  readonly zone    = signal('UTC');
  readonly date    = signal<string | null>(null);
  readonly data    = signal<RouteChecks | null>(null);
  readonly loading = signal(true);
  readonly error   = signal('');
  readonly filter  = signal<Filter>('all');
  readonly kind    = signal<Kind>('all');
  readonly search  = signal('');
  readonly pickedId = signal<string | null>(null);
  readonly detail  = signal<RouteCheckFlight | null>(null);
  readonly detailLoading = signal(false);
  readonly hover   = signal<number | null>(null);
  readonly fanTip  = signal<{ x: number; y: number; flight: RouteCheckFlight } | null>(null);
  private readonly drawn = signal(0);
  private asked = 0;

  readonly settings = computed(() => this.data()?.settings ?? null);
  readonly flights  = computed(() => this.data()?.flights ?? []);
  readonly all      = computed(() => tally(this.flights()));
  readonly share    = computed(() => followedShare(this.all()));
  readonly assigned = computed(() => {
    const list = this.flights().filter(f => f.assignment);
    const level = (l: string) => list.filter(f => confidenceOf(f.assignment!.confidence) === l).length;
    return { total: list.length, high: level('high'), medium: level('medium'), low: level('low'), shared: list.filter(f => f.assignment!.same.length).length };
  });

  /** Deviations, the farthest beyond the limit first. */
  readonly deviations = computed(() => {
    const s = this.settings();
    return !s ? [] : this.flights().filter(f => f.verdict === 'Deviated').sort((a, b) => severity(b) - severity(a))
      .map(f => ({ flight: f, why: explain(f, s), kept: f.excursions.filter(e => e.kept) }));
  });
  readonly deviationFigures = computed(() => {
    const kept = this.deviations().flatMap(d => d.kept), lateral = kept.filter(e => !e.vertical), vertical = kept.filter(e => e.vertical);
    return {
      stays: kept.length, lateral: lateral.length, vertical: vertical.length, right: lateral.filter(e => e.side > 0).length, left: lateral.filter(e => e.side < 0).length,
      seconds: median(kept.map(e => e.seconds)), farthest: lateral.length ? Math.max(...lateral.map(e => e.max)) : null, height: median(kept.map(e => e.heightFt)),
    };
  });
  /** Departures that came back over land after going out to sea, where the airport has a least altitude for it: the lowest first. */
  readonly returns = computed(() => {
    const limit = this.data()?.landReturnFt;
    if (limit == null) return null;
    const list = this.flights().filter(f => f.landReturn), of = (status: string) => list.filter(f => f.landReturn!.status === status);
    return {
      limit, total: list.length, above: of('Above').length, unknown: of('Unknown'),
      low: of('Below').sort((a, b) => a.landReturn!.altitudeFt! - b.landReturn!.altitudeFt!).map(f => ({ flight: f, why: landReturnText(f.landReturn!) })),
    };
  });
  /** What was not judged, by reason. */
  readonly unjudged = computed(() => {
    const s = this.settings();
    if (!s) return [];
    const title: Record<string, string> = {
      rebuilt: tr('Track rebuilt from scattered positions'), 'no-height': tr('No usable height'), 'no-route': tr('No route of this kind loaded'),
      'not-in-reach': tr('Nothing recorded where routes are judged'), 'off-routes': tr('Flew none of the published routes'), holes: tr('Too many holes in the data'),
    };
    const by = new Map<string, RouteCheckFlight[]>();
    for (const f of this.flights()) if (f.reason) by.set(f.reason, [...(by.get(f.reason) ?? []), f]);
    return [...by].map(([reason, list]) => ({ reason, title: title[reason] ?? reason, flights: list, why: explain(list[0], s)[0], one: list.length === 1 }))
      .sort((a, b) => b.flights.length - a.flights.length);
  });

  readonly kindRows  = computed(() => groups(this.flights(), f => f.kind === 'Departure' ? tr('Departures') : tr('Arrivals')));
  readonly routes    = computed(() => byRoute(this.flights()));
  readonly operators = computed(() => groups(this.flights(), operatorOf).slice(0, 8));
  readonly types     = computed(() => groups(this.flights(), f => f.aircraftType?.trim() || null).slice(0, 8));
  readonly hours     = computed(() => {
    const rows = byHour(this.flights(), this.zone()), top = Math.max(1, ...rows.map(r => r.total));
    const w = 760, h = 190, l = 30, b = 24, t = 10, slot = (w - l - 6) / 24, bar = slot - 4, y = (v: number) => t + (h - t - b) * (1 - v / top);
    return {
      w, h, top, base: h - b,
      grid: ticks(0, top, 4).map(v => ({ v, y: y(v) })),
      bars: rows.map((r, hour) => {
        let from = 0;
        const parts = VERDICTS.filter(v => r[v]).map(v => { const part = { verdict: v, y: y(from + r[v]), h: Math.max(0, y(from) - y(from + r[v]) - 2), count: r[v] }; from += r[v]; return part; });
        return { hour, x: l + hour * slot + 2, w: bar, total: r.total, parts, text: `${String(hour).padStart(2, '0')}:00 — ${tr(r.total === 1 ? '{0} flight' : '{0} flights', r.total)}` + VERDICTS.filter(v => r[v]).map(v => `, ${r[v]} ${VERDICT_NAME[v].toLowerCase()}`).join('') };
      }),
    };
  });
  /** Mean distance to the axis of the flights judged: how tight the traffic is inside the corridor. */
  readonly spread = computed(() => {
    const values = this.flights().filter(f => f.meanOffsetNm != null && (f.verdict === 'Followed' || f.verdict === 'Deviated')).map(f => f.meanOffsetNm!);
    const step = .01, rows = bins(values, step, 15), top = Math.max(1, ...rows.map(r => r.count));
    const w = 360, h = 190, l = 30, b = 24, t = 10, slot = (w - l - 6) / rows.length, y = (v: number) => t + (h - t - b) * (1 - v / top);
    return {
      w, h, base: h - b, count: values.length, median: median(values), within: values.filter(v => v <= .05).length,
      grid: ticks(0, top, 4).map(v => ({ v, y: y(v) })),
      bars: rows.map((r, i) => ({ x: l + i * slot + 1, w: slot - 2, y: y(r.count), h: h - b - y(r.count), count: r.count, label: i % 3 === 0 ? figure(r.from, 2) : '',
        text: `${i === rows.length - 1 ? tr('{0} NM or more', figure(r.from, 2)) : tr('{0} to {1} NM', figure(r.from, 2), figure(r.to, 2))} — ${tr(r.count === 1 ? '{0} flight' : '{0} flights', r.count)}` })),
    };
  });

  readonly shown = computed(() => {
    const f = this.filter(), k = this.kind(), q = this.search().trim().toUpperCase();
    return this.flights().filter(x => (f === 'all' || (f === 'low-return' ? x.landReturn?.status === 'Below' : x.verdict === f)) && (k === 'all' || x.kind === k)
      && (!q || `${x.callsign ?? ''} ${x.icao24} ${x.aircraftType ?? ''} ${x.assignment?.route ?? ''}`.toUpperCase().includes(q)))
      .sort((a, b) => a.startUtc - b.startUtc);
  });
  readonly picked = computed(() => this.flights().find(f => f.id === this.pickedId()) ?? null);
  readonly pickedWhy = computed(() => { const f = this.picked(), s = this.settings(); return f && s ? [...explain(f, s), ...(f.landReturn ? [landReturnText(f.landReturn)] : [])] : []; });
  readonly pickedAssigned = computed(() => { const f = this.picked(), s = this.settings(); return f?.assignment && s ? whyAssigned(f.assignment, s) : ''; });
  readonly candidates = computed(() => {
    const list = this.picked()?.candidates ?? [], top = Math.max(.2, ...list.map(c => c.trackOffsetNm));
    return list.slice(0, 8).map((c, i) => ({ ...c, bar: Math.max(2, c.share != null ? c.share * 100 : c.trackOffsetNm / top * 100), first: i === 0, same: this.picked()!.assignment?.same.includes(c.id) ?? false }));
  });

  /** The flight picked, position by position: to the side, in height, and seen from above. */
  readonly charts = computed(() => {
    const f = this.detail(), s = this.settings();
    if (!f?.positions?.length || !s || f.id !== this.pickedId()) return null;
    const departure = f.kind === 'Departure', rows = f.positions as number[][], kept = f.excursions.filter(e => e.kept);
    const inStay = (vertical: boolean) => (r: number[]) => kept.some(e => e.vertical === vertical && r[0] >= e.fromUtc && r[0] <= e.toUtc);
    const xOf = (r: number[]) => departure ? r[4] : -r[4];
    const xs = rows.map(xOf), x0 = departure ? 0 : -Math.max(s.approachNm, ...rows.map(r => r[4])), x1 = departure ? Math.max(2, ...xs) : 0;
    const scale = (box: Box) => (v: number) => box.l + (v - x0) / (x1 - x0) * (box.w - box.l - box.r);
    const xTicks = (box: Box) => ticks(x0, x1, 8).map(v => ({ x: scale(box)(v), text: `${Math.abs(v)}` }));
    const gaps = (box: Box) => f.gaps.map(g => { const a = scale(box)(departure ? g.fromNm : -g.fromNm), b = scale(box)(departure ? g.toNm : -g.toNm); return { x: Math.min(a, b), w: Math.abs(b - a) }; });

    // To the side: the pilot's right is down, as on the picture of the day.
    const L = LATERAL, lx = scale(L), yMax = Math.max(1.5, ...rows.map(r => Math.abs(r[5]) * 1.12)), ly = (v: number) => L.t + (v + yMax) / (2 * yMax) * (L.h - L.t - L.b);
    const lateral = {
      x: xTicks(L), y: ticks(-yMax, yMax, 6).map(v => ({ y: ly(v), text: `${Math.abs(v)}` })), zero: ly(0), gaps: gaps(L),
      band: line([...rows.map(r => [lx(xOf(r)), ly(-r[6])] as [number, number]), ...[...rows].reverse().map(r => [lx(xOf(r)), ly(r[6])] as [number, number])]) + 'Z',
      top: line(rows.map(r => [lx(xOf(r)), ly(-r[6])])), bottom: line(rows.map(r => [lx(xOf(r)), ly(r[6])])),
      flight: line(rows.map(r => [lx(xOf(r)), ly(r[5])])), outside: stretches(rows, inStay(false), r => [lx(xOf(r)), ly(r[5])]),
      marks: named(kept.filter(e => !e.vertical).map(e => { const r = rows.filter(x => x[0] >= e.fromUtc && x[0] <= e.toUtc).reduce((a, b) => Math.abs(b[5]) > Math.abs(a[5]) ? b : a);
        return { x: lx(xOf(r)), y: ly(r[5]), up: r[5] > 0, over: e.over, text: `${tr(e.side > 0 ? '{0} NM right' : '{0} NM left', figure(e.max, 2))} · ${Math.round(e.seconds)} s` }; })),
    };

    // In height: the floor of a climb, or the slope of a landing where it holds.
    const V = VERTICAL, vx = scale(V), hMax = Math.max(1000, ...rows.map(r => r[3] * 1.08)), vy = (v: number) => V.t + (1 - Math.max(0, v) / hMax) * (V.h - V.t - V.b);
    const withLimit = rows.filter(r => r[7] != null), nominal = (r: number[]) => r[3] - r[7];
    const vertical = {
      x: xTicks(V), y: ticks(0, hMax, 5).map(v => ({ y: vy(v), text: v.toLocaleString(locale()) })), gaps: gaps(V), has: withLimit.length > 1,
      limit: departure ? line(withLimit.map(r => [vx(xOf(r)), vy(nominal(r) - r[8])])) : '',
      under: departure && withLimit.length > 1 ? line([...withLimit.map(r => [vx(xOf(r)), vy(nominal(r) - r[8])] as [number, number]), [vx(xOf(withLimit[withLimit.length - 1])), vy(0)], [vx(xOf(withLimit[0])), vy(0)]]) + 'Z' : '',
      band: !departure && withLimit.length > 1 ? line([...withLimit.map(r => [vx(xOf(r)), vy(nominal(r) + r[8])] as [number, number]), ...[...withLimit].reverse().map(r => [vx(xOf(r)), vy(nominal(r) - r[8])] as [number, number])]) + 'Z' : '',
      slope: !departure ? line(withLimit.map(r => [vx(xOf(r)), vy(nominal(r))])) : '',
      flight: line(rows.map(r => [vx(xOf(r)), vy(r[3])])), outside: stretches(rows, inStay(true), r => [vx(xOf(r)), vy(r[3])]),
      ceiling: departure && s.ceilingFt <= hMax ? vy(s.ceilingFt) : null,
    };

    // From above, north up: the whole recorded flight, and the stretch that is judged.
    const track = f.track ?? [], lat0 = rows[0][1], k = Math.cos(lat0 * Math.PI / 180) * 60;
    const flat = (lat: number, lon: number): [number, number] => [(lon - rows[0][2]) * k, -(lat - lat0) * 60];
    const near = track.filter(t => { const [x, y] = flat(t[1], t[2]); return Math.hypot(x, y) < 22; }), points = (near.length ? near : track).map(t => flat(t[1], t[2]));
    const minX = Math.min(...points.map(p => p[0])), maxX = Math.max(...points.map(p => p[0])), minY = Math.min(...points.map(p => p[1])), maxY = Math.max(...points.map(p => p[1]));
    const zoom = Math.min((PLAN.w - 2 * PLAN.pad) / Math.max(.5, maxX - minX), (PLAN.h - 2 * PLAN.pad) / Math.max(.5, maxY - minY));
    const px = ([x, y]: [number, number]): [number, number] => [PLAN.w / 2 + (x - (minX + maxX) / 2) * zoom, PLAN.h / 2 + (y - (minY + maxY) / 2) * zoom];
    const at = (r: number[]) => px(flat(r[1], r[2])), barNm = [5, 2, 1, .5].find(n => n * zoom < 110) ?? .5, end = departure ? rows[0] : rows[rows.length - 1];
    const plan = {
      whole: line(points.map(px)), judged: line(rows.map(at)), outside: stretches(rows, inStay(false), at),
      runway: at(end), runwayText: departure ? tr('take-off') : tr('landing'), bar: barNm * zoom, barText: `${barNm} NM`,
      worst: kept.filter(e => !e.vertical).map(e => px(flat(e.lat, e.lon))),
    };
    return { rows, departure, lateral, vertical, plan, xOf, lx, ly, vx, vy, at, x0, x1 };
  });
  /** What the pointer is on, in the three pictures at once. */
  readonly cursor = computed(() => {
    const c = this.charts(), i = this.hover();
    if (!c || i == null || !c.rows[i]) return null;
    const r = c.rows[i], [px, py] = c.at(r);
    return {
      lx: c.lx(c.xOf(r)), ly: c.ly(r[5]), vx: c.vx(c.xOf(r)), vy: c.vy(r[3]), px, py, time: airportClock(r[0], this.zone()), along: r[4], offset: r[5], limit: r[6], height: r[3],
      vertical: r[7] as number | null, verticalLimit: r[8] as number | null, outside: Math.abs(r[5]) > r[6],
    };
  });

  constructor() {
    this.api.getHistoryDays().subscribe({
      next: d => {
        this.zone.set(d.timezone);
        const days = [...d.days].filter(x => x.tracks > 0).sort((a, b) => b.date.localeCompare(a.date));
        this.days.set(days);
        // The last day that is over: its night run has archived every track.
        const now = Date.now() / 1000;
        // A day asked for in the address (from the night runs) comes first.
        const asked = new URLSearchParams(location.hash.split('?')[1] ?? '').get('day');
        days.length ? this.choose((days.find(x => x.date === asked) ?? days.find(x => x.toUtc <= now) ?? days[0]).date) : this.loading.set(false);
      },
      error: e => { this.error.set(fromServer(refusalMessage(e, tr('The days could not be read.')))); this.loading.set(false); },
    });

    effect(() => { this.data(); this.pickedId(); this.theme.theme(); this.drawn(); this.paint(); });
    afterNextRender(() => {
      const canvas = this.fan()?.nativeElement;
      if (!canvas) return;
      const watch = new ResizeObserver(() => this.paint());
      watch.observe(canvas);
      this.stop = () => watch.disconnect();
    });
    inject(DestroyRef).onDestroy(() => { this.stop(); cancelAnimationFrame(this.frame); });
  }
  private stop: () => void = () => {};
  private frame = 0;

  dayName(date: string): string {
    return new Intl.DateTimeFormat(locale(), { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(Date.parse(`${date}T12:00:00Z`));
  }
  time(utc: number): string { return airportTime(utc, this.zone()); }
  moment(f: RouteCheckFlight): string { return this.time(f.kind === 'Departure' ? f.startUtc : f.endUtc); }
  percent(share: number | null): string { return share == null ? '–' : `${figure(share * 100, share > .995 && share < 1 ? 1 : 0)} %`; }
  worst(f: RouteCheckFlight): string {
    const kept = f.excursions.filter(e => e.kept);
    if (!kept.length) return '';
    const e = kept.reduce((a, b) => (b.vertical ? b.over / 1000 : b.over) > (a.vertical ? a.over / 1000 : a.over) ? b : a);
    return e.vertical ? tr(e.side > 0 ? '{0} ft above' : '{0} ft under', Math.round(e.max)) : tr(e.side > 0 ? '{0} NM right' : '{0} NM left', figure(e.max, 2));
  }

  choose(date: string): void {
    const day = this.days().find(d => d.date === date);
    if (!day) return;
    const asked = ++this.asked;
    this.date.set(date); this.loading.set(true); this.error.set(''); this.reportNote.set(null); this.pick(null);
    this.api.getRouteChecks(day.fromUtc, day.toUtc, true).subscribe({
      next: d => {
        if (asked !== this.asked) return;
        this.data.set(d); this.loading.set(false); this.animate();
        const first = d.flights.filter(f => f.verdict === 'Deviated').sort((a, b) => severity(b) - severity(a))[0];
        if (first) this.pick(first.id, false);
      },
      error: e => { if (asked === this.asked) { this.data.set(null); this.loading.set(false); this.error.set(fromServer(refusalMessage(e, tr('The day could not be compared with the routes.')))); } },
    });
  }

  pick(id: string | null, scroll = true): void {
    this.pickedId.set(id); this.hover.set(null);
    const f = this.flights().find(x => x.id === id);
    if (!f) { this.detail.set(null); return; }
    if (scroll) this.detailBox()?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    if (f.verdict === 'NoRoute' || f.reason === 'rebuilt') { this.detail.set(null); return; }
    this.detailLoading.set(true);
    this.api.getRouteCheckOfFlight(f.icao24, f.startUtc).subscribe({
      next: d => { if (this.pickedId() === id) { this.detail.set(d); this.detailLoading.set(false); } },
      error: () => { if (this.pickedId() === id) { this.detail.set(null); this.detailLoading.set(false); } },
    });
  }
  step(by: number): void {
    const list = this.shown(), i = list.findIndex(f => f.id === this.pickedId()), next = list[(i + by + list.length) % list.length];
    if (next) this.pick(next.id, false);
  }

  /** The position nearest to the pointer, along the route. */
  point(event: MouseEvent, box: Box): void {
    const c = this.charts();
    if (!c) return;
    const svg = event.currentTarget as SVGElement, r = svg.getBoundingClientRect();
    const v = c.x0 + ((event.clientX - r.left) / r.width * box.w - box.l) / (box.w - box.l - box.r) * (c.x1 - c.x0);
    let best = 0;
    c.rows.forEach((row, i) => { if (Math.abs(c.xOf(row) - v) < Math.abs(c.xOf(c.rows[best]) - v)) best = i; });
    this.hover.set(best);
  }

  /** The report is written in the language the reader chose for the site; this page itself is in English. */
  readonly reportLanguage = LANGUAGES.find(l => l.id === language())?.name ?? 'English';
  readonly reporting  = signal(false);
  readonly reportNote = signal<{ text: string; bad: boolean } | null>(null);
  readonly reportStep = signal('');

  /**
   * The day as a document to hand over, in the language of the reader: figures, the deviations on a map and in a table,
   * what was not judged, and the method. The flights that deviated are read one by one for their positions.
   */
  async report(): Promise<void> {
    const d = this.data(), date = this.date();
    if (!d || !date || this.reporting()) return;
    this.reporting.set(true); this.reportNote.set(null); this.reportStep.set(tr('Preparing…'));
    try {
      // The library, the letters and the report itself are only loaded when one is asked for.
      const [{ newSitePdf }, { writeRouteCheckReport, staysOf }, { drawReportMap, mapDataOf }] =
        await Promise.all([import('../../../core/report/site-report'), import('./route-check-report-pdf'), import('./route-check-map')]);
      const stays = staysOf(d.flights), wanted = [...new Map(stays.map(x => [x.flight.id, x.flight])).values()].slice(0, MAP_FLIGHTS);
      let map: Awaited<ReturnType<typeof drawReportMap>> = null, shown = 0;
      try {
        const [corridors, points] = await Promise.all([firstValueFrom(this.api.getRouteCorridors()), firstValueFrom(this.api.getPoints())]);
        const read: RouteCheckFlight[] = [];
        // One after the other: the server is small.
        for (const f of wanted) {
          this.reportStep.set(tr('Reading the tracks… {0} / {1}', read.length + 1, wanted.length));
          read.push(await firstValueFrom(this.api.getRouteCheckOfFlight(f.icao24, f.startUtc)));
        }
        this.reportStep.set(tr('Drawing the map…'));
        const stations = points.features.filter(p => p.properties.enabled !== false).map(p => ({ id: p.properties.id, lat: p.geometry.coordinates[1], lon: p.geometry.coordinates[0] }));
        // A flight read alone has its own id: the stays keep the numbers of the day, flight by flight and in order.
        const numbers = new Map<string, number>();
        read.forEach((f, i) => { const mine = stays.filter(x => x.flight.id === wanted[i].id); f.excursions.forEach((e, k) => { const same = mine.find(x => x.id.endsWith(`#${k}`)); if (e.kept && same) numbers.set(`${f.id}#${k}`, same.number); }); });
        map = await drawReportMap(mapDataOf(read, numbers, corridors.corridors, stations));
        shown = read.length;
      } catch (error) { console.warn('[RouteCheckReport] no map', error); }
      this.reportStep.set(tr('Writing the report…'));
      const pdf = await newSitePdf();
      await writeRouteCheckReport(pdf, d, date, Date.now() / 1000, map ? { ...map, shown } : null);
      pdf.save(`route-check-report_${d.airport}_${date}_${language()}.pdf`);
      this.reportNote.set({ text: map || !stays.length ? `✓ ${tr('Report downloaded.')}` : `✓ ${tr('Report downloaded, without its map: the tracks or the map tiles could not be read.')}`, bad: false });
    } catch (error) {
      console.error('[RouteCheckReport]', error);
      this.reportNote.set({ text: tr('The report could not be made. Try again in a moment.'), bad: true });
    } finally { this.reporting.set(false); }
  }

  download(): void {
    const d = this.data();
    if (!d) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob(['\ufeff' + toCsv(d.flights, d.timezone, fullTime, d.landReturnFt != null)], { type: 'text/csv;charset=utf-8' }));
    link.download = `route-check-${d.airport}-${this.date()}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  // ── The day in the corridor ────────────────────────────────────────────────────────────────
  /** Arrivals come in from the left, departures leave to the right; the runway is in the middle. */
  private frameOf(canvas: HTMLCanvasElement) {
    const s = this.settings()!, w = canvas.clientWidth, h = canvas.clientHeight;
    const far = Math.min(16, Math.max(6, ...this.flights().filter(f => f.kind === 'Departure').flatMap(f => f.path?.length ? [f.path[f.path.length - 1][0]] : [])));
    const x0 = -s.approachNm - .3, x1 = far + .3, l = 14, r = 14, t = 26, b = 30;
    return { s, w, h, x0, x1, far, x: (nm: number) => l + (nm - x0) / (x1 - x0) * (w - l - r), y: (nm: number) => t + (nm + FAN_NM) / (2 * FAN_NM) * (h - t - b), t, b, l, r };
  }
  private animate(): void {
    cancelAnimationFrame(this.frame);
    if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) { this.drawn.set(1); return; }
    const start = performance.now(), tick = (now: number) => {
      const p = Math.min(1, (now - start) / 1500);
      this.drawn.set(p);
      if (p < 1) this.frame = requestAnimationFrame(tick);
    };
    this.drawn.set(0);
    this.frame = requestAnimationFrame(tick);
  }
  private paint(): void {
    const canvas = this.fan()?.nativeElement, s = this.settings();
    if (!canvas || !s || !canvas.clientWidth) return;
    const g = canvas.getContext('2d');
    if (!g) return;
    const ratio = Math.min(2, globalThis.devicePixelRatio || 1), f = this.frameOf(canvas);
    if (canvas.width !== Math.round(f.w * ratio) || canvas.height !== Math.round(f.h * ratio)) { canvas.width = Math.round(f.w * ratio); canvas.height = Math.round(f.h * ratio); }
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, f.w, f.h);
    g.font = '600 11px system-ui, sans-serif';

    // The corridor, both ways from the runway.
    const edge = (departure: boolean, sign: number) => {
      const end = departure ? f.far : s.approachNm;
      for (let nm = s.skipNm; nm <= end + 1e-6; nm += .1) g.lineTo(f.x(departure ? nm : -nm), f.y(sign * limitAt(s, departure, nm)));
    };
    for (const departure of [false, true]) {
      g.beginPath(); edge(departure, -1);
      const end = departure ? f.far : s.approachNm;
      for (let nm = end; nm >= s.skipNm - 1e-6; nm -= .1) g.lineTo(f.x(departure ? nm : -nm), f.y(limitAt(s, departure, nm)));
      g.closePath(); g.fillStyle = 'rgba(132, 185, 243, .13)'; g.fill();
      for (const sign of [-1, 1]) { g.beginPath(); edge(departure, sign); g.strokeStyle = 'rgba(132, 185, 243, .7)'; g.setLineDash([5, 4]); g.lineWidth = 1; g.stroke(); }
    }
    g.setLineDash([]);
    g.strokeStyle = 'rgba(255, 255, 255, .16)'; g.beginPath(); g.moveTo(f.x(f.x0), f.y(0)); g.lineTo(f.x(f.x1), f.y(0)); g.stroke();
    g.fillStyle = '#b9c8e4'; g.textAlign = 'center';
    for (let nm = -Math.floor(s.approachNm); nm <= f.far; nm += 2) {
      if (!nm) continue;
      g.fillRect(f.x(nm), f.h - f.b + 4, 1, 5); g.fillText(`${Math.abs(nm)}`, f.x(nm), f.h - f.b + 21);
    }
    g.textAlign = 'left'; g.fillText(tr('ARRIVALS  ·  NM before the threshold'), f.x(f.x0), 14);
    g.textAlign = 'right'; g.fillText(tr('NM after the runway  ·  DEPARTURES'), f.x(f.x1), 14);
    g.textAlign = 'left'; g.fillStyle = 'rgba(185, 200, 228, .75)';
    g.fillText(tr('left of the route'), f.x(f.x0), f.t + 12); g.fillText(tr('right of the route'), f.x(f.x0), f.h - f.b - 5);
    // The runway.
    g.fillStyle = '#fff'; g.beginPath(); g.roundRect(f.x(0) - 3, f.y(0) - 13, 6, 26, 3); g.fill();

    // What goes further than the picture leaves it: no line is bent along its edge.
    g.save(); g.beginPath(); g.rect(f.l, f.t, f.w - f.l - f.r, f.h - f.t - f.b); g.clip();
    const progress = this.drawn(), picked = this.pickedId();
    const trace = (flight: RouteCheckFlight, onlyOutside: boolean) => {
      const path = flight.path ?? [], departure = flight.kind === 'Departure';
      // A departure is laid from the runway on, an arrival from far out down to the runway: both read left to right.
      const ordered = departure ? path : [...path].sort((a, b) => b[0] - a[0]), upTo = Math.ceil(ordered.length * progress);
      g.beginPath();
      let open = false;
      for (let i = 0; i < upTo; i++) {
        const [nm, offset, , outside] = ordered[i];
        if (onlyOutside && !outside) { open = false; continue; }
        const x = f.x(departure ? nm : -nm), y = f.y(offset);
        open ? g.lineTo(x, y) : g.moveTo(x, y);
        open = true;
      }
      g.stroke();
    };
    g.lineJoin = 'round'; g.lineCap = 'round';
    g.lineWidth = 1; g.strokeStyle = 'rgba(132, 185, 243, .32)';
    for (const flight of this.flights()) if (flight.verdict === 'Followed') trace(flight, false);
    g.strokeStyle = 'rgba(185, 200, 228, .5)'; g.setLineDash([2, 4]);
    for (const flight of this.flights()) if (flight.verdict === 'NotAssessable') trace(flight, false);
    g.setLineDash([]);
    for (const flight of this.flights()) if (flight.verdict === 'Deviated') {
      g.lineWidth = 1.4; g.strokeStyle = 'rgba(255, 190, 140, .8)'; trace(flight, false);
      g.lineWidth = 3.2; g.strokeStyle = '#ff9a4d'; trace(flight, true);
    }
    const one = this.flights().find(x => x.id === picked);
    if (one?.path?.length) { g.lineWidth = 2.6; g.strokeStyle = '#fff'; g.shadowColor = 'rgba(255,255,255,.7)'; g.shadowBlur = 8; trace(one, false); g.shadowBlur = 0; }
    g.restore();
  }
  /** The flight whose line passes nearest to the pointer. */
  private nearest(event: MouseEvent): RouteCheckFlight | null {
    const canvas = this.fan()?.nativeElement;
    if (!canvas || !this.settings()) return null;
    const f = this.frameOf(canvas), r = canvas.getBoundingClientRect(), mx = event.clientX - r.left, my = event.clientY - r.top;
    let best: RouteCheckFlight | null = null, bestD = Infinity;
    for (const flight of this.flights()) for (const [nm, offset] of flight.path ?? []) {
      const dx = f.x(flight.kind === 'Departure' ? nm : -nm) - mx, dy = f.y(offset) - my;
      // A flight that left its corridor is found before the many that did not.
      const d = dx * dx + dy * dy - (flight.verdict === 'Deviated' ? 30 : 0);
      if (d < bestD) { bestD = d; best = flight; }
    }
    return bestD < 12 * 12 ? best : null;
  }
  fanMove(event: MouseEvent): void {
    const flight = this.nearest(event), r = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.fanTip.set(flight ? { x: Math.min(r.width - 190, Math.max(0, event.clientX - r.left + 14)), y: Math.max(0, event.clientY - r.top - 54), flight } : null);
  }
  fanClick(event: MouseEvent): void { const flight = this.nearest(event); if (flight) this.pick(flight.id); }
}
