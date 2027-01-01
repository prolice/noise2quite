import { MeasureLatest } from '../../../core/models/measure.models';
import { locale, tr, figure } from '../../../core/i18n/i18n';

/** Whether the levels still arrive: collectors push every minute or so. */
export type FeedState = 'none' | 'live' | 'late' | 'stopped' | 'over';
export const LIVE_S = 5 * 60, LATE_S = 30 * 60;
/** `running`: whether a campaign runs. Outside a campaign nothing is expected: silence is not a failure. */
export function feedState(lastAt: number | null | undefined, now: number, running = true): FeedState {
  if (!running) return 'over';
  if (lastAt == null) return 'none';
  const age = now - lastAt;
  return age <= LIVE_S ? 'live' : age <= LATE_S ? 'late' : 'stopped';
}
export const STATE_TEXT: Record<FeedState, string> = { none: tr('Waiting for the first measures'), live: tr('Receiving'), late: tr('Late'), stopped: tr('Stopped'), over: tr('No campaign runs') };

/** "12 s", "4 min", "3 h 05", "2 d 4 h". */
export function lasting(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${String(Math.floor(s % 3600 / 60)).padStart(2, '0')}`;
  return `${Math.floor(s / 86400)} d ${Math.floor(s % 86400 / 3600)} h`;
}

export function bytes(n: number): string {
  return n < 1024 ? `${n} B` : n < 1048576 ? `${figure(n / 1024, 0)} kB` : n < 1073741824 ? `${figure(n / 1048576, 1)} MB` : `${figure(n / 1073741824, 2)} GB`;
}

/** 12 345 678 → "12.3 M": for the tiles. The exact number stays in the title. */
export function short(n: number): string {
  return n < 10_000 ? n.toLocaleString(locale()) : n < 1_000_000 ? `${figure(n / 1000, n < 100_000 ? 1 : 0)} k` : `${figure(n / 1_000_000, n < 10_000_000 ? 2 : 1)} M`;
}

/** Step of the sequential ramp, 0 to 5: quiet below 40 dB(A), then one step per 8 dB. */
export const rampStep = (level: number): number => Math.max(0, Math.min(5, Math.floor((level - 32) / 8)));
/** Share received, 0 to 1 → step 0 (nothing) to 4 (everything). */
export const shareStep = (share: number): number => share <= 0 ? 0 : share >= 0.995 ? 4 : share >= 0.9 ? 3 : share >= 0.5 ? 2 : 1;

/** Bounds of a level axis: whole tens around the values, at least 30 dB apart. */
export function levelAxis(values: Iterable<number | null>): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const v of values) if (v != null) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (lo > hi) return [30, 90];
  lo = Math.floor(lo / 10) * 10; hi = Math.ceil(hi / 10) * 10;
  if (hi - lo < 30) hi = lo + 30;
  return [lo, hi];
}
export const ticks = ([lo, hi]: [number, number], step = 10): number[] => Array.from({ length: Math.floor((hi - lo) / step) + 1 }, (_, i) => lo + i * step);

/** Path through the values in a 1000 × 100 box; a missing value cuts the line. */
export function linePath(values: (number | null)[], [lo, hi]: [number, number], count = values.length): string {
  let d = '', pen = false;
  const step = 1000 / Math.max(1, count - 1);
  values.forEach((v, i) => {
    if (v == null) { pen = false; return; }
    d += `${pen ? 'L' : 'M'}${(i * step).toFixed(1)} ${(100 - (v - lo) / (hi - lo) * 100).toFixed(1)}`;
    pen = true;
  });
  return d;
}

/** Closed band between two series, piece by piece where both exist. */
export function bandPath(low: (number | null)[], high: (number | null)[], [lo, hi]: [number, number]): string {
  const step = 1000 / Math.max(1, low.length - 1), y = (v: number) => (100 - (v - lo) / (hi - lo) * 100).toFixed(1);
  let d = '', from = -1;
  for (let i = 0; i <= low.length; i++) {
    const here = i < low.length && low[i] != null && high[i] != null;
    if (here && from < 0) from = i;
    if (here || from < 0) continue;
    for (let k = from; k < i; k++) d += `${k === from ? 'M' : 'L'}${(k * step).toFixed(1)} ${y(high[k]!)}`;
    for (let k = i - 1; k >= from; k--) d += `L${(k * step).toFixed(1)} ${y(low[k]!)}`;
    d += 'Z'; from = -1;
  }
  return d;
}

/** A sparkline in a 100 × 24 box. */
export function spark(values: (number | null)[], [lo, hi]: [number, number]): string {
  let d = '', pen = false;
  values.forEach((v, i) => {
    if (v == null) { pen = false; return; }
    d += `${pen ? 'L' : 'M'}${(i / Math.max(1, values.length - 1) * 100).toFixed(1)} ${(23 - (v - lo) / (hi - lo) * 22).toFixed(1)}`;
    pen = true;
  });
  return d;
}

/** The virtual station near a meter has its number: VNT104 for the meter 104. */
export const stationAt = (meter: number | null): string => `VNT${meter}`;
/** `x, y`: where the mark is drawn; `ax, ay`: where the meter really stands, when marks had to move apart. */
export interface Place { id: number; name: string; x: number; y: number; ax: number; ay: number }
export interface Field { w: number; h: number; places: Place[]; runway: [number, number, number, number] | null; north: number }
/**
 * Where the meters stand, in a box of the given width, turned so that the runway lies flat: they line up under its axis.
 * `points` are the virtual stations: meter 104 is drawn where the station VNT104 is, less than 100 m away. `north` is how far the map is turned, in degrees.
 */
export function fieldOf(meters: number[], points: { id: string; name: string; lat: number; lon: number }[], runway: [number, number][] | null, w = 1000, pad = 44, apart = 38): Field {
  const found = meters.flatMap(id => { const p = points.find(x => x.id === stationAt(id)); return p ? [{ id, name: p.name, lat: p.lat, lon: p.lon }] : []; });
  const all = [...found.map(p => [p.lat, p.lon]), ...(runway ?? [])];
  if (all.length === 0) return { w, h: 200, places: [], runway: null, north: 0 };
  const lat0 = all[0][0], lon0 = all[0][1], k = Math.cos(lat0 * Math.PI / 180);   // a degree of longitude is shorter than one of latitude
  const turn = runway && runway.length === 2 ? Math.atan2(runway[1][0] - runway[0][0], (runway[1][1] - runway[0][1]) * k) : 0;
  const flat = (lat: number, lon: number): [number, number] => {
    const x = (lon - lon0) * k, y = lat - lat0;
    return [x * Math.cos(turn) + y * Math.sin(turn), -x * Math.sin(turn) + y * Math.cos(turn)];
  };
  const turned = all.map(p => flat(p[0], p[1])), xs = turned.map(p => p[0]), ys = turned.map(p => p[1]);
  const x0 = Math.min(...xs), y1 = Math.max(...ys), scale = (w - 2 * pad) / Math.max(1e-6, Math.max(...xs) - x0);
  const h = Math.max(190, Math.round((y1 - Math.min(...ys)) * scale + 2 * pad));
  const at = (lat: number, lon: number): [number, number] => { const [x, y] = flat(lat, lon); return [Math.round((pad + (x - x0) * scale) * 10) / 10, Math.round((pad + (y1 - y) * scale) * 10) / 10]; };
  const places = found.map(p => { const [x, y] = at(p.lat, p.lon); return { id: p.id, name: p.name, x, y, ax: x, ay: y }; });
  // Marks that would overlap move apart, little by little, and stay in the box.
  for (let pass = 0; pass < 80; pass++) {
    let moved = false;
    for (let i = 0; i < places.length; i++) for (let j = i + 1; j < places.length; j++) {
      const a = places[i], b = places[j];
      let dx = b.x - a.x, dy = b.y - a.y; const d = Math.hypot(dx, dy);
      if (d >= apart) continue;
      if (d < 0.01) { dx = 1; dy = (i + j) % 2 ? 1 : -1; }
      const push = (apart - d) / 2 + 0.5, n = Math.hypot(dx, dy);
      a.x -= dx / n * push; a.y -= dy / n * push; b.x += dx / n * push; b.y += dy / n * push; moved = true;
    }
    for (const p of places) { p.x = Math.min(w - 16, Math.max(16, p.x)); p.y = Math.min(h - 16, Math.max(26, p.y)); }
    if (!moved) break;
  }
  for (const p of places) { p.x = Math.round(p.x * 10) / 10; p.y = Math.round(p.y * 10) / 10; }
  return {
    w, h, north: Math.round(turn * 180 / Math.PI), places,
    runway: runway && runway.length === 2 ? [...at(runway[0][0], runway[0][1]), ...at(runway[1][0], runway[1][1])] as [number, number, number, number] : null,
  };
}

/** Seconds of [from, until) that fall in one of the ranges. */
export function inside(ranges: [number, number][], from: number, until: number): number {
  return ranges.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(until, b) - Math.max(from, a)), 0);
}
/** The times of [start, end) outside every range, as shares of that length: what a chart veils. */
export function veils(ranges: [number, number][], start: number, end: number): { from: number; width: number }[] {
  const out: { from: number; width: number }[] = [], share = (t: number) => (t - start) / (end - start) * 100;
  let at = start;
  for (const [a, b] of [...ranges, [end, end] as [number, number]]) {
    if (a > at) out.push({ from: share(at), width: share(a) - share(at) });
    at = Math.max(at, b);
  }
  return out;
}
/** A time as yyyy-MM-ddTHH:mm in a zone: what an input of type datetime-local holds. */
export function localStamp(unix: number, zone: string): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(unix * 1000).replace(' ', 'T');
}

/** Latest level of each meter, by its number. */
export const latestOf = (latest: MeasureLatest[]): Map<number, MeasureLatest> => new Map(latest.map(l => [l.station, l]));

/** Wind limit of an outdoor noise measurement (ISO 1996-2 and ISO 20906): above 5 m/s the microphone hears the wind. */
export const WIND_LIMIT = 5;
export const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export const compass = (degrees: number): string => COMPASS[Math.round(degrees / 45) % 8];
