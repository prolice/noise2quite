import { describe, expect, it } from 'vitest';
import { FlightNoise } from '../../../../core/models/history.models';
import { PointNoiseLiveItem } from '../../../../core/models/geo-json.models';
import { liveRows, pastRows } from './flight-noise.component';

const heard = (pointId: string, startUtc: number): FlightNoise =>
  ({ pointId, pointName: `Name ${pointId}`, startUtc, loudestUtc: startUtc + 20, endUtc: startUtc + 40, lmax_dB: 70.2, sel_dB: 80, distance_m: 900 });
const point = (pointId: string, ...levels: [string, number][]): PointNoiseLiveItem =>
  ({ pointId, lpTotal_dB: 70, aircraftCount: levels.length, capturedAtUtc: '', hasData: true, contributions: levels.map(([icao24, lp_dB]) => ({ icao24, callsign: null, lp_dB, distance_m: 100 })) });

describe('stations that a flight made react', () => {
  const list = [heard('F1', 100), heard('F2', 130), heard('F3', 300)];

  it('says at the time of the replay which are over, heard now, and to come', () => {
    expect(pastRows(list, 145).map(r => r.state)).toEqual(['done', 'now', 'next']);
    expect(pastRows(list, 135).map(r => r.state)).toEqual(['now', 'now', 'next']);
    expect(pastRows(list, 99).map(r => r.state)).toEqual(['next', 'next', 'next']);
  });

  it('shows the whole flight in Tracks, with its highest levels', () => {
    expect(pastRows(list, null).every(r => r.state === 'done')).toBe(true);
    expect(pastRows(list, null)[0]).toMatchObject({ id: 'F1', name: 'Name F1', dB: 70.2, at: 120 });
  });

  it('keeps only this aircraft on the live map, the loudest station first', () => {
    const noise = new Map([point('F1', ['a', 50], ['b', 60]), point('F2', ['a', 65]), point('F3', ['b', 70])].map(p => [p.pointId, p]));
    expect(liveRows(noise, 'a').map(r => [r.id, r.dB])).toEqual([['F2', 65], ['F1', 50]]);
  });
});
