import * as L from 'leaflet';
import { paneOf } from '../map/services/map-panes';
import { NoiseForecast, RunwayPlace } from '../../core/models/forecast.models';
import { ForecastBlock, ForecastDay } from '../../core/models/forecast.models';
import { LEVEL_COLOURS } from './forecast-scene.component';

const PANE = 'forecastPane', KM_LAT = 111.2;

/** The hour of the forecast on the map: a halo on each station, the runway in use, and the wind that blows over it all. */
export class ForecastMapLayer {
  private readonly halos = new Map<string, L.Marker>();
  private runway?: L.LayerGroup;
  private readonly canvas = L.DomUtil.create('canvas', 'fc-wind');
  private readonly still  = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private readonly grains = Array.from({ length: 170 }, () => ({ x: Math.random(), y: Math.random(), age: Math.random() }));
  private wind: { x: number; y: number } | null = null;
  private frame = 0;
  private before = 0;

  constructor(private readonly map: L.Map, private readonly chosen: (id: string) => void) {
    paneOf(map, PANE, true);
    Object.assign(this.canvas.style, { position: 'absolute', left: '0', top: '0' });
    paneOf(map, 'forecastWind').appendChild(this.canvas);
    map.getContainer().classList.add('has-forecast');
    if (!this.still) this.frame = requestAnimationFrame(this.blow);
  }

  show(f: NoiseForecast, day: ForecastDay, index: number, station: string | null): void {
    const block = day.blocks[index];
    for (const [id, m] of this.halos) if (!f.stations.some(s => s.id === id)) { m.remove(); this.halos.delete(id); }
    for (const s of f.stations) {
      const c = day.stations[s.id]?.[index];
      let halo = this.halos.get(s.id);
      if (!halo) {
        const element = document.createElement('div');
        element.className = 'fc-halo';
        element.append(document.createElement('i'), document.createElement('b'));
        halo = L.marker([s.lat, s.lon], { pane: PANE, keyboard: false, icon: L.divIcon({ className: '', html: element, iconSize: [0, 0] }) }).on('click', () => this.chosen(s.id)).addTo(this.map);
        this.halos.set(s.id, halo);
      }
      const e = halo.getElement()?.firstElementChild as HTMLElement | null | undefined;
      if (!e) continue;
      e.style.setProperty('--size', `${34 + 11 * Math.sqrt(c?.passes ?? 0)}px`);
      e.style.setProperty('--tone', c?.level ? LEVEL_COLOURS[c.level] : '#94a3b8');
      e.classList.toggle('is-mine', s.id === station);
      e.classList.toggle('is-calm', !c?.passes);
      e.lastElementChild!.textContent = c ? String(c.passes ?? '?') : '';
    }
    this.drawRunway(f.runway, block);
    const kt = block?.windKt ?? 0, from = (block?.windFromDeg ?? 0) * Math.PI / 180;
    this.wind = kt ? { x: -Math.sin(from) * kt, y: Math.cos(from) * kt } : null;
  }

  /** The axis flown, in the direction of the aircraft. */
  private drawRunway(r: RunwayPlace, block: ForecastBlock | undefined): void {
    this.runway?.remove();
    this.runway = undefined;
    if (!block?.runway) return;
    const towards = (block.runway === r.name ? r.bearing : r.bearing + 180) * Math.PI / 180;
    const at = (km: number, side = 0): L.LatLngTuple => [r.lat + (Math.cos(towards) * km - Math.sin(towards) * side) / KM_LAT, r.lon + (Math.sin(towards) * km + Math.cos(towards) * side) / (KM_LAT * Math.cos(r.lat * Math.PI / 180))];
    const style: L.PolylineOptions = { pane: PANE, interactive: false, color: '#1d4ed8', weight: 5, opacity: .75, className: 'fc-axis' };
    this.runway = L.layerGroup([L.polyline([at(-9), at(9)], { ...style, dashArray: '2 16' }), L.polyline([at(8, -.7), at(9.4), at(8, .7)], { ...style, className: '' })]).addTo(this.map);
  }

  private readonly blow = (ms: number) => {
    this.frame = requestAnimationFrame(this.blow);
    const size = this.map.getSize(), ratio = Math.min(2, devicePixelRatio), dt = Math.min(.05, (ms - this.before) / 1000);
    this.before = ms;
    if (this.canvas.width !== size.x * ratio || this.canvas.height !== size.y * ratio) {
      [this.canvas.width, this.canvas.height] = [size.x * ratio, size.y * ratio];
      [this.canvas.style.width, this.canvas.style.height] = [`${size.x}px`, `${size.y}px`];
    }
    L.DomUtil.setPosition(this.canvas, this.map.containerPointToLayerPoint([0, 0]));   // the wind stays when the map moves
    const g = this.canvas.getContext('2d')!;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    // What was drawn fades: each grain leaves a trail.
    g.globalCompositeOperation = 'destination-in';
    g.fillStyle = 'rgba(0, 0, 0, .93)';
    g.fillRect(0, 0, size.x, size.y);
    g.globalCompositeOperation = 'source-over';
    if (!this.wind) return;
    g.strokeStyle = 'rgba(29, 78, 216, .5)';
    g.lineWidth   = 1.6;
    g.beginPath();
    for (const p of this.grains) {
      const x = p.x * size.x, y = p.y * size.y, dx = this.wind.x * 9 * dt, dy = this.wind.y * 9 * dt;
      g.moveTo(x, y); g.lineTo(x + dx, y + dy);
      p.x += dx / size.x; p.y += dy / size.y; p.age += dt / 4;
      if (p.age > 1 || p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) Object.assign(p, { x: Math.random(), y: Math.random(), age: 0 });
    }
    g.stroke();
  };

  remove(): void {
    this.map.getContainer().classList.remove('has-forecast');
    cancelAnimationFrame(this.frame);
    this.canvas.remove();
    this.runway?.remove();
    for (const m of this.halos.values()) m.remove();
    this.halos.clear();
  }
}
