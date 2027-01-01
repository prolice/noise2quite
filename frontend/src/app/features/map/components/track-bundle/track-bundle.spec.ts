import { deviationFacts, deviationHtml, deviationPoints, onTrack, surfaceOf } from '../../services/deviation-points';
import { RouteCheckFlight, RouteVerdict, RouteCorridor } from '../../../../core/models/route-check.models';
import { returnPoints, returnTip } from '../../services/land-return';
import { RouteAccessService } from '../../../../core/services/route-access.service';
import { keptByRoute } from '../../services/track-history.service';
import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import * as L from 'leaflet';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiService } from '../../../../core/services/api.service';
import { HistoryDay, HistoryPoint, HistoryTrack, PassageKind, lowestFt } from '../../../../core/models/history.models';
import { TrackBundleLayer, altitudeParts } from '../../services/track-bundle-layer';
import { TrackHistoryService } from '../../services/track-history.service';

const at = (s: number, lat: number, lon: number, ft: number | null): HistoryPoint => [s, lat, lon, ft, null, 180, 90, 0, ft === null ? null : ft * 0.3048];
const flight = (id: string, kind: PassageKind, points: HistoryPoint[], extra: Partial<HistoryTrack> = {}): HistoryTrack => ({
  id, icao24: id, callsign: `RYR${id}`, aircraftType: 'B738', registration: null, traffic: 'NarrowBody', kind,
  startUtc: 1000, endUtc: 2000, minHeightM: 100, before: [], after: [], points, ...extra,
});
const day = (date: string, recorded: number): HistoryDay => ({ date, fromUtc: 0, toUtc: 0, tracks: 1, recorded, gaps: [], missing: 0 });

const east  = flight('a', 'Arrival',   [at(0, 50.40, 4.2, 5000), at(60, 50.40, 4.7, 1500)]);
const north = flight('b', 'Departure', [at(0, 50.30, 4.45, 900), at(60, 50.50, 4.45, 9000)], { registration: 'OO-ABC' });

describe('past flights', () => {
  let api: Record<string, ReturnType<typeof vi.fn>>;
  let history: TrackHistoryService;

  beforeEach(() => {
    api = {
      getHistoryDays:   vi.fn(() => of({ airport: 'EBCI', timezone: 'Europe/Brussels', daysBack: 30, memberDays: 30, maxHours: 48,
        days: [day('2026-12-22', 0), day('2026-12-21', 1), day('2026-12-20', 0.9)] })),
      getHistoryTracks: vi.fn(() => of({ airport: 'EBCI', fromUtc: 0, toUtc: 1, gaps: [], tracks: [east, north],
        weather: ['2026-12-20T22:50Z', '2026-12-21T11:20Z', '2026-12-21T11:50Z'].map(observedAtUtc => ({ observedAtUtc })) })),
    };
    TestBed.configureTestingModule({ providers: [{ provide: ApiService, useValue: api }] });
    history = TestBed.inject(TrackHistoryService);
  });

  it('open on the last recorded day, in the time of the airport', () => {
    history.open();
    expect(history.period()?.date).toBe('2026-12-21');
    const [from, to] = api['getHistoryTracks'].mock.calls[0];
    expect(from).toBe(Date.parse('2026-12-20T23:00Z') / 1000);
    expect(to - from).toBe(86_400);
  });

  it('open on the day of the address when it has data', () => {
    history.open('2026-12-20');
    expect(history.period()?.date).toBe('2026-12-20');
    expect(history.error()).toBeNull();
    history.open('2026-12-22');
    expect(history.period()?.date).toBe('2026-12-21');
    expect(history.error()).toBe('There is no data for Tue 22 Dec. This is Mon 21 Dec.');
  });

  it('open for a visitor on the day before yesterday while yesterday is not there', () => {
    api['getHistoryDays'].mockReturnValue(of({ airport: 'EBCI', timezone: 'Europe/Brussels', daysBack: 2, memberDays: 30, maxHours: 48,
      days: [day('2026-12-22', 0.042), day('2026-12-21', 1)] }));
    history.open();
    expect(history.period()?.date).toBe('2026-12-21');
    expect(history.error()).toBeNull();
    history.open('2026-12-22');
    expect(history.error()).toBe('There is no data for Tue 22 Dec. This is Mon 21 Dec.');
    history.open('2026-12-20');
    expect(history.error()).toBe('Sign in to see Sun 20 Dec. This is Mon 21 Dec.');
  });

  it('are filtered by kind and by text, and a hidden flight is not selected', () => {
    history.open();
    history.selectedId.set('a');
    expect(history.selected()?.id).toBe('a');
    history.toggleKind('Arrival');
    expect(history.shown().map(t => t.id)).toEqual(['b']);
    expect(history.selected()).toBeNull();
    history.toggleKind('Arrival');
    history.query.set('oo-a');
    expect(history.shown().map(t => t.id)).toEqual(['b']);
  });

  it('come with the weather of a moment, kept from one mode to the other', () => {
    const at = (utc: string) => Date.parse(utc) / 1000;
    history.open();
    expect(history.weatherAt()).toBe(at('2026-12-21T11:00Z'));                    // noon at the airport
    expect(history.reportAt(history.weatherAt())?.observedAtUtc).toBe('2026-12-20T22:50Z');
    expect(history.reportBeside(-1)).toBeNull();
    history.stepWeather(1);
    expect(history.weatherAt()).toBe(at('2026-12-21T11:20Z'));
    expect(history.reportAt(at('2026-12-21T11:49:59Z'))?.observedAtUtc).toBe('2026-12-21T11:20Z');
    expect(history.reportAt(0)?.observedAtUtc).toBe('2026-12-20T22:50Z');         // nothing before: the first one
    history.load({ date: '2026-12-21', from: '00:00', to: '20:00' });
    expect(history.weatherAt()).toBe(at('2026-12-21T11:20Z'));
  });

  it('say why they cannot be shown, and keep the ones already there', () => {
    history.open();
    api['getHistoryTracks'].mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 401 })));
    history.load({ date: '2026-12-01', from: '00:00', to: '23:59' });
    expect(history.error()).toContain('Sign in');
    expect(history.period()?.date).toBe('2026-12-21');
    expect(history.tracks().length).toBe(2);

    history.load({ date: '2026-12-21', from: '12:00', to: '11:00' });
    expect(history.error()).toContain('after the start');
    expect(api['getHistoryTracks']).toHaveBeenCalledTimes(2);
  });
});

describe('the lines of the flights', () => {
  it('change of colour with the altitude, without a hole', () => {
    const parts = altitudeParts(flight('c', 'Arrival', [at(0, 1, 1, 5000), at(1, 2, 2, 4500), at(2, 3, 3, 1000), at(3, 4, 4, null)]));
    expect(parts.length).toBe(3);
    expect(parts[1].line[0]).toEqual([3, 3]);
    expect(parts[0].line.at(-1)).toEqual(parts[1].line[0]);
    expect(lowestFt(east)).toBeCloseTo(1500, 6);
  });

  it('are found under the mouse, all of them where they cross', () => {
    // jsdom has no canvas: the search only needs the positions
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy({}, { get: () => () => undefined, set: () => true }) as never);
    const box = document.createElement('div');
    Object.defineProperties(box, { clientWidth: { value: 1200 }, clientHeight: { value: 900 } });
    const map   = L.map(box, { center: [50.45, 4.45], zoom: 11, zoomAnimation: false });
    const layer = new TrackBundleLayer(map);
    for (const colourBy of ['kind', 'altitude'] as const) {
      layer.draw([east, north], colourBy, false);
      expect(layer.at(L.latLng(50.40, 4.45)).sort()).toEqual(['a', 'b']);
      expect(layer.at(L.latLng(50.40, 4.60))).toEqual(['a']);
      expect(layer.at(L.latLng(50.45, 4.60))).toEqual([]);
    }
    layer.remove();
  });
});

describe('picking flights by the route flown', () => {
  const check = (verdict: RouteVerdict, route: string | null, same: string[] = []) =>
    ({ verdict, assignment: route ? { route, same } : null }) as unknown as RouteCheckFlight;
  const all = new Set<RouteVerdict>(['Followed', 'Deviated', 'NotAssessable', 'NoRoute']);

  it('keeps the verdicts asked for, and never a flight that is compared with no route', () => {
    expect(keptByRoute(check('Deviated', 'ALFA 1A'), new Set<RouteVerdict>(['Deviated']), new Set())).toBe(true);
    expect(keptByRoute(check('Followed', 'ALFA 1A'), new Set<RouteVerdict>(['Deviated']), new Set())).toBe(false);
    expect(keptByRoute(undefined, new Set<RouteVerdict>(['Deviated']), new Set())).toBe(false);
  });

  it('keeps the flights of a route, and of the routes that cannot be told from it', () => {
    const routes = new Set(['BRAVO 2B']);
    expect(keptByRoute(check('Followed', 'BRAVO 2B'), all, routes)).toBe(true);
    expect(keptByRoute(check('Followed', 'ALFA 1A', ['BRAVO 2B']), all, routes)).toBe(true);
    expect(keptByRoute(check('Followed', 'ALFA 1A'), all, routes)).toBe(false);
    expect(keptByRoute(check('NoRoute', null), all, routes)).toBe(false);
    expect(keptByRoute(check('Deviated', 'BRAVO 2B'), new Set<RouteVerdict>(['Followed']), routes)).toBe(false);
  });
});

describe('where a flight came back over land', () => {
  const back = (status: 'Above' | 'Below' | 'Unknown', altitudeFt: number | null) => ({ status, utc: 1030, lat: 50.4, lon: 4.46, altitudeFt, seaLevelFt: altitudeFt, limitFt: 6000, seaNm: 12 });
  const check = (id: string, landReturn: object | null) => ({ id, verdict: 'Followed', assignment: null, landReturn }) as unknown as RouteCheckFlight;
  const south = { ...north, id: 'c', callsign: '<b>x' };

  it('is put on the line of the flight, the low ones above the others', () => {
    const points = returnPoints([south, north, east], new Map([['a', check('a', null)], ['b', check('b', back('Above', 9000))], ['c', check('c', back('Below', 4200))]]));
    expect(points.map(p => p.track.id)).toEqual(['b', 'c']);
    expect(points[0].lon).toBeCloseTo(4.45, 5);                       // the line, not the place recorded beside it
    const tip = returnTip(points[1], 'UTC');
    expect(tip.textContent).toContain('▲ <b>x · 00:17');              // a callsign is text, never a tag
    expect(tip.textContent).toContain('4,200 ft');
  });

  it('can be the only ones shown, where the airport has the rule, and not on the next day', () => {
    const answer = { landReturnFt: 6000 as number | null, flights: [check('a', null), check('b', back('Below', 4200))] };
    TestBed.configureTestingModule({ providers: [
      { provide: RouteAccessService, useValue: { granted: () => true, offered: () => false } },
      { provide: ApiService, useValue: { getHistoryDays: () => of({ airport: 'LFMN', timezone: 'Europe/Paris', daysBack: 30, memberDays: 30, maxHours: 48, days: [day('2026-12-21', 1)] }),
        getHistoryTracks: () => of({ airport: 'LFMN', fromUtc: 0, toUtc: 1, gaps: [], tracks: [east, north], weather: [] }), getRouteChecks: () => of(answer) } }] });
    const history = TestBed.inject(TrackHistoryService);
    history.open();
    expect([history.landReturnFt(), history.lowReturnCount(), history.returns().length]).toEqual([6000, 1, 1]);
    history.lowReturns.set(true);
    expect(history.shown().map(t => t.id)).toEqual(['b']);
    answer.landReturnFt = null;                                       // turned off, or another airport
    history.load({ date: '2026-12-21', from: '00:00', to: '20:00' });
    expect([history.landReturnFt(), history.lowReturns(), history.returns().length, history.shown().length]).toEqual([null, false, 0, 2]);
  });
});

describe('where a flight left its corridor', () => {
  const crossing = (utc: number, lat: number, over: object = {}) => ({ utc, lat, lon: 4, heightFt: 2400, alongNm: 6.2, limit: 1.15, exact: true, outDeg: 350, ...over });
  const track = { id: '1000_abc', icao24: 'abc', callsign: 'TST12 ', startUtc: 1000, points: [[0, 50, 4], [10, 50.01, 4], [20, 50.02, 4], [30, 50.03, 4], [40, 50.04, 4]] } as unknown as HistoryTrack;
  const flight = (verdict: RouteVerdict, excursions: object[]) => ({ verdict, route: 'ALFA 1A', runway: '24', excursions }) as unknown as RouteCheckFlight;
  const out = { vertical: false, kept: true, side: -1, max: 1.62, over: 0.47, seconds: 22, toUtc: 1030, entry: crossing(1012, 50.012), exit: crossing(1034, 50.034) };

  it('places the crossing, the way flown outside and the way back', () => {
    const [p, ...others] = deviationPoints([track], new Map([[track.id, flight('Deviated', [out, { ...out, kept: false }, { ...out, entry: undefined }])]]));
    expect(others).toEqual([]);                                     // too short to count, or kept before crossings were computed
    expect(p.line).toEqual([[50.012, 4], [50.02, 4], [50.03, 4], [50.034, 4]]);
    expect(deviationPoints([track], new Map([[track.id, flight('Followed', [out])]]))).toEqual([]);
  });

  it('puts the point on the line that is drawn, where it cuts the wall', () => {
    // Judged on the positions recorded, a little east of the smoothed line that is drawn.
    const aside = { ...out, entry: crossing(1012, 50.012, { lon: 4.002 }), exit: undefined };
    const [alone] = deviationPoints([track], new Map([[track.id, flight('Deviated', [aside])]]));
    expect(alone.entry.lon).toBeCloseTo(4, 6);
    expect(alone.entry.lat).toBeCloseTo(50.012, 6);
    // The wall drawn crosses the line a little farther: the point is there, on both.
    const ring: [number, number][] = [[50.0135, 3.9], [50.0135, 4.1], [50.2, 4.1], [50.2, 3.9]];
    const [cut] = deviationPoints([track], new Map([[track.id, flight('Deviated', [aside])]]), () => ({ ring }) as unknown as RouteCorridor);
    expect([cut.entry.lat, cut.entry.lon].map(v => +v.toFixed(5))).toEqual([50.0135, 4]);
    expect(cut.line[0]).toEqual([cut.entry.lat, cut.entry.lon]);
    expect(cut.line[1]).toEqual([50.02, 4]);
    // A line without a position around that time: the crossing stays where it was computed.
    expect(onTrack({ ...track, points: [] } as unknown as HistoryTrack, aside.entry)).toEqual({ lat: 50.012, lon: 4.002, t: 12 });
  });

  it('says which limit was crossed, where and for how long', () => {
    const [p] = deviationPoints([track], new Map([[track.id, flight('Deviated', [out])]]));
    const said = deviationFacts(p, 'UTC'), facts = new Map(said.figures);
    expect([said.surface, said.time]).toEqual(['North wall of the corridor', '00:16:52']);
    // The wall is named by the side of the route it stands on.
    expect([60, 170, 260, 315].map(outDeg => surfaceOf({ ...p.excursion, entry: { ...p.entry, outDeg } }))).toEqual(
      ['East wall of the corridor', 'South wall of the corridor', 'West wall of the corridor', 'North wall of the corridor']);
    expect(facts.get('Height above the runway')).toBe('2 400 ft');
    expect(facts.get('Half-width of the corridor there')).toBe('1.15 NM');
    expect([facts.get('Farthest from the route'), facts.get('Beyond the limit')]).toEqual(['1.62 NM', '0.47 NM']);
    expect(facts.get('Back inside')).toBe('00:17:14');
    expect(deviationHtml(p, 'UTC')).toContain('TST12');
    expect(deviationHtml(p, 'UTC')).not.toContain('was already outside');
  });

  it('names the floor and the ceiling, and says when the crossing itself was not recorded', () => {
    const under = { ...out, vertical: true, max: 320, over: 220, entry: crossing(1012, 50.012, { limit: 100, exact: false }), exit: null };
    const [p] = deviationPoints([track], new Map([[track.id, flight('Deviated', [under])]]));
    expect(surfaceOf(p.excursion)).toBe('Floor of the corridor');
    expect(surfaceOf({ ...p.excursion, side: 1 })).toBe('Ceiling of the corridor');
    expect(p.line).toEqual([[50.012, 4], [50.02, 4]]);              // up to the last position outside
    expect(new Map(deviationFacts(p, 'UTC').figures).get('Back inside')).toBe('not while it was judged');
    expect(deviationHtml(p, 'UTC')).toContain('was already outside');
  });
});
