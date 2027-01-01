import type { jsPDF } from 'jspdf';
import { locale, tr } from '../../../core/i18n/i18n';
import { L, R, SITE, Sheet } from '../../../core/report/site-report';
import { MAP_CREDIT, ReportMap } from '../../../core/report/map-picture';
import { airportClock, dayLabel, fullTime } from '../../map/services/airport-time';
import { Count, Group, Return, ReturnDay, bandsOf, count, departuresOf, groupsOf, isNight, lowOf, lowShare, medianShort, returnsOf, shortOf, total } from './land-return-figures';

/**
 * The returns over land of a period as a document to hand over, in the language of the reader: how many were too low, where on
 * the coast, when, on which routes and with which aircraft, each low one, and how it is worked out.
 */
export interface ReturnReport { airport: string; timezone: string; /** Least altitude at the coast (ft). */ limitFt: number; from: string; to: string; days: readonly ReturnDay[] }

const num = (x: number, digits = 0): string => x.toLocaleString(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits });
const percent = (x: number | null): string => x === null ? '–' : tr('{0} %', num(x * 100, 1));
const LOW = '#c2410c', HIGH = '#1d6fd0', UNKNOWN = '#94a3b8';
/** Under this many returns of a known altitude, a share says nothing. */
export const FEWEST = 5;
const airline = (r: Return): string => /^([A-Z]{3})\d/.exec(r.flight.callsign?.trim() ?? '')?.[1] ?? '–';

export function periodName(from: string, to: string): string {
  const long = (date: string) => new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
  return from === to ? long(from) : tr('{0} to {1}', long(from), long(to));
}

export function returnMethod(limitFt: number): string[] {
  return [
    tr('Each departure is followed from the runway, as far as about 50 km around the airport. It is counted here when it flew 2 NM or more over the sea and then crossed the coast towards the land for 10 s or more.'),
    tr('The place is where the line between its last position over the sea and its first one over land crosses the coast. The altitude there is read between these two positions.'),
    tr('The altitude compared is the one the aircraft sends for the standard pressure, as its crew reads it in flight levels. The altitude above the sea is used only when the aircraft does not send the first one.'),
    tr('A return is too low when this altitude is more than 100 ft under {0} ft: such a small difference is within the precision of what aircraft send.', num(limitFt)),
    tr('A flight that came back more than once counts once, at its lowest known return.'),
    tr('When no position was received for more than 20 s around the coast and the altitudes before and after do not agree, the altitude is given as unknown.'),
    tr('A departure belongs to the day of its take-off; the hours are those of the crossing of the coast.'),
  ];
}
export function returnLimits(): string[] {
  return [
    tr('The least altitude is the one chosen for this airport by an administrator of this site. Only the official publication of the airport is valid.'),
    tr('Air traffic control may clear a lower altitude, and its clearances are not public: a low return is a fact, not a fault, and nothing here proves that a rule was broken.'),
    tr('The positions are those broadcast by the aircraft and received by volunteers: they may be missing, late or a few tens of metres aside.'),
    tr('The coast comes from OpenStreetMap, simplified. Small islands do not count as land.'),
    tr('Aircraft under 10 t (maximum takeoff weight) are left out, and so are flights that were not received.'),
  ];
}

/** Columns cut by altitude kept or not. A null column has no data: it is shown as such, never as zero. */
function bars(p: Sheet, columns: readonly { label: string; value: Count | null }[], unit: string, every: number, shade: (i: number) => boolean = () => false): { x: (i: number) => number; top: number; bottom: number } {
  const top = Math.max(4, ...columns.map(c => c.value ? total(c.value) : 0)), step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find(s => top / s <= 5) ?? 2000, high = Math.ceil(top / step) * step;
  const height = 40, f = p.frame(height, 0, high, step, unit), { pdf } = p, slot = f.plot / columns.length, gap = Math.min(0.7, slot * 0.12), floor = f.y(0);
  columns.forEach((c, i) => {
    const x = f.x0 + i * slot;
    if (!c.value) pdf.setFillColor('#e5e7eb').rect(x + gap, f.top, slot - 2 * gap, height, 'F');
    else if (shade(i)) pdf.setFillColor(SITE.night).rect(x, f.top, slot, height, 'F');
    let from = 0;
    for (const [value, colour] of c.value ? [[c.value.below, LOW], [c.value.above, HIGH], [c.value.unknown, UNKNOWN]] as [number, string][] : []) {
      if (value > 0) pdf.setFillColor(colour).rect(x + gap, f.y(from + value) + 0.15, slot - 2 * gap, f.y(from) - f.y(from + value) - 0.15, 'F');
      from += value;
    }
    if (c.value?.below) { p.font(6.6, LOW, true); pdf.text(num(c.value.below), x + slot / 2, f.y(from) - 1, { align: 'center' }); }
    if (i % every === 0) { p.font(7.2, SITE.soft); pdf.text(c.label, x + slot / 2, floor + 4, { align: 'center' }); }
  });
  return { x: i => f.x0 + i * slot, top: f.top, bottom: floor };
}

/** @param map The coast with the returns, when the browser could draw it. */
export async function writeReturnReport(pdf: jsPDF, d: ReturnReport, generatedUtc: number, map: ReportMap | null = null): Promise<void> {
  const p = new Sheet(pdf), zone = d.timezone, list = returnsOf(d.days, zone), low = lowOf(list), all = count(list), departures = departuresOf(d.days, zone).length;
  const read = d.days.filter(x => x.checks), lost = d.days.filter(x => !x.checks), partial = read.filter(x => x.recorded < 0.95), limit = num(d.limitFt), short = medianShort(low);
  const warning = tr('A low return is a fact, not a fault'), title = tr('Return over land report'), period = periodName(d.from, d.to);
  const lowest = low.length ? low.reduce((a, b) => b.back.altitudeFt! < a.back.altitudeFt! ? b : a) : null;
  let section = 0, figure = 0;
  const caption = (text: string) => p.small(tr('Figure {0}. {1}', ++figure, text));
  const legend = (...more: Parameters<Sheet['legend']>[0]) => p.legend([{ label: tr('Too low, with its count above the bar'), colour: LOW, mark: 'box' }, { label: tr('High enough'), colour: HIGH, mark: 'box' }, { label: tr('Altitude unknown'), colour: UNKNOWN, mark: 'box' }, ...more]);
  pdf.setProperties({ title: `${title}, ${d.airport}, ${d.from} – ${d.to}`, subject: warning, creator: 'Noise2Quite' });

  // ── First page ────────────────────────────────────────────────────────────
  p.cover('Noise2Quite', title, `${d.airport} · ${period}`, [
    tr('{0} ft at least', limit), tr('{0} of {1} days read', num(read.length), num(d.days.length)), tr('{0} departures', num(departures)), tr('Local time')]);
  p.notice(warning.toUpperCase(), tr('This report gives the altitude of the departures that went out to sea, where they crossed the coast again to fly over land, and says which were under {0} ft. Air traffic control may clear a lower altitude, and its clearances are not public. Nothing here proves that a rule was broken.', limit));

  // ── Figures ───────────────────────────────────────────────────────────────
  p.section(++section, tr('The period in figures'));
  p.tiles([
    { label: tr('Returns'), value: num(list.length), note: tr('of {0} departures', num(departures)) },
    { label: tr('Too low'), value: num(all.below), note: tr('under {0} ft', limit), tone: all.below ? 'bad' : 'plain' },
    { label: tr('Share too low'), value: percent(lowShare(all)), note: tr('of the {0} of a known altitude', num(all.above + all.below)) },
    { label: tr('Altitude unknown'), value: num(all.unknown), note: tr('too little was recorded'), tone: 'quiet' },
  ]);
  p.shares([{ label: tr('Too low'), value: all.below, colour: LOW }, { label: tr('High enough'), value: all.above, colour: HIGH }, { label: tr('Altitude unknown'), value: all.unknown, colour: UNKNOWN }]);
  if (lowest) p.facts([
    [tr('The lowest'), tr('{0} ft: {1}, {2} at {3}', num(lowest.back.altitudeFt!), nameOf(lowest), dayLabel(lowest.date), airportClock(lowest.back.utc, zone))],
    [tr('Under the limit by'), tr('{0} ft (median of the low returns)', num(short!))],
    [tr('At night'), tr('{0} of the {1} low returns, between 23:00 and 07:00', num(low.filter(r => isNight(r.hour)).length), num(low.length))],
  ]);
  else p.text(list.length ? tr('No return of a known altitude was too low.') : tr('No departure came back over land after going out to sea in what was recorded.'));
  if (lost.length) p.text(tr('Not in this report, because nothing was recorded or the day could not be read: {0}. These days are not days without low returns.', lost.map(x => dayLabel(x.date)).join(', ')), 8.6, SITE.warn);
  if (partial.length) p.text(tr('Recorded in part only, so flights may be missing: {0}.', partial.map(x => `${dayLabel(x.date)} (${tr('{0} %', num(x.recorded * 100))})`).join(', ')), 8.6, SITE.warn);

  if (list.length) {
    // ── Map ─────────────────────────────────────────────────────────────────
    p.section(++section, tr('Where they crossed the coast'), map ? 150 : 26);
    if (map) {
      p.picture(map.image, map.width, map.height);
      p.legend([{ label: tr('Too low, with its number in the list'), colour: LOW, mark: 'box' }, { label: tr('High enough'), colour: HIGH, mark: 'dot' }, { label: tr('Altitude unknown'), colour: UNKNOWN, mark: 'ring' }]);
      caption(`${tr('Places where the departures came back over land. The low ones are triangles; a number that would cover another one is left out.')} ${MAP_CREDIT}.`);
    } else p.text(tr('The map could not be drawn in this browser. The list below gives every low return.'));

    // ── Altitudes ───────────────────────────────────────────────────────────
    const bands = bandsOf(list);
    if (bands.length) {
      p.section(++section, tr('At which altitude'), 80);
      const chart = bars(p, bands.map(b => ({ label: num(b.fromFt / 1000), value: b })), tr('Flights'), Math.ceil(bands.length / 20));
      const place = (d.limitFt - bands[0].fromFt) / 1000;
      if (place >= 0 && place <= bands.length) {
        pdf.setDrawColor(SITE.ink).setLineWidth(0.5).setLineDashPattern([1.4, 1], 0).line(chart.x(place), chart.top, chart.x(place), chart.bottom);
        pdf.setLineDashPattern([], 0);
      }
      legend({ label: tr('Least altitude, {0} ft', limit), colour: SITE.ink, mark: 'dash' });
      caption(tr('Altitude at the coast, in thousands of feet: "7" is from 7,000 to 7,999 ft.'));
    }

    // ── When ────────────────────────────────────────────────────────────────
    p.section(++section, tr('When'), 80);
    if (d.days.length > 1) {
      bars(p, d.days.map(x => ({ label: shortDay(x.date) + (partial.includes(x) ? ' *' : ''), value: x.checks ? count(list.filter(r => r.date === x.date)) : null })), tr('Flights'), Math.ceil(d.days.length / 10));
      legend({ label: tr('No data'), colour: '#d1d5db', mark: 'box' });
      caption(tr('Returns over land by day.') + (partial.length ? ` ${tr('* Recorded in part only.')}` : ''));
      p.y += 4;
    }
    bars(p, Array.from({ length: 24 }, (_, hour) => ({ label: String(hour).padStart(2, '0'), value: count(list.filter(r => r.hour === hour)) })), tr('Flights'), 2, isNight);
    legend({ label: tr('Night, 23:00 to 07:00'), colour: SITE.night, mark: 'box' });
    caption(read.length > 1 ? tr('Returns over land by hour, all days together.') : tr('Returns over land by hour.'));

    // ── Who ─────────────────────────────────────────────────────────────────
    p.section(++section, tr('By route, airline and type of aircraft'));
    const others = tr('All others');
    const table = (what: string, groups: readonly Group[]) => p.table([what, tr('Returns'), tr('Too low'), tr('Share too low'), tr('High enough'), tr('Altitude unknown'), tr('Lowest, ft')],
      groups.map(g => [g.name, num(total(g)), num(g.below), g.above + g.below < FEWEST ? '–' : percent(lowShare(g)), num(g.above), num(g.unknown), g.lowestFt === null ? '–' : num(g.lowestFt)]),
      [42, 20, 20, 24, 24, 26, 24], ['left', 'right', 'right', 'right', 'right', 'right', 'right'], { cut: [0] });
    table(tr('Route'), groupsOf(list, r => r.flight.assignment?.route ?? tr('No route'), others));
    table(tr('Airline'), groupsOf(list, airline, others));
    table(tr('Type'), groupsOf(list, r => r.flight.aircraftType ?? '–', others));
    p.small(tr('The route is deduced from the track. The airline is the one of the callsign (ICAO code). No share is given under {0} returns of a known altitude: it would say nothing.', FEWEST));
  }

  // ── Each low return ───────────────────────────────────────────────────────
  p.section(++section, tr('Every return that was too low'));
  if (low.length) {
    const rebuilt = (r: Return) => r.flight.reason === 'rebuilt';
    p.table([tr('No.'), tr('Date'), tr('Time'), tr('Flight'), tr('Type'), tr('Route'), tr('Altitude, ft'), tr('Under by, ft'), tr('Over the sea, NM')],
      low.map(r => [num(r.number), fullTime(r.back.utc, zone).slice(0, 10), airportClock(r.back.utc, zone), nameOf(r) + (rebuilt(r) ? ' *' : ''), r.flight.aircraftType ?? '–', r.flight.assignment?.route ?? '–',
        num(r.back.altitudeFt!), num(shortOf(r)), num(r.back.seaNm, 1)]),
      [12, 23, 19, 24, 15, 27, 20, 20, 18], ['left', 'left', 'left', 'left', 'left', 'left', 'right', 'right', 'right'], { cut: [3, 4, 5] });
    if (low.some(rebuilt)) p.small(tr('* Track rebuilt from scattered positions: its altitude at the coast is less precise.'));
  } else p.text(tr('None in this period.'));

  // ── Method and limits ─────────────────────────────────────────────────────
  p.section(++section, tr('How returns are found'));
  p.bullets(returnMethod(d.limitFt));
  p.section(++section, tr('What this report cannot say'));
  p.bullets(returnLimits());
  const light = read.reduce((sum, x) => sum + (x.checks!.light ?? 0), 0);
  if (light) p.small(tr('{0} departures and arrivals of aircraft under 10 t were left out.', num(light)));
  p.small(tr('Report made on {0} UTC by Noise2Quite.', fullTime(generatedUtc, 'UTC')));
  p.finish('Noise2Quite', `${title} · ${d.airport} · ${d.from === d.to ? d.from : `${d.from} – ${d.to}`}`, warning, `${d.airport} · ${d.from}`);
}

const nameOf = (r: Return): string => r.flight.callsign?.trim() || r.flight.icao24.toUpperCase();
const shortDay = (date: string): string => new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
