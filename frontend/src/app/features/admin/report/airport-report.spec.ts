import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AirportReportDay, AirportReportHead, FlightEvent, StationDay } from '../../../core/models/night.models';
import { newPdf } from '../../map/report/noise-report-pdf';
import { AirportReport, buildAirportReport, median, spread } from './airport-report';
import { AIRPORT_EQUATIONS, AIRPORT_REFERENCES, writeAirportReport } from './airport-report-pdf';

const font = async (style: string) => { const b = readFileSync(`public/fonts/report-${style}.ttf`); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };
const point = (id: string, lat: number, halfAngleDeg = 70) => ({ id, name: `Street ${id}`, lat, lon: 4.42, halfAngleDeg, lengthKm: 5 });
const head: AirportReportHead = { airport: 'EBCI', name: 'Charleroi', timezone: 'Europe/Brussels', lat: 50.46, lon: 4.45, runways: [[50.455, 4.437, 50.467, 4.478]], days: [], stations: [point('A', 50.44), point('B', 50.45, 90)] };
/** The same level all day long. */
const steady = (id: string, dB: number): StationDay => ({ id, energy: Array(24).fill(3600 * 10 ** (dB / 10)), seconds: Array(24).fill(3600), lmax_dB: dB + 20, passes: 10, above: [[3, 1, 1], [2, 0, 0], [1, 0, 0], [0, 0, 0], [0, 0, 0]] });
const flight = (iso: string, lmax_dB: number): FlightEvent => ({ loudestUtc: iso, icao24: 'abc', callsign: 'RYR1', type: 'B738', kind: 'Departure', stationId: 'A', lmax_dB, sel_dB: 85, distance_m: 900, stations: 2 });
const day = (date: string, stations: StationDay[], events: FlightEvent[] = []): AirportReportDay => {
  const share = (name: string) => [{ name, flights: 5, passes: stations.length * 10, energy: stations.length * 1e6, lmax_dB: 70 }];
  return { date, recorded: 1, flights: 5, stations, events, links: { types: share('B738'), airlines: share('RYR'), kinds: share('Departure'), hours: Array.from({ length: 24 }, (_, h) => ({ flights: h === 12 ? 5 : 0, energy: h === 12 ? stations.length * 1e6 : 0 })) } };
};

describe('the figures of the whole airport', () => {
  it('adds energies, not decibels', () => {
    const r = buildAirportReport(head, [day('2026-12-01', [steady('A', 50), steady('B', 60)], [flight('2026-12-01T01:00:00Z', 72)]), day('2026-12-02', [steady('A', 50), steady('B', 40)])]);
    // A constant level L has an Lden of L + 6.4 dB.
    const extra = 10 * Math.log10((12 + 4 * 10 ** 0.5 + 80) / 24), b = 10 * Math.log10((1e6 + 1e4) / 2);
    expect(r.stations.map(s => s.station.id)).toEqual(['B', 'A']);
    expect(r.stations[1].levels.lden).toBeCloseTo(50 + extra, 6);
    expect(r.stations[0].levels.lden).toBeCloseTo(b + extra, 6);
    expect(r.network.mean.lden).toBeCloseTo(10 * Math.log10((10 ** (b / 10) + 1e5) / 2) + extra, 6);
    expect(r.stations[0].spread).toBeCloseTo(Math.sqrt(200), 6);
    expect(r.days.map(d => d.loudest)).toEqual(['B', 'A']);
    expect(r.above.map(a => a.night)).toEqual([1, 1, 1, 0, 0]);          // 02:00 in Brussels
    expect(r.stations[0].above).toEqual([10, 4, 2, 0, 0]);
    expect(r.missing).toBe(0);
  });

  it('leaves out what is not computed, and never counts it as silence', () => {
    const r = buildAirportReport(head, [day('2026-12-01', [steady('A', 50), steady('B', 60)]), day('2026-12-02', [steady('A', 50)])]), b = r.stations.find(s => s.station.id === 'B')!;
    expect([r.missing, b.days, b.coverage]).toEqual([1, 1, 0.5]);
    expect(b.levels.laeq).toBeCloseTo(60, 6);
    expect(r.dots.map(d => d.date)).toEqual(['2026-12-01']);
  });

  it('has a median and a standard deviation', () => {
    expect([median([]), median([3, 1, 2]), median([4, 1, 2, 3])]).toEqual([null, 2, 2.5]);
    expect([spread([1]), spread([1, 3])]).toEqual([null, Math.SQRT2]);
  });
});

describe('the PDF of the airport', () => {
  const make = async (report: AirportReport) => {
    const pdf = await newPdf(font), written: string[] = [], original = pdf.text.bind(pdf);
    pdf.text = ((t: string | string[], ...rest: never[]) => { written.push([t].flat().join(' ')); return original(t as string, ...(rest as unknown as [number, number])); }) as typeof pdf.text;
    await writeAirportReport(pdf, report, 1.8e9);
    return { pages: pdf.getNumberOfPages(), written: written.join(' ').replace(/\s+/g, ' ') };
  };

  it('says on every page that the stations are virtual, and which are not comparable', async () => {
    const days = Array.from({ length: 30 }, (_, i) => day(`2026-12-${String(i + 1).padStart(2, '0')}`, [steady('A', 50 + i % 7), steady('B', 55 + i % 5)], [flight('2026-12-01T12:00:00Z', 75)]));
    const { pages, written } = await make(buildAirportReport(head, days));
    expect(written.split('Virtual noise stations: computed, not measured')).toHaveLength(pages + 1);
    expect(written).toContain('90° from the vertical for 1 of 2, 70° for A');
    expect(written).toContain('No standard defines a noise level of a whole airport');
    expect(written).not.toMatch(/NaN|Infinity|undefined|null/);
  });

  it('says which stations have settings of their own', async () => {
    const own = { ...head, stations: head.stations.map((s, i) => i ? s : { ...s, settings: { micHeightM: 10, softGroundPercent: 100, correctionDb: -2, passLevelDb: 50, passSeconds: 1 } }) };
    const { written } = await make(buildAirportReport(own, [day('2026-12-01', [steady('A', 50), steady('B', 60)])]));
    expect(written.replace(/\s+/g, ' ')).toContain('A (receiver at 10 m, correction of −2 dB, passes from 50 dB(A) and 1 s)');
    expect(written).toContain('except those of the stations listed in chapter 9');
  });

  it('is made for one day, and without anything', async () => {
    for (const d of [day('2026-12-01', [steady('A', 50), steady('B', 60)]), day('2026-12-01', [])]) {
      const { written } = await make(buildAirportReport(head, [d]));
      expect(written).not.toMatch(/NaN|Infinity|undefined|null/);
      expect(written).toContain('No aircraft reached 45 dB(A)');
    }
  });

  it('cites every reference it adds, and has every sign of its formulas', async () => {
    const source = readFileSync('src/app/features/admin/report/airport-report-pdf.ts', 'utf8');
    for (let n = 12; n <= AIRPORT_REFERENCES.length; n++) expect([n, source.includes(`[${n}]`)]).toEqual([n, true]);
    const pdf = await newPdf(font), signs = new Set((Object.values(AIRPORT_EQUATIONS).join('') + '…°' + AIRPORT_REFERENCES.join('')).replace(/\\[a-z]+/g, ''));
    pdf.setFont('report', 'normal');
    const known = (pdf.getFont() as unknown as { metadata: { cmap: { unicode: { codeMap: Record<number, number> } } } }).metadata.cmap.unicode.codeMap;
    expect([...signs].filter(s => !known[s.codePointAt(0)!])).toEqual([]);
  });
});
