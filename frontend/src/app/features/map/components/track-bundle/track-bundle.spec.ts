import { RouteCheckFlight, RouteVerdict } from '../../../../core/models/route-check.models';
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
