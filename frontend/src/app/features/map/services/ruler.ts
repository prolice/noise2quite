import * as L from 'leaflet';
import { bearingDeg, haversineM } from '../../../core/geo/geo';
import { distanceText } from './distance';
import { paneOf } from './map-panes';

const PANE = 'measurePane';
const COLOUR = '#be185d';
/** A click this close to the last point is the second one of a double click (px). */
const SAME_PX = 6;
/** What is over the map and takes its own clicks. */
const MAP_PARTS = '.leaflet-pane, .leaflet-control-container, canvas';

export interface Leg { m: number; deg: number }

/**
 * Measures on the flat map: one click per point, a double click or Enter to end, Backspace takes the last point back, Escape ends.
 * While it measures, the clicks are its own: the map hears none, so that no window closes and no flight is chosen.
 */
export class Ruler {
  private readonly drawn: L.LayerGroup;
  private points: L.LatLng[] = [];
  private pointer: L.LatLng | null = null;
  private pressed: { x: number; y: number } | null = null;
  private on = false;

  /** @param changed the legs so far, and whether it still takes points. */
  constructor(private readonly map: L.Map, private readonly changed: (legs: Leg[], points: number, measuring: boolean) => void) {
    paneOf(map, PANE);
    this.drawn = L.layerGroup().addTo(map);
  }

  /** Forgets what was measured, and waits for a first point. */
  start(): void {
    this.points = [];
    if (!this.on) {
      this.on = true;
      const area = this.map.getContainer();
      area.classList.add('is-drawing');
      area.addEventListener('pointerdown', this.onDown, true);
      area.addEventListener('click', this.onClick, true);
      area.addEventListener('dblclick', this.onDouble, true);
      this.map.on('mousemove', this.onMove);
      window.addEventListener('keydown', this.onKey, true);
    }
    this.show();
  }

  /** What is measured stays on the map. */
  end(): void {
    if (!this.on) return;
    this.on = false;
    this.pointer = null;
    const area = this.map.getContainer();
    area.classList.remove('is-drawing');
    area.removeEventListener('pointerdown', this.onDown, true);
    area.removeEventListener('click', this.onClick, true);
    area.removeEventListener('dblclick', this.onDouble, true);
    this.map.off('mousemove', this.onMove);
    window.removeEventListener('keydown', this.onKey, true);
    this.show();
  }

  undo(): void { this.points.pop(); this.show(); }
  remove(): void { this.end(); this.drawn.remove(); }

  /** On the map itself, not in a window over it. */
  private mine(e: Event): boolean {
    const area = this.map.getContainer(), target = e.target as Element;
    if (target === area) return true;
    if (target.closest('.leaflet-control, .leaflet-popup')) return false;
    let top: Element | null = target;
    while (top && top.parentElement !== area) top = top.parentElement;
    return !!top?.matches(MAP_PARTS);
  }

  private readonly onDown = (e: PointerEvent) => { this.pressed = { x: e.clientX, y: e.clientY }; };

  private readonly onClick = (e: MouseEvent) => {
    if (!this.mine(e)) return;
    e.stopPropagation();
    // The map was moved.
    if (this.pressed && Math.hypot(e.clientX - this.pressed.x, e.clientY - this.pressed.y) > SAME_PX) return;
    const at = this.map.mouseEventToLatLng(e), last = this.points.at(-1);
    if (last && this.map.latLngToLayerPoint(last).distanceTo(this.map.latLngToLayerPoint(at)) <= SAME_PX) return;
    this.points.push(at);
    this.show();
  };

  private readonly onDouble = (e: MouseEvent) => {
    if (!this.mine(e)) return;
    e.stopPropagation();
    if (this.points.length > 1) this.end();
  };

  private readonly onMove = (e: L.LeafletMouseEvent) => { this.pointer = e.latlng; this.draw(); };

  private readonly onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).matches?.('input, textarea, select')) return;
    if (e.key === 'Escape') this.end();
    else if (e.key === 'Enter' && !(e.target as HTMLElement).matches?.('button, a') && this.points.length > 1) this.end();
    else if (e.key === 'Backspace') this.undo();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  private show(): void {
    this.draw();
    this.changed(this.points.slice(1).map((p, i) => leg(this.points[i], p)), this.points.length, this.on);
  }

  private draw(): void {
    this.drawn.clearLayers();
    if (!this.points.length) return;
    const style: L.PolylineOptions = { pane: PANE, interactive: false, color: COLOUR, weight: 3, opacity: .95 };
    this.drawn.addLayer(L.polyline(this.points, style));
    const label = (at: L.LatLng, text: string) => this.drawn.addLayer(L.circleMarker(at, { ...style, radius: 0, opacity: 0 }).bindTooltip(text, { permanent: true, direction: 'top', className: 'zone-label measure-label' }));
    const middle = (a: L.LatLng, b: L.LatLng) => this.map.layerPointToLatLng(this.map.latLngToLayerPoint(a).add(this.map.latLngToLayerPoint(b)).divideBy(2));
    this.points.slice(1).forEach((p, i) => label(middle(this.points[i], p), distanceText(leg(this.points[i], p).m)));
    const last = this.points.at(-1)!;
    if (this.on && this.pointer && !this.pointer.equals(last)) {
      this.drawn.addLayer(L.polyline([last, this.pointer], { ...style, weight: 2, dashArray: '5 5' }));
      label(this.pointer, distanceText(leg(last, this.pointer).m));
    }
    for (const p of this.points) this.drawn.addLayer(L.circleMarker(p, { ...style, radius: 5, weight: 2, fillColor: '#fff', fillOpacity: 1 }));
  }
}

const leg = (a: L.LatLng, b: L.LatLng): Leg => ({ m: haversineM(a.lat, a.lng, b.lat, b.lng), deg: bearingDeg(a.lat, a.lng, b.lat, b.lng) });
