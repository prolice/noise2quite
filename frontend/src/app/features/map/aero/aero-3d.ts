import type { GeoJSONSource, Map as MapLibre } from 'maplibre-gl';
import { AeroData, AeroLayer } from '../../../core/models/aero.models';
import { NM, ahead, localizerBeam, rounded, runwayOutline } from './aero-geometry';
import { fixSymbol, navaidSymbol } from './aero-symbols';

type Position = [number, number];
interface Piece { type: 'Feature'; properties: { kind: string; dashed: boolean }; geometry: { type: 'LineString'; coordinates: Position[] } | { type: 'Polygon'; coordinates: Position[][] } }
export interface AeroView { shown: (layer: AeroLayer) => boolean; runway: string | null; names: boolean; strength: number }

const SOURCE = 'aero';
/** Light inks with a dark edge: they read on the landscape by day and by night. */
export const AERO_3D_COLOURS: Record<string, string> = { sid: '#5eead4', star: '#fbbf24', app: '#c4b5fd', ctr: '#93c5fd', tma: '#f0abfc', axis: '#e6efff', beam: '#e6efff' };
const colour = ['match', ['get', 'kind'], ...Object.entries(AERO_3D_COLOURS).flat(), '#e6efff'] as unknown as string;
const lonLat = (p: readonly [number, number]): Position => [p[1], p[0]];

/** What the 3D view lays on the ground, from the same data and the same choices as the flat map. */
export function aeroPieces(d: AeroData, view: AeroView): Piece[] {
  const line = (kind: string, path: readonly (readonly [number, number])[], dashed = false): Piece =>
    ({ type: 'Feature', properties: { kind, dashed }, geometry: { type: 'LineString', coordinates: path.map(lonLat) } });
  const area = (kind: string, ring: readonly (readonly [number, number])[]): Piece =>
    ({ type: 'Feature', properties: { kind, dashed: false }, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]].map(lonLat)] } });
  const pieces: Piece[] = [];
  if (view.shown('airspace')) for (const a of d.airspaces) pieces.push(line(a.kind === 'CTR' ? 'ctr' : 'tma', [...a.ring, a.ring[0]], true));
  for (const r of d.runways) {
    const [a, b] = r.ends;
    if (view.shown('runways')) {
      const [from, to] = r.pavement ?? [[a.lat, a.lon], [b.lat, b.lon]];
      pieces.push(area('runway', runwayOutline(from, to, Math.max(r.widthM ?? 0, 45))));
      for (const [end, other] of [[a, b], [b, a]] as const) pieces.push(line('axis', [[end.lat, end.lon], ahead(end.lat, end.lon, other.bearing, 10 * NM)], true));
    }
    if (view.shown('navaids')) for (const end of r.ends) if (end.ils) {
      const beam = localizerBeam([end.lat, end.lon], end.bearing);
      pieces.push(line('beam', [...beam.outline, beam.outline[0]]), area('beam-half', beam.half));
    }
  }
  for (const p of d.procedures) {
    const layer: AeroLayer = p.kind === 'SID' ? 'sid' : p.kind === 'STAR' ? 'star' : 'approach';
    if (!view.shown(layer) || view.runway && p.runway && p.runway !== view.runway) continue;
    pieces.push(line(p.kind === 'APP' ? 'app' : layer, rounded(p.path), !!p.approximate));
  }
  return pieces;
}

/** A beacon or a point: its owner puts it where the place is on the screen, at each picture. */
export interface AeroMark { el: HTMLElement; lat: number; lon: number }

/** The layers of the airport in the 3D view: lines and surfaces follow the relief, beacons and points stand on it. */
export class Aero3d {
  marks: AeroMark[] = [];

  /** before: the layer of the aircraft, which stay above. box: where the signs go, over the map. */
  constructor(private readonly map: MapLibre, before: string, private readonly box: HTMLElement, credit: string) {
    map.addSource(SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, attribution: credit });
    const lines = ['==', ['geometry-type'], 'LineString'], dashed = ['get', 'dashed'], routes = ['in', ['get', 'kind'], ['literal', ['sid', 'star', 'app']]];
    const width = ['case', routes, 2.6, 1.4];
    const add = (id: string, type: 'fill' | 'line', filter: unknown, paint: Record<string, unknown>) =>
      map.addLayer({ id, type, source: SOURCE, filter, paint, layout: type === 'line' ? { 'line-cap': 'round', 'line-join': 'round' } : {} } as never, before);
    add('aero-runway', 'fill', ['==', ['get', 'kind'], 'runway'], { 'fill-color': '#e2e8f0', 'fill-outline-color': '#0f172a' });
    add('aero-beam', 'fill', ['==', ['get', 'kind'], 'beam-half'], { 'fill-color': '#e6efff', 'fill-opacity': 0.22 });
    add('aero-edge', 'line', ['all', lines, routes], { 'line-color': 'rgba(8, 15, 35, .75)', 'line-width': 5.5 });
    add('aero-line', 'line', ['all', lines, ['!', dashed]], { 'line-color': colour, 'line-width': width });
    add('aero-dash', 'line', ['all', lines, dashed], { 'line-color': colour, 'line-width': width, 'line-dasharray': [3, 2.2] });
  }

  show(d: AeroData | null, view: AeroView): void {
    (this.map.getSource(SOURCE) as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: d ? aeroPieces(d, view) : [] } as never);
    for (const [id, property, full] of [['aero-runway', 'fill-opacity', 0.9], ['aero-edge', 'line-opacity', 1], ['aero-line', 'line-opacity', 1], ['aero-dash', 'line-opacity', 1]] as const)
      this.map.setPaintProperty(id, property, full * view.strength);
    this.remove();
    if (!d) return;
    const mark = (at: Position, layer: 'navaids' | 'fixes', symbol: string, name: string, title: string) => {
      const el = document.createElement('div');
      el.className = `aero-3d aero-mark aero-mark--${layer}`;
      el.style.opacity = String(view.strength);
      el.title = title;
      el.innerHTML = symbol;   // drawn by this site
      if (view.names) el.appendChild(Object.assign(document.createElement('span'), { className: 'aero-mark__name', textContent: name }));
      el.style.display = 'none';   // until it is placed
      this.box.append(el);
      this.marks.push({ el, lat: at[1], lon: at[0] });
    };
    if (view.shown('fixes')) for (const f of d.fixes) mark([f.lon, f.lat], 'fixes', fixSymbol(f.role, f.flyOver, 16), f.id, f.id);
    if (view.shown('navaids')) for (const n of d.navaids) mark([n.lon, n.lat], 'navaids', navaidSymbol(n.kind, 24), n.id, `${n.id} · ${n.name}${n.frequency ? ' · ' + n.frequency : ''}`);
  }

  /** The map itself is removed by its owner. */
  remove(): void { this.marks.forEach(m => m.el.remove()); this.marks = []; }
}
