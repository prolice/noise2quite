import * as L from 'leaflet';
import { HistoryPoint, HistoryTrack, altitudeFt } from '../../../core/models/history.models';
import { PASSAGES, TrackColour } from './track-history.service';
import { DeviationPoint, deviationHtml, deviationTip } from './deviation-points';
import { RETURN_SIGN, ReturnPoint, returnTip } from './land-return';
import { RouteCorridor } from '../../../core/models/route-check.models';

/** Colours of the altitudes, the lowest first: warm near the ground. */
export const ALTITUDE_BANDS = [
  { belowFt: 2_000,    label: '< 2,000 ft', colour: '#991b1b' },
  { belowFt: 4_000,    label: '2–4,000',    colour: '#ea580c' },
  { belowFt: 6_000,    label: '4–6,000',    colour: '#a16207' },
  { belowFt: 8_000,    label: '6–8,000',    colour: '#15803d' },
  { belowFt: 11_000,   label: '8–11,000',   colour: '#0e7490' },
  { belowFt: Infinity, label: '> 11,000',   colour: '#1e3a8a' },
];
const UNKNOWN = '#6b7280';
const PANE    = 'trackBundlePane';
/** Above the flights, and it takes the mouse: the places where a flight left its corridor. */
const POINTS  = 'trackDeviationPane';
const OUTSIDE = '#dc2626';
/** How close to a line a click must be (px). */
const REACH_PX = 7;

export const bandColour = (ft: number | null) => ft === null ? UNKNOWN : ALTITUDE_BANDS.find(b => ft < b.belowFt)!.colour;

/** The track cut where its altitude changes of colour. Each part starts where the one before ends. */
export function altitudeParts(track: HistoryTrack): { colour: string; line: L.LatLngTuple[] }[] {
  const parts: { colour: string; line: L.LatLngTuple[] }[] = [];
  for (const p of track.points) {
    const colour = bandColour(altitudeFt(p));
    const here: L.LatLngTuple = [p[1], p[2]];
    const last = parts.at(-1);
    if (last?.colour === colour) { last.line.push(here); continue; }
    last?.line.push(here);
    parts.push({ colour, line: [here] });
  }
  return parts;
}

/** From the stand to the first position, and from the last one to the stand: dashed, nobody recorded them. */
export function estimated(track: HistoryTrack): L.LatLngTuple[][] {
  const line = (points: HistoryPoint[]) => points.map(p => [p[1], p[2]] as L.LatLngTuple);
  return [
    track.before.length ? line([...track.before, track.points[0]]) : [],
    track.after.length  ? line([track.points[track.points.length - 1], ...track.after]) : [],
  ].filter(l => l.length);
}

/** Draws whole flights on a canvas of their own, below the markers, and tells which ones are under a point. */
export class TrackBundleLayer {
  private readonly renderer: L.Canvas;
  private readonly bundle: L.LayerGroup;
  private readonly front: L.LayerGroup;
  private readonly points: L.LayerGroup;
  private readonly returns: L.LayerGroup;
  /** One line per flight, used to find it under the mouse. */
  private lines = new Map<string, L.Polyline>();
  private spot?: L.CircleMarker;

  constructor(private readonly map: L.Map) {
    const pane = map.getPane(PANE) ?? map.createPane(PANE);
    pane.style.zIndex        = '420';
    pane.style.pointerEvents = 'none';   // the map itself receives the clicks
    this.renderer = L.canvas({ pane: PANE, padding: 0.3 });
    this.bundle   = L.layerGroup().addTo(map);
    this.front    = L.layerGroup().addTo(map);
    (map.getPane(POINTS) ?? map.createPane(POINTS)).style.zIndex = '425';
    this.points   = L.layerGroup().addTo(map);
    this.returns  = L.layerGroup().addTo(map);
  }

  /**
   * Where flights left their corridor: the stretch flown outside in red, a red point where the wall, the floor or the
   * ceiling was gone through (a dashed ring when the record starts outside), a ring where the flight came back inside. A point says more under the mouse and when clicked.
   */
  mark(points: readonly DeviationPoint[], timezone: string, corridorOf: (route: string) => RouteCorridor | undefined = () => undefined): void {
    this.points.clearLayers();
    for (const p of points) {
      this.points.addLayer(L.polyline(p.line, { pane: POINTS, interactive: false, color: '#ffffff', weight: 6, opacity: 0.9 }));
      this.points.addLayer(L.polyline(p.line, { pane: POINTS, interactive: false, color: OUTSIDE, weight: 3, opacity: 1 }));
      if (p.exit) this.points.addLayer(L.circleMarker([p.exit.lat, p.exit.lon], { pane: POINTS, interactive: false, radius: 5, color: OUTSIDE, weight: 2.5, fillColor: '#ffffff', fillOpacity: 1 }));
      const entry = L.circleMarker([p.entry.lat, p.entry.lon], { pane: POINTS, radius: 7.5, color: p.entry.exact ? '#ffffff' : OUTSIDE, weight: p.entry.exact ? 2.5 : 3, fillColor: p.entry.exact ? OUTSIDE : '#ffffff', fillOpacity: 1, dashArray: p.entry.exact ? undefined : '3 3', className: 'dev-point', bubblingMouseEvents: false })
        .bindTooltip(deviationTip(p, timezone), { direction: 'top', offset: [0, -8], className: 'aero-tip' })
        .bindPopup(deviationHtml(p, timezone), { className: 'dev-popup', minWidth: 300, maxWidth: 300, autoPanPaddingTopLeft: [24, 76], autoPanPaddingBottomRight: [24, 24], offset: [0, -6] });
      // While its window is open, the corridor of its route is drawn: the point is on its wall, whatever layers the map shows.
      let walls: L.Layer | null = null;
      entry.on('popupopen', () => {
        entry.closeTooltip();
        const c = p.check.route ? corridorOf(p.check.route) : undefined;
        if (c) walls = L.layerGroup([
          L.polygon(c.ring, { pane: PANE, interactive: false, color: '#0f172a', weight: 2, opacity: 0.9, fillColor: '#0f172a', fillOpacity: 0.08 }),
          L.polyline(c.axis, { pane: PANE, interactive: false, color: '#0f172a', weight: 1.5, opacity: 0.8, dashArray: '6 5' }),
        ]).addTo(this.points);
      });
      entry.on('popupclose', () => { if (walls) this.points.removeLayer(walls); walls = null; });
      this.points.addLayer(entry);
    }
  }

  /** Where departures came back over land: a sign for the low ones, a small point for the others. A click opens the flight. */
  markReturns(points: readonly ReturnPoint[], timezone: string, pick: (id: string, at: L.LatLng) => void): void {
    this.returns.clearLayers();
    for (const p of points) {
      const low = p.back.status === 'Below', size = low ? 22 : 14;
      const mark = L.marker([p.lat, p.lon], { pane: POINTS, zIndexOffset: low ? 1000 : 0,
        icon: L.divIcon({ className: `sea-point sea-point--${p.back.status.toLowerCase()}`, iconSize: [size, size], html: RETURN_SIGN[p.back.status] }) })
        .bindTooltip(returnTip(p, timezone), { direction: 'top', offset: [0, -size / 2], className: 'aero-tip sea-tip' });
      mark.on('click', () => pick(p.track.id, mark.getLatLng()));
      this.returns.addLayer(mark);
      mark.getElement()?.setAttribute('aria-label', returnTip(p, timezone).textContent ?? '');
    }
  }

  /** @param colourOf The colour of a flight when they are not coloured by kind nor by altitude. */
  draw(tracks: readonly HistoryTrack[], colourBy: TrackColour, faded: boolean, kept: ReadonlySet<string> = new Set(), colourOf: (id: string) => string = () => UNKNOWN): void {
    this.bundle.clearLayers();
    this.lines.clear();
    // The kept ones last: above the others.
    for (const track of [...tracks].sort((a, b) => +kept.has(a.id) - +kept.has(b.id))) {
      const mine = kept.has(track.id), opacity = mine ? 0.95 : faded ? 0.2 : 0.5, weight = mine ? 3 : 1.5;
      const byAltitude = colourBy === 'altitude';
      const own = colourBy === 'verdict' ? colourOf(track.id) : PASSAGES[track.kind].colour;
      const line = this.line(track.points.map(p => [p[1], p[2]]), own, weight, byAltitude ? 0 : opacity);
      this.lines.set(track.id, line);
      this.bundle.addLayer(line);
      for (const end of estimated(track)) this.bundle.addLayer(this.line(end, byAltitude ? UNKNOWN : own, 1, opacity * 0.6, '3 4'));
      if (byAltitude)
        for (const part of altitudeParts(track)) this.bundle.addLayer(this.line(part.line, part.colour, weight, opacity));
    }
  }

  /** The selected flight, or the one under the mouse, above the others. */
  highlight(track: HistoryTrack | null, colourBy: TrackColour, colourOf: (id: string) => string = () => UNKNOWN): void {
    this.front.clearLayers();
    if (!track) return;
    const own = colourBy === 'verdict' ? colourOf(track.id) : PASSAGES[track.kind].colour;
    this.front.addLayer(this.line(track.points.map(p => [p[1], p[2]]), '#ffffff', 8, 0.9));
    for (const end of estimated(track)) {
      this.front.addLayer(this.line(end, '#ffffff', 6, 0.9));
      this.front.addLayer(this.line(end, colourBy === 'altitude' ? UNKNOWN : own, 3, 1, '6 6'));
    }
    const parts = colourBy === 'altitude' ? altitudeParts(track)
      : [{ colour: own, line: track.points.map(p => [p[1], p[2]] as L.LatLngTuple) }];
    for (const part of parts) this.front.addLayer(this.line(part.line, part.colour, 4, 1));
  }

  /** The place of the selected flight that its window tells about. */
  point(at: L.LatLngExpression | null): void {
    this.spot?.remove();
    this.spot = at ? L.circleMarker(at, { pane: POINTS, interactive: false, radius: 6, color: '#ffffff', weight: 2.5, fillColor: '#0f172a', fillOpacity: 1 }).addTo(this.map) : undefined;
  }

  /** Flights under this point, the closest first. */
  at(point: L.LatLng): string[] {
    const here = this.map.latLngToLayerPoint(point);
    const hits: { id: string; distance: number }[] = [];
    for (const [id, line] of this.lines) {
      const distance = (line.closestLayerPoint(here) as (L.Point & { distance: number }) | null)?.distance ?? Infinity;
      if (distance <= REACH_PX) hits.push({ id, distance });
    }
    return hits.sort((a, b) => a.distance - b.distance).map(h => h.id);
  }

  remove(): void {
    this.bundle.remove();
    this.front.remove();
    this.points.remove();
    this.returns.remove();
    this.spot?.remove();
    this.renderer.remove();
  }

  private line(points: L.LatLngTuple[], color: string, weight: number, opacity: number, dashArray?: string): L.Polyline {
    return L.polyline(points, { renderer: this.renderer, pane: PANE, interactive: false, color, weight, opacity, dashArray });
  }
}
