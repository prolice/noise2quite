import { locale } from '../../../core/i18n/i18n';
/** "HH:mm:ss" at the airport. */
export function airportClock(utcSeconds: number, timezone: string): string {
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: timezone || 'UTC' })
    .format(utcSeconds * 1000);
}

/** "HH:mm" at the airport. */
export function airportTime(utcSeconds: number, timezone: string): string {
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: timezone || 'UTC' })
    .format(utcSeconds * 1000);
}

/** "2026-12-22 12:15:04" in this time zone. */
export function fullTime(utcSeconds: number, timezone: string): string {
  return new Date(Math.floor(utcSeconds) * 1000 + offsetMs(utcSeconds * 1000, timezone)).toISOString().slice(0, 19).replace('T', ' ');
}

/** "UTC+1", on that day. */
export function offsetLabel(utcSeconds: number, timezone: string): string {
  const minutes = offsetMs(utcSeconds * 1000, timezone) / 60_000, size = Math.abs(minutes);
  return `UTC${minutes < 0 ? '−' : '+'}${Math.floor(size / 60)}${size % 60 ? `:${size % 60}` : ''}`;
}

/** Unix seconds of "HH:mm" at the airport, on this day (yyyy-MM-dd). */
export function airportUtc(date: string, time: string, timezone: string): number {
  const asUtc = Date.parse(`${date}T${time}:00Z`);
  // The offset is asked at the moment itself: it changes during two days of the year.
  const first = asUtc - offsetMs(asUtc, timezone);
  return (asUtc - offsetMs(first, timezone)) / 1000;
}

function offsetMs(utcMs: number, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone || 'UTC', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(utcMs);
  const get = (type: string) => +parts.find(p => p.type === type)!.value;
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute')) - Math.floor(utcMs / 60_000) * 60_000;
}

/** "Tue 22 Dec", in the language of the visitor. */
export function dayLabel(date: string): string {
  if (Number.isNaN(Date.parse(`${date}T00:00Z`))) return date;   // a date typed in a link: 2026-13-45
  return new Intl.DateTimeFormat(locale(), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
    .format(Date.parse(`${date}T00:00Z`)).replace(',', '');
}
