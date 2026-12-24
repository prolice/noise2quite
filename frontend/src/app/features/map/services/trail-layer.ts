import * as L from 'leaflet';
import { InterpolatedAircraft, TrailPoint } from './aircraft-interpolation.service';

const SEGMENTS = 16, COLOUR = '#60a5fa', WIDTH = 2.5, OPACITY_MIN = 0.04, OPACITY_MAX = 0.75;

/**
 * The fading trail behind each aircraft in the air: lines that go from thin and pale to wide and bright.
 * They are kept from one image to the next, only their positions change.
 */
export class TrailLayer {
  private lines: Record<string, L.Polyline[]> = {};

  constructor(private readonly layer: L.LayerGroup) {}

  update(states: InterpolatedAircraft[], trailOf: (a: InterpolatedAircraft) => TrailPoint[]): void {
    const flying = new Set<string>();
    for (const a of states) {
      if (a.onGround) continue;
      flying.add(a.icao24);
      const points = trailOf(a);
      if (points.length < 2) continue;
      const parts = split(points);
      const lines = this.lines[a.icao24];
      if (lines) parts.forEach((part, i) => lines[i].setLatLngs(part));
      else this.lines[a.icao24] = parts.map((part, i) => this.line(part, i / (SEGMENTS - 1)));
    }
    for (const icao24 of Object.keys(this.lines)) if (!flying.has(icao24)) this.remove(icao24);
  }

  clear(): void { Object.keys(this.lines).forEach(icao24 => this.remove(icao24)); }

  /** `t`: 0 at the end of the trail, 1 at the aircraft. */
  private line(part: L.LatLngTuple[], t: number): L.Polyline {
    return L.polyline(part, {
      color: COLOUR, weight: WIDTH * (0.4 + 0.6 * t), opacity: OPACITY_MIN + t * (OPACITY_MAX - OPACITY_MIN),
      lineCap: 'round', lineJoin: 'round', interactive: false, pane: 'overlayPane',
    }).addTo(this.layer);
  }

  private remove(icao24: string): void {
    this.lines[icao24].forEach(line => this.layer.removeLayer(line));
    delete this.lines[icao24];
  }
}

/** Always the same number of parts, each starting where the one before ends. */
function split(points: TrailPoint[]): L.LatLngTuple[][] {
  return Array.from({ length: SEGMENTS }, (_, i) => {
    const from = Math.floor(i / SEGMENTS * points.length), to = Math.floor((i + 1) / SEGMENTS * points.length);
    const part = points.slice(from, to + 1).map(p => [p.lat, p.lon] as L.LatLngTuple);
    if (part.length >= 2) return part;
    const p = points[Math.min(to, points.length - 1)];
    return [[p.lat, p.lon], [p.lat, p.lon]];
  });
}
