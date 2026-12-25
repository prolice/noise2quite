import type { jsPDF } from 'jspdf';
import { StationNoise } from '../../../core/models/geo-json.models';
import { DEFAULT_SETTINGS, ownSettings } from '../../../core/models/station.models';
import { airportClock, fullTime, offsetLabel } from '../services/airport-time';
import { layout } from './formula';
import { NoiseReport, PERIODS, profile } from './noise-report';

const passLevel = (r: NoiseReport): number => (r.station.settings ?? DEFAULT_SETTINGS).passLevelDb;

export const LEFT = 20, RIGHT = 190, WIDTH = RIGHT - LEFT, TOP = 22, BOTTOM = 276;
export const INK = '#1f2937', SOFT = '#64748b', NAVY = '#1e3a8a', BLUE = '#2a78d6', RULE = '#cbd5e1', NIGHT = '#e8edf6', UNKNOWN = '#d5d9e0';
/** In the list of a long period; the statistics always count every pass. */
const MOST_PASSES = 400;

export const dB = (x: number | null): string => x === null ? '–' : x.toFixed(1);
export const percent = (x: number | null): string => x === null ? '–' : `${(Math.floor(x * 1000) / 10).toFixed(1)} %`;
const hms = (s: number): string => `${Math.floor(s / 3600)} h ${String(Math.floor(s % 3600 / 60)).padStart(2, '0')} min`;

export const REFERENCES = [
  'Directive 2002/49/EC of the European Parliament and of the Council of 25 June 2002 relating to the assessment and management of environmental noise, OJ L 189, 18.7.2002, p. 12. Annex I: noise indicators; Annex VI: data to be sent to the Commission. https://eur-lex.europa.eu/eli/dir/2002/49/oj',
  'Commission Directive (EU) 2015/996 of 19 May 2015 establishing common noise assessment methods. Section 2.7: aircraft noise; Appendix I: aircraft noise and performance (ANP) data. https://eur-lex.europa.eu/eli/dir/2015/996/oj',
  'Commission Delegated Directive (EU) 2021/1226 of 21 December 2020 amending Annex II to Directive 2002/49/EC. https://eur-lex.europa.eu/eli/dir_del/2021/1226/oj',
  'Commission Directive (EU) 2020/367 of 4 March 2020 amending Annex III to Directive 2002/49/EC: assessment methods for harmful effects of environmental noise, OJ L 67, 5.3.2020, p. 132. https://eur-lex.europa.eu/eli/dir/2020/367/oj',
  'ECAC.CEAC Doc 29, 5th edition, 19 May 2026. Report on Standard Method of Computing Noise Contours around Civil Airports. Vol. 1: Applications Guide; vol. 2: Technical Guide. https://www.ecac-ceac.org',
  'ISO 9613-1:1993. Acoustics – Attenuation of sound during propagation outdoors – Part 1: Calculation of the absorption of sound by the atmosphere.',
  'IEC 61672-1. Electroacoustics – Sound level meters – Part 1: Specifications (A-weighting).',
  'Anleitung zur Berechnung von Lärmschutzbereichen (AzB), 19 November 2008, Bundesanzeiger Nr. 195a, 23 December 2008.',
  'Zellmann, C., Schäffer, B., Wunderli, J. M., Isermann, U., Paschereit, C. O. Aircraft Noise Emission Model Accounting for Aircraft Flight Parameters. Journal of Aircraft 55(2), p. 682–695.',
  'ISO 20906:2009. Acoustics – Unattended monitoring of aircraft sound in the vicinity of airports. https://www.iso.org/standard/35580.html',
  'World Health Organization, Regional Office for Europe. Environmental Noise Guidelines for the European Region, 2018. ISBN 978 92 890 5356 3.',
] as const;

/** Every equation printed, with what the letters mean. They are those of the server's model. */
export const EQUATIONS = {
  sum:   'L_{p}(t) = 10 lg \\sum{i}{} 10^{L_{p,i}(t) / 10}',
  leq:   'L_{Aeq,T} = 10 lg \\br{\\frac{1}{T} \\int{T}{} 10^{L_{p}(t) / 10} dt} ≈ 10 lg \\br{\\frac{1}{N} \\sum{n=1}{N} 10^{L_{p,n} / 10}}',
  lden:  'L_{den} = 10 lg \\br{\\frac{1}{24} \\br{12 · 10^{L_{day} / 10} + 4 · 10^{(L_{evening} + 5) / 10} + 8 · 10^{(L_{night} + 10) / 10}}}',
  sel:   'SEL = L_{AE} = 10 lg \\br{\\frac{1}{t_{0}} \\int{t_{1}}{t_{2}} 10^{L_{p,i}(t) / 10} dt}',
  level: 'L_{p,i} = L(P, d) + D(ψ) − Λ(β, l) − ΔA_{atm}(d)',
  power: 'L(P, d) = L(P_{a}, d) + \\frac{L(P_{b}, d) − L(P_{a}, d)}{P_{b} − P_{a}} (P − P_{a})',
  cert:  'L(P, d) = L_{ref} − 20 lg \\frac{d}{d_{ref}} − A_{atm}(d) + A_{atm,cert}(d_{ref})',
  delay: '| r_{station} − r_{aircraft} + v · τ | = c · τ',
  lateral: 'Λ(β, l) = Γ(l) · \\br{1.137 − 0.0229 β + 9.72 exp(−0.142 β)}',
  gamma: 'Γ(l) = 1.089 · \\br{1 − exp(−0.00274 l)}',
  roll:  'D_{roll}(ψ) = 2329.44 − 8.0573 ψ + 11.51 exp\\br{\\frac{πψ}{180}} − \\frac{3.4601 ψ}{ln(πψ / 180)} − \\frac{17403338.3 ln(πψ / 180)}{ψ^{2}}',
  climb: 'D_{climb}(ψ) = 3 · \\br{cos ψ − cos 2ψ + cos 3ψ} − 3.947',
  air:   'A_{atm}(d) = −10 lg \\sum{k}{} w_{k} · 10^{−α_{k}(T, h_{r}) d / 10}',
} as const;

/** Writes from top to bottom, and starts a page when the next piece does not fit. */
export class Page {
  y = TOP;
  /** Number of the last one written. */
  equation = 0;
  constructor(readonly pdf: jsPDF) {}

  room(height: number): void { if (this.y + height > BOTTOM) { this.pdf.addPage(); this.y = TOP; } }
  font(size: number, colour = INK, style: 'normal' | 'bold' | 'italic' = 'normal'): void { this.pdf.setFont('report', style).setFontSize(size).setTextColor(colour); }

  heading(text: string): void {
    this.y += 4; this.room(24);
    this.font(13, NAVY, 'bold'); this.pdf.text(text, LEFT, this.y + 4);
    this.pdf.setDrawColor(NAVY).setLineWidth(0.3).line(LEFT, this.y + 6, RIGHT, this.y + 6);
    this.y += 11;
  }
  sub(text: string): void { this.y += 1.5; this.room(16); this.font(10, INK, 'bold'); this.pdf.text(text, LEFT, this.y + 3); this.y += 6.5; }

  text(text: string, size = 9.2, colour = INK, left = LEFT, width = RIGHT - left): void {
    this.font(size, colour);
    const step = size * 0.49, lines = this.pdf.splitTextToSize(text, width) as string[];
    // What introduces a formula stays with it; a short paragraph is not cut.
    if (text.endsWith(':')) this.room(lines.length * step + 26);
    else if (lines.length <= 3) this.room(lines.length * step);
    for (const line of lines) {
      this.room(step); this.font(size, colour);
      this.pdf.text(line, left, this.y + step * 0.75);
      this.y += step;
    }
    this.y += 1.8;
  }
  bullets(items: readonly string[]): void {
    for (const item of items) { this.room(6); this.font(9.2); this.pdf.text('•', LEFT + 1, this.y + 3.4); this.text(item, 9.2, INK, LEFT + 5); this.y -= 0.8; }
    this.y += 1.5;
  }

  formula(source: string, where?: string): void {
    this.pdf.setTextColor(INK).setDrawColor(INK);
    const box = layout(this.pdf, source, 10.5), height = box.up + box.down + 4;
    if (box.width > WIDTH - 14) throw new Error(`Too wide: ${source}`);
    this.room(height + (where ? 9 : 0));
    this.pdf.setTextColor(INK).setDrawColor(INK);
    const base = this.y + 1.5 + box.up;
    box.draw(LEFT + 8, base);
    this.font(9.2); this.pdf.text(`(${++this.equation})`, RIGHT, base, { align: 'right' });
    this.y += height;
    if (where) this.text(where, 8.6, SOFT, LEFT + 8);
  }

  caption(text: string): void { this.text(text, 8.2, SOFT); this.y += 1.5; }

  /** The header comes back on every page. The first column is on the left, the others where `align` says. */
  table(head: string[], rows: string[][], widths: number[], align: ('left' | 'right')[], bold: (row: number) => boolean = () => false): void {
    const total = widths.reduce((a, b) => a + b, 0), scale = WIDTH / total, row = 5;
    const write = (cells: string[], style: 'normal' | 'bold', colour: string) => {
      this.font(8.4, colour, style);
      let x = LEFT;
      cells.forEach((cell, i) => {
        const w = widths[i] * scale;
        this.pdf.text(cell, align[i] === 'right' ? x + w - 1.5 : x + 1, this.y + 3.5, { align: align[i] });
        x += w;
      });
      this.y += row;
    };
    const header = () => { this.pdf.setFillColor('#eef2f9').rect(LEFT, this.y, WIDTH, row, 'F'); write(head, 'bold', NAVY); };
    this.room(row * Math.min(4, rows.length + 1));
    header();
    rows.forEach((cells, i) => {
      if (this.y + row > BOTTOM) { this.pdf.addPage(); this.y = TOP; header(); }
      write(cells, bold(i) ? 'bold' : 'normal', INK);
      this.pdf.setDrawColor('#e5e7eb').setLineWidth(0.1).line(LEFT, this.y, RIGHT, this.y);
    });
    this.y += 3;
  }

  /** Axes of a graph. Returns where a level goes. */
  frame(height: number, low: number, high: number, step: number, unit: string): { top: number; y: (v: number) => number } {
    this.room(height + 22);
    const top = this.y + 4, y = (v: number) => top + height * (1 - (Math.min(high, Math.max(low, v)) - low) / (high - low));
    this.font(7.5, SOFT); this.pdf.text(unit, LEFT, this.y + 1.5);
    for (let v = low; v <= high; v += step) {
      this.pdf.setDrawColor(v === low ? SOFT : '#e2e8f0').setLineWidth(0.15).line(LEFT + 9, y(v), RIGHT, y(v));
      this.pdf.text(String(v), LEFT + 7.5, y(v) + 1, { align: 'right' });
    }
    this.y = top + height + 7;
    return { top, y };
  }
}

/** What the model cannot say, in every report. */
export const LIMITS: readonly string[] = [
  'No comparison with sound level meters around this airport has been made. The uncertainty of the results is therefore not established, and no confidence interval is given.',
  'Compared with passes of the 737-800 measured elsewhere and published, for an assumed height: −0.1 dB for the average of 19 departures at Manchester, +3.1 dB for the average arrival near Stansted. A difference of 1 dB between two results is not significant.',
  'Types that start from their noise certificate are less certain: in level flight, their levels came out 0.5 to 5.3 dB below those of the tables.',
  'Borrowed tables were tried on 43 jets that have their own: root mean square difference of 1.1 dB on arrival, 1.2 dB in level flight and 2.2 dB on departure at 650 m.',
  'The official method computes each event from flight path segments and SEL tables ([2], section 2.7). This model works second by second from LAmax tables. Its results do not replace a strategic noise map.',
  'ISO 20906 [10] covers permanently installed sound monitoring systems. A virtual station is not one, and this report does not claim conformity with it.',
  'Buildings, reflections, wind and other sources of noise are not modelled. The height of each station is known; the ground between it and the aircraft is taken as flat and soft.',
  'The engine variant, the weight and the thrust are assumed. Reverse thrust, taxiing and engine tests are not included.',
  'Tracks have a position every few seconds to minutes. Between them the path is interpolated, and near the runway the missing ends are estimated. When the source has no track of a flight, it is rebuilt from positions 10 to 30 s apart: on the day tried, Lden changed by 0.5 dB at most. Aircraft without ADS-B are absent.',
];

/** The formulas and the model: two sections, the same in every report. */
export function writeMethod(p: Page, first: number): void {
  p.heading(`${first}. Indicators`);
  p.text('Levels are A-weighted [7]; lg is the logarithm to base 10. At each second, the energies of the aircraft heard are added:');
  p.formula(EQUATIONS.sum, 'Lp,i: level of aircraft i at the station, dB(A). Contributions below 10 dB(A) are ignored.');
  p.text('The mean level over a time T holds the same energy as the varying one. Here it is the sum of N seconds with traffic data, silent ones included:');
  p.formula(EQUATIONS.leq);
  p.text('The day-evening-night level follows Annex I of Directive 2002/49/EC [1], with its default periods in local time: day 07:00–19:00, evening 19:00–23:00, night 23:00–07:00.');
  p.formula(EQUATIONS.lden);
  p.text('The Directive defines Lday, Levening and Lnight as averages over all the periods of a year. Those of this report cover its period only. They use the same formula but are not the yearly indicators.');
  p.text('Each pass of an aircraft is described by its loudest second, LAmax, and by its sound exposure level: the level of one second that holds the energy of the whole pass ([2], eq. 2.7.17).');
  p.formula(EQUATIONS.sel, 't0 = 1 s. The integral covers every second in which the aircraft is heard, not only those within 10 dB of the maximum. A pass ends after 30 s of silence and is listed from 45 dB(A).');
  p.text('Annex I, section 3 of the Directive names LAmax and SEL as supplementary indicators for the night, and the number of events as a reason to use them. Hence the counts of passes above fixed levels in this report.');

  p.heading(`${first + 1}. Acoustic model`);
  p.text('The level of one aircraft at one instant is computed from its source level, its directivity and what the path takes away:');
  p.formula(EQUATIONS.level, 'P: engine thrust; d: distance to the aircraft when it emitted the sound; ψ: angle from its nose; β: angle above the horizon, in degrees; l: horizontal distance, m.');
  const level = p.equation;
  p.sub('Source and distance');
  p.text('L(P, d) is read from the noise-power-distance tables (LAmax) of Directive (EU) 2015/996 [2], as amended by [3], for the types that have one. It is interpolated in thrust (eq. 2.7.19) and in the logarithm of the distance:');
  p.formula(EQUATIONS.power, 'Pa and Pb: the two thrusts of the table on each side of P. Beyond the table, its first or last thrust is used.');
  p.text('Types without a table, such as the A320neo, borrow that of a similar aircraft, shifted by the difference between the two noise certificates (method A of [5], vol. 1, section 6.4.4). The others start from the levels of their noise certificate:');
  p.formula(EQUATIONS.cert, `Lref: certified level less 12 dB, to go from EPNdB to a maximum in dB(A); dref: distance assumed for the certification microphone. For an unknown type, typical levels of its class are used. The term ΔAatm of equation ${level} is then already included.`);
  p.text('ADS-B gives no thrust. It is estimated from speed, vertical rate and height, for an assumed weight, as the force that balances drag and weight along the track.');
  p.sub('Time taken by the sound');
  p.text('An aircraft is heard where it was, not where it is. The delay τ is the positive solution of:');
  p.formula(EQUATIONS.delay, 'v: velocity of the aircraft; c = 340 m/s.');
  p.sub('Lateral attenuation');
  p.text('Attenuation over soft ground of ECAC Doc 29 [5], vol. 2, eq. 4-18 and 4-19:');
  p.formula(EQUATIONS.lateral, 'For 0° ≤ β ≤ 50°; zero above.');
  p.formula(EQUATIONS.gamma, 'For l ≤ 914 m; 1 beyond. Doc 29 applies it to the side of the track. This model applies it in every direction, as it works instant by instant.');
  p.sub('Directivity');
  p.text('Jets rolling for takeoff follow ECAC Doc 29 [5], vol. 2, eq. 4-24a and 4-25, for 90° ≤ ψ ≤ 180° (ψ in degrees); it is multiplied by 762 / d beyond 762 m:');
  p.formula(EQUATIONS.roll);
  p.text('Climbing jets follow the German regulation AzB [8], loudest at ψ = 106°. Ahead of 53° the level is held, in line with measurements made for sonAIR [9]. The effect is full up to 5,000 ft and fades out at 10,000 ft, which is an assumption. None is applied to descents and to propeller aircraft.');
  p.formula(EQUATIONS.climb);
  p.sub('Absorption by the air');
  p.text('The loss is computed in 24 one-third octave bands, from 50 Hz to 10 kHz, with the coefficients of ISO 9613-1 [6] for the temperature and humidity of the moment:');
  p.formula(EQUATIONS.air, 'wk: share of band k in the A-weighted energy of a typical jet at the source; αk: absorption of that band, dB/m. ΔAatm(d) is the difference between this loss and that of the average atmosphere of the tables.');
  p.text('The wind is left out, as in [5].');
}

export function writeReferences(p: Page, list: readonly string[]): void {
  list.forEach((text, i) => {
    p.font(8.6); const height = (p.pdf.splitTextToSize(text, WIDTH - 9) as string[]).length * 4.2;
    p.room(height); p.font(8.6); p.pdf.text(`[${i + 1}]`, LEFT, p.y + 3.15);
    p.text(text, 8.6, INK, LEFT + 9); p.y -= 0.6;
  });
}

export function writeFooter(p: Page, warning: string, what: string): void {
  // Said on every page: one can be shown without the others.
  const { pdf } = p, pages = pdf.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    pdf.setPage(i);
    pdf.setDrawColor(RULE).setLineWidth(0.2).line(LEFT, 283, RIGHT, 283);
    p.font(7.5, '#9a3412', 'bold'); pdf.text(warning, LEFT, 287.5);
    p.font(7.5, SOFT); pdf.text(`${what}    ${i} / ${pages}`, RIGHT, 287.5, { align: 'right' });
  }
}

/** What must be read before any figure. */
export function writeNotice(p: Page, title: string, notice: string): void {
  const { pdf } = p;
  p.font(9.2); const lines = pdf.splitTextToSize(notice, WIDTH - 10) as string[];
  pdf.setFillColor('#fff7ed').setDrawColor('#c2410c').setLineWidth(0.4).roundedRect(LEFT, p.y, WIDTH, 10 + lines.length * 4.5, 1.5, 1.5, 'FD');
  p.font(10.5, '#9a3412', 'bold'); pdf.text(title, LEFT + 5, p.y + 6.5);
  p.font(9.2); pdf.text(lines, LEFT + 5, p.y + 12, { lineHeightFactor: 1.38 });
  p.y += 14 + lines.length * 4.5;
}

export async function writeReport(pdf: jsPDF, r: NoiseReport, parts: readonly StationNoise[], generatedUtc: number): Promise<void> {
  const p = new Page(pdf), tz = r.timezone, local = (utc: number) => fullTime(utc, tz).slice(0, 16), length = r.toUtc - r.fromUtc;
  const single = r.days.length === 1, x0 = LEFT + 9, plot = RIGHT - x0;
  pdf.setProperties({ title: `Aircraft noise report, ${r.station.id}`, subject: 'Virtual noise station: computed, not measured', creator: 'Noise2Quite' });

  // ── First page ────────────────────────────────────────────────────────────
  pdf.setFillColor(NAVY).rect(0, 0, 210, 40, 'F');
  p.font(19, '#ffffff', 'bold'); pdf.text('Aircraft noise report', LEFT, 17);
  p.font(11, '#dbeafe'); pdf.text(`${r.station.name} (${r.station.id}), ${r.airport} airport`, LEFT, 25);
  pdf.text(`${local(r.fromUtc)} to ${local(r.toUtc)}, local time (${offsetLabel(r.fromUtc, tz)})`, LEFT, 32);
  p.y = 46;

  const notice = 'There is no microphone at this place. Every level in this report is computed from the recorded tracks of the aircraft and an acoustic model. '
    + 'It is not a measurement, it leaves out every other sound, and it cannot prove that a legal limit is met or exceeded.';
  writeNotice(p, 'VIRTUAL NOISE STATION: COMPUTED, NOT MEASURED', notice);

  p.heading('1. Results');
  const tile = (WIDTH - 9) / 4;
  [['Lden of the period', dB(r.levels.lden), 'dB(A)'], ['Lnight', dB(r.levels.night), 'dB(A)'], ['LAmax', dB(r.lamax), 'dB(A)'], ['Aircraft passes', String(r.passes.length), `of ${passLevel(r)} dB(A) or more`]].forEach(([name, value, unit], i) => {
    const x = LEFT + i * (tile + 3);
    pdf.setFillColor('#f1f5fb').roundedRect(x, p.y, tile, 21, 1.5, 1.5, 'F');
    p.font(8, SOFT); pdf.text(name, x + tile / 2, p.y + 5, { align: 'center' });
    p.font(17, NAVY, 'bold'); pdf.text(value, x + tile / 2, p.y + 13, { align: 'center' });
    p.font(7.5, SOFT); pdf.text(unit, x + tile / 2, p.y + 18, { align: 'center' });
  });
  p.y += 25;
  const covered = { day: r.coverage.day, evening: r.coverage.evening, night: r.coverage.night };
  p.table(['Period, local time', 'LAeq, dB(A)', 'Weighting in Lden', 'Traffic data', 'Passes ≥ 60', '≥ 70', '≥ 80 dB(A)'],
    [...PERIODS.map(q => [`${q.name}, ${q.hours}`, dB(r.levels[q.key]), { day: '0 dB', evening: '+5 dB', night: '+10 dB' }[q.key], percent(covered[q.key]),
      ...[60, 70, 80].map(t => String(r.above.find(a => a.threshold === t)![q.key]))]),
     ['Whole period', dB(r.levels.laeq), 'none', percent(r.knownS / length), ...[60, 70, 80].map(t => { const a = r.above.find(b => b.threshold === t)!; return String(a.day + a.evening + a.night); })]],
    [40, 22, 32, 24, 22, 14, 22], ['left', 'right', 'right', 'right', 'right', 'right', 'right'], i => i === 3);
  p.text(`An aircraft is heard during ${hms(r.heardS)} of the ${hms(r.knownS)} with traffic data. Silence is included in every mean level.`
    + (r.levels.lden === null ? ' Lden is not given: it needs some day, some evening and some night with data, and aircraft heard.' : '')
    + (r.gaps.length ? ' The time without traffic data is unknown, not silent: it is left out of the means.' : ''));

  // ── Graphs ────────────────────────────────────────────────────────────────
  p.sub('Level against time');
  const columns = 480, levels = profile(parts, columns), high = Math.max(90, Math.ceil((r.lamax ?? 0) / 10) * 10), a = p.frame(42, 30, high, 10, 'dB(A)');
  const at = (utc: number) => x0 + (utc - r.fromUtc) / length * plot, base = a.y(30);
  for (const g of r.gaps) pdf.setFillColor(UNKNOWN).rect(at(g.fromUtc), a.top, at(g.toUtc) - at(g.fromUtc), base - a.top, 'F');
  pdf.setFillColor(BLUE);
  levels.forEach((v, i) => { if (v !== null && v > 30) pdf.rect(x0 + i * plot / columns, a.y(v), plot / columns, base - a.y(v), 'F'); });
  p.font(7.5, SOFT);
  if (single) for (let t = Math.ceil(r.fromUtc / 3600) * 3600, step = Math.max(1, Math.ceil(length / 3600 / 12)); t <= r.toUtc; t += 3600 * step) pdf.text(airportClock(t, tz).slice(0, 5), at(t), base + 4, { align: 'center' });
  else parts.forEach((d, i) => { if (i % Math.ceil(parts.length / 10) === 0) pdf.text(r.days[i].date.slice(5), at(d.fromUtc), base + 4); });
  p.caption(`Figure 1. Loudest second of every ${Math.max(1, Math.round(length / columns))} s, all aircraft together.${r.gaps.length ? ' Grey: no traffic data.' : ''} White: no aircraft heard.`);

  p.sub('Mean level by hour of the day');
  const b = p.frame(34, 20, Math.max(80, Math.ceil(Math.max(0, ...r.hours.map(h => h.laeq ?? 0)) / 10) * 10), 10, 'LAeq, dB(A)'), slot = plot / 24, floor = b.y(20);
  for (const [from, to] of [[0, 7], [23, 24]]) pdf.setFillColor(NIGHT).rect(x0 + from * slot, b.top, (to - from) * slot, floor - b.top, 'F');
  r.hours.forEach((h, i) => {
    if (!h.known) pdf.setFillColor(UNKNOWN).rect(x0 + i * slot, b.top, slot, floor - b.top, 'F');
    if (h.laeq !== null && h.laeq > 20) pdf.setFillColor(BLUE).rect(x0 + i * slot + 0.5, b.y(h.laeq), slot - 1, floor - b.y(h.laeq), 'F');
    p.font(7, SOFT); pdf.text(String(i).padStart(2, '0'), x0 + (i + 0.5) * slot, floor + 3.5, { align: 'center' });
    if (h.passes) { p.font(7, INK); pdf.text(String(h.passes), x0 + (i + 0.5) * slot, (h.laeq !== null ? Math.min(floor, b.y(h.laeq)) : floor) - 1, { align: 'center' }); }
  });
  p.caption('Figure 2. Mean level of each hour that starts at the time shown; above it, the number of passes. Blue background: night. Grey: not in the period, or no traffic data.');

  if (r.classes.length) {
    p.sub('How loud the passes are');
    const most = Math.max(...r.classes.map(c => c.count)), step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find(s => most / s <= 5) ?? 2000;
    const c = p.frame(30, 0, Math.max(step, Math.ceil(most / step) * step), step, 'Passes'), w = Math.min(22, plot / r.classes.length), zero = c.y(0);
    r.classes.forEach((k, i) => {
      if (k.count) pdf.setFillColor(BLUE).rect(x0 + i * w + 1, c.y(k.count), w - 2, zero - c.y(k.count), 'F');
      p.font(7.5, SOFT); pdf.text(`${k.from}–${k.from + 5}`, x0 + (i + 0.5) * w, zero + 4, { align: 'center' });
      p.font(7.5, INK); pdf.text(String(k.count), x0 + (i + 0.5) * w, c.y(k.count) - 1, { align: 'center' });
    });
    p.caption('Figure 3. Number of passes by LAmax, in dB(A). The lower bound belongs to the class.');
  }

  if (!single) {
    p.sub('Day by day');
    p.table(['Date', 'Lden', 'Lday', 'Levening', 'Lnight', 'LAeq', 'LAmax', 'Passes', 'Data'],
      r.days.map(d => [d.date, dB(d.levels.lden), dB(d.levels.day), dB(d.levels.evening), dB(d.levels.night), dB(d.levels.laeq), dB(d.lamax), String(d.passes), percent(d.known)]),
      [26, 16, 16, 20, 16, 16, 18, 16, 20], ['left', ...Array(8).fill('right')]);
    p.caption('Levels in dB(A). A day runs from 00:00 to 24:00, so its night is made of two parts. The first and last days can be incomplete.');
  }

  p.sub('Loudest passes');
  if (r.passes.length) {
    p.table(PASS_HEAD, [...r.passes].sort((m, n) => n.lmax_dB - m.lmax_dB).slice(0, 10).map(q => passRow(q, tz)), PASS_WIDTHS, PASS_ALIGN);
  } else p.text(`No aircraft reached ${passLevel(r)} dB(A).`);

  // ── Station ───────────────────────────────────────────────────────────────
  p.heading('2. Station and data');
  p.table(['Item', 'Value'], [
    ['Position (WGS 84)', `${r.station.lat.toFixed(5)}° N, ${r.station.lon.toFixed(5)}° E`],
    ['Height of the receiver', `${(r.station.settings ?? DEFAULT_SETTINGS).micHeightM} m above the ground, free field: no reflection from a wall`],
    ...(ownSettings(r.station.settings) ? [['Settings of this station alone', `${ownSettings(r.station.settings)}. Its levels are not strictly comparable with those of the others.`]] : []),
    ['Listening cone', `${r.station.halfAngleDeg}° from the vertical, ${r.station.lengthKm.toFixed(1)} km long: aircraft outside are not counted`],
    ['Step of the computation', '1 s'],
    ['Traffic data', `ADS-B tracks, ${percent(r.knownS / length)} of the period, ${r.gaps.length} interruption${r.gaps.length === 1 ? '' : 's'}`],
    ['Weather', 'Reports of the airport (METAR) of the period; average atmosphere when none is available'],
    ['Report made', `${new Date(generatedUtc * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC by Noise2Quite, with the stations and the model of that day`],
  ], [45, 125], ['left', 'left']);
  if (r.gaps.length) {
    const shown = r.gaps.slice(0, 12).map(g => `${local(g.fromUtc)} to ${local(g.toUtc)}`);
    p.text(`Without traffic data: ${shown.join('; ')}${r.gaps.length > 12 ? `; and ${r.gaps.length - 12} more` : ''}.`);
  }

  writeMethod(p, 3);

  // ── Reading ───────────────────────────────────────────────────────────────
  p.heading('5. European framework');
  p.table(['Reference value, aircraft noise', 'Lden', 'Lnight', 'Basis'], [
    ['Directive 2002/49/EC, Annex VI [1]: lowest band to report', '55 dB', '50 dB', 'yearly average, 4 m, most exposed façade'],
    ['WHO guideline, 2018 [11]: strong recommendation', '45 dB', '40 dB', 'average exposure'],
    ['This report', `${dB(r.levels.lden)} dB`, `${dB(r.levels.night)} dB`, 'this period only, computed'],
  ], [82, 16, 16, 62], ['left', 'right', 'right', 'left'], i => i === 2);
  p.text('These values are given for orientation. The Directive sets no limit: it leaves that to the Member States. Traffic, runway in use and weather change from day to day, so a short period can be well above or below the yearly average.');
  p.text('Directive (EU) 2020/367 [4] gives dose-effect relations for high annoyance and high sleep disturbance. They apply to yearly indicators and to an exposed population. This report has neither, so no health effect is estimated.');

  p.heading('6. Uncertainty and limits');
  p.bullets(LIMITS);

  p.heading('7. References');
  writeReferences(p, REFERENCES);

  if (r.passes.length > 10) {
    pdf.addPage(); p.y = TOP - 4;
    p.heading('Annex. Aircraft passes');
    const listed = r.passes.length > MOST_PASSES ? [...r.passes].sort((m, n) => n.lmax_dB - m.lmax_dB).slice(0, MOST_PASSES).sort((m, n) => m.loudestUtc.localeCompare(n.loudestUtc)) : r.passes;
    if (listed.length < r.passes.length) p.text(`The ${MOST_PASSES} loudest of ${r.passes.length} passes. The statistics above count them all.`);
    p.table(PASS_HEAD, listed.map(q => passRow(q, tz)), PASS_WIDTHS, PASS_ALIGN);
  }

  writeFooter(p, 'Virtual noise station: computed, not measured', `${r.station.id}, ${local(r.fromUtc)} to ${local(r.toUtc)}`);
}

const PASS_HEAD = ['Loudest, local time', 'Flight', 'ICAO address', 'LAmax, dB(A)', 'SEL, dB(A)', 'Duration, s', 'Distance, m'];
const PASS_WIDTHS = [36, 24, 24, 24, 22, 20, 20];
const PASS_ALIGN: ('left' | 'right')[] = ['left', 'left', 'left', 'right', 'right', 'right', 'right'];
const passRow = (q: NoiseReport['passes'][number], tz: string): string[] => [fullTime(Date.parse(q.loudestUtc) / 1000, tz), q.callsign?.trim() || '–', q.icao24.toUpperCase(),
  q.lmax_dB.toFixed(1), q.sel_dB.toFixed(1), String(Math.round(q.durationSeconds)), String(Math.round(q.distance_m))];

/** The library and the fonts are only loaded for the first report. */
export async function newPdf(readFont: (style: string) => Promise<ArrayBuffer> = fetchFont): Promise<jsPDF> {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  for (const [file, style] of [['regular', 'normal'], ['bold', 'bold'], ['italic', 'italic']]) {
    const bytes = new Uint8Array(await readFont(file));
    let text = '';
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    pdf.addFileToVFS(`${file}.ttf`, btoa(text));
    pdf.addFont(`${file}.ttf`, 'report', style);
  }
  return pdf;
}

async function fetchFont(file: string): Promise<ArrayBuffer> {
  const answer = await fetch(`fonts/report-${file}.ttf`);
  if (!answer.ok) throw new Error(`Font ${file}: ${answer.status}`);
  return answer.arrayBuffer();
}
