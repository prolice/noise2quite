import { Injectable, computed, signal } from '@angular/core';
import { HistoryTrack, altitudeFt } from '../../../core/models/history.models';
import { airportTime } from './airport-time';

export type LatLon = [number, number];
export type ZoneShape = 'rectangle' | 'square' | 'circle' | 'polygon';

/** An area of the map. The flights must go through it, or stay out of it. */
export interface Zone { id: number; shape: ZoneShape; corners: LatLon[]; avoid: boolean; }

/** Every criterion must be met; within a list, one value is enough. Empty: not used. */
export interface Criteria {
  airlines: ReadonlySet<string>;
  types:    ReadonlySet<string>;
  /** "HH:mm" at the airport. The end can be before the start: over midnight. */
  after:    string;
  before:   string;
  /** At some moment between these altitudes, inside the zones to cross when there are some. */
  minFt:    number | null;
  maxFt:    number | null;
}

export const NO_CRITERIA: Criteria = { airlines: new Set(), types: new Set(), after: '', before: '', minFt: null, maxFt: null };
/** Flights without an airline callsign. */
export const NO_AIRLINE = 'Other';

/** "RYR12AB" → "RYR": three letters then a digit. A registration is not an airline. */
export const airlineOf = (t: HistoryTrack): string => /^([A-Z]{3})\d/.exec(t.callsign?.trim() ?? '')?.[1] ?? NO_AIRLINE;
export const typeOf    = (t: HistoryTrack): string => t.aircraftType || 'Unknown';

/** What the user asks of the flights shown on the map: criteria, zones, and those kept by hand. */
@Injectable({ providedIn: 'root' })
export class TrackSelectionService {
  /** The window is open. */
  readonly open     = signal(false);
  readonly criteria = signal<Criteria>(NO_CRITERIA);
  readonly zones    = signal<readonly Zone[]>([]);
  /** Shape being drawn: the map then receives no other click. */
  readonly drawing  = signal<ZoneShape | null>(null);

  /** A click keeps or releases a flight, instead of opening it. */
  readonly picking  = signal(false);
  readonly kept     = signal<ReadonlySet<string>>(new Set());
  /** Only the kept flights, whatever the criteria. */
  readonly onlyKept = signal(false);

  readonly active = computed(() => {
    const c = this.criteria();
    return [c.airlines.size, c.types.size, c.after || c.before, c.minFt !== null || c.maxFt !== null, this.zones().length].filter(Boolean).length;
  });

  private lastZone = 0;

  set<K extends keyof Criteria>(key: K, value: Criteria[K]): void { this.criteria.update(c => ({ ...c, [key]: value })); }

  toggle(key: 'airlines' | 'types', value: string): void {
    const values = new Set(this.criteria()[key]);
    if (!values.delete(value)) values.add(value);
    this.set(key, values);
  }

  addZone(shape: ZoneShape, corners: LatLon[]): void {
    this.zones.update(zones => [...zones, { id: ++this.lastZone, shape, corners, avoid: false }]);
  }
  removeZone(id: number): void { this.zones.update(zones => zones.filter(z => z.id !== id)); }
  setAvoid(id: number, avoid: boolean): void { this.zones.update(zones => zones.map(z => z.id === id ? { ...z, avoid } : z)); }

  toggleKept(id: string): void {
    const kept = new Set(this.kept());
    if (!kept.delete(id)) kept.add(id);
    this.kept.set(kept);
    if (!kept.size) this.onlyKept.set(false);
  }
  keepAll(ids: readonly string[]): void { this.kept.update(kept => new Set([...kept, ...ids])); }
  release(): void { this.kept.set(new Set()); this.onlyKept.set(false); }

  clearCriteria(): void { this.criteria.set(NO_CRITERIA); this.zones.set([]); }

  /** Other flights are shown: those kept are gone. The criteria stay, to compare days. */
  newFlights(): void { this.release(); }
}

export function matches(track: HistoryTrack, c: Criteria, zones: readonly Zone[], timezone: string): boolean {
  if (c.airlines.size && !c.airlines.has(airlineOf(track))) return false;
  if (c.types.size && !c.types.has(typeOf(track))) return false;
  if ((c.after || c.before) && !isFlying(track, c.after || '00:00', c.before || '24:00', timezone)) return false;
  const cross = zones.filter(z => !z.avoid);
  const heights = c.minFt !== null || c.maxFt !== null;
  if (heights && !cross.length && !track.points.some(p => between(altitudeFt(p), c))) return false;
  return cross.every(z => crosses(track, z.corners, heights ? c : null))
      && zones.every(z => !z.avoid || !crosses(track, z.corners, null));
}

const between = (ft: number | null, c: Pick<Criteria, 'minFt' | 'maxFt'>): boolean =>
  ft !== null && ft >= (c.minFt ?? -Infinity) && ft <= (c.maxFt ?? Infinity);

/** Part of the flight falls between these two times of day. */
function isFlying(track: HistoryTrack, after: string, before: string, timezone: string): boolean {
  const minutes = (time: string) => +time.slice(0, 2) * 60 + +time.slice(3, 5);
  const [from, to] = [minutes(after), minutes(before)];
  const [start, end] = [track.startUtc, track.endUtc].map(utc => minutes(airportTime(utc, timezone)));
  const within = (m: number, a: number, b: number) => a <= b ? m >= a && m <= b : m >= a || m <= b;
  return within(start, from, to) || within(end, from, to) || within(from, start, end);
}

/** The path goes through the zone, between these altitudes when they are given. */
export function crosses(track: HistoryTrack, zone: readonly LatLon[], heights: Pick<Criteria, 'minFt' | 'maxFt'> | null): boolean {
  const lats = zone.map(z => z[0]), lons = zone.map(z => z[1]);
  const [south, north, west, east] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
  const p = track.points;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[Math.min(i + 1, p.length - 1)];
    if (Math.max(a[1], b[1]) < south || Math.min(a[1], b[1]) > north || Math.max(a[2], b[2]) < west || Math.min(a[2], b[2]) > east) continue;
    if (heights && !between(altitudeFt(a), heights) && !between(altitudeFt(b), heights)) continue;
    if (contains(zone, a[1], a[2]) || contains(zone, b[1], b[2])) return true;
    // Between two positions, it can cut through a corner.
    if (zone.some((c, k) => cut([a[1], a[2]], [b[1], b[2]], c, zone[(k + 1) % zone.length]))) return true;
  }
  return false;
}

export function contains(zone: readonly LatLon[], lat: number, lon: number): boolean {
  let inside = false;
  for (let i = 0, j = zone.length - 1; i < zone.length; j = i++) {
    const [a, b] = [zone[i], zone[j]];
    if (a[0] > lat !== b[0] > lat && lon < (b[1] - a[1]) * (lat - a[0]) / (b[0] - a[0]) + a[1]) inside = !inside;
  }
  return inside;
}

function cut(a: LatLon, b: LatLon, c: LatLon, d: LatLon): boolean {
  const side = (p: LatLon, q: LatLon, r: LatLon) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b);
}
