import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { beforeEach, describe, expect, it } from 'vitest';
import { MapDataService } from './map-data.service';
import { freeSpot } from './station-beacon';
import { StationLocatorService } from './station-locator';

const point = (id: string, name: string) => ({ geometry: { coordinates: [4.45, 50.46] }, properties: { id, name } });

describe('finding a station', () => {
  let locator: StationLocatorService;
  beforeEach(() => {
    const points$ = new BehaviorSubject({ features: [point('F110', 'Ransart'), point('P-5ECE153EF5', 'Garden'), point('F9', 'Jumet')] });
    TestBed.configureTestingModule({ providers: [{ provide: MapDataService, useValue: { points$ } }] });
    locator = TestBed.inject(StationLocatorService);
  });

  it('lists them by what is read on the screen', () => expect(locator.stations().map(s => s.name)).toEqual(['Jumet', 'Ransart', 'Garden']));

  it('gives the place, latitude first', () => {
    locator.locate('F110');
    expect(locator.asked()?.station).toMatchObject({ id: 'F110', lat: 50.46, lon: 4.45 });
  });

  it('asks again for the same station', () => {
    locator.locate('F110');
    const first = locator.asked();
    locator.locate('F110');
    expect(locator.asked()).not.toBe(first);
  });

  it('ignores one that the map does not have, unless its place is given', () => {
    locator.locate('F999');
    expect(locator.asked()).toBeNull();
    locator.locate('F999', { id: 'F999', name: 'Off', lat: 50, lon: 4 });
    expect(locator.asked()?.station.name).toBe('Off');
  });
});

describe('where the station appears', () => {
  const room = { left: 0, top: 0, right: 1400, bottom: 900 };
  it('in the middle when nothing covers it', () => expect(freeSpot(room, [{ left: 10, top: 10, right: 300, bottom: 200 }])).toEqual({ x: 700, y: 450 }));
  it('beside a window that covers the middle', () => expect(freeSpot(room, [{ left: 600, top: 100, right: 1000, bottom: 700 }]).x).toBe(300));
  it('in the middle on a phone', () => expect(freeSpot({ left: 0, top: 0, right: 390, bottom: 800 }, [{ left: 5, top: 100, right: 385, bottom: 700 }]).x).toBe(195));
});
