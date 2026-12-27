import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { DE } from '../../../core/i18n/de';
import { FR } from '../../../core/i18n/fr';
import { NL } from '../../../core/i18n/nl';
import { useLanguage } from '../../../core/i18n/i18n';
import { RouteCheckFlight, RouteChecks, RouteCorridor, RouteExcursion } from '../../../core/models/route-check.models';
import { newSitePdf } from '../../../core/report/site-report';
import { mapDataOf, mercator, place, placesOf, tilesOf, viewOf } from './route-check-map';
import { dayName, limitName, limitsOf, methodOf, staysOf, writeRouteCheckReport } from './route-check-report-pdf';

const font = async (style: string) => { const b = readFileSync(`public/fonts/site-${style}.ttf`); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };
const settings = { halfWidthNm: 1, marginNm: .15, minSeconds: 10, ceilingFt: 5000, approachNm: 6, gapSeconds: 20, gapShare: .25, floorFtPerNm: 200, slopeDeg: 3, assignNm: 30, sameRouteNm: .15,
  skipNm: .25, minPositions: 5, startHalfWidthNm: .25, splay: .15, coneDeg: 3, coneBaseNm: .08 };
const flight = (over: Partial<RouteCheckFlight> = {}): RouteCheckFlight => ({
  id: '1_abc', icao24: 'abc', callsign: 'TST12A ', aircraftType: 'B738', kind: 'Departure', startUtc: 1798182000, endUtc: 1798182600, verdict: 'Followed', reason: null,
  route: 'ALFA 1A', runway: '27', benefitOfDoubt: false,
  assignment: { route: 'ALFA 1A', runway: '27', offsetNm: .04, confidence: .9, same: [], next: 'BRAVO 2B', nextOffsetNm: 2.4, trackNm: 24, positions: 130 },
  sampleCount: 200, firstHeightFt: 600, lastHeightFt: 12000, judged: 66, meanOffsetNm: .02, gapShare: 0, candidates: [], excursions: [], gaps: [], path: null, positions: null, track: null, ...over,
});
const stay = (over: Partial<RouteExcursion> = {}): RouteExcursion => ({
  vertical: false, kept: true, fromUtc: 1798182100, toUtc: 1798182140, seconds: 40, fromNm: 6.4, toNm: 7.1, max: 1.62, over: .47, side: 1, heightFt: 3900, lat: 50.5, lon: 4.6,
  entry: { utc: 1798182098, lat: 50.5, lon: 4.6, heightFt: 3850, alongNm: 6.3, limit: 1.15, exact: true, outDeg: 80 }, exit: null, ...over,
});
const day = (flights: RouteCheckFlight[], over: Partial<RouteChecks> = {}): RouteChecks =>
  ({ airport: 'EBCI', timezone: 'Europe/Brussels', fromUtc: 1798153200, toUtc: 1798239600, settings, overflights: 12, local: 3, light: 6, departureRoutes: 15, approachRoutes: 1, flights, ...over });

const make = async (d: RouteChecks, map: Parameters<typeof writeRouteCheckReport>[4] = null) => {
  const pdf = await newSitePdf(font), written: string[] = [], original = pdf.text.bind(pdf);
  pdf.text = ((t: string | string[], ...rest: never[]) => { written.push([t].flat().join(' ')); return original(t as string, ...(rest as unknown as [number, number])); }) as typeof pdf.text;
  await writeRouteCheckReport(pdf, d, '2026-12-25', 1.8e9, map);
  return { pages: pdf.getNumberOfPages(), written: written.join(' ').replace(/\s+/g, ' ') };
};
const late = stay({ seconds: 14, entry: { ...stay().entry!, exact: false, outDeg: 200 } });
const mixed = () => day([
  flight(), flight({ id: '2' }), flight({ id: '3', kind: 'Arrival', route: 'APP 27' }),
  flight({ id: '4', callsign: 'DEV77 ', verdict: 'Deviated', excursions: [stay(), late, stay({ kept: false, seconds: 4 })] }),
  flight({ id: '5', callsign: 'HOL1 ', verdict: 'NotAssessable', reason: 'holes', gapShare: .4, gaps: [{ fromUtc: 1, toUtc: 2, fromNm: 1, toNm: 2 }] }),
  flight({ id: '6', callsign: null, verdict: 'NoRoute', reason: 'off-routes', assignment: null, route: null }),
], { stored: { computedAtUtc: 1798250000, current: false } });

describe('the PDF report of a day of route checks', () => {
  afterEach(() => useLanguage('en', {}));

  it('names the limit that was crossed', () => {
    expect([10, 80, 180, 300].map(outDeg => limitName(stay({ entry: { ...stay().entry!, outDeg } })))).toEqual(['North wall', 'East wall', 'South wall', 'West wall']);
    expect([limitName(stay({ vertical: true, side: -1 })), limitName(stay({ vertical: true, side: 1 }))]).toEqual(['Floor', 'Ceiling']);
    // A day kept before the crossings were computed only knows the side.
    expect(limitName(stay({ entry: undefined, side: -1 }))).toBe('Left wall');
  });

  it('numbers the stays that count, the flights farthest beyond the limit first', () => {
    const far = flight({ id: '9', verdict: 'Deviated', excursions: [stay({ kept: false }), stay({ over: 2 })] });
    const list = staysOf([flight(), flight({ id: '4', verdict: 'Deviated', excursions: [stay(), late] }), far]);
    expect(list.map(x => [x.number, x.id])).toEqual([[1, '9#1'], [2, '4#0'], [3, '4#1']]);
  });

  it('gives the figures, each deviation with its limit, what was not judged, and says on every page what a deviation is', async () => {
    const { pages, written } = await make(mixed());
    expect(written).toContain('Route check report');
    expect(written).toContain('A DEVIATION IS A FACT, NOT A FAULT');
    expect(written).toContain('75.0 %');                              // 3 followed of the 4 judged
    expect(written).toContain('East wall');
    expect(written).toContain('South wall *');                        // the record starts outside
    expect(written).toContain('The first position recorded was already outside');
    expect(written).toContain('DEV77');
    expect(written).toContain('The map could not be drawn in this browser');
    expect(written).toContain('Too many holes in the data');
    expect(written).toContain('Flew none of the published routes');
    expect(written).toContain('ABC');                                 // a flight without a callsign goes by its address
    expect(written).toContain('have changed since');
    expect(written).toContain('12 overflights and 3 local flights');
    expect(written).toContain('6 departures and arrivals of aircraft under 10 t');
    // A day judged before the rule: nothing is said of them.
    expect((await make({ ...mixed(), light: null })).written).not.toContain('under 10 t');
    expect(written).toContain('Report made on 2027-01-15 08:00:00 UTC');
    expect((written.match(/A deviation is a fact, not a fault/g) ?? []).length).toBe(pages);                // said on every page
    expect(written).toContain(`${pages} / ${pages}`);
  });

  it('is written in the language of the reader', async () => {
    useLanguage('fr', FR);
    expect(dayName('2026-12-25')).toBe('vendredi 25 décembre 2026');
    const { written } = await make(mixed());
    expect(written).toContain('Rapport de contrôle des routes');
    expect(written).toContain('UN ÉCART EST UN FAIT, PAS UNE FAUTE');
    expect(written).toContain('75,0 %');
    expect(written).toContain('Paroi est');
    expect(written).toContain('Trop de trous dans les données');
    expect(written).toContain('Comment les vols sont jugés');
    expect(written).not.toContain('Followed');
  });

  it('shows the map when there is one, and says how many flights are on it', async () => {
    // The smallest picture there is: the layout only needs its size.
    const image = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
    const { written } = await make(mixed(), { image, width: 1800, height: 1160, shown: 0 });
    expect(written).toContain('Where the limit was crossed, with its number in the table');
    expect(written).toContain('© OpenStreetMap contributors');
    expect(written).toContain('Only the 0 flights farthest beyond the limit are drawn.');
    expect(written).not.toContain('The map could not be drawn');
  });

  it('says so when nothing deviated and everything was judged', async () => {
    const { written } = await make(day([flight(), flight({ id: '2' })]));
    expect(written).toContain('No flight left its corridor that day.');
    expect(written).toContain('Every flight could be judged.');
    expect(written).toContain('100.0 %');
  });

  it('writes an empty day, and uses only signs that its letters have, in every language', async () => {
    expect((await make(day([]))).written).toContain('No flight could be given a route that day.');
    const pdf = await newSitePdf(font);
    pdf.setFont('site', 'normal');
    const known = (pdf.getFont() as unknown as { metadata: { cmap: { unicode: { codeMap: Record<number, number> } } } }).metadata.cmap.unicode.codeMap;
    const source = readFileSync('src/app/features/admin/route-check/route-check-report-pdf.ts', 'utf8');
    const english = [...source.matchAll(/tr\('((?:[^'\\]|\\.)*)'/g)].map(m => m[1]);
    expect(english.length).toBeGreaterThan(80);
    const texts = english.join('') + english.map(e => `${FR[e] ?? ''}${NL[e] ?? ''}${DE[e] ?? ''}`).join('') + methodOf(settings).join('') + limitsOf().join('') + '–·…\u202f\u00a0';
    expect([...new Set(texts)].filter(c => c.codePointAt(0)! > 126 && !known[c.codePointAt(0)!])).toEqual([]);
  });
});

describe('the map of the report', () => {
  it('puts places on the square map of the world', () => {
    expect(mercator(0, 0)).toEqual([0.5, 0.5]);
    expect(mercator(50.46, 4.45)[1]).toBeGreaterThan(0.3);
    expect(mercator(50.46, 4.45)[1]).toBeLessThan(0.35);
  });

  it('holds every place in the view, with room around, and covers it with tiles', () => {
    const places: [number, number][] = [[50.40, 4.30], [50.55, 4.70]], view = viewOf(places, 900, 580);
    for (const [lat, lon] of places) {
      const [x, y] = place(view, lat, lon);
      expect(x).toBeGreaterThan(60); expect(x).toBeLessThan(840); expect(y).toBeGreaterThan(40); expect(y).toBeLessThan(540);
    }
    const [cx, cy] = place(view, 50.475, 4.5);
    expect(Math.abs(cx - 450)).toBeLessThan(2); expect(Math.abs(cy - 290)).toBeLessThan(4);
    const tiles = tilesOf(view);
    expect(tiles.every(t => t.z === view.zoom && t.left < 900 && t.top < 580 && t.left + t.size > 0 && t.top + t.size > 0)).toBe(true);
    expect(Math.min(...tiles.map(t => t.left))).toBeLessThanOrEqual(0);
    expect(Math.max(...tiles.map(t => t.left + t.size))).toBeGreaterThanOrEqual(900);
    // One place alone is not shown closer than a town; places far apart not farther than a region.
    expect(viewOf([[50.46, 4.45]], 900, 580).zoom).toBe(13);
    expect(viewOf([[40, -10], [60, 20]], 900, 580).zoom).toBe(9);
  });

  it('gives each stay outside the number it has in the table, on the line of its flight', () => {
    const track = [[1798182000, 50.40, 4.60, 600], [1798182090, 50.49, 4.60, 3800], [1798182110, 50.51, 4.60, 3900], [1798182130, 50.53, 4.60, 4000], [1798182200, 50.60, 4.60, 6000]];
    const read = flight({ id: '4', verdict: 'Deviated', excursions: [stay({ kept: false }), stay()], track });
    const corridor = { id: 'ALFA 1A', kind: 'SID', runway: '27', lengthNm: 20, axis: [[50.40, 4.55], [50.60, 4.55]], ring: [[50.40, 4.5], [50.40, 4.6], [50.60, 4.6], [50.60, 4.5]], lowFt: [], highFt: [] } as unknown as RouteCorridor;
    const data = mapDataOf([read, flight({ id: '7', track: null })], new Map([['4#1', 5]]), [corridor, { ...corridor, id: 'BRAVO 2B' }], [{ id: 'F1', lat: 50.45, lon: 4.4 }]);
    expect(data.tracks.length).toBe(1);
    expect(data.corridors.length).toBe(1);                          // only the corridor of a route that was flown
    expect(data.stays.map(x => [x.number, x.exact, x.exit])).toEqual([[5, true, null]]);
    expect(data.stays[0].entry[1]).toBeCloseTo(4.6, 6);
    expect(data.stays[0].line.length).toBeGreaterThan(1);
    expect(placesOf(data)).toContainEqual([50.40, 4.55]);           // the start of the corridor: the airport is in the picture
  });
});
