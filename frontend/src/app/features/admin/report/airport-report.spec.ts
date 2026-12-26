import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { DE } from '../../../core/i18n/de';
import { FR } from '../../../core/i18n/fr';
import { useLanguage } from '../../../core/i18n/i18n';
import { NL } from '../../../core/i18n/nl';
import { AirportReportDay, AirportReportHead, FlightEvent, StationDay } from '../../../core/models/night.models';
import { newSitePdf } from '../../../core/report/site-report';
import { addFormulaFonts } from '../../map/report/noise-report-pdf';
import { namePlaces, placesOf } from './airport-map';
import { AirportReport, buildAirportReport, median, spread } from './airport-report';
import { AIRPORT_EQUATIONS, AIRPORT_REFERENCES, loudestFlights, writeAirportReport } from './airport-report-pdf';

const font = async (style: string) => { const b = readFileSync(`public/fonts/report-${style}.ttf`); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };
const siteFont = async (style: string) => { const b = readFileSync(`public/fonts/site-${style}.ttf`); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };
const newPdf = async () => addFormulaFonts(await newSitePdf(siteFont), font);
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
  afterEach(() => useLanguage('en', {}));
  const make = async (report: AirportReport, maps?: Parameters<typeof writeAirportReport>[3]) => {
    const pdf = await newPdf(), written: string[] = [], original = pdf.text.bind(pdf);
    pdf.text = ((t: string | string[], ...rest: never[]) => { written.push([t].flat().join(' ')); return original(t as string, ...(rest as unknown as [number, number])); }) as typeof pdf.text;
    await writeAirportReport(pdf, report, 1.8e9, maps);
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
    expect(written).toContain('The stations listed in section 9 have settings of their own');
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
    const pdf = await newPdf(), missing = (fontName: string, text: string) => {
      pdf.setFont(fontName, 'normal');
      const known = (pdf.getFont() as unknown as { metadata: { cmap: { unicode: { codeMap: Record<number, number> } } } }).metadata.cmap.unicode.codeMap;
      return [...new Set(text)].filter(s => !known[s.codePointAt(0)!]);
    };
    expect(missing('report', Object.values(AIRPORT_EQUATIONS).join('').replace(/\\[a-z]+/g, ''))).toEqual([]);
    // Everything else is written with the letters of the site, in four languages.
    const texts = source.match(/tr\('(?:[^'\\]|\\.)*'/g)!.map(t => t.slice(4, -1));
    expect(texts.length).toBeGreaterThan(90);
    expect(missing('site', AIRPORT_REFERENCES.join('') + '…°·→≥–' + texts.flatMap(t => [t, FR[t] ?? '', NL[t] ?? '', DE[t] ?? '']).join(''))).toEqual([]);
  });

  it('is written in the language of the reader, numbers included', async () => {
    useLanguage('fr', FR);
    const days = Array.from({ length: 6 }, (_, i) => day(`2026-12-0${i + 1}`, [steady('A', 50 + i), steady('B', 55 + i % 3)], [flight('2026-12-01T12:00:00Z', 75.5)]));
    const { written } = await make(buildAirportReport(head, days));
    expect(written).toContain('Rapport de bruit de l’aéroport');
    expect(written).toContain('STATIONS DE BRUIT VIRTUELLES : CALCULÉ, NON MESURÉ');
    expect(written).toContain('D’où vient le bruit');
    expect(written).toContain('75,5');
    expect(written).toContain('Départ');
    expect(written).toContain('Modèle acoustique');
    expect(written).not.toContain('Where the noise comes from');
    expect(written).not.toMatch(/NaN|Infinity|undefined|\bnull\b/);
  });

  it('shows the maps it is given, and says so when it has none', async () => {
    const report = buildAirportReport(head, [day('2026-12-01', [steady('A', 50), steady('B', 60)], [flight('2026-12-01T12:00:00Z', 75)])]);
    const picture = { image: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=', width: 1800, height: 1160 };
    const without = await make(report), withMaps = await make(report, { levels: picture, flights: picture });
    expect(without.written).toContain('The map could not be drawn in this browser');
    expect(without.written).toContain('The map of the loudest flights could not be drawn');
    expect(withMaps.written).toContain('© OpenStreetMap contributors');
    expect(withMaps.written).not.toContain('could not be drawn');
  });
});

describe('the maps of the airport', () => {
  it('looks at every station and both ends of the runways', () => {
    expect(placesOf({ runways: [[[50.455, 4.437], [50.467, 4.478]]], stations: [{ id: 'A', lat: 50.44, lon: 4.42, lden: 50 }] })).toEqual([[50.44, 4.42], [50.455, 4.437], [50.467, 4.478]]);
  });

  it('puts every name in the picture, away from the dots and from the other names', () => {
    const dots: [number, number][] = [[400, 300], [408, 302], [396, 296], [20, 20], [880, 560]], names = namePlaces(dots, [], 900, 580, 52, 16);
    for (const [x, y] of names) expect(x > 26 && x < 874 && y > 8 && y < 572).toBe(true);
    for (const [i, a] of names.entries()) {
      for (const d of dots) expect(Math.abs(d[0] - a[0]) < 26 && Math.abs(d[1] - a[1]) < 8).toBe(false);
      for (const b of names.slice(i + 1)) expect(Math.abs(b[0] - a[0]) < 52 && Math.abs(b[1] - a[1]) < 16).toBe(false);
    }
  });

  it('lists the loudest flights first', () => {
    expect(loudestFlights([flight('2026-12-01T10:00:00Z', 70), flight('2026-12-01T11:00:00Z', 82), flight('2026-12-01T12:00:00Z', 75)], 2).map(e => e.lmax_dB)).toEqual([82, 75]);
  });
});
