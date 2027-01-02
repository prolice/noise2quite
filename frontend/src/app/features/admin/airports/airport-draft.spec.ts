import { describe, expect, it } from 'vitest';
import { AirportSheet, AirportState } from '../../../core/models/airport-admin.models';
import { ActiveAirportDto } from '../../../core/models/airport.models';
import { aeroOf, runwaySize } from '../../../core/airport/aero-of-sheet';
import { measured, nameOf, newRunway, nextStation, shownOf } from './airport-draft';

const sheet: AirportSheet = { icao: 'EBLG', iata: 'LGG', name: 'Liège', city: 'Liège', country: 'Belgium', lat: 50.6374, lon: 5.4432, timezone: 'Europe/Brussels', elevationM: 201, geoidUndulationM: null, radiusKm: 70, runways: [], open: false, nightly: false };
const state = (more: Partial<AirportState> = {}): AirportState => ({ sheet, shipped: false, default: false, stations: 0, stands: null, groundOnline: false, routes: false, charts: false, landReturn: null, lastDay: null,
  knows: { stations: false, ground: false, runways: false, satelliteAltitude: false, forecast: false }, ...more });

describe('a runway drawn on the map', () => {
  it('has its length, its directions and its names from its two ends', () => {
    const r = newRunway({ lat: 50.63, lon: 5.425 }, { lat: 50.648, lon: 5.46 });
    expect(r.id).toBe('05/23');
    expect(r.lengthM).toBeGreaterThan(3100); expect(r.lengthM).toBeLessThan(3250);
    expect(r.ends[1].bearing - r.ends[0].bearing).toBeCloseTo(180, 1);
  });
  it('is measured again when an end moves, and keeps its names', () => {
    const r = newRunway({ lat: 50.63, lon: 5.425 }, { lat: 50.648, lon: 5.46 });
    const named = measured({ ...r, ends: [{ ...r.ends[0], id: '04R' }, { ...r.ends[1], id: '22L' }] }, [r.ends[0], { lat: 50.6345, lon: 5.4338 }]);
    expect(named.id).toBe('04R/22L');
    expect(named.lengthM).toBeLessThan(900);
  });
  it('never has a direction 00', () => { expect(nameOf(0)).toBe('36'); expect(nameOf(4)).toBe('36'); expect(nameOf(356)).toBe('36'); expect(nameOf(95.1)).toBe('10'); });
});

it('names the stations after the airport', () => {
  expect(nextStation(sheet, [])).toBe('LGG1');
  expect(nextStation({ ...sheet, iata: null }, ['eblg1', 'EBLG2'])).toBe('EBLG3');
});

describe('what visitors will find', () => {
  it('is nothing for an airport just added, with the reason of each', () => {
    const all = shownOf(state({ sheet: { ...sheet, icao: 'EHBK' } }));
    expect(all.some(x => x.shown)).toBe(false);
    expect(all.every(x => x.why)).toBe(true);
  });
  it('says whether the flights are awaited or turned off', () => {
    const [off, on] = [shownOf(state())[0], shownOf(state({ sheet: { ...sheet, nightly: true } }))[0]];
    expect([off.shown, on.shown]).toEqual([false, false]);
    expect(on.why).not.toBe(off.why);
  });
  it('speaks of the official noise zones only where the site has them', () => {
    const named = (icao: string) => shownOf(state({ sheet: { ...sheet, icao } })).some(x => x.what === 'Official noise zones on the map');
    expect([named('EBLG'), named('EHBK')]).toEqual([true, false]);
  });
  it('speaks of the return over land only where a coast was read', () => {
    const last = (s: Partial<AirportState>) => shownOf(state(s)).at(-1)!, usual = shownOf(state()).length;
    expect(shownOf(state({ landReturn: { enabled: false, minFt: 6000 } }))).toHaveLength(usual + 1);
    expect(last({ routes: true, landReturn: { enabled: false, minFt: 6000 } }).shown).toBe(false);
    expect(last({ landReturn: { enabled: true, minFt: 6000 } }).shown).toBe(false);
    expect(last({ routes: true, landReturn: { enabled: true, minFt: 6000 } })).toMatchObject({ shown: true, why: '6,000 ft at least, in the route check.' });
  });
  it('needs the flights for the noise and the forecast, not for the runways', () => {
    const ready = { stations: 2, stands: 40, knows: { stations: true, ground: true, runways: true, satelliteAltitude: false, forecast: true } };
    expect(shownOf(state(ready)).filter(x => x.shown)).toHaveLength(3);
    expect(shownOf(state({ ...ready, lastDay: '2026-12-30' })).filter(x => x.shown)).toHaveLength(6);
  });
});

it('shows the runways of the sheet on the map of an airport without a file, and nothing without them', () => {
  const airport = { icao: 'EBLG', runways: [{ ...newRunway({ lat: 50.63, lon: 5.425 }, { lat: 50.648, lon: 5.46 }) }] } as unknown as ActiveAirportDto;
  const drawn = aeroOf(airport)!;
  expect(drawn.runways[0].pavement![0]).toEqual([50.63, 5.425]);
  expect(runwaySize(drawn.runways[0])).toMatch(/^\d+ m$/);
  expect(aeroOf({ ...airport, runways: [] })).toBeNull();
});
