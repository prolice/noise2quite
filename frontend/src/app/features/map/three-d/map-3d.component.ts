import {
  AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, OnDestroy, ViewChild, ViewEncapsulation, effect, inject, output, signal, untracked,
} from '@angular/core';
import * as L from 'leaflet';
import * as ml from 'maplibre-gl';
import { Subscription } from 'rxjs';
import { NoiseMeasurementFeature } from '../../../core/models/geo-json.models';
import { HistoryTrack, PassageKind } from '../../../core/models/history.models';
import { AirportService } from '../../../core/services/airport.service';
import { labelLines } from '../components/map/aircraft-label';
import { TRAFFIC_KINDS, isAircraft } from '../components/map/traffic-icon';
import { InterpolatedAircraft } from '../services/aircraft-interpolation.service';
import { MapDataService } from '../services/map-data.service';
import { MapFrame, MapSceneService } from '../services/map-scene.service';
import { NOISE_COLOURS, noiseCategory } from '../services/noise-level';
import { NoiseTickService } from '../services/noise-tick.service';
import { ReplayService } from '../services/replay.service';
import { TrackHistoryService } from '../services/track-history.service';
import { CITY, LOOKS, Light, TRAFFIC_CREDIT, cityLights, lightMap, mapStyle } from './basemap-3d';
import { FlightPath } from './flight-path';
import { Ground } from './ground';
import { LocalFrame } from './local-frame';
import { Pose, Scene3d, TRAIL_S, Trail } from './scene-3d';

const FEET = 3.28084, KNOTS = 1.94384;
/** The figures of a window are read, not watched. */
const TELL_EVERY_MS = 200;
/** Like on the flat map, but brighter: they are lights. */
export const TRAIL_COLOURS: Record<PassageKind, string> = { Arrival: '#ff8a3d', Departure: '#4c9dff', Overflight: '#c9d4ee', Local: '#e879f9' };
const LIVE_TRAIL = '#60a5fa', NO_LEVEL = '#4b5563';

type Choice = 'trails' | 'buildings' | 'labels';
interface Station { feature: NoiseMeasurementFeature; x: number; y: number; z: number; label: HTMLButtonElement; }
interface AircraftCard {
  name: string; about: string; altitude: string; speed: string; climb: string;
  /** The station where it is the loudest now. */
  heard: { level: number; colour: string; station: string } | null;
  profile: { line: string; x: number; y: number; colour: string } | null;
}
interface StationCard { name: string; own: boolean; level: number | null; colour: string; aircraft: number; }

/**
 * The map in 3D: relief, photos, buildings, and above them the same aircraft and levels as the flat map,
 * at the same moment ({@link MapSceneService}). Loaded only when somebody asks for it.
 */
@Component({
  selector: 'app-map-3d',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,   // MapLibre and the labels build their own elements
  templateUrl: './map-3d.component.html',
  styleUrl: './map-3d.component.scss',
})
export class Map3dComponent implements AfterViewInit, OnDestroy {
  @ViewChild('stage')  private stage!: ElementRef<HTMLElement>;
  @ViewChild('labels') private labelBox!: ElementRef<HTMLElement>;
  readonly leave = output<void>();

  private readonly host    = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly source  = inject(MapSceneService);
  private readonly replay  = inject(ReplayService);
  private readonly history = inject(TrackHistoryService);
  private readonly noise   = inject(NoiseTickService);
  private readonly points  = inject(MapDataService);
  private readonly airport = inject(AirportService);

  readonly loading = signal(true);
  readonly problem = signal<string | null>(null);
  readonly light   = signal<Light>('day');
  readonly lights: { id: Light; label: string }[] = [{ id: 'day', label: 'Day' }, { id: 'dusk', label: 'Dusk' }, { id: 'night', label: 'Night' }];
  readonly shown   = signal<Record<Choice, boolean>>({ trails: true, buildings: true, labels: true });
  readonly choices: { id: Choice; label: string }[] =
    [{ id: 'trails', label: 'Light trails' }, { id: 'buildings', label: '3D buildings' }, { id: 'labels', label: 'Labels' }];
  readonly card    = signal<AircraftCard | null>(null);
  readonly station = signal<StationCard | null>(null);
  readonly roomy   = window.innerWidth > 900;

  private map?: ml.Map;
  private readonly scene = new Scene3d();
  private frame  = new LocalFrame(0, 0);
  private ground = Ground.flat;
  private place  = '';
  private poses: Pose[] = [];
  private states = new Map<string, InterpolatedAircraft>();
  private pastPaths = new WeakMap<HistoryTrack, FlightPath>();
  private readonly livePaths = new Map<string, FlightPath>();
  private readonly labels    = new Map<string, HTMLButtonElement>();
  private stations: Station[] = [];
  private stationId: string | null = null;
  private features: NoiseMeasurementFeature[] = [];
  private stopFrames?: () => void;
  private pointsSub?: Subscription;
  private lastMs = 0;
  private toldMs = 0;
  private profile: { track: HistoryTrack; path: FlightPath; line: string; low: number; high: number } | null = null;

  constructor() {
    effect(() => { const a = this.airport.active(); untracked(() => this.goTo(a.icao, a.lat, a.lon)); });
    effect(() => {
      const look = LOOKS[this.light()];
      untracked(() => { this.scene.setLook(look); if (!this.loading() && this.map) lightMap(this.map, look); });
    });
    effect(() => {
      const visibility = this.shown().buildings ? 'visible' : 'none';
      if (!this.loading()) this.map?.setLayoutProperty('buildings', 'visibility', visibility);
    });
  }

  ngAfterViewInit(): void {
    // The flat map stays behind: it must not move with this one.
    L.DomEvent.disableClickPropagation(this.host);
    L.DomEvent.disableScrollPropagation(this.host);
    if (!document.createElement('canvas').getContext('webgl2')) {
      this.problem.set('This browser or computer cannot show the map in 3D.');
      return;
    }
    ml.setWorkerUrl(new URL('maplibre/maplibre-gl-worker.mjs', document.baseURI).href);   // copied from the package, see angular.json
    ml.addProtocol(CITY, cityLights as ml.AddProtocolAction);
    this.map = new ml.Map({
      container: this.stage.nativeElement, style: mapStyle(), ...this.openingView(), maxPitch: 84, fadeDuration: 0,
      attributionControl: { customAttribution: TRAFFIC_CREDIT }, canvasContextAttributes: { antialias: true },
    });
    this.map.on('load', () => this.start());
    this.map.on('webglcontextlost', () => this.problem.set('The graphics card has stopped the 3D view.'));
    this.map.on('click', e => this.pick(e.point.x, e.point.y));
    this.pointsSub = this.points.points$.subscribe(all => { this.features = all.features; this.setStations(); });
  }

  ngOnDestroy(): void {
    this.stopFrames?.();
    this.pointsSub?.unsubscribe();
    this.source.selected.set(null);
    this.map?.remove();
    ml.removeProtocol(CITY);
  }

  private start(): void {
    this.map!.addLayer(this.scene);
    lightMap(this.map!, LOOKS[this.light()]);
    this.scene.beforeDraw = () => this.draw();
    this.stopFrames = this.source.onFrame(this.paint);
    this.loading.set(false);
  }

  private openingView(): ml.CameraOptions {
    return { center: [this.frame.lon, this.frame.lat], zoom: 12.5, pitch: 73, bearing: 20 };
  }

  private goTo(icao: string, lat: number, lon: number): void {
    const place = `${icao} ${lat} ${lon}`;
    if (place === this.place) return;
    this.place = place;
    this.frame = new LocalFrame(lat, lon);
    this.scene.setFrame(this.frame);
    this.setGround(Ground.flat);
    this.select(null);
    this.map?.jumpTo(this.openingView());
    Ground.load(this.frame).then(
      ground => { if (place === this.place) this.setGround(ground); },
      () => undefined);   // no relief on the map either: see Ground.flat
  }

  private setGround(ground: Ground): void {
    this.ground    = ground;
    this.pastPaths = new WeakMap();
    this.livePaths.clear();
    this.setStations();
  }

  // ── Every image ─────────────────────────────────────────────────────────

  private readonly paint = ({ nowMs, replayed, states }: MapFrame): void => {
    this.scene.shared.clock.value += Math.min(100, nowMs - this.lastMs) / 1000;
    this.lastMs = nowMs;
    const utc = this.source.moment().utc;
    this.states = new Map(states.map(a => [a.icao24, a]));
    this.poses  = states.flatMap(a => this.poseOf(a, utc, replayed) ?? []);
    for (const icao24 of this.livePaths.keys()) if (replayed || !this.states.has(icao24)) this.livePaths.delete(icao24);
    const chosen = replayed ? states.find(a => this.replay.takeSelection(a.icao24)) : undefined;   // in the list of flights
    if (chosen) this.select(chosen.icao24);
    if (nowMs - this.toldMs >= TELL_EVERY_MS) { this.toldMs = nowMs; this.tell(utc); }
    this.map!.triggerRepaint();
  };

  /** Null without an altitude: its place in the air would be invented. */
  private poseOf(a: InterpolatedAircraft, utc: number, replayed: boolean): Pose | null {
    if (!a.onGround && a.baroAltitude === null) return null;
    const [x, y] = this.frame.toLocal(a.lat, a.lon), ground = this.ground.at(x, y);
    const past = replayed ? this.replay.flightOf(a.icao24) : undefined;
    const path = past ? this.pathOf(past) : this.record(a, utc, x, y);
    const z    = path.at(utc)?.[2] ?? Math.max(ground, a.onGround ? ground : a.baroAltitude!);
    const { pitch, bank, climb } = path.attitude(utc, past ? past.kind === 'Arrival' : (a.verticalRate ?? 0) < 0);
    return {
      icao24: a.icao24, kind: this.source.kindOf(a.icao24), x, y, z, heading: a.heading * Math.PI / 180, pitch, bank,
      speed: a.velocity ?? 0, climb: a.verticalRate ?? climb, onGround: a.onGround, height: z - ground,
    };
  }

  private pathOf(track: HistoryTrack): FlightPath {
    let path = this.pastPaths.get(track);
    if (!path) this.pastPaths.set(track, path = FlightPath.of(track, this.frame, this.ground));
    return path;
  }

  /** In Live, the path is where the aircraft was shown. */
  private record(a: InterpolatedAircraft, utc: number, x: number, y: number): FlightPath {
    let path = this.livePaths.get(a.icao24);
    if (!path) this.livePaths.set(a.icao24, path = new FlightPath(utc, this.ground));
    const s = utc - path.start, last = path.t[path.t.length - 1] ?? -Infinity;
    if (s - last >= 1) {
      path.push(s, x, y, a.onGround ? this.ground.at(x, y) : a.baroAltitude!);
      path.forget(s - TRAIL_S);
    }
    return path;
  }

  /** The trail of an aircraft that has landed goes out slowly. */
  private trails(): Trail[] {
    if (!this.shown().trails) return [];
    const utc = this.source.moment().utc;
    if (this.source.mode() !== 'replay')
      return [...this.livePaths].map(([id, path]) => ({ id, path, utc, colour: LIVE_TRAIL }));
    const trails: Trail[] = this.history.flights().filter(t => utc >= t.startUtc - BEFORE_S && utc <= t.endUtc + BEFORE_S + TRAIL_S).map(t => ({ t, path: this.pathOf(t) }))
      .filter(({ path }) => path.t.length > 1 && utc >= path.start + path.t[0] && utc <= path.end + TRAIL_S)
      .map(({ t, path }) => ({ id: t.id, path, utc, colour: TRAIL_COLOURS[t.kind] }));
    return this.replay.fullTracks() ? [...trails, ...trails.filter(t => utc <= t.path.end).map(t => ({ ...t, id: `${t.id} whole`, whole: true }))] : trails;
  }

  private draw(): void {
    this.scene.showAircraft(this.poses);
    this.scene.showTrails(this.trails());
    this.placeLabels();
  }

  private placeLabels(): void {
    const seen = new Set<string>(), selected = this.source.selected();
    if (this.shown().labels) for (const p of this.poses) {
      if (!isAircraft(p.kind)) continue;
      seen.add(p.icao24);
      let label = this.labels.get(p.icao24);
      if (!label) {
        this.labels.set(p.icao24, label = this.label('m3__label'));
        label.onclick = () => this.select(p.icao24);
      }
      write(label, labelLines(this.states.get(p.icao24)!).join('  '));
      label.classList.toggle('m3__label--on', p.icao24 === selected);
      this.put(label, p.x, p.y, p.z, 14, -34);
    }
    for (const [icao24, label] of this.labels) if (!seen.has(icao24)) { label.remove(); this.labels.delete(icao24); }
    for (const s of this.stations) this.put(s.label, s.x, s.y, s.z, null, -26);
  }

  /** @param left Null: centred on the place. */
  private put(label: HTMLElement, x: number, y: number, z: number, left: number | null, up: number): void {
    const at = this.scene.toPage(x, y, z);
    const shown = at !== null && at[0] > -80 && at[0] < this.host.clientWidth + 20 && at[1] > 40 && at[1] < this.host.clientHeight + 20;
    label.style.display = shown ? '' : 'none';
    if (shown) label.style.transform = `translate(${(at[0] + (left ?? 0)).toFixed(1)}px, ${(at[1] + up).toFixed(1)}px)${left === null ? ' translateX(-50%)' : ''}`;
  }

  private label(name: string): HTMLButtonElement {
    const label = document.createElement('button');
    label.type = 'button';
    label.className = name;
    this.labelBox.nativeElement.append(label);
    return label;
  }

  // ── Stations ────────────────────────────────────────────────────────────

  private setStations(): void {
    this.stations.forEach(s => s.label.remove());
    if (!this.labelBox) return;
    this.stations = this.features.map(feature => {
      const [lon, lat] = feature.geometry.coordinates, [x, y] = this.frame.toLocal(lat, lon);
      const label = this.label('m3__level');
      label.onclick = () => { this.select(null); this.stationId = feature.properties.id; this.tell(this.source.moment().utc); };
      return { feature, x, y, z: this.ground.at(x, y), label };
    });
    if (!this.stations.some(s => s.feature.properties.id === this.stationId)) this.stationId = null;
  }

  // ── Windows ─────────────────────────────────────────────────────────────

  select(icao24: string | null): void {
    this.stationId = null;
    this.station.set(null);
    this.source.selected.set(icao24);
    if (!icao24) this.card.set(null);
  }

  /** The aircraft under the mouse, else the closest one: they are small. */
  private pick(x: number, y: number): void {
    const near = this.poses.flatMap(p => {
      const at = this.scene.toPage(p.x, p.y, p.z);
      return at ? [{ icao24: p.icao24, far: Math.hypot(at[0] - x, at[1] - y) }] : [];
    }).sort((a, b) => a.far - b.far)[0];
    this.select(near && near.far < 26 ? near.icao24 : null);
  }

  /** A few times per second: levels, and what the open window says. */
  private tell(utc: number): void {
    for (const s of this.stations) {
      const { id, name } = s.feature.properties, item = this.noise.getLatest(id), level = item?.hasData ? Math.round(item.lpTotal_dB) : null;
      write(s.label, level === null ? '–' : String(level));
      s.label.style.background = level === null ? NO_LEVEL : NOISE_COLOURS[noiseCategory(item!.lpTotal_dB)];
      const title = level === null ? `${name}: no level now` : `${name}: ${level} dB(A), calculated`;
      if (s.label.title !== title) s.label.title = title;
      if (id === this.stationId)
        this.station.set({ name, own: s.feature.properties.isPublic === false, level, colour: s.label.style.background, aircraft: item?.aircraftCount ?? 0 });
    }
    const icao24 = this.source.selected(), state = icao24 ? this.states.get(icao24) : undefined;
    const pose = this.poses.find(p => p.icao24 === icao24);
    if (icao24 && !state) this.select(null);   // it has landed or left
    else if (state) this.card.set(this.cardOf(state, pose, utc));
  }

  private cardOf(a: InterpolatedAircraft, pose: Pose | undefined, utc: number): AircraftCard {
    const flight = this.source.mode() === 'replay' ? this.replay.flightOf(a.icao24) : undefined;
    let heard: AircraftCard['heard'] = null;
    for (const [id, item] of this.noise.snapshot) {
      const level = item.hasData ? item.contributions?.find(c => c.icao24.toLowerCase() === a.icao24.toLowerCase())?.lp_dB : undefined;
      if (level !== undefined && level > (heard?.level ?? 0))
        heard = { level, colour: NOISE_COLOURS[noiseCategory(level)], station: this.points.getFeatureById(id)?.properties.name ?? id };
    }
    const climb = Math.round((pose?.climb ?? 0) * 60 * FEET / 50) * 50;
    return {
      name: labelLines(a)[0], heard: heard && { ...heard, level: Math.round(heard.level) },
      about: [flight?.aircraftType ?? TRAFFIC_KINDS[this.source.kindOf(a.icao24)].label, flight?.registration, flight?.kind].filter(Boolean).join(' · '),
      altitude: a.onGround ? 'On the ground' : a.baroAltitude === null ? 'Unknown' : `${(Math.round(a.baroAltitude * FEET / 10) * 10).toLocaleString('en')} ft`,
      speed: a.velocity === null ? 'Unknown' : `${Math.round(a.velocity * KNOTS)} kt`,
      climb: a.onGround ? '–' : `${climb > 0 ? '+' : ''}${climb.toLocaleString('en')} ft/min`,
      profile: flight && pose ? this.profileOf(flight, pose, utc) : null,
    };
  }

  /** Altitude of the whole flight, in a box of 100 by 30, and where it is now. */
  private profileOf(track: HistoryTrack, pose: Pose, utc: number): AircraftCard['profile'] {
    const path = this.pathOf(track);
    if (path.t.length < 2) return null;
    if (this.profile?.path !== path) {
      const low = Math.min(...path.z), high = Math.max(...path.z, low + 100), step = Math.ceil(path.t.length / 100);
      this.profile = { track, path, low, high, line: '' };
      this.profile.line = path.t.flatMap((t, i) => i % step ? [] : [this.inProfile(path.start + t, path.z[i]).map(v => v.toFixed(1)).join(',')]).join(' ');
    }
    const [x, y] = this.inProfile(utc, pose.z);
    return { line: this.profile.line, x, y, colour: TRAIL_COLOURS[track.kind] };
  }

  private inProfile(utc: number, z: number): [number, number] {
    const { path, low, high } = this.profile!, first = path.start + path.t[0];
    return [(utc - first) / Math.max(1, path.end - first) * 100, 28 - (z - low) / (high - low) * 26];
  }

  toggle(id: Choice): void { this.shown.update(s => ({ ...s, [id]: !s[id] })); }
}

/** The estimated ends of a flight are outside its recorded time. */
const BEFORE_S = 1800;

function write(element: HTMLElement, text: string): void { if (element.textContent !== text) element.textContent = text; }
