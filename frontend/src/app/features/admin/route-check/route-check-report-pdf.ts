import type { jsPDF } from 'jspdf';
import { locale, tr } from '../../../core/i18n/i18n';
import { CorridorSettings, RouteCheckFlight, RouteChecks, RouteExcursion } from '../../../core/models/route-check.models';
import { L, R, SITE, Sheet } from '../../../core/report/site-report';
import { airportClock, fullTime } from '../../map/services/airport-time';
import { MAP_CREDIT, ReportMap } from './route-check-map';
import { Tally, byHour, byRoute, followedShare, groups, median, severity, tally } from './route-check-figures';

/**
 * The route check of one day as a document to hand over, in the language of the reader and with the look of the site:
 * the day in figures, where flights left their corridor on a map, each deviation with the limit it crossed, what was not
 * judged, and how flights are judged.
 */
const num = (x: number, digits = 0): string => x.toLocaleString(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits });
const share = (part: number, of: number): string => of ? tr('{0} %', num(100 * part / of, 1)) : '–';
const name = (f: RouteCheckFlight): string => f.callsign?.trim() || f.icao24.toUpperCase();
const OTHER = '#94a3b8';

/** Which limit of the corridor a stay outside went through: a wall named by the side of the route it stands on, the floor or the ceiling. */
export function limitName(e: RouteExcursion): string {
  if (e.vertical) return e.side > 0 ? tr('Ceiling') : tr('Floor');
  if (!e.entry) return e.side > 0 ? tr('Right wall') : tr('Left wall');
  const out = (e.entry.outDeg % 360 + 360) % 360;
  return out >= 315 || out < 45 ? tr('North wall') : out < 135 ? tr('East wall') : out < 225 ? tr('South wall') : tr('West wall');
}

export interface Stay { number: number; flight: RouteCheckFlight; e: RouteExcursion; /** Same as on the map: the flight, then its place among the stays of that flight. */ id: string; }
/** The stays outside that count, the flights farthest beyond the limit first: the table and the map give them the same numbers. */
export function staysOf(flights: readonly RouteCheckFlight[]): Stay[] {
  return flights.filter(f => f.verdict === 'Deviated').sort((a, b) => severity(b) - severity(a))
    .flatMap(f => f.excursions.map((e, i) => ({ flight: f, e, id: `${f.id}#${i}` })).filter(x => x.e.kept))
    .map((x, i) => ({ ...x, number: i + 1 }));
}

function reasonName(reason: string): string {
  switch (reason) {
    case 'rebuilt': return tr('Track rebuilt from scattered positions');
    case 'no-height': return tr('No usable height');
    case 'no-route': return tr('No route of this kind loaded');
    case 'not-in-reach': return tr('Nothing recorded where routes are judged');
    case 'off-routes': return tr('Flew none of the published routes');
    case 'holes': return tr('Too many holes in the data');
    default: return reason;
  }
}
function reasonWhy(reason: string, s: CorridorSettings): string {
  switch (reason) {
    case 'rebuilt': return tr('The turns of such a track are not its own, so nothing is judged.');
    case 'no-height': return tr('No position in the air has a height that can be used.');
    case 'no-route': return tr('The routes of this kind are not loaded for this airport.');
    case 'not-in-reach': return tr('Fewer than {0} positions were recorded on the stretch that is judged.', s.minPositions);
    case 'off-routes': return tr('Circuits, visual approaches and training flights are in this case.');
    case 'holes': return tr('More than {0} % of the stretch judged has no position.', num(s.gapShare * 100));
    default: return '';
  }
}

/** How flights are judged, in sentences: the report is read without the site. */
export function methodOf(s: CorridorSettings): string[] {
  return [
    tr('Each departure or arrival is given the published route whose corridor holds the most of its miles (the first {1} NM of a departure, the last {2} NM of a landing), the nearest axis deciding between equals: a deduction, not the clearance it received. Under {3} %, it is given none. Routes that follow the same line within {0} NM cannot be told apart, and the flight is judged against each of them.', num(s.sameRouteNm, 2), num(s.assignNm), num(s.approachNm), num((s.assignMinShare ?? 0.3) * 100)),
    tr('A departure is judged from {0} NM after the runway up to {1} ft above it, or to the end of its route. Its corridor is {2} NM wide on each side at the start and widens to {3} NM. It must also climb above a floor of {4} ft per NM.',
      num(s.skipNm, 2), num(s.ceilingFt), num(s.startHalfWidthNm, 2), num(s.halfWidthNm, 2), num(s.floorFtPerNm)),
    tr('An arrival is judged on the last {0} NM before the threshold, in a cone of {1}° around the axis, and against the {2}° slope.', num(s.approachNm), num(s.coneDeg), num(s.slopeDeg)),
    tr('A margin of {0} NM is added to every half-width. A stay outside counts when it lasts {1} s or more.', num(s.marginNm, 2), num(s.minSeconds)),
    tr('A route that turns back sharply is flown over its point, then round a circle to the next point, as its chart draws it; other corners are rounded.'),
    tr('A flight is not judged when fewer than {0} positions were recorded where routes are judged, or when more than {1} % of that stretch has no position for {2} s or more.', s.minPositions, num(s.gapShare * 100), num(s.gapSeconds)),
  ];
}

export function limitsOf(): string[] {
  return [
    tr('The positions are those broadcast by the aircraft and received by volunteers: they may be missing, late or a few tens of metres aside.'),
    tr('The route of a flight is deduced from its track. The clearance given by air traffic control is not known: a heading, a direct routing or a go-around are normal and appear here as deviations.'),
    tr('The corridors are those of this site, built from the published routes with the widths given above. They are not a legal tolerance, and nothing here proves that a rule was broken.'),
    tr('Heights are above the runway and come from the pressure altitude sent by the aircraft, corrected with the weather of the day when it is known.'),
    tr('Overflights and local flights are compared with no route and are not in this report.'),
  ];
}

/** "Wednesday 23 December 2026", as the language of the reader writes it. */
export function dayName(date: string): string {
  return new Intl.DateTimeFormat(locale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
}

/** @param map The picture of the deviations, when the browser could draw it. `shown`: how many flights are on it. */
export async function writeRouteCheckReport(pdf: jsPDF, d: RouteChecks, date: string, generatedUtc: number, map: (ReportMap & { shown: number }) | null = null): Promise<void> {
  const p = new Sheet(pdf), s = d.settings, zone = d.timezone, flights = d.flights, t = tally(flights), judged = t.Followed + t.Deviated, followed = followedShare(t);
  const warning = tr('A deviation is a fact, not a fault'), title = tr('Route check report');
  let section = 0, figure = 0;
  const caption = (text: string) => p.small(tr('Figure {0}. {1}', ++figure, text));
  pdf.setProperties({ title: `${title}, ${d.airport}, ${date}`, subject: warning, creator: 'Noise2Quite' });

  // ── First page ────────────────────────────────────────────────────────────
  p.cover('Noise2Quite', title, `${d.airport} · ${dayName(date)}`, [
    tr('{0} flights compared', num(t.total)), tr('{0} departure routes', num(d.departureRoutes)), tr('{0} approaches', num(d.approachRoutes)), tr('Local time')]);
  p.notice(warning.toUpperCase(), tr('This report says where the recorded track of a flight left the corridor this site draws around the published route it is taken to have flown. The clearance given by air traffic control is not known: another heading or a direct routing is often given, and is normal. Nothing here proves that a rule was broken.'));

  // ── The day in figures ────────────────────────────────────────────────────
  p.section(++section, tr('The day in figures'));
  p.tiles([
    { label: tr('Flights compared'), value: num(t.total), note: tr('{0} could be judged', num(judged)) },
    { label: tr('Followed their route'), value: followed === null ? '–' : tr('{0} %', num(followed * 100, 1)), note: tr('of the flights judged'), tone: 'good' },
    { label: tr('Deviations'), value: num(t.Deviated), note: tr('flights outside their corridor'), tone: t.Deviated ? 'bad' : 'plain' },
    { label: tr('Not judged'), value: num(t.NotAssessable + t.NoRoute), note: tr('too little was recorded'), tone: 'quiet' },
  ]);
  p.shares([{ label: tr('Followed'), value: t.Followed, colour: SITE.good }, { label: tr('Deviation'), value: t.Deviated, colour: SITE.bad },
    { label: tr('Not judged'), value: t.NotAssessable + t.NoRoute, colour: OTHER }]);
  const row = (label: string, x: Tally) => [label, num(x.total), num(x.Followed), num(x.Deviated), share(x.Followed, x.Followed + x.Deviated), num(x.NotAssessable + x.NoRoute)];
  const kinds = groups(flights, f => f.kind === 'Departure' ? 'Departures' : 'Arrivals');
  p.table(['', tr('Flights'), tr('Followed'), tr('Deviation'), tr('Followed, of the judged'), tr('Not judged')],
    [...kinds.map(k => row(k.name === 'Departures' ? tr('Departures') : tr('Arrivals'), k)), row(tr('All'), t)], [30, 16, 18, 18, 30, 20], ['left', 'right', 'right', 'right', 'right', 'right'], { bold: i => i === kinds.length });
  if (d.stored) p.small(d.stored.current ? tr('Judged by the daily check on {0}.', fullTime(d.stored.computedAtUtc, zone))
    : tr('Judged by the daily check on {0}, with routes or corridor settings that have changed since.', fullTime(d.stored.computedAtUtc, zone)));

  // ── Through the day ───────────────────────────────────────────────────────
  p.section(++section, tr('Through the day'));
  const hours = byHour(flights, zone), top = Math.max(4, ...hours.map(h => h.total)), step = top <= 8 ? 2 : top <= 20 ? 5 : top <= 40 ? 10 : 20, high = Math.ceil(top / step) * step, height = 40;
  p.room(height + 22);
  const x0 = L + 8, slot = (R - x0) / 24, floor = p.y + 3 + height, y = (v: number) => floor - height * v / high;
  for (const [a, b] of [[0, 7], [23, 24]]) pdf.setFillColor(SITE.night).rect(x0 + a * slot, y(high), (b - a) * slot, height, 'F');
  for (let v = 0; v <= high; v += step) {
    pdf.setDrawColor(v ? SITE.rule : SITE.faint).setLineWidth(0.15).line(x0, y(v), R, y(v));
    p.font(7.2, SITE.soft); pdf.text(num(v), x0 - 1.5, y(v) + 0.9, { align: 'right' });
  }
  hours.forEach((h, i) => {
    let from = 0;
    for (const [count, colour] of [[h.Followed, SITE.good], [h.Deviated, SITE.bad], [h.NotAssessable + h.NoRoute, OTHER]] as [number, string][]) {
      if (count > 0) pdf.setFillColor(colour).roundedRect(x0 + i * slot + 0.7, y(from + count) + 0.25, slot - 1.4, y(from) - y(from + count) - 0.25, 0.5, 0.5, 'F');
      from += count;
    }
    if (h.Deviated) { p.font(6.8, SITE.ink, true); pdf.text(num(h.Deviated), x0 + (i + 0.5) * slot, y(h.total) - 1, { align: 'center' }); }
    if (i % 3 === 0) { p.font(7.2, SITE.soft); pdf.text(`${String(i).padStart(2, '0')}:00`, x0 + i * slot, floor + 4); }
  });
  p.y = floor + 8;
  p.legend([{ label: tr('Followed'), colour: SITE.good, mark: 'box' }, { label: tr('Deviation, with its count above the bar'), colour: SITE.bad, mark: 'box' },
    { label: tr('Not judged'), colour: OTHER, mark: 'box' }, { label: tr('Night, 23:00 to 07:00'), colour: SITE.night, mark: 'box' }]);
  caption(tr('Flights by hour at the airport: a departure counts at its take-off, an arrival at its landing.'));

  // ── Deviations ────────────────────────────────────────────────────────────
  const stays = staysOf(flights), deviated = new Set(stays.map(x => x.flight.id)).size;
  p.section(++section, tr('Where flights left their corridor'), map && stays.length ? 150 : 26);
  if (!stays.length) p.text(tr('No flight left its corridor that day.'));
  else {
    const walls = stays.filter(x => !x.e.vertical).length, seconds = median(stays.map(x => x.e.seconds));
    p.text(tr('{0} flights left their corridor, in {1} stays outside: {2} through a wall, {3} through the floor, the slope or the ceiling. Half of the stays lasted {4} s or less.',
      num(deviated), num(stays.length), num(walls), num(stays.length - walls), seconds === null ? '–' : num(seconds)));
    if (map) {
      p.picture(map.image, map.width, map.height);
      p.legend([
        { label: tr('Where the limit was crossed, with its number in the table'), colour: SITE.bad, mark: 'dot' }, { label: tr('Flown outside the corridor'), colour: SITE.bad, mark: 'line' },
        { label: tr('Back inside'), colour: SITE.bad, mark: 'ring' }, { label: tr('Rest of the flight'), colour: SITE.blue, mark: 'line' },
        { label: tr('Departure corridor'), colour: SITE.teal, mark: 'dash' }, { label: tr('Approach corridor'), colour: '#6d28d9', mark: 'dash' },
        { label: tr('Noise station'), colour: SITE.ink, mark: 'dot' },
      ]);
      caption(tr('The flights that left their corridor, with the corridor of the route each is taken to have flown. A white disc: the record starts outside. Map: {0}.', MAP_CREDIT)
        + (map.shown < deviated ? ' ' + tr('Only the {0} flights farthest beyond the limit are drawn.', num(map.shown)) : ''));
    } else p.small(tr('The map could not be drawn in this browser: the table below gives each crossing.'));
    p.table(['#', tr('Time'), tr('Flight'), tr('Type'), tr('Route'), tr('Rwy'), tr('Limit crossed'), tr('At, NM'), tr('Height, ft'), tr('Farthest'), tr('Beyond'), tr('Seconds')],
      stays.map(({ number, flight: x, e }) => [String(number), airportClock(e.entry?.utc ?? e.fromUtc, zone), name(x), x.aircraftType ?? '–', x.route ?? '–', x.runway ?? '–',
        limitName(e) + (e.entry && !e.entry.exact ? ' *' : ''), num(e.entry?.alongNm ?? e.fromNm, 1), num(e.entry?.heightFt ?? e.heightFt),
        e.vertical ? tr('{0} ft', num(e.max)) : tr('{0} NM', num(e.max, 2)), e.vertical ? tr('{0} ft', num(e.over)) : tr('{0} NM', num(e.over, 2)), num(e.seconds)]),
      [8, 16, 17, 12, 23, 13, 24, 12, 18, 19, 17, 19], ['left', 'left', 'left', 'left', 'left', 'left', 'left', 'right', 'right', 'right', 'right', 'right'],
      { cut: [2, 3, 4, 6], badge: { column: 0, colour: SITE.bad } });
    if (stays.some(x => x.e.entry && !x.e.entry.exact)) p.small(tr('* The first position recorded was already outside: the crossing itself was not recorded, and the place given is that position.'));
    p.small(tr('"At": distance along the route, from the runway for a departure, to the threshold for an arrival. "Height": above the runway, at the crossing. "Farthest": from the axis of the route, or from the floor or the slope. "Beyond": past the limit, margin included. "Seconds": time spent outside.'));
  }

  // ── Back over land, at an airport by the sea ──────────────────────────────
  if (d.landReturnFt != null) {
    const back = flights.filter(f => f.landReturn), of = (status: string) => back.filter(f => f.landReturn!.status === status);
    const low = of('Below').sort((a, b) => a.landReturn!.altitudeFt! - b.landReturn!.altitudeFt!);
    p.section(++section, tr('Back over land after going out to sea'));
    p.text(tr('{0} departures came back over land: {1} high enough, {2} too low, {3} at an unknown altitude.', num(back.length), num(of('Above').length), num(low.length), num(of('Unknown').length)));
    if (low.length) p.table([tr('Time'), tr('Flight'), tr('Type'), tr('Route'), tr('Altitude, ft'), tr('Least, ft')],
      low.map(f => [airportClock(f.landReturn!.utc, zone), name(f), f.aircraftType ?? '–', f.route ?? '–', num(f.landReturn!.altitudeFt!), num(f.landReturn!.limitFt)]),
      [20, 28, 20, 40, 28, 28], ['left', 'left', 'left', 'left', 'right', 'right'], { cut: [1, 3] });
    p.small(tr('The altitude compared is the one the aircraft sends, as its crew reads it in flight levels. Small islands do not count as land. Air traffic control may clear a lower altitude: a low return is a fact, not a fault.'));
  }

  // ── Routes ────────────────────────────────────────────────────────────────
  p.section(++section, tr('By detected route'));
  const routes = byRoute(flights);
  if (!routes.length) p.text(tr('No flight could be given a route that day.'));
  else {
    p.table([tr('Route'), tr('Kind'), tr('Rwy'), tr('Flights'), tr('Followed'), tr('Deviation'), tr('Not judged'), tr('Offset, NM')],
      routes.map(r => { const [kind, runway] = r.note.split(' · '), end = runway?.split(' ').pop(); return [r.name.replace(/ or /g, ` ${tr('or')} `), kind, !end || end === '?' ? '–' : end,
        num(r.total), num(r.Followed), num(r.Deviated), num(r.NotAssessable + r.NoRoute), r.offsetNm === null ? '–' : num(r.offsetNm, 2)]; }),
      [60, 20, 11, 13, 16, 15, 16, 17], ['left', 'left', 'left', 'right', 'right', 'right', 'right', 'right'], { cut: [0, 1] });
    p.small(tr('The route is the nearest one over what was recorded. "A or B": the two follow the same line as far as the flight was recorded. "Offset": median distance of the flights to the axis of the route, where they were judged.'));
  }

  // ── Not judged ────────────────────────────────────────────────────────────
  p.section(++section, tr('Flights that were not judged'));
  const by = new Map<string, RouteCheckFlight[]>();
  for (const x of flights) if (x.reason) by.set(x.reason, [...(by.get(x.reason) ?? []), x]);
  const reasons = [...by].sort((a, b) => b[1].length - a[1].length);
  if (!reasons.length) p.text(tr('Every flight could be judged.'));
  else {
    p.table([tr('Why'), tr('Flights'), tr('Share of the day')], reasons.map(([reason, list]) => [reasonName(reason), num(list.length), share(list.length, t.total)]), [110, 25, 35], ['left', 'right', 'right']);
    for (const [reason, list] of reasons) {
      p.room(14);
      p.text(reasonName(reason), 9, SITE.ink, L, true); p.y -= 1;
      p.text(reasonWhy(reason, s), 8.8);
      p.small(list.map(name).join(', '));
    }
  }

  // ── Method and limits ─────────────────────────────────────────────────────
  p.section(++section, tr('How flights are judged'));
  p.bullets(methodOf(s));
  p.section(++section, tr('What this report cannot say'));
  p.bullets(limitsOf());
  p.small(tr('{0} overflights and {1} local flights of that day are compared with no route.', num(d.overflights), num(d.local)));
  if (d.light != null) p.small(tr('{0} departures and arrivals of aircraft under 10 t (maximum takeoff weight) are not compared with the routes and are not in this report.', num(d.light)));
  p.small(tr('Report made on {0} UTC by Noise2Quite.', fullTime(generatedUtc, 'UTC')));

  p.finish('Noise2Quite', `${title} · ${d.airport} · ${date}`, warning);
}
