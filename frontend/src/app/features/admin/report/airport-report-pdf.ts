import { inEnglish } from '../../../core/i18n/i18n';
import type { jsPDF } from 'jspdf';
import { PERIODS, THRESHOLDS } from '../../map/report/noise-report';
import { INK, LEFT, NAVY, NIGHT, Page, REFERENCES, RIGHT, RULE, SOFT, BLUE, WIDTH, dB, percent, limits, writeFooter, writeMethod, writeNotice, writeReferences } from '../../map/report/noise-report-pdf';
import { ownSettings } from '../../../core/models/station.models';
import { fullTime } from '../../map/services/airport-time';
import { LDEN_STEPS, barsOf, stepOf, strength } from '../nights/night-figures';
import { AirportReport, shareOf } from './airport-report';

/** Same colours as the console, light theme: one hue, from low to high. */
const STEPS = ['#e6f0fd', '#b6d5f8', '#84b9f3', '#338ced', '#1b64be', '#0e3d7e'], STEP_NAMES = ['< 45', '45–50', '50–55', '55–60', '60–65', '≥ 65'];
const TRAFFIC = '#94a3b8', WARNING = 'Virtual noise stations: computed, not measured';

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
  above: 'N_{X} = \\frac{1}{D} \\sum{e=1}{E} h_{e} ,   h_{e} = 1 if max L_{Amax,e,s} ≥ X, else 0',
  share: 'q_{k} = \\frac{\\sum{j in k}{} 10^{SEL_{j} / 10}}{\\sum{j}{} 10^{SEL_{j} / 10}}',
  sd:    's = \\sqrt{\\frac{1}{n − 1} \\sum{i=1}{n} \\br{L_{i} − L_{m}}^{2}}',
  r:     'r = \\frac{\\sum{i}{} (x_{i} − x_{m}) (y_{i} − y_{m})}{\\sqrt{\\sum{i}{} (x_{i} − x_{m})^{2} · \\sum{i}{} (y_{i} − y_{m})^{2}}}',
} as const;

const whole = (x: number): string => Math.round(x).toLocaleString('en-US');
const plural = (n: number, word: string): string => `${whole(n)} ${word}${n === 1 ? '' : 's'}`;

export async function writeAirportReport(pdf: jsPDF, r: AirportReport, generatedUtc: number): Promise<void> {
  const p = new Page(pdf), { head, network, days } = r, n = days.length, single = n === 1, high = network.high, low = network.low;
  const when = single ? r.from : `${r.from} to ${r.to}`;
  let figure = 0;
  const caption = (text: string) => p.caption(`Figure ${++figure}. ${text}`);
  pdf.setProperties({ title: `Airport noise report, ${head.airport}, ${when}`, subject: 'Virtual noise stations: computed, not measured', creator: 'Noise2Quite' });

  // ── First page ────────────────────────────────────────────────────────────
  pdf.setFillColor(NAVY).rect(0, 0, 210, 40, 'F');
  p.font(19, '#ffffff', 'bold'); pdf.text('Airport noise report', LEFT, 17);
  p.font(11, '#dbeafe'); pdf.text(`${head.name} (${head.airport}), ${plural(head.stations.length, 'virtual station')}`, LEFT, 25);
  pdf.text(`${when}, ${plural(n, 'whole day')}, local time`, LEFT, 32);
  p.y = 46;
  writeNotice(p, 'VIRTUAL NOISE STATIONS: COMPUTED, NOT MEASURED',
    'There is no microphone at these places. Every level in this report is computed from the recorded tracks of the aircraft and an acoustic model. '
    + 'It is not a measurement, it leaves out every other sound, and it cannot prove that a legal limit is met or exceeded.');

  // ── Results ───────────────────────────────────────────────────────────────
  p.heading('1. Results');
  const loud = r.above[THRESHOLDS.indexOf(70)], loudDay = (loud.day + loud.evening + loud.night) / n, tile = (WIDTH - 9) / 4;
  [['Highest Lden', dB(high?.levels.lden ?? null), high ? `dB(A), ${high.station.id}` : 'dB(A)'], ['Median Lden of the stations', dB(network.median), 'dB(A)'],
   ['Flights heard', whole(r.events.length), `of ${whole(r.flights)} near the airport`], ['Flights ≥ 70 dB(A)', loudDay.toFixed(1), 'a day, at one station or more']].forEach(([name, value, unit], i) => {
    const x = LEFT + i * (tile + 3);
    pdf.setFillColor('#f1f5fb').roundedRect(x, p.y, tile, 21, 1.5, 1.5, 'F');
    p.font(8, SOFT); pdf.text(name, x + tile / 2, p.y + 5, { align: 'center' });
    p.font(17, NAVY, 'bold'); pdf.text(value, x + tile / 2, p.y + 13, { align: 'center' });
    p.font(7.5, SOFT); pdf.text(unit, x + tile / 2, p.y + 18, { align: 'center' });
  });
  p.y += 25;

  const types = barsOf(r.types, 11), airlines = barsOf(r.airlines, 11), first = types.find(b => b.passes && b.name !== 'Unknown' && !/^\d+ others$/.test(b.name));
  const over = (pick: 'lden' | 'night', x: number) => r.stations.filter(s => (s.levels[pick] ?? -1) >= x).length;
  const facts: string[] = [];
  if (high && low && high !== low) facts.push(`Lden goes from ${dB(low.levels.lden)} dB(A) at ${low.station.name} (${low.station.id}) to ${dB(high.levels.lden)} dB(A) at ${high.station.name} (${high.station.id}).`);
  if (high) facts.push(`${over('lden', 55)} of ${r.stations.length} stations have an Lden of 55 dB or more, and ${over('night', 50)} an Lnight of 50 dB or more, over this period.`);
  if (first) facts.push(`${first.name} aircraft make ${percent(first.noise)} of the noise energy at the stations, with ${percent(first.traffic)} of the flights.`);
  if (r.events.length) facts.push(`${percent(shareOf(r, 'night'))} of the noise energy falls between 23:00 and 07:00.`);
  if (r.fit) facts.push(`From day to day, the noise follows the number of passes: r = ${r.fit.r.toFixed(2)} (${strength(r.fit.r)}).`);
  if (r.missing) facts.push(`Not complete: ${r.missing} of the ${n * r.stations.length} days of a station have not been computed. They are left out, not counted as silent.`);
  p.bullets(facts.length ? facts : ['No aircraft was heard.']);

  // ── Map ───────────────────────────────────────────────────────────────────
  p.sub('Lden at each station');
  drawMap(p, r);
  caption('Position and Lden of the stations; true scale, north at the top. The levels belong to the points only: nothing is known between them.');

  const mean = network.mean;
  p.table(['Period, local time', 'Lowest', 'Energy mean', 'Highest', 'Station', ...THRESHOLDS.filter(t => t !== 65 && t !== 75).map(t => `Flights ≥ ${t}`)],
    [...PERIODS.map(q => ({ name: `L${q.key}, ${q.hours}`, key: q.key })), { name: 'Lden', key: 'lden' as const }].map(({ name, key }) => {
      const found = r.stations.filter(s => s.levels[key] !== null).sort((a, b) => b.levels[key]! - a.levels[key]!), top = found[0], end = found[found.length - 1];
      return [name, dB(end?.levels[key] ?? null), dB(mean[key]), dB(top?.levels[key] ?? null), top?.station.id ?? '–',
        ...[60, 70, 80].map(t => { const a = r.above[THRESHOLDS.indexOf(t as 60)]; return whole(key === 'lden' ? a.day + a.evening + a.night : a[key]); })];
    }), [42, 18, 24, 18, 16, 22, 22, 22], ['left', 'right', 'right', 'right', 'right', 'right', 'right', 'right'], i => i === 3);
  p.caption('Levels in dB(A), over the stations. A flight is counted once, at the station where it is the loudest, whatever the number of stations that hear it.');

  // ── Stations ──────────────────────────────────────────────────────────────
  p.heading('2. Stations');
  p.table(['Station', '', 'Lden', 'Lday', 'Leve.', 'Lnight', 'LAmax', 'Passes/day', '≥ 60/day', '≥ 70/day', 'Data'],
    r.stations.map(s => [s.station.id, cut(p, s.station.name, 38), dB(s.levels.lden), dB(s.levels.day), dB(s.levels.evening), dB(s.levels.night), dB(s.lamax),
      ...[s.passes, s.above[0], s.above[2]].map(v => s.days ? (v / s.days).toFixed(1) : '–'), percent(s.coverage)]),
    [12, 40, 12, 12, 12, 13, 14, 18, 16, 16, 16], ['left', 'left', ...Array(9).fill('right')]);
  p.caption('From the highest Lden to the lowest. Levels in dB(A) over the whole period; passes of 45 dB(A) or more. Data: share of the period with traffic data.');

  if (!single) {
    p.sub('Spread from day to day');
    const row = 5, height = r.stations.length * row, x0 = LEFT + 16, plot = RIGHT - x0 - 14;
    p.room(height + 16);
    const values = r.stations.flatMap(s => s.low === null ? [] : [s.low, s.high!]), from = Math.max(20, Math.floor(Math.min(45, ...values) / 5) * 5), to = Math.max(60, Math.ceil(Math.max(0, ...values) / 5) * 5);
    const x = (v: number) => x0 + (Math.max(from, v) - from) / (to - from) * plot, top = p.y;
    for (let v = from; v <= to; v += 5) {
      pdf.setDrawColor(v === 55 ? SOFT : '#e2e8f0').setLineWidth(v === 55 ? 0.3 : 0.15).line(x(v), top, x(v), top + height);
      p.font(7.5, SOFT); pdf.text(String(v), x(v), top + height + 3.5, { align: 'center' });
    }
    r.stations.forEach((s, i) => {
      const y = top + (i + 0.5) * row;
      p.font(8, INK, 'bold'); pdf.text(s.station.id, LEFT, y + 1);
      if (s.low === null || s.levels.lden === null) return;
      pdf.setDrawColor('#b6d5f8').setLineWidth(1.6).line(x(s.low), y, x(s.high!), y);
      pdf.setFillColor(NAVY).circle(x(s.levels.lden), y, 1.1, 'F');
      p.font(7.5, SOFT); pdf.text(s.spread === null ? '' : `s = ${s.spread.toFixed(1)}`, RIGHT, y + 1, { align: 'right' });
    });
    p.y = top + height + 6;
    caption(`Lden in dB(A). Point: whole period. Bar: from the lowest to the highest day${values.some(v => v < from) ? `, cut at ${from}` : ''}. s: standard deviation of the daily values, in dB.`);
  }

  // ── Days ──────────────────────────────────────────────────────────────────
  if (!single) p.room(r.stations.length * 4.6 + 38);      // the title stays with its figure
  p.heading('3. Day by day');
  if (!single) {
    const x0 = LEFT + 14, w = Math.min(9, (RIGHT - x0) / n), row = 4.6;
    p.room(r.stations.length * row + 20);
    days.forEach((d, i) => { p.font(6.5, SOFT); pdf.text(d.date.slice(8), x0 + (i + 0.5) * w, p.y + 2.5, { align: 'center' }); });
    p.y += 4;
    r.stations.forEach((s, k) => {
      p.font(7.5, INK, 'bold'); pdf.text(s.station.id, LEFT, p.y + 3.2);
      r.grid[k].forEach((v, i) => {
        const step = v === null ? null : stepOf(v, LDEN_STEPS);
        pdf.setFillColor(step === null ? '#ffffff' : STEPS[step]).setDrawColor(RULE).setLineWidth(0.1).rect(x0 + i * w + 0.2, p.y + 0.2, w - 0.4, row - 0.4, step === null ? 'S' : 'F');
        p.font(6, step !== null && step >= 4 ? '#ffffff' : INK); pdf.text(v === null ? '–' : v.toFixed(0), x0 + (i + 0.5) * w, p.y + 3.1, { align: 'center' });
      });
      p.y += row;
    });
    p.y += 2; scale(p, LEFT + 14, p.y); p.y += 5;
    caption('Lden of each day at each station, in dB(A). –: not computed, or no aircraft heard in one of the periods.');
  }
  p.table(['Date', 'Flights', 'Heard', 'Lowest Lden', 'Energy mean', 'Highest Lden', 'Station', 'Data'],
    days.map(d => [d.date, whole(d.flights), whole(d.heard), dB(d.low), dB(d.mean), dB(d.high), d.loudest ?? '–', percent(d.recorded)]),
    [26, 18, 18, 24, 24, 24, 18, 18], ['left', ...Array(7).fill('right')]);
  p.caption('Flights: every one recorded near the airport, overflights included. Heard: 45 dB(A) or more at one station at least.');

  // ── Traffic ───────────────────────────────────────────────────────────────
  p.heading('4. Where the noise comes from');
  p.text('Share of the flights beside share of the noise energy, all stations together (equation of q in section 5). A share of noise above the share of flights means that these flights are louder at the stations than the average one.');
  const block = (title: string, bars: typeof types) => {
    p.sub(title);
    p.table(['', 'Flights', 'Share of flights', 'Share of noise', 'Ratio', 'Passes', 'Loudest, dB(A)'],
      bars.map(b => [b.name, whole(b.flights), percent(b.traffic), percent(b.noise), b.traffic ? (b.noise / b.traffic).toFixed(2) : '–', whole(b.passes), dB(b.lmax)]),
      [44, 18, 26, 26, 16, 18, 26], ['left', ...Array(6).fill('right')]);
  };
  block('Aircraft types', types);
  block('Airlines', airlines);
  p.caption('ICAO codes. The airline is read from the callsign. "Private or other" has no airline code.');
  block('Movements', barsOf(r.kinds, 9));
  p.caption('Local: takes off and lands here. An overflight stays in the watched area without landing.');

  p.sub('By hour of the day');
  const x0 = LEFT + 9, slot = (RIGHT - x0) / 24;
  const bars = (unit: string, values: number[], colour: string) => {
    const top = Math.max(...values, 1e-9), step = [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000].find(s => top / s <= 4) ?? 5000;
    const f = p.frame(24, 0, Math.ceil(top / step) * step, step, unit), floor = f.y(0);
    for (const [a, b] of [[0, 7], [23, 24]]) pdf.setFillColor(NIGHT).rect(x0 + a * slot, f.top, (b - a) * slot, floor - f.top, 'F');
    values.forEach((v, i) => {
      if (v > 0) pdf.setFillColor(colour).rect(x0 + i * slot + 0.5, f.y(v), slot - 1, floor - f.y(v), 'F');
      p.font(7, SOFT); pdf.text(String(i).padStart(2, '0'), x0 + (i + 0.5) * slot, floor + 3.5, { align: 'center' });
    });
  };
  p.room(80);
  bars('Flights a day', r.hours.map(h => h.flights / n), TRAFFIC);
  bars('Noise energy, %', r.hours.map(h => h.share * 100), BLUE);
  caption('Mean number of flights and share of the noise energy, by hour that starts at the time shown. Blue background: night. The weightings of Lden are not included.');

  if (r.dots.length > 1) {
    p.sub('Number of passes and level');
    const ys = r.dots.map(d => d.lden), xs = r.dots.map(d => d.passes), low5 = Math.floor((Math.min(...ys) - 0.5) / 2) * 2, high5 = Math.ceil((Math.max(...ys) + 0.5) / 2) * 2;
    const f = p.frame(44, low5, high5, high5 - low5 > 12 ? 4 : 2, 'Mean Lden, dB(A)'), a = Math.min(...xs), b = Math.max(...xs), air = Math.max(5, (b - a) * 0.05);
    const x = (v: number) => x0 + 3 + (v - a + air) / (b - a + 2 * air) * (RIGHT - x0 - 6), base = f.y(low5);
    if (r.fit) pdf.setDrawColor(SOFT).setLineWidth(0.3).setLineDashPattern([1.5, 1.5], 0).line(x(a), f.y(r.fit.start + r.fit.slope * a), x(b), f.y(r.fit.start + r.fit.slope * b)).setLineDashPattern([], 0);
    for (const d of r.dots) pdf.setFillColor(BLUE).setDrawColor('#ffffff').setLineWidth(0.2).circle(x(d.passes), f.y(d.lden), 1.2, 'FD');
    p.font(7.5, SOFT); pdf.text(whole(a), x(a), base + 4, { align: 'center' }); pdf.text(whole(b), x(b), base + 4, { align: 'center' }); pdf.text('passes a day, all stations', (x(a) + x(b)) / 2, base + 4, { align: 'center' });
    caption(`One point is one day with all its stations${r.fit ? `; r = ${r.fit.r.toFixed(2)}, ${strength(r.fit.r)}, n = ${r.dots.length}` : ''}. A correlation is not a cause: types, runway and weather change too.`);
  }

  p.sub('Loudest flights');
  if (r.events.length) {
    p.table(['Local time', 'Flight', 'Type', 'Movement', 'Station', 'LAmax, dB(A)', 'SEL, dB(A)', 'Distance, m', 'Heard at'],
      [...r.events].sort((a, b) => b.lmax_dB - a.lmax_dB).slice(0, 20).map(e => [fullTime(Date.parse(e.loudestUtc) / 1000, head.timezone).slice(0, 16), e.callsign?.trim() || e.icao24.toUpperCase(), e.type ?? '–', e.kind ?? '–', e.stationId,
        e.lmax_dB.toFixed(1), e.sel_dB.toFixed(1), whole(e.distance_m), String(e.stations)]),
      [32, 20, 14, 20, 15, 23, 21, 21, 16], ['left', 'left', 'left', 'left', 'left', 'right', 'right', 'right', 'right']);
    p.caption('At the station where each flight is the loudest. Heard at: number of stations with 45 dB(A) or more.');
  } else p.text('No aircraft reached 45 dB(A).');

  // ── Method ────────────────────────────────────────────────────────────────
  p.heading('5. Figures of the whole airport');
  p.text('The indicators of each station are those of Directive 2002/49/EC [1] and rest on the energy quantities described in ISO 1996-1 [12]; the levels and the logarithm lg are written as in ISO 80000-8 [14]. Their formulas and the model are in sections 6 and 7. No standard defines a noise level of a whole airport. The figures below describe this set of stations. They change with the choice of the stations, and must not be compared with those of another airport.');
  p.text('Energy mean of the S stations that have a value:');
  p.formula(AIRPORT_EQUATIONS.mean, 'The loudest stations weigh the most. The median beside it gives the same weight to each. The same mean is used for Lday, Levening and Lnight, and for the stations of one day.');
  p.text('Number of flights a day that reach X dB(A), a supplementary indicator in the manner of the "number above" of [17], here for the whole set of stations:');
  p.formula(AIRPORT_EQUATIONS.above, 'E: flights heard; D: days; LAmax,e,s: maximum level of flight e at station s. A flight heard at several stations counts once.');
  p.text('Share of the noise energy of a group k: a type, an airline, a movement or an hour. It uses the sound exposure level of each pass:');
  p.formula(AIRPORT_EQUATIONS.share, 'j: every pass of 45 dB(A) or more at every station. A flight heard at more stations weighs more. Evening and night carry no penalty here.');
  p.text('Spread of the n daily values, by the experimental standard deviation of the GUM ([15], section 4.2.2):');
  p.formula(AIRPORT_EQUATIONS.sd, 'Lm: arithmetic mean of the daily Lden, in dB. It describes how the days differ. It is not the uncertainty of the model.');
  p.text('Correlation between the passes and the level of the days, by the coefficient of Pearson:');
  p.formula(AIRPORT_EQUATIONS.r, 'x: passes of the day, all stations; y: energy mean of the daily Lden; m: arithmetic mean. From five days on.');
  // This report is not translated.
  inEnglish(() => writeMethod(p, 6));

  // ── Reading ───────────────────────────────────────────────────────────────
  p.heading('8. European framework');
  p.table(['Reference value, aircraft noise', 'Lden', 'Lnight', 'Stations at or above, this period'], [
    ['Directive 2002/49/EC, Annex VI [1]: lowest band to report', '55 dB', '50 dB', `Lden: ${over('lden', 55)}; Lnight: ${over('night', 50)}; of ${r.stations.length}`],
    ['WHO guideline, 2018 [11]: strong recommendation', '45 dB', '40 dB', `Lden: ${over('lden', 45)}; Lnight: ${over('night', 40)}; of ${r.stations.length}`],
  ], [82, 16, 16, 62], ['left', 'right', 'right', 'left']);
  p.text('These values are given for orientation: they apply to yearly averages, and this report covers its period only. The Directive sets no limit: it leaves that to the Member States.');
  p.text('Directive (EU) 2020/367 [4] gives dose-effect relations for high annoyance and high sleep disturbance. They apply to yearly indicators and to an exposed population. This report has neither, so no health effect and no number of people is estimated.');

  p.heading('9. Uncertainty and limits');
  const cones = new Map<number, string[]>();
  for (const s of r.stations) cones.set(s.station.halfAngleDeg, [...(cones.get(s.station.halfAngleDeg) ?? []), s.station.id]);
  const special = r.stations.flatMap(s => { const own = ownSettings(s.station.settings); return own ? [`${s.station.id} (${own})`] : []; });
  const usual = [...cones].sort((a, b) => b[1].length - a[1].length);
  p.bullets([
    'The stations are points chosen by the administrators. They are neither a regular grid nor a sample of the population: no noise contour can be drawn from them.',
    'ISO 1996-2 [13] deals with levels found by measurement or by calculation, and with their uncertainty. That uncertainty is not established here, so this report does not claim conformity with that standard. An overview of the kinds of aircraft noise models and of their limits is given in [16].',
    ...(usual.length > 1 ? [`The stations do not listen with the same cone: ${usual[0][0]}° from the vertical for ${usual[0][1].length} of ${r.stations.length}, ${usual.slice(1).map(([angle, ids]) => `${angle}° for ${ids.sort().join(', ')}`).join('; ')}. A wider cone counts more aircraft, so these stations are not strictly comparable.`] : []),
    ...(special.length ? [`These stations have settings of their own, which replace the usual ones given in this report: ${special.join('; ')}. They are not strictly comparable with the others.`] : []),
    'The days of a station that are missing are left out. Stations with a different share of data are not strictly comparable.',
    ...inEnglish(limits),
  ]);

  p.heading('10. References');
  writeReferences(p, AIRPORT_REFERENCES);

  p.heading('Annex. Stations');
  p.table(['Station', 'Name', 'Latitude', 'Longitude', 'Listening cone', 'Days computed'],
    [...r.stations].sort((a, b) => a.station.id.localeCompare(b.station.id)).map(({ station: s, days: d }) => [s.id, cut(p, s.name, 55), `${s.lat.toFixed(5)}°`, `${s.lon.toFixed(5)}°`, `${s.halfAngleDeg}°, ${s.lengthKm.toFixed(1)} km`, `${d} of ${n}`]),
    [16, 58, 24, 24, 26, 26], ['left', 'left', 'right', 'right', 'right', 'right']);
  p.text(`WGS 84. Receivers 4 m above the ground${special.length ? ', except those of the stations listed in chapter 9' : ''}, free field. Listening cone: angle from the vertical and length; aircraft outside are not counted. Report made on ${new Date(generatedUtc * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC by Noise2Quite.`);

  writeFooter(p, WARNING, `${head.airport}, ${when}`);
}

/** A name that fits in its column. */
function cut(p: Page, text: string, width: number): string {
  p.font(8.4);
  if (p.pdf.getTextWidth(text) <= width) return text;
  while (text.length > 1 && p.pdf.getTextWidth(text + '…') > width) text = text.slice(0, -1);
  return text.trimEnd() + '…';
}

function scale(p: Page, x: number, y: number): void {
  STEPS.forEach((colour, i) => {
    p.pdf.setFillColor(colour).setDrawColor(RULE).setLineWidth(0.1).rect(x + i * 18, y, 3.5, 3.5, 'FD');
    p.font(7.5, SOFT); p.pdf.text(STEP_NAMES[i], x + i * 18 + 4.5, y + 2.8);
  });
}

/** Runways and stations in kilometres around the airport. */
function drawMap(p: Page, r: AirportReport): void {
  const { pdf } = p, { head } = r, height = 74, kmLon = 111.32 * Math.cos(head.lat * Math.PI / 180);
  const place = (lat: number, lon: number): [number, number] => [(lon - head.lon) * kmLon, (lat - head.lat) * 111.2];
  const at = r.stations.map(s => place(s.station.lat, s.station.lon)), ends = head.runways.map(w => [place(w[0], w[1]), place(w[2], w[3])]);
  const all = [...at, ...ends.flat(), [0, 0]], xs = all.map(a => a[0]), ys = all.map(a => a[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const mm = Math.min((WIDTH - 36) / Math.max(1, x1 - x0), (height - 26) / Math.max(1, y1 - y0));
  p.room(height + 14);
  const top = p.y, X = (km: number) => LEFT + WIDTH / 2 + (km - (x0 + x1) / 2) * mm, Y = (km: number) => top + height / 2 - 2 - (km - (y0 + y1) / 2) * mm;
  pdf.setFillColor('#f8fafc').setDrawColor(RULE).setLineWidth(0.2).roundedRect(LEFT, top, WIDTH, height, 1.5, 1.5, 'FD');
  // Rings say the distance to the airport better than a grid. Drawn as chords that stay in the frame.
  const ring = [1, 2, 5, 10, 20].find(k => Math.max(x1 - x0, y1 - y0) / k <= 5) ?? 50;
  pdf.setDrawColor('#dbe3ee').setLineWidth(0.2);
  for (let k = ring; k * mm < WIDTH; k += ring) {
    for (let a = 0; a < 360; a += 3) {
      const [ax, ay, bx, by] = [a, a + 2].flatMap(d => [X(k * Math.cos(d * Math.PI / 180)), Y(k * Math.sin(d * Math.PI / 180))]);
      if ([ax, bx].every(v => v > LEFT + 1 && v < RIGHT - 1) && [ay, by].every(v => v > top + 1 && v < top + height - 1)) pdf.line(ax, ay, bx, by);
    }
  }
  pdf.setDrawColor('#334155').setLineWidth(1.4);
  for (const [a, b] of ends) pdf.line(X(a[0]), Y(a[1]), X(b[0]), Y(b[1]));
  // The names go around the points, each with a line to its own: some stations are 500 m apart.
  const W = 11, H = 3.1, dots = at.map(([a, b]) => [X(a), Y(b)] as [number, number]), boxes: [number, number][] = [];
  const line = ends.flatMap(([a, b]) => [0, 0.25, 0.5, 0.75, 1].map(t => [X(a[0] + (b[0] - a[0]) * t), Y(a[1] + (b[1] - a[1]) * t)] as [number, number]));
  const names = r.stations.map((_, i) => {
    let best: [number, number] = [dots[i][0], dots[i][1] - 4], least = Infinity;
    for (let reach = 4; reach <= 22; reach += 2) for (let a = 0; a < 360; a += 15) {
      const cx = dots[i][0] + (reach + 3) * Math.cos(a * Math.PI / 180), cy = dots[i][1] + reach * Math.sin(a * Math.PI / 180);
      if (cx < LEFT + 7 || cx > RIGHT - 14 || cy < top + 3 || cy > top + height - 11) continue;
      const hits = [...dots, ...line].filter(([x, y]) => Math.abs(x - cx) < W / 2 + 1.6 && Math.abs(y - cy) < H / 2 + 1.6).length + boxes.filter(([x, y]) => Math.abs(x - cx) < W && Math.abs(y - cy) < H + 0.3).length;
      // Lines that cross make a name look like that of its neighbour.
      const crossed = boxes.filter((b, k) => crosses(dots[i], [cx, cy], dots[k], b)).length;
      const cost = hits * 100 + crossed * 40 + reach;
      if (cost < least) { least = cost; best = [cx, cy]; }
    }
    boxes.push(best);
    return best;
  });
  names.forEach(([x, y], i) => pdf.setDrawColor(SOFT).setLineWidth(0.15).line(dots[i][0], dots[i][1], x, y));
  r.stations.forEach((s, i) => {
    const step = s.levels.lden === null ? null : stepOf(s.levels.lden, LDEN_STEPS), [x, y] = names[i];
    pdf.setFillColor(step === null ? '#ffffff' : STEPS[step]).setDrawColor(INK).setLineWidth(0.2).circle(dots[i][0], dots[i][1], 1.3, 'FD');
    pdf.setFillColor('#ffffff').setDrawColor(RULE).setLineWidth(0.15).roundedRect(x - W / 2, y - H / 2, W, H, 0.6, 0.6, 'FD');
    p.font(6.5, INK); pdf.text(s.station.id, x - W / 2 + 0.7, y + 0.85);
    p.font(6.5, NAVY, 'bold'); pdf.text(s.levels.lden === null ? '–' : s.levels.lden.toFixed(0), x + W / 2 - 0.7, y + 0.85, { align: 'right' });
  });
  const bar = ring * mm, bx = RIGHT - 6 - bar, by = top + height - 5;
  pdf.setDrawColor(INK).setLineWidth(0.4).line(bx, by, bx + bar, by); p.font(7.5, INK); pdf.text(`${ring} km`, bx + bar / 2, by - 1.2, { align: 'center' });
  pdf.setFillColor(INK).triangle(RIGHT - 7, top + 4, RIGHT - 8.5, top + 9, RIGHT - 5.5, top + 9, 'F'); p.font(7.5, INK, 'bold'); pdf.text('N', RIGHT - 7, top + 12.5, { align: 'center' });
  scale(p, LEFT + 4, top + height - 7);
  p.y = top + height + 2.5;
}

type Point = [number, number];
function crosses(a: Point, b: Point, c: Point, d: Point): boolean {
  const side = (p: Point, q: Point, r: Point) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b);
}
