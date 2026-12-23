import { describe, expect, it } from 'vitest';
import { airportTime, airportUtc, dayLabel } from './airport-time';

const BRU = 'Europe/Brussels';
const utc = (iso: string) => Date.parse(iso) / 1000;

describe('airport time', () => {
  it('is the time in Belgium, in winter and in summer', () => {
    expect(airportUtc('2026-12-22', '00:00', BRU)).toBe(utc('2026-12-21T23:00Z'));
    expect(airportUtc('2026-07-01', '12:30', BRU)).toBe(utc('2026-07-01T10:30Z'));
    expect(airportTime(utc('2026-12-21T23:05Z'), BRU)).toBe('00:05');
  });

  it('follows the change of hour within the day', () => {
    expect(airportUtc('2026-10-25', '00:00', BRU)).toBe(utc('2026-10-24T22:00Z'));
    expect(airportUtc('2026-10-25', '23:59', BRU)).toBe(utc('2026-10-25T22:59Z'));
  });

  it('names the day', () => expect(dayLabel('2026-12-22')).toBe('Tue 22 Dec'));
});
