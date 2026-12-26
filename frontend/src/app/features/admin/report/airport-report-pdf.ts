import type { jsPDF } from 'jspdf';
import { locale, tenth, tr } from '../../../core/i18n/i18n';
import { FlightEvent } from '../../../core/models/night.models';
import { DEFAULT_SETTINGS } from '../../../core/models/station.models';
import { MAP_CREDIT, ReportMap } from '../../../core/report/map-picture';
import { L, R, SITE, W } from '../../../core/report/site-report';
import { PERIODS, THRESHOLDS } from '../../map/report/noise-report';
import { REFERENCES, StationSheet, limits, lv, ownText, share, whole, writeMethod } from '../../map/report/noise-report-pdf';
import { fullTime } from '../../map/services/airport-time';
import { Bar, LDEN_STEPS, barsOf, stepOf } from '../nights/night-figures';
import { STEPS, STEP_NAMES } from './airport-map';
import { AirportReport, shareOf } from './airport-report';

const TRAFFIC = '#94a3b8';
/** Flights of the table, and those of them that are drawn on the map. */
export const LISTED = 20, DRAWN = 10;

/** The first ones keep their numbers: the shared sections quote them. */
export const AIRPORT_REFERENCES: readonly string[] = [
  ...REFERENCES,
  'ISO 1996-1:2016. Acoustics – Description, measurement and assessment of environmental noise – Part 1: Basic quantities and assessment procedures. https://www.iso.org/standard/59765.html',
  'ISO 1996-2:2017. Acoustics – Description, measurement and assessment of environmental noise – Part 2: Determination of sound pressure levels. https://www.iso.org/standard/59766.html',
  'ISO 80000-8:2020. Quantities and units – Part 8: Acoustics. https://www.iso.org/standard/64978.html',
  'JCGM 100:2008. Evaluation of measurement data – Guide to the expression of uncertainty in measurement (GUM). https://www.bipm.org/en/doi/10.59161/jcgm100-2008e',
  'Isermann, U., Bertsch, L. Aircraft noise immission modeling. CEAS Aeronautical Journal 10, p. 287–311, 2019. https://doi.org/10.1007/s13272-019-00374-5',
  'Department of Transport and Regional Services, Australia. Expanding Ways to Describe and Assess Aircraft Noise. Discussion paper, March 2000.',
];

export const AIRPORT_EQUATIONS = {
  mean:  'L_{net} = 10 lg \\br{\\frac{1}{S} \\sum{s=1}{S} 10^{L_{den,s} / 10}}',
  above: 'N_{X} = \\frac{1}{D} \\sum{e=1}{E} h_{e}',
  share: 'q_{k} = \\frac{\\sum{j,k}{} 10^{SEL_{j} / 10}}{\\sum{j}{} 10^{SEL_{j} / 10}}',
  sd:    's = \\sqrt{\\frac{1}{n − 1} \\sum{i=1}{n} \\br{L_{i} − L_{m}}^{2}}',
  r:     'r = \\frac{\\sum{i}{} (x_{i} − x_{m}) (y_{i} − y_{m})}{\\sqrt{\\sum{i}{} (x_{i} − x_{m})^{2} · \\sum{i}{} (y_{i} − y_{m})^{2}}}',
} as const;

const two = (x: number): string => x.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** How strongly two series go together, in words. */
const strength = (r: number): string => {
  const a = Math.abs(r);
  return a >= 0.8 ? tr('very strong') : a >= 0.6 ? tr('strong') : a >= 0.4 ? tr('moderate') : a >= 0.2 ? tr('weak') : tr('almost none');
};
/** The server names the movements and the groups in English. */
const kindName = (kind: string): string => kind === 'Departure' ? tr('Departure') : kind === 'Arrival' ? tr('Arrival') : kind === 'Local' ? tr('Local flight') : kind === 'Overflight' ? tr('Overflight') : kind;
function groupName(name: string): string {
  const others = /^(\d+) others$/.exec(name);
  return others ? tr('{0} others', others[1]) : name === 'Unknown' ? tr('Unknown') : name === 'Private or other' ? tr('Private or other') : kindName(name);
}

/** The flights of the table: the loudest first. */
export const loudestFlights = (events: readonly FlightEvent[], most = LISTED): FlightEvent[] => [...events].sort((a, b) => b.lmax_dB - a.lmax_dB).slice(0, most);

/** @param maps The pictures of the stations and of the loudest flights, when the browser could draw them. */
export async function writeAirportReport(pdf: jsPDF, r: AirportReport, generatedUtc: number, maps: { levels: ReportMap | null; flights: ReportMap | null } = { levels: null, flights: null }): Promise<void> {
  const p = new StationSheet(pdf), { head, network, days } = r, n = days.length, single = n === 1, high = network.high, low = network.low;
  const when = single ? r.from : `${r.from} → ${r.to}`, title = tr('Airport noise report'), warning = tr('Virtual noise stations: computed, not measured');
  let section = 0, figure = 0;
  const caption = (text: string) => p.small(tr('Figure {0}. {1}', ++figure, text));
  pdf.setProperties({ title: `${title}, ${head.airport}, ${when}`, subject: warning, creator: 'Noise2Quite' });

  // ── First page ────────────────────────────────────────────────────────────
  p.cover('Noise2Quite', title, `${head.name} (${head.airport})`, [when, tr('Whole days: {0}', n), tr('Virtual stations: {0}', head.stations.length), tr('Local time')]);
  p.notice(warning.toUpperCase(), tr('There is no microphone at these places. Every level in this report is computed from the recorded tracks of the aircraft and an acoustic model. It is not a measurement, it leaves out every other sound, and it cannot prove that a legal limit is met or exceeded.'));

  // ── Results ───────────────────────────────────────────────────────────────
  p.section(++section, tr('Results'));
  const loud = r.above[THRESHOLDS.indexOf(70)], loudDay = (loud.day + loud.evening + loud.night) / n;
  p.tiles([
    { label: tr('Highest Lden'), value: lv(high?.levels.lden ?? null), note: high ? `dB(A) · ${high.station.id}` : 'dB(A)' },
    { label: tr('Median Lden of the stations'), value: lv(network.median), note: 'dB(A)' },
    { label: tr('Flights heard'), value: whole(r.events.length), note: tr('of {0} near the airport', whole(r.flights)) },
    { label: tr('Flights ≥ 70 dB(A)'), value: tenth(loudDay), note: tr('a day, at any station') },
  ]);

  const types = barsOf(r.types, 11), airlines = barsOf(r.airlines, 11), first = types.find(b => b.passes && b.name !== 'Unknown' && !/^\d+ others$/.test(b.name));
  const over = (pick: 'lden' | 'night', x: number) => r.stations.filter(s => (s.levels[pick] ?? -1) >= x).length;
  const facts: string[] = [];
  if (high && low && high !== low) facts.push(tr('Lden goes from {0} dB(A) at {1} ({2}) to {3} dB(A) at {4} ({5}).', lv(low.levels.lden), low.station.name, low.station.id, lv(high.levels.lden), high.station.name, high.station.id));
  if (high) facts.push(tr('{0} of {1} stations have an Lden of 55 dB or more, and {2} an Lnight of 50 dB or more, over this period.', over('lden', 55), r.stations.length, over('night', 50)));
  if (first) facts.push(tr('{0} aircraft make {1} of the noise energy at the stations, with {2} of the flights.', first.name, share(first.noise), share(first.traffic)));
  if (r.events.length) facts.push(tr('{0} of the noise energy falls between 23:00 and 07:00.', share(shareOf(r, 'night'))));
  if (r.fit) facts.push(tr('From day to day, the noise follows the number of passes: r = {0} ({1}).', two(r.fit.r), strength(r.fit.r)));
  if (r.missing) facts.push(tr('Not complete: {0} of the {1} days of a station have not been computed. They are left out, not counted as silent.', r.missing, n * r.stations.length));
  p.bullets(facts.length ? facts : [tr('No aircraft was heard.')]);

  const mean = network.mean;
  p.table([tr('Period, local time'), tr('Lowest|level'), tr('Energy mean'), tr('Highest|level'), tr('Station'), tr('Flights ≥ 60'), '≥ 70', '≥ 80 dB(A)'],
    [...PERIODS.map(q => ({ name: `L${q.key}, ${q.hours}`, key: q.key })), { name: 'Lden', key: 'lden' as const }].map(({ name, key }) => {
      const found = r.stations.filter(s => s.levels[key] !== null).sort((a, b) => b.levels[key]! - a.levels[key]!), top = found[0], end = found[found.length - 1];
      return [name, lv(end?.levels[key] ?? null), lv(mean[key]), lv(top?.levels[key] ?? null), top?.station.id ?? '–',
        ...[60, 70, 80].map(t => { const a = r.above[THRESHOLDS.indexOf(t as 60)]; return whole(key === 'lden' ? a.day + a.evening + a.night : a[key]); })];
    }), [42, 18, 24, 18, 18, 24, 16, 22], ['left', 'right', 'right', 'right', 'right', 'right', 'right', 'right'], { bold: i => i === 3 });
  p.small(tr('Levels in dB(A), over the stations. A flight is counted once, at the station where it is the loudest, whatever the number of stations that hear it.'));

  // ── Map ───────────────────────────────────────────────────────────────────
  p.sub(tr('Lden at each station'), maps.levels ? 110 : 12);
  if (maps.levels) {
    p.picture(maps.levels.image, maps.levels.width, maps.levels.height);
    scale(p, 'Lden, dB(A)', tr('Runway'));
    caption(tr('Position and Lden of the stations, north at the top. The levels belong to the points only: nothing is known between them. Map: {0}.', MAP_CREDIT));
  } else p.small(tr('The map could not be drawn in this browser: the table of the stations gives their levels.'));

  // ── Stations ──────────────────────────────────────────────────────────────
  p.section(++section, tr('Stations'));
  p.table([tr('Station'), tr('Name'), 'Lden', 'Lday', 'Levening', 'Lnight', 'LAmax', tr('Passes a day'), tr('≥ 60 a day'), tr('≥ 70 a day'), tr('Data')],
    r.stations.map(s => [s.station.id, s.station.name, lv(s.levels.lden), lv(s.levels.day), lv(s.levels.evening), lv(s.levels.night), lv(s.lamax),
      ...[s.passes, s.above[0], s.above[2]].map(v => s.days ? tenth(v / s.days) : '–'), share(s.coverage)]),
    [14, 36, 12, 12, 16, 13, 14, 17, 15, 15, 17], ['left', 'left', ...Array<'right'>(9).fill('right')], { cut: [0, 1] });
  p.small(tr('From the highest Lden to the lowest. Levels in dB(A) over the whole period; passes of {0} dB(A) or more. Data: share of the period with traffic data.', DEFAULT_SETTINGS.passLevelDb));

  if (!single) {
    const row = 5, height = r.stations.length * row, x0 = L + 18, plot = R - x0 - 16;
    p.sub(tr('Spread from day to day'), height + 18);
    const values = r.stations.flatMap(s => s.low === null ? [] : [s.low, s.high!]), from = Math.max(20, Math.floor(Math.min(45, ...values) / 5) * 5), to = Math.max(60, Math.ceil(Math.max(0, ...values) / 5) * 5);
    const x = (v: number) => x0 + (Math.max(from, v) - from) / (to - from) * plot, top = p.y;
    for (let v = from; v <= to; v += 5) {
      pdf.setDrawColor(v === 55 ? SITE.faint : SITE.rule).setLineWidth(v === 55 ? 0.3 : 0.15).line(x(v), top, x(v), top + height);
      p.font(7.2, SITE.soft); pdf.text(String(v), x(v), top + height + 3.5, { align: 'center' });
    }
    pdf.setLineCap('round');
    r.stations.forEach((s, i) => {
      const y = top + (i + 0.5) * row;
      p.font(7.8, SITE.ink, true); pdf.text(p.fit(s.station.id, 16, 7.8, true), L, y + 1);
      if (s.low === null || s.levels.lden === null) return;
      pdf.setDrawColor(STEPS[1]).setLineWidth(1.6).line(x(s.low), y, x(s.high!), y);
      pdf.setFillColor(SITE.navy).circle(x(s.levels.lden), y, 1.1, 'F');
      p.font(7.2, SITE.soft); pdf.text(s.spread === null ? '' : `s = ${tenth(s.spread)}`, R, y + 1, { align: 'right' });
    });
    pdf.setLineCap('butt');
    p.y = top + height + 6;
    p.legend([{ label: tr('Lden of the whole period'), colour: SITE.navy, mark: 'dot' }, { label: tr('From the lowest to the highest day'), colour: STEPS[1], mark: 'line' }]);
    caption(tr('Lden in dB(A).') + (values.some(v => v < from) ? ' ' + tr('The bars are cut at {0}.', from) : '') + ' ' + tr('s: standard deviation of the daily values, in dB.'));
  }

  // ── Days ──────────────────────────────────────────────────────────────────
  p.section(++section, tr('Day by day'), single ? 26 : r.stations.length * 4.6 + 26);       // the title stays with its figure
  if (!single) {
    const x0 = L + 18, w = Math.min(9, (R - x0) / n), row = 4.6;
    days.forEach((d, i) => { p.font(6.2, SITE.soft); pdf.text(d.date.slice(8), x0 + (i + 0.5) * w, p.y + 2.5, { align: 'center' }); });
    p.y += 4;
    r.stations.forEach((s, k) => {
      p.font(7.4, SITE.ink, true); pdf.text(p.fit(s.station.id, 16, 7.4, true), L, p.y + 3.2);
      r.grid[k].forEach((v, i) => {
        const step = v === null ? null : stepOf(v, LDEN_STEPS);
        pdf.setFillColor(step === null ? '#ffffff' : STEPS[step]).setDrawColor(SITE.rule).setLineWidth(0.1).roundedRect(x0 + i * w + 0.25, p.y + 0.25, w - 0.5, row - 0.5, 0.5, 0.5, step === null ? 'S' : 'F');
        p.font(5.8, step !== null && step >= 3 ? '#ffffff' : SITE.ink); pdf.text(v === null ? '–' : v.toFixed(0), x0 + (i + 0.5) * w, p.y + 3.1, { align: 'center' });
      });
      p.y += row;
    });
    p.y += 2.5; scale(p, 'Lden, dB(A)');
    caption(tr('Lden of each day at each station, in dB(A). –: not computed, or no aircraft heard in one of the periods.'));
  }
  p.table([tr('Date'), tr('Flights'), tr('Heard'), tr('Lowest Lden'), tr('Energy mean'), tr('Highest Lden'), tr('Station'), tr('Data')],
    days.map(d => [d.date, whole(d.flights), whole(d.heard), lv(d.low), lv(d.mean), lv(d.high), d.loudest ?? '–', share(d.recorded)]),
    [26, 18, 18, 24, 24, 24, 18, 18], ['left', ...Array<'right'>(7).fill('right')]);
  p.small(tr('Flights: every one recorded near the airport, overflights included. Heard: {0} dB(A) or more at one station at least.', DEFAULT_SETTINGS.passLevelDb));

  // ── Traffic ───────────────────────────────────────────────────────────────
  p.section(++section, tr('Where the noise comes from'));
  p.text(tr('Share of the flights beside share of the noise energy, all stations together (equation of q in section {0}). A share of noise above the share of flights means that these flights are louder at the stations than the average one.', section + 1));
  const block = (name: string, bars: Bar[]) => {
    p.sub(name, 24);
    p.table(['', tr('Flights'), tr('Share of flights'), tr('Share of noise'), tr('Ratio'), tr('Passes'), tr('Loudest, dB(A)')],
      bars.map(b => [groupName(b.name), whole(b.flights), share(b.traffic), share(b.noise), b.traffic ? two(b.noise / b.traffic) : '–', whole(b.passes), lv(b.lmax)]),
      [44, 18, 26, 26, 16, 18, 26], ['left', ...Array<'right'>(6).fill('right')], { cut: [0] });
  };
  block(tr('Aircraft types'), types);
  block(tr('Airlines'), airlines);
  p.small(tr('ICAO codes. The airline is read from the callsign. "Private or other" has no airline code.'));
  block(tr('Movements'), barsOf(r.kinds, 9));
  p.small(tr('Local flight: takes off and lands here. An overflight stays in the watched area without landing.'));

  p.sub(tr('By hour of the day'), 84);
  const bars = (unit: string, values: number[], colour: string) => {
    const top = Math.max(...values, 1e-9), step = [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000].find(s => top / s <= 4) ?? 5000;
    const f = p.frame(24, 0, Math.ceil(top / step) * step, step, unit), floor = f.y(0), slot = f.plot / 24;
    for (const [a, b] of [[0, 7], [23, 24]]) pdf.setFillColor(SITE.night).rect(f.x0 + a * slot, f.top, (b - a) * slot, floor - f.top, 'F');
    values.forEach((v, i) => {
      if (v > 0) pdf.setFillColor(colour).roundedRect(f.x0 + i * slot + 0.6, f.y(v), slot - 1.2, floor - f.y(v), 0.5, 0.5, 'F');
      p.font(7, SITE.soft); pdf.text(String(i).padStart(2, '0'), f.x0 + (i + 0.5) * slot, floor + 3.5, { align: 'center' });
    });
  };
  bars(tr('Flights a day'), r.hours.map(h => h.flights / n), TRAFFIC);
  bars(tr('Noise energy, %'), r.hours.map(h => h.share * 100), SITE.good);
  caption(tr('Mean number of flights and share of the noise energy, by hour that starts at the time shown. Blue background: night. The weightings of Lden are not included.'));

  if (r.dots.length > 1) {
    p.sub(tr('Number of passes and level'), 68);
    const ys = r.dots.map(d => d.lden), xs = r.dots.map(d => d.passes), low5 = Math.floor((Math.min(...ys) - 0.5) / 2) * 2, high5 = Math.ceil((Math.max(...ys) + 0.5) / 2) * 2;
    const f = p.frame(44, low5, high5, high5 - low5 > 12 ? 4 : 2, tr('Mean Lden, dB(A)')), a = Math.min(...xs), b = Math.max(...xs), air = Math.max(5, (b - a) * 0.05);
    const x = (v: number) => f.x0 + 3 + (v - a + air) / (b - a + 2 * air) * (f.plot - 6), base = f.y(low5);
    if (r.fit) pdf.setDrawColor(SITE.soft).setLineWidth(0.3).setLineDashPattern([1.5, 1.5], 0).line(x(a), f.y(r.fit.start + r.fit.slope * a), x(b), f.y(r.fit.start + r.fit.slope * b)).setLineDashPattern([], 0);
    for (const d of r.dots) pdf.setFillColor(SITE.good).setDrawColor('#ffffff').setLineWidth(0.25).circle(x(d.passes), f.y(d.lden), 1.3, 'FD');
    p.font(7.2, SITE.soft); pdf.text(whole(a), x(a), base + 4, { align: 'center' }); pdf.text(whole(b), x(b), base + 4, { align: 'center' }); pdf.text(tr('passes a day, all stations'), (x(a) + x(b)) / 2, base + 4, { align: 'center' });
    caption(tr('One point is one day with all its stations.') + (r.fit ? ' ' + tr('r = {0}, {1}, n = {2}.', two(r.fit.r), strength(r.fit.r), r.dots.length) : '') + ' ' + tr('A correlation is not a cause: types, runway and weather change too.'));
  }

  const top = loudestFlights(r.events);
  p.sub(tr('Loudest flights'), maps.flights && top.length ? 140 : 24);
  if (top.length) {
    if (maps.flights) {
      p.picture(maps.flights.image, maps.flights.width, maps.flights.height);
      p.legend([
        { label: tr('Runway'), colour: '#334155', mark: 'line' }, { label: tr('Track of a flight'), colour: SITE.blue, mark: 'line' },
        { label: tr('Where the aircraft was at its loudest, with its number in the table'), colour: SITE.teal, mark: 'dot' }, { label: tr('Virtual station'), colour: SITE.ink, mark: 'dot' },
      ]);
      caption(tr('The {0} loudest flights of the table. A flight without a recorded track is not drawn. Map: {1}.', DRAWN, MAP_CREDIT));
    } else p.small(tr('The map of the loudest flights could not be drawn: the table below lists them.'));
    p.table(['#', tr('Local time'), tr('Flight'), tr('Type'), tr('Movement'), tr('Station'), tr('LAmax, dB(A)'), tr('SEL, dB(A)'), tr('Distance, m'), tr('Heard at')],
      top.map((e, i) => [String(i + 1), fullTime(Date.parse(e.loudestUtc) / 1000, head.timezone).slice(0, 16), e.callsign?.trim() || e.icao24.toUpperCase(), e.type ?? '–', e.kind ? kindName(e.kind) : '–', e.stationId,
        lv(e.lmax_dB), lv(e.sel_dB), whole(e.distance_m), String(e.stations)]),
      [9, 31, 19, 13, 22, 16, 20, 18, 19, 15], ['left', 'left', 'left', 'left', 'left', 'left', 'right', 'right', 'right', 'right'], { badge: { column: 0, colour: SITE.teal }, cut: [2, 4, 5] });
    p.small(tr('At the station where each flight is the loudest. Heard at: number of stations with {0} dB(A) or more.', DEFAULT_SETTINGS.passLevelDb));
  } else p.text(tr('No aircraft reached {0} dB(A).', DEFAULT_SETTINGS.passLevelDb));

  // ── Method ────────────────────────────────────────────────────────────────
  p.section(++section, tr('Figures of the whole airport'));
  p.text(tr('The indicators of each station are those of Directive 2002/49/EC [1] and rest on the energy quantities described in ISO 1996-1 [12]; the levels and the logarithm lg are written as in ISO 80000-8 [14]. Their formulas and the model are in sections {0} and {1}. No standard defines a noise level of a whole airport. The figures below describe this set of stations. They change with the choice of the stations, and must not be compared with those of another airport.', section + 1, section + 2));
  p.text(tr('Energy mean of the S stations that have a value:'));
  p.formula(AIRPORT_EQUATIONS.mean, tr('The loudest stations weigh the most. The median beside it gives the same weight to each. The same mean is used for Lday, Levening and Lnight, and for the stations of one day.'));
  p.text(tr('Number of flights a day that reach X dB(A), a supplementary indicator in the manner of the "number above" of [17], here for the whole set of stations:'));
  p.formula(AIRPORT_EQUATIONS.above, tr('E: flights heard; D: days; he = 1 when flight e reaches X dB(A) at one station at least, else 0. A flight heard at several stations counts once.'));
  p.text(tr('Share of the noise energy of a group k: a type, an airline, a movement or an hour. It uses the sound exposure level of each pass:'));
  p.formula(AIRPORT_EQUATIONS.share, tr('j: every pass of {0} dB(A) or more at every station; j,k: those of group k. A flight heard at more stations weighs more. Evening and night carry no penalty here.', DEFAULT_SETTINGS.passLevelDb));
  p.text(tr('Spread of the n daily values, by the experimental standard deviation of the GUM ([15], section 4.2.2):'));
  p.formula(AIRPORT_EQUATIONS.sd, tr('Lm: arithmetic mean of the daily Lden, in dB. It describes how the days differ. It is not the uncertainty of the model.'));
  p.text(tr('Correlation between the passes and the level of the days, by the coefficient of Pearson:'));
  p.formula(AIRPORT_EQUATIONS.r, tr('x: passes of the day, all stations; y: energy mean of the daily Lden; m: arithmetic mean. From five days on.'));
  writeMethod(p, section + 1);
  section += 2;

  // ── Reading ───────────────────────────────────────────────────────────────
  p.section(++section, tr('European framework'));
  const reached = (lden: number, night: number) => tr('Lden: {0}; Lnight: {1}; of {2}', over('lden', lden), over('night', night), r.stations.length);
  p.table([tr('Reference value, aircraft noise'), 'Lden', 'Lnight', tr('Stations at or above, this period')], [
    [tr('Directive 2002/49/EC, Annex VI [1]: lowest band to report'), '55 dB', '50 dB', reached(55, 50)],
    [tr('WHO guideline, 2018 [11]: strong recommendation'), '45 dB', '40 dB', reached(45, 40)],
  ], [80, 17, 17, 64], ['left', 'right', 'right', 'left'], { wrap: [0, 3] });
  p.text(tr('These values are given for orientation: they apply to yearly averages, and this report covers its period only. The Directive sets no limit: it leaves that to the Member States.'));
  p.text(tr('Directive (EU) 2020/367 [4] gives dose-effect relations for high annoyance and high sleep disturbance. They apply to yearly indicators and to an exposed population. This report has neither, so no health effect and no number of people is estimated.'));

  p.section(++section, tr('Uncertainty and limits'));
  const limitsAt = section, cones = new Map<number, string[]>();
  for (const s of r.stations) cones.set(s.station.halfAngleDeg, [...(cones.get(s.station.halfAngleDeg) ?? []), s.station.id]);
  const special = r.stations.flatMap(s => { const own = s.station.settings ? ownText(s.station.settings) : ''; return own ? [`${s.station.id} (${own})`] : []; });
  const usual = [...cones].sort((a, b) => b[1].length - a[1].length);
  p.bullets([
    tr('The stations are points chosen by the administrators. They are neither a regular grid nor a sample of the population: no noise contour can be drawn from them.'),
    tr('ISO 1996-2 [13] deals with levels found by measurement or by calculation, and with their uncertainty. That uncertainty is not established here, so this report does not claim conformity with that standard. An overview of the kinds of aircraft noise models and of their limits is given in [16].'),
    ...(usual.length > 1 ? [tr('The stations do not listen with the same cone: {0}° from the vertical for {1} of {2}, {3}. A wider cone counts more aircraft, so these stations are not strictly comparable.', usual[0][0], usual[0][1].length, r.stations.length,
      usual.slice(1).map(([angle, ids]) => tr('{0}° for {1}', angle, ids.sort().join(', '))).join('; '))] : []),
    ...(special.length ? [tr('These stations have settings of their own, which replace the usual ones given in this report: {0}. They are not strictly comparable with the others.', special.join('; '))] : []),
    tr('The days of a station that are missing are left out. Stations with a different share of data are not strictly comparable.'),
    ...limits(),
  ]);

  p.section(++section, tr('References'));
  p.references(AIRPORT_REFERENCES);

  p.section(++section, tr('Annex: stations'));
  p.table([tr('Station'), tr('Name'), tr('Latitude'), tr('Longitude'), tr('Listening cone'), tr('Days computed')],
    [...r.stations].sort((a, b) => a.station.id.localeCompare(b.station.id)).map(({ station: s, days: d }) => [s.id, s.name, `${s.lat.toFixed(5)}°`, `${s.lon.toFixed(5)}°`, `${s.halfAngleDeg}°, ${tenth(s.lengthKm)} km`, tr('{0} of {1}', d, n)]),
    [16, 58, 24, 24, 26, 26], ['left', 'left', 'right', 'right', 'right', 'right'], { cut: [0, 1] });
  p.text(tr('WGS 84. Receivers {0} m above the ground, free field.', DEFAULT_SETTINGS.micHeightM) + (special.length ? ' ' + tr('The stations listed in section {0} have settings of their own.', limitsAt) : '')
    + ' ' + tr('Listening cone: angle from the vertical and length; aircraft outside are not counted.') + ' ' + tr('Report made on {0} UTC by Noise2Quite.', new Date(generatedUtc * 1000).toISOString().slice(0, 16).replace('T', ' ')));

  p.finish('Noise2Quite', `${title} · ${head.airport} · ${when}`, warning, `${head.airport} · ${when}`);
}

/** The colours of the levels, each with its bounds, then what else the picture shows. */
function scale(p: StationSheet, unit: string, runway?: string): void {
  const { pdf } = p;
  p.room(6);
  p.font(7.8, SITE.text); pdf.text(unit, L, p.y + 3);
  let x = L + pdf.getTextWidth(unit) + 4;
  STEPS.forEach((colour, i) => {
    pdf.setFillColor(colour).setDrawColor(SITE.faint).setLineWidth(0.12).roundedRect(x, p.y + 0.2, 3.6, 3.4, 0.8, 0.8, 'FD');
    p.font(7.8, SITE.text); pdf.text(STEP_NAMES[i], x + 5, p.y + 3);
    x += pdf.getTextWidth(STEP_NAMES[i]) + 9.5;
  });
  if (runway) {
    pdf.setDrawColor('#334155').setLineWidth(0.9).line(x + 2, p.y + 1.9, x + 7, p.y + 1.9);
    p.font(7.8, SITE.text); pdf.text(runway, x + 8.6, p.y + 3);
  }
  p.y += 6.5;
}
