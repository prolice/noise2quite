import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { DE } from '../../../core/i18n/de';
import { FR } from '../../../core/i18n/fr';
import { useLanguage } from '../../../core/i18n/i18n';
import { NL } from '../../../core/i18n/nl';
import { HistoryTrack } from '../../../core/models/history.models';
import { newSitePdf } from '../../../core/report/site-report';
import { NoisePass, StationNoise } from '../../../core/models/geo-json.models';
import { layout } from './formula';
import { NoiseReport, buildReport, joinPasses, profile, requests } from './noise-report';
import { EQUATIONS, REFERENCES, addFormulaFonts, limits, loudestPasses, writeReport } from './noise-report-pdf';
import { numbersLabel, placeAt, placesOf, stationMapData } from './station-map';

const ZONE = 'Europe/Brussels', at = (iso: string) => Date.parse(iso) / 1000;
const station = { id: 'P1', name: 'Jumet', lat: 50.45, lon: 4.43, halfAngleDeg: 70, lengthKm: 5 };
const pass = (iso: string, extra: Partial<NoisePass> = {}): NoisePass => ({ icao24: 'a', callsign: 'RYR1', startUtc: iso, loudestUtc: iso, lmax_dB: 72, sel_dB: 80, distance_m: 900, durationSeconds: 20, ...extra });
const noise = (from: string, to: string, extra: Partial<StationNoise> = {}, passes: NoisePass[] = []): StationNoise => ({
  pointId: 'P1', pointName: 'Jumet', fromUtc: at(from), toUtc: at(to), runs: [], gaps: [], levels: { passes } as StationNoise['levels'], ...extra,
});
/** One minute at this level, from this time. */
const minute = (from: string, iso: string, dB: number) => ({ first: at(iso) - at(from), lp_dB: Array<number>(60).fill(dB) });
const START = '2026-12-21T23:00Z', END = '2026-12-22T23:00Z';   // 22 December in Brussels
const runs = [minute(START, '2026-12-22T01:00Z', 60), minute(START, '2026-12-22T11:00Z', 80), minute(START, '2026-12-22T19:00Z', 70)];
const siteFont = async (style: string) => { const b = readFileSync(`public/fonts/site-${style}.ttf`); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };
const font = async (style: string) => { const b = readFileSync(`public/fonts/report-${style}.ttf`); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };
const newPdf = async (read: typeof font) => addFormulaFonts(await newSitePdf(siteFont), read);

describe('the figures of the noise report', () => {
  it('follows the formula of the Directive', () => {
    const { levels, coverage, lamax, heardS } = buildReport(station, 'EBCI', ZONE, [noise(START, END, { runs })]);
    const day = 80 + 10 * Math.log10(60 / 43_200), evening = 70 + 10 * Math.log10(60 / 14_400), night = 60 + 10 * Math.log10(60 / 28_800);
    expect(levels.day).toBeCloseTo(day, 6);
    expect(levels.evening).toBeCloseTo(evening, 6);
    expect(levels.night).toBeCloseTo(night, 6);
    expect(levels.lden).toBeCloseTo(10 * Math.log10((12 * 10 ** (day / 10) + 4 * 10 ** ((evening + 5) / 10) + 8 * 10 ** ((night + 10) / 10)) / 24), 6);
    expect(coverage).toEqual({ day: 1, evening: 1, night: 1 });
    expect([lamax, heardS]).toEqual([80, 180]);
  });

  it('leaves the time without data out, and gives no Lden without a whole kind of period', () => {
    const gap = { fromUtc: at('2026-12-22T06:00Z'), toUtc: at('2026-12-22T09:00Z') };
    const half = buildReport(station, 'EBCI', ZONE, [noise(START, END, { runs, gaps: [gap] })]);
    expect(half.coverage.day).toBe(0.75);
    expect(half.levels.day).toBeCloseTo(80 + 10 * Math.log10(60 / 32_400), 6);
    expect(half.hours[8].known).toBe(false);

    const morning = buildReport(station, 'EBCI', ZONE, [noise('2026-12-22T08:00Z', '2026-12-22T12:00Z', { runs: [minute('2026-12-22T08:00Z', '2026-12-22T11:00Z', 80)] })]);
    expect(morning.levels.lden).toBeNull();
    expect(morning.coverage.night).toBeNull();
    expect(morning.levels.laeq).not.toBeNull();
  });

  it('asks for whole local days, also when the clocks change', () => {
    const asked = requests(at('2026-10-24T10:00Z'), at('2026-10-26T12:00Z'), ZONE);
    expect(asked.map(r => (r.to - r.from) / 3600)).toEqual([12, 25, 13]);
    expect(asked[2].to).toBe(at('2026-10-26T12:00Z'));
  });

  it('counts an aircraft heard over midnight once', () => {
    const joined = joinPasses([[pass('2026-12-22T22:59:50Z', { durationSeconds: 10 })], [pass('2026-12-22T23:00:00Z', { lmax_dB: 75 }), pass('2026-12-23T05:00:00Z')]]);
    expect(joined).toHaveLength(2);
    expect(joined[0]).toMatchObject({ startUtc: '2026-12-22T22:59:50Z', durationSeconds: 30, lmax_dB: 75 });
    expect(joined[0].sel_dB).toBeCloseTo(83.01, 2);
  });

  it('sorts the passes by period, by hour and by level', () => {
    const r = buildReport(station, 'EBCI', ZONE, [noise(START, END, { runs }, [pass('2026-12-22T01:00:00Z', { lmax_dB: 60 }), pass('2026-12-22T11:00:00Z', { lmax_dB: 80 }), pass('2026-12-22T11:30:00Z', { lmax_dB: 71 })])]);
    expect(r.above.find(a => a.threshold === 70)).toEqual({ threshold: 70, day: 2, evening: 0, night: 0 });
    expect(r.hours[12].passes).toBe(2);
    expect(r.classes).toEqual([{ from: 60, count: 1 }, { from: 65, count: 0 }, { from: 70, count: 1 }, { from: 75, count: 0 }, { from: 80, count: 1 }]);
    expect(profile([noise(START, END, { runs })], 24)[12]).toBe(80);
  });
});

describe('the PDF', () => {
  afterEach(() => useLanguage('en', {}));
  const make = async (report: NoiseReport, parts: StationNoise[], map: Parameters<typeof writeReport>[4] = null) => {
    const pdf = await addFormulaFonts(await newSitePdf(siteFont), font), written: string[] = [], original = pdf.text.bind(pdf);
    pdf.text = ((t: string | string[], ...rest: never[]) => { written.push([t].flat().join(' ')); return original(t as string, ...(rest as unknown as [number, number])); }) as typeof pdf.text;
    await writeReport(pdf, report, parts, at('2026-12-23T08:00Z'), map);
    return { pdf, written: written.join(' ').replace(/\s+/g, ' ') };
  };

  it('says on every page that the station is virtual', async () => {
    const parts = [noise(START, END, { runs }, Array.from({ length: 130 }, () => pass('2026-12-22T11:00:00Z')))];
    const { pdf, written } = await make(buildReport(station, 'EBCI', ZONE, parts), parts);
    expect(pdf.output().startsWith('%PDF')).toBe(true);
    expect(pdf.getNumberOfPages()).toBeGreaterThan(5);
    expect(written.split('Virtual noise station: computed, not measured')).toHaveLength(pdf.getNumberOfPages() + 1);
    expect(written).toContain('There is no microphone at this place');
    expect(written).toContain('2026-12-22 00:00 → 2026-12-23 00:00');
    expect(written).toContain(`${pdf.getNumberOfPages()} / ${pdf.getNumberOfPages()}`);
    expect(written).toContain('The map could not be drawn in this browser');
  });

  it('gives one line per day for a longer period', async () => {
    const next = '2026-12-23T23:00Z', parts = [noise(START, END, { runs }, [pass('2026-12-22T11:00:00Z')]), noise(END, next, { gaps: [{ fromUtc: at(END), toUtc: at(next) }] })];
    const report = buildReport(station, 'EBCI', ZONE, parts), { written } = await make(report, parts);
    expect(report.days.map(d => [d.date, d.known, d.passes])).toEqual([['2026-12-22', 1, 1], ['2026-12-23', 0, 0]]);
    expect(report.levels.lden).toBeCloseTo(report.days[0].levels.lden!, 6);   // the day without data changes nothing
    expect(written).toContain('Day by day');
    expect(written).toContain('Without traffic data: 2026-12-23 00:00 → 2026-12-24 00:00.');
  });

  it('gives the settings of a station that is not like the others', async () => {
    const parts = [noise(START, END)], own = { ...station, settings: { micHeightM: 1.5, softGroundPercent: 40, correctionDb: 0, passLevelDb: 60, passSeconds: 1 } };
    const { written } = await make(buildReport(own, 'EBCI', ZONE, parts), parts);
    expect(written).toContain('1.5 m above the ground');
    expect(written).toContain('of 60 dB(A) or more');
    expect(written.replace(/\s+/g, ' ')).toContain('receiver at 1.5 m, 40 % soft ground, passes from 60 dB(A) and 1 s');
  });

  it('is made for a station without settings of its own: the server sends null', async () => {
    const parts = [noise(START, END)], { written } = await make(buildReport({ ...station, settings: null }, 'EBCI', ZONE, parts), parts);
    expect(written).toContain('4 m above the ground');
    expect(written).not.toContain('Settings of this station alone');
  });

  it('is made without any aircraft and without any data', async () => {
    const parts = [noise(START, END, { gaps: [{ fromUtc: at(START), toUtc: at(END) }] })];
    const { written } = await make(buildReport(station, 'EBCI', ZONE, parts), parts);
    expect(written).toContain('No aircraft reached 45 dB(A)');
    expect(written).not.toMatch(/NaN|Infinity|undefined/);
  });

  it('is written in the language of the reader', async () => {
    useLanguage('fr', FR);
    const parts = [noise(START, END, { runs }, [pass('2026-12-22T11:00:00Z', { lmax_dB: 72.5 })])], { written } = await make(buildReport(station, 'EBCI', ZONE, parts), parts);
    expect(written).toContain('Rapport de bruit des avions');
    expect(written).toContain('STATION DE BRUIT VIRTUELLE : CALCULÉ, NON MESURÉ');
    expect(written).toContain('Il n’y a pas de microphone à cet endroit');
    expect(written).toContain('72,5');
    expect(written).toContain('Modèle acoustique');
    expect(written).toContain('Cadre européen');
    expect(written).not.toContain('Acoustic model');
  });

  it('shows the map of the loudest passes when there is one, numbered as in the table', async () => {
    const image = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
    const parts = [noise(START, END, { runs }, [pass('2026-12-22T11:00:00Z')])], { written } = await make(buildReport(station, 'EBCI', ZONE, parts), parts, { image, width: 1800, height: 1160 });
    expect(written).toContain('Where the aircraft was at its loudest, with its number in the table');
    expect(written).toContain('© OpenStreetMap contributors');
    expect(written).not.toContain('The map could not be drawn');
  });

  it('puts each of the loudest passes on the map where the aircraft was then', () => {
    const quiet = pass('2026-12-22T11:00:00Z', { icao24: 'b', lmax_dB: 60 }), loud = pass('2026-12-22T12:00:00Z', { icao24: 'c', lmax_dB: 85 }), lost = pass('2026-12-22T13:00:00Z', { icao24: 'd', lmax_dB: 70 });
    const ranked = loudestPasses([quiet, loud, lost]);
    expect(ranked.map(q => q.icao24)).toEqual(['c', 'd', 'b']);
    const track = (icao24: string, iso: string) => ({ icao24, startUtc: at(iso) - 100, points: [[0, 50.40, 4.40], [100, 50.45, 4.45], [200, 50.50, 4.50], [900, 50.9, 4.9]] }) as unknown as HistoryTrack;
    expect(placeAt(track('c', '2026-12-22T12:00:00Z'), at('2026-12-22T12:00:50Z'))).toEqual([50.475, 4.475]);
    expect(placeAt(track('c', '2026-12-22T12:00:00Z'), at('2026-12-22T13:00:00Z'))).toBeNull();
    // The second pass has no recorded track: it keeps its rank, and is not drawn.
    const data = stationMapData(station, [{ id: 'P1', lat: 50.45, lon: 4.43 }, { id: 'P2', lat: 50.5, lon: 4.5 }], ranked, [[track('x', '2026-12-22T12:00:00Z'), track('c', '2026-12-22T12:00:00Z')], [], [track('b', '2026-12-22T11:00:00Z')]]);
    expect(data.passes.map(q => [q.number, q.loudest, q.line.length])).toEqual([[1, [50.45, 4.45], 3], [3, [50.45, 4.45], 3]]);
    expect(data.others.map(o => o.id)).toEqual(['P2']);
    // On the ground, a cone of 70° and 5 km reaches 4.7 km.
    expect((data.reach[0][0] - station.lat) * 111_320).toBeCloseTo(4698.5, 0);
    expect(placesOf(data)).toContainEqual([station.lat, station.lon]);
    expect([numbersLabel([3, 1, 2, 7]), numbersLabel([5]), numbersLabel([2, 1, 9, 4])]).toEqual(['1–3, 7', '5', '1, 2, 4, 9']);
  });

  it('uses only signs that its letters have, in every language', async () => {
    const pdf = await newSitePdf(siteFont);
    pdf.setFont('site', 'normal');
    const known = (pdf.getFont() as unknown as { metadata: { cmap: { unicode: { codeMap: Record<number, number> } } } }).metadata.cmap.unicode.codeMap;
    const source = readFileSync('src/app/features/map/report/noise-report-pdf.ts', 'utf8'), english = [...source.matchAll(/tr\('((?:[^'\\]|\\.)*)'/g)].map(m => m[1]);
    expect(english.length).toBeGreaterThan(110);
    const texts = english.join('') + english.map(e => `${FR[e] ?? ''}${NL[e] ?? ''}${DE[e] ?? ''}`).join('') + limits().join('') + REFERENCES.join('') + '–·…→\u202f\u00a0';
    expect([...new Set(texts)].filter(c => c.codePointAt(0)! > 126 && !known[c.codePointAt(0)!])).toEqual([]);
  });

  it('cites references that exist, and has every sign of its formulas', async () => {
    const source = readFileSync('src/app/features/map/report/noise-report-pdf.ts', 'utf8');
    const cited = new Set([...source.matchAll(/\[(\d+)\][^(]/g)].map(m => +m[1]).filter(n => n > 0));
    expect(Math.max(...cited)).toBeLessThanOrEqual(REFERENCES.length);
    for (let n = 1; n <= REFERENCES.length; n++) expect([n, cited.has(n)]).toEqual([n, true]);
    const pdf = await newPdf(font), signs = new Set((Object.values(EQUATIONS).join('') + '∑∫≥≤–→•' + REFERENCES.join('')).replace(/\\[a-z]+/g, ''));
    pdf.setFont('report', 'normal');
    const known = (pdf.getFont() as unknown as { metadata: { cmap: { unicode: { codeMap: Record<number, number> } } } }).metadata.cmap.unicode.codeMap;
    expect([...signs].filter(s => !known[s.codePointAt(0)!])).toEqual([]);
    expect(() => layout(pdf, '\\frac{1', 10)).toThrow();
  });
});
