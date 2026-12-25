import { tenth, tr } from '../../../core/i18n/i18n';
import * as L from 'leaflet';
import { LatLon, Zone, ZoneShape } from './track-selection.service';

const PANE = 'zonePane';
const COLOUR = '#7c3aed';
/** Below this, the mouse has not moved: it was a click (px). */
const MOVED_PX = 6;
/** This close to the first corner, a click closes the zone (px). */
const CLOSE_PX = 12;
/** Sides of what stands for a circle: at most 0.2 % inside it. */
const CIRCLE_SIDES = 48;

/** Opposite corner of a square, on the side of the pointer. */
export function squareCorner(from: L.Point, to: L.Point): L.Point {
  const side = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
  return L.point(from.x + side * (to.x < from.x ? -1 : 1), from.y + side * (to.y < from.y ? -1 : 1));
}

export function circleCorners(centre: L.Point, edge: L.Point): L.Point[] {
  const r = centre.distanceTo(edge);
  return Array.from({ length: CIRCLE_SIDES }, (_, i) => i / CIRCLE_SIDES * 2 * Math.PI).map(a => L.point(centre.x + r * Math.sin(a), centre.y - r * Math.cos(a)));
}

/**
 * Draws zones on the map. Rectangle and square: hold and drag, or click two corners. Circle: the same
 * from its centre to its edge. Polygon: one
 * click per corner, then the first one again, a double click or Enter. Backspace takes the last
 * corner back, Escape gives up.
 */
export class ZoneDraw {
  private readonly shown: L.LayerGroup;
  private readonly sketch: L.LayerGroup;
  private shape: ZoneShape | null = null;
  private corners: L.LatLng[] = [];
  private pointer: L.LatLng | null = null;
  /** The button went down on the map, not in a window above it. */
  private pressed = false;

  constructor(private readonly map: L.Map, private readonly done: (shape: ZoneShape, corners: LatLon[]) => void, private readonly stopped: () => void) {
    const pane = map.getPane(PANE) ?? map.createPane(PANE);
    pane.style.zIndex        = '415';     // below the flights
    pane.style.pointerEvents = 'none';
    this.shown  = L.layerGroup().addTo(map);
    this.sketch = L.layerGroup().addTo(map);
  }

  get points(): number { return this.corners.length; }

  show(zones: readonly Zone[]): void {
    this.shown.clearLayers();
    zones.forEach((z, i) => this.shown.addLayer(L.polygon(z.corners, this.style(z.avoid ? '#b91c1c' : COLOUR, z.avoid ? '6 5' : undefined))
      .bindTooltip(z.avoid ? tr('Not {0}', i + 1) : String(i + 1), { permanent: true, direction: 'center', className: 'zone-label' })));
  }

  start(shape: ZoneShape): void {
    this.stop();
    this.shape = shape;
    this.map.dragging.disable();
    this.map.doubleClickZoom.disable();
    this.map.getContainer().classList.add('is-drawing');
    this.map.on('mousedown', this.onDown).on('mousemove', this.onMove).on('mouseup', this.onUp).on('dblclick', this.finishPolygon);
    window.addEventListener('keydown', this.onKey, true);
  }

  stop(): void {
    if (!this.shape) return;
    this.shape   = null;
    this.corners = [];
    this.pointer = null;
    this.pressed = false;
    this.sketch.clearLayers();
    this.map.dragging.enable();
    this.map.doubleClickZoom.enable();
    this.map.getContainer().classList.remove('is-drawing');
    this.map.off('mousedown', this.onDown).off('mousemove', this.onMove).off('mouseup', this.onUp).off('dblclick', this.finishPolygon);
    window.removeEventListener('keydown', this.onKey, true);
  }

  remove(): void { this.stop(); this.shown.remove(); this.sketch.remove(); }

  private readonly onDown = (e: L.LeafletMouseEvent) => {
    this.pressed = true;
    e.originalEvent?.preventDefault();   // else the drag selects the text of the windows
    if (this.shape !== 'polygon' && !this.corners.length) this.corners = [e.latlng];
    this.pointer = e.latlng;
  };

  private readonly onMove = (e: L.LeafletMouseEvent) => { this.pointer = e.latlng; this.redraw(); };

  private readonly onUp = (e: L.LeafletMouseEvent) => {
    if (!this.pressed) return;
    this.pressed = false;
    this.pointer = e.latlng;
    if (this.shape !== 'polygon') {
      if (this.corners.length && this.apart(this.corners[0], e.latlng) > MOVED_PX) this.end(this.box());
      return;
    }
    if (this.corners.length > 2 && this.apart(this.corners[0], e.latlng) <= CLOSE_PX) return this.finishPolygon();
    // The second click of a double click is not another corner.
    if (!this.corners.length || this.apart(this.corners.at(-1)!, e.latlng) > MOVED_PX) this.corners.push(e.latlng);
    this.redraw();
  };

  readonly finishPolygon = (): void => { if (this.shape === 'polygon' && this.corners.length > 2) this.end(this.corners); };

  private readonly onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).matches?.('input, textarea, select')) return;
    if (e.key === 'Escape') { this.stop(); this.stopped(); }
    else if (e.key === 'Enter') this.finishPolygon();
    else if (e.key === 'Backspace') { this.corners.pop(); this.redraw(); }
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  private end(corners: L.LatLng[]): void {
    const shape = this.shape!, zone = corners.map(c => [c.lat, c.lng] as LatLon);
    this.stop();
    // The click that ends the drawing comes after this event: it must not choose a flight.
    setTimeout(() => { if (!this.shape) this.stopped(); }, 60);
    this.done(shape, zone);
  }

  private box(): L.LatLng[] {
    const a = this.map.latLngToLayerPoint(this.corners[0]);
    let b = this.map.latLngToLayerPoint(this.pointer!);
    if (this.shape === 'square') b = squareCorner(a, b);
    return (this.shape === 'circle' ? circleCorners(a, b) : [a, L.point(b.x, a.y), b, L.point(a.x, b.y)]).map(p => this.map.layerPointToLatLng(p));
  }

  private apart(a: L.LatLng, b: L.LatLng): number { return this.map.latLngToLayerPoint(a).distanceTo(this.map.latLngToLayerPoint(b)); }

  private redraw(): void {
    this.sketch.clearLayers();
    if (!this.corners.length || !this.pointer) return;
    const line = this.shape === 'polygon' ? [...this.corners, this.pointer] : this.box();
    this.sketch.addLayer(L.polygon(line, this.style(COLOUR, '5 4')));
    if (this.shape === 'circle')
      this.sketch.addLayer(L.circleMarker(this.corners[0], { ...this.style(COLOUR), radius: 3, fillOpacity: 1 })
        .bindTooltip(`${tenth(this.map.distance(this.corners[0], this.pointer) / 1000)} km`, { permanent: true, direction: 'top', className: 'zone-label' }));
    if (this.shape === 'polygon')
      this.corners.forEach((c, i) => this.sketch.addLayer(L.circleMarker(c, { ...this.style(COLOUR), radius: i ? 4 : 6, fillColor: '#fff', fillOpacity: 1 })));
  }

  private style(color: string, dashArray?: string): L.PolylineOptions {
    return { pane: PANE, interactive: false, color, weight: 2, opacity: 0.95, fillColor: color, fillOpacity: 0.12, dashArray };
  }
}
