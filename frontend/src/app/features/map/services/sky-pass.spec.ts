import { FlightAtPlace, HistoryPoint, HistoryTrack } from '../../../core/models/history.models';
import { onDome, passOf } from './sky-pass';

describe('a pass in the sky of a place', () => {
  const place = { lat: 50, lon: 4 };
  // From west to east, 100 m/s, 1 000 m above the place, overhead 200 s after its start.
  const at = (s: number): HistoryPoint => [s, 50, 4 + (s - 200) * 100 / (111_195 * Math.cos(50 * Math.PI / 180)), null, null, null, 90, null, 1100] as unknown as HistoryPoint;
  const flight = { id: 'f', icao24: 'abc', startUtc: 1000, before: [], after: [], points: Array.from({ length: 41 }, (_, i) => at(i * 10)) } as unknown as HistoryTrack;
  const heard = (runs: FlightAtPlace['runs']): FlightAtPlace => ({ startUtc: 1000, groundM: 100, runs } as FlightAtPlace);

  it('goes from a little before it is heard to a little after, with its levels', () => {
    const pass = passOf(place, flight, heard([{ first: 180, lp_dB: Array(40).fill(60) }]))!;
    expect([pass.from, pass.to]).toEqual([1155, 1245]);
    expect(pass.points[0].level).toBeNull();
    expect(pass.points[0].bearing).toBeCloseTo(270, 0);
    const over = pass.points.reduce((a, b) => b.angle > a.angle ? b : a);
    expect(over.angle).toBeGreaterThan(80);
    expect(over.level).toBe(60);
    expect(pass.points.at(-1)!.bearing).toBeCloseTo(90, 0);
  });

  it('is around the closest point when nothing is heard, and never longer than the flight', () => {
    const pass = passOf(place, flight, heard([]))!;
    expect([pass.from, pass.to]).toEqual([1110, 1290]);
    const whole = passOf(place, flight, heard([{ first: 0, lp_dB: Array(400).fill(50) }]))!;
    expect([whole.from, whole.to]).toEqual([1000, 1400]);
  });

  it('puts north at the back, east on the right and the zenith on top', () => {
    const [n, e, s, zenith] = [onDome(0, 0), onDome(90, 0), onDome(180, 0), onDome(123, 90)];
    expect(n.y).toBeLessThan(0); expect(s.y).toBeCloseTo(-n.y, 9);
    expect(e.x).toBe(1); expect(e.y).toBeCloseTo(0, 9);
    expect(zenith.x).toBeCloseTo(0, 9); expect(zenith.y).toBeLessThan(n.y);
  });
});
