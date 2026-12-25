import { describe, expect, it } from 'vitest';
import { airportTime, airportUtc, dayLabel, fullTime, offsetLabel } from './airport-time';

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
  it('gives back a date that does not exist, typed in a link', () => expect(dayLabel('2026-13-45')).toBe('2026-13-45'));
});

describe('the full time', () => {
  it('has the date and the offset of that day', () => {
    const winter = Date.parse('2026-12-22T23:15:04Z') / 1000, summer = Date.parse('2026-07-01T10:00:00Z') / 1000;
    expect(fullTime(winter + 0.9, 'UTC')).toBe('2026-12-22 23:15:04');
    expect(fullTime(winter, 'Europe/Brussels')).toBe('2026-12-23 00:15:04');
    expect(offsetLabel(winter, 'Europe/Brussels')).toBe('UTC+1');
    expect(offsetLabel(summer, 'Europe/Brussels')).toBe('UTC+2');
    expect(offsetLabel(winter, 'Asia/Kolkata')).toBe('UTC+5:30');
  });
});
