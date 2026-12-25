import { TestBed } from '@angular/core/testing';
import * as L from 'leaflet';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HistoryPoint, HistoryTrack } from '../../../core/models/history.models';
import { Criteria, LatLon, NO_CRITERIA, TrackSelectionService, Zone, airlineOf, contains, crosses, matches } from './track-selection.service';
import { ZoneDraw, squareCorner } from './zone-draw';

const at = (s: number, lat: number, lon: number, ft: number | null): HistoryPoint => [s, lat, lon, ft, null, 180, 90, 0, ft === null ? null : ft * 0.3048];
const noon = Date.parse('2026-12-22T11:00Z') / 1000;   // 12:00 in Brussels
const flight = (extra: Partial<HistoryTrack> = {}): HistoryTrack => ({
  id: 'a', icao24: 'a', callsign: 'RYR12AB', aircraftType: 'B738', registration: null, traffic: 'NarrowBody', kind: 'Arrival', startUtc: noon, endUtc: noon + 600,
  minHeightM: 100, before: [], after: [], points: [at(0, 50.4, 4.0, 6000), at(300, 50.4, 4.5, 3000), at(600, 50.4, 5.0, 1000)], ...extra,
});
const box = (south: number, west: number, north: number, east: number): LatLon[] => [[south, west], [south, east], [north, east], [north, west]];
const zone = (corners: LatLon[], avoid = false): Zone => ({ id: 1, shape: 'polygon', corners, avoid });
const ask = (c: Partial<Criteria>, zones: Zone[] = [], t = flight()) => matches(t, { ...NO_CRITERIA, ...c }, zones, 'Europe/Brussels');

describe('the selection of flights', () => {
  it('finds a path that cuts a zone between two positions', () => {
    expect(crosses(flight(), box(50.39, 4.2, 50.41, 4.21), null)).toBe(true);
    expect(crosses(flight(), box(50.41, 4.2, 50.5, 4.3), null)).toBe(false);
    // An L: its hollow corner is outside
    const ell: LatLon[] = [[0, 0], [0, 10], [2, 10], [2, 2], [10, 2], [10, 0]];
    expect(contains(ell, 1, 8)).toBe(true);
    expect(contains(ell, 5, 5)).toBe(false);
  });

  it('combines zones to cross and to avoid, with the altitude in the zone', () => {
    const west = box(50.3, 3.9, 50.5, 4.1), east = box(50.3, 4.9, 50.5, 5.1), away = box(51, 4, 52, 5);
    expect(ask({}, [zone(west), zone(east)])).toBe(true);
    expect(ask({}, [zone(west), zone(away)])).toBe(false);
    expect(ask({}, [zone(west), zone(away, true)])).toBe(true);
    expect(ask({}, [zone(east, true)])).toBe(false);
    expect(ask({ maxFt: 1500 }, [zone(east)])).toBe(true);
    expect(ask({ maxFt: 1500 }, [zone(west)])).toBe(false);
    expect(ask({ maxFt: 1500 })).toBe(true);
    expect(ask({ minFt: 7000 })).toBe(false);
  });

  it('asks for every criterion, and for one value of each list', () => {
    expect(ask({ airlines: new Set(['RYR', 'WZZ']), types: new Set(['B738']) })).toBe(true);
    expect(ask({ airlines: new Set(['RYR']), types: new Set(['A320']) })).toBe(false);
    expect(airlineOf(flight({ callsign: 'OOABC' }))).toBe('Other');
    expect(airlineOf(flight({ callsign: null }))).toBe('Other');
  });

  it('keeps the flights in the air during some hours, also over midnight', () => {
    expect(ask({ after: '12:05', before: '13:00' })).toBe(true);
    expect(ask({ after: '12:03', before: '12:04' })).toBe(true);
    expect(ask({ after: '12:11' })).toBe(false);
    expect(ask({ after: '22:00', before: '06:00' })).toBe(false);
    expect(ask({ after: '22:00', before: '06:00' }, [], flight({ startUtc: noon + 43_200, endUtc: noon + 43_800 }))).toBe(true);
  });

  it('keeps flights by hand, and forgets them with the day', () => {
    const selection = TestBed.inject(TrackSelectionService);
    selection.toggleKept('a');
    selection.keepAll(['a', 'b']);
    selection.onlyKept.set(true);
    expect([...selection.kept()]).toEqual(['a', 'b']);
    selection.toggleKept('a');
    selection.toggleKept('b');
    expect(selection.onlyKept()).toBe(false);          // else the map would be empty
    selection.set('maxFt', 2000);
    selection.keepAll(['c']);
    selection.newFlights();
    expect(selection.kept().size).toBe(0);
    expect(selection.active()).toBe(1);
  });
});

describe('the drawing of a zone', () => {
  let map: L.Map, draw: ZoneDraw;
  const done = vi.fn(), stopped = vi.fn();
  const fire = (type: string, x: number, y: number) => map.fire(type, { latlng: map.layerPointToLatLng([x, y]) });
  const click = (x: number, y: number) => { fire('mousedown', x, y); fire('mouseup', x, y); };
  const corners = () => (done.mock.calls[0][1] as LatLon[]).map(c => map.latLngToLayerPoint(c)).map(p => [Math.round(p.x), Math.round(p.y)]);

  beforeEach(() => {
    done.mockReset(); stopped.mockReset();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy({}, { get: () => () => undefined, set: () => true }) as never);
    const host = document.createElement('div');
    Object.defineProperties(host, { clientWidth: { value: 1200 }, clientHeight: { value: 900 } });
    map  = L.map(host, { center: [50.45, 4.45], zoom: 11, zoomAnimation: false });
    draw = new ZoneDraw(map, done, stopped);
  });

  afterEach(() => draw.remove());

  it('makes a rectangle by dragging, and gives the map back', () => {
    draw.start('rectangle');
    expect(map.dragging.enabled()).toBe(false);
    fire('mousedown', 100, 100); fire('mousemove', 200, 150); fire('mouseup', 200, 150);
    expect(corners()).toEqual([[100, 100], [200, 100], [200, 150], [100, 150]]);
    expect(map.dragging.enabled()).toBe(true);
  });

  it('makes a square with two clicks', () => {
    draw.start('square');
    click(100, 100);
    expect(done).not.toHaveBeenCalled();
    fire('mousemove', 60, 130);
    click(60, 130);
    expect(corners()).toEqual([[100, 100], [60, 100], [60, 140], [100, 140]]);
    expect(squareCorner(L.point(0, 0), L.point(-3, 5))).toEqual(L.point(-5, 5));
  });

  it('makes a circle from its centre to its edge', () => {
    draw.start('circle');
    fire('mousedown', 200, 200); fire('mousemove', 230, 240); fire('mouseup', 230, 240);
    expect(done.mock.calls[0][0]).toBe('circle');
    const round = corners();
    expect(round.length).toBe(48);
    for (const [x, y] of round) expect(Math.abs(Math.hypot(x - 200, y - 200) - 50)).toBeLessThan(1);
  });

  it('makes a free shape, closed with a double click or its first corner', () => {
    for (const close of [() => { click(300, 300); click(300, 300); map.fire('dblclick'); }, () => { click(300, 300); click(104, 103); }]) {
      done.mockReset();
      draw.start('polygon');
      click(100, 100); click(300, 100);
      close();
      expect(corners()).toEqual([[100, 100], [300, 100], [300, 300]]);
    }
  });

  it('ignores a click in a window above the map', () => {
    draw.start('polygon');
    click(100, 100);
    fire('mouseup', 300, 300);          // the window keeps the press for itself
    expect(draw.points).toBe(1);
  });

  it('is given up with Escape', () => {
    draw.start('polygon');
    click(100, 100);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(stopped).toHaveBeenCalledOnce();
    expect(done).not.toHaveBeenCalled();
    expect(map.doubleClickZoom.enabled()).toBe(true);
  });
});
