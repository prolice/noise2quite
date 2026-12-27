import {
  AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, OnDestroy, ViewChild, ViewEncapsulation, computed, effect, inject, output, signal, untracked,
} from '@angular/core';
import * as L from 'leaflet';
import * as ml from 'maplibre-gl';
import { Aero3d } from '../aero/aero-3d';
import { CorridorVolumes } from './corridor-volumes';
import { AeroLayersService, aeroCredit } from '../aero/aero-layers.service';
import { Subscription } from 'rxjs';
import { NoiseMeasurementFeature, PointNoiseLiveItem } from '../../../core/models/geo-json.models';
import { HistoryTrack, PassageKind } from '../../../core/models/history.models';
import { AirportService } from '../../../core/services/airport.service';
import { ApiService } from '../../../core/services/api.service';
import { MetarService } from '../../../core/services/metar.service';
import { labelLines } from '../components/map/aircraft-label';
import { TRAFFIC_KINDS, isAircraft } from '../components/map/traffic-icon';
import { InterpolatedAircraft } from '../services/aircraft-interpolation.service';
import { MapDataService } from '../services/map-data.service';
import { MapWindowsService } from '../services/map-windows';
import { StationLocatorService, StationPlace, stationSign } from '../services/station-locator';
import { MapFrame, MapSceneService } from '../services/map-scene.service';
import { NOISE_COLOURS, noiseCategory } from '../services/noise-level';
import { FOOTPRINT_COLOURS } from '../services/noise-footprint-layer.service';
import { airportClock, airportTime } from '../services/airport-time';
import { bandColour } from '../services/track-bundle-layer';
import { NoiseTickService } from '../services/noise-tick.service';
import { ReplayService } from '../services/replay.service';
import { PASSAGES, TrackHistoryService } from '../services/track-history.service';
import { TrackTip } from '../services/track-tip';
import { CameraId, CameraRig, FOV, Shot } from './camera-rig';
import { CITY, LOOKS, Light, Look, TRAFFIC_CREDIT, cityLights, lightMap, mapStyle } from './basemap-3d';
import { LevelColumn } from './columns';
import { MODELS_CREDIT } from './airliners';
import { StationLight } from './station-light';
import { FlightPath } from './flight-path';
import { exactly } from './glow';
import { GROUND_M, Ground } from './ground';
import { Footprints, NoiseCarpet, NoiseSource } from './ground-noise';
import { Address, ListeningPlace, findAddresses } from './listening-place';
import { LocalFrame } from './local-frame';
import { MadeUpSound } from './made-up-sound';
import { Pose, Scene3d, TRAIL_S, Trail } from './scene-3d';
import { covered, darkness, lookOf, sunAt } from './sun';
import { CLEAR, WeatherLayer, haze, readWeather } from './weather-3d';
import { DAY_LASTS_S, WholeDay } from './whole-day';
import { HelpComponent } from '../../../core/help/help.component';
import { TextPipe, locale, tr } from '../../../core/i18n/i18n';

const FEET = 3.28084, KNOTS = 1.94384;
/** The figures of a window are read, not watched. */
const TELL_EVERY_MS = 200;
/** The mouse names a flight this close to its trail, measured every few seconds of flight. */
const TIP_REACH_PX = 9, TIP_STEP_S = 6;
/** Like on the flat map, but brighter: they are lights. */
export const TRAIL_COLOURS: Record<PassageKind, string> = { Arrival: '#ff8a3d', Departure: '#4c9dff', Overflight: '#c9d4ee', Local: '#e879f9' };
const LIVE_TRAIL = '#60a5fa', NO_LEVEL = '#4b5563';

type Choice = 'weather' | 'sound' | 'trails' | 'curtains' | 'noise' | 'columns' | 'buildings' | 'labels';
interface Station { feature: NoiseMeasurementFeature; x: number; y: number; z: number; label: HTMLButtonElement; column: LevelColumn; level: number | null; colour: string; }
interface AircraftCard {
  name: string; about: string; altitude: string; speed: string; climb: string;
  /** The station where it is the loudest now. */
  heard: { level: number; colour: string; id: string; station: string } | null;
  profile: { line: string; x: number; y: number; colour: string } | null;
}
interface StationCard { name: string; about: string; level: number | null; colour: string; aircraft: number; }
/** Where the person listens from the ground. */
interface Home { name: string; x: number; y: number; z: number; station: string | null; place: ListeningPlace | null; }

/** Seen from far, before coming down to the airport. */
const ARRIVAL: Shot = { eye: [9800, -16300, 9700], target: [300, 0, 300], fov: FOV };
/** Drawn larger when the eye is close to the ground or to an aircraft. */
const CLOSE_UP = 1.64;

/**
 * The map in 3D: relief, photos, buildings, and above them the same aircraft and levels as the flat map,
 * at the same moment ({@link MapSceneService}). Loaded only when somebody asks for it.
 */
@Component({
  selector: 'app-map-3d',
  standalone: true,
  imports: [HelpComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,   // MapLibre and the labels build their own elements
  templateUrl: './map-3d.component.html',
  styleUrl: './map-3d.component.scss',
})
export class Map3dComponent implements AfterViewInit, OnDestroy {
  @ViewChild('stage')  private stage!: ElementRef<HTMLElement>;
  @ViewChild('labels') private labelBox!: ElementRef<HTMLElement>;
  readonly leave = output<void>();
  /** This flight must be played again. */
  readonly replayFlight = output<HistoryTrack>();

  private readonly host    = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly source  = inject(MapSceneService);
  private readonly replay  = inject(ReplayService);
  readonly history = inject(TrackHistoryService);
  readonly windows = inject(MapWindowsService);
  readonly locator = inject(StationLocatorService);
  private readonly noise   = inject(NoiseTickService);
  private readonly points  = inject(MapDataService);
  private readonly airport = inject(AirportService);
  private readonly api     = inject(ApiService);
  private readonly metar   = inject(MetarService);
  /** Runways, beacons, routes and airspace of the airport, as on the flat map. */
  private readonly aero    = inject(AeroLayersService);
  private aero3d?: Aero3d;

  /** Until the scene is there. */
  readonly loading = signal(true);
  /** Hides the landscape until it is complete, but not for long. */
  readonly veil    = signal(true);
  private unveil?: ReturnType<typeof setTimeout>;
  readonly problem = signal<string | null>(null);
  /** `real`: that of the sun at the moment shown. */
  readonly light   = signal<Light | 'real'>('real');
  readonly lights: { id: Light | 'real'; label: string }[] = [{ id: 'real', label: tr('Real') }, { id: 'day', label: tr('Day') }, { id: 'dusk', label: tr('Dusk') }, { id: 'night', label: tr('Night') }];
  readonly camera  = signal<CameraId>('airport');
  readonly cameras: { id: CameraId; label: string; title: string }[] = [
    { id: 'free',    label: tr('Free'),            title: tr('Move the map yourself') },
    { id: 'airport', label: tr('Airport'),         title: tr('Slowly around the airport') },
    { id: 'follow',  label: tr('Follow'),          title: tr('Behind an aircraft. Drag to turn, scroll to come closer') },
    { id: 'cockpit', label: tr('Cockpit'),         title: tr('What the pilots see') },
    { id: 'ground',  label: tr('From the ground'), title: tr('At a station or an address, looking at what is heard there') },
  ];
  /** The station or address of the view from the ground. */
  readonly home     = signal<Home | null>(null);
  readonly places   = signal<{ id: string; name: string }[]>([]);
  readonly found    = signal<Address[]>([]);
  /** What to say of the search. */
  readonly search   = signal<string | null>(null);
  readonly shown   = signal<Record<Choice, boolean>>({ weather: true, sound: false, trails: true, curtains: true, noise: true, columns: true, buildings: true, labels: true });
  readonly choices: { id: Choice; label: string }[] =
    [{ id: 'trails', label: tr('Light trails') }, { id: 'curtains', label: tr('Altitude curtains') }, { id: 'noise', label: tr('Noise on the ground') },
     { id: 'columns', label: tr('Station columns') }, { id: 'buildings', label: tr('3D buildings') }, { id: 'labels', label: tr('Labels') }, { id: 'weather', label: tr('Recorded weather') },
     { id: 'sound', label: tr('Sound (made up)') }];
  /** A whole day has no levels and no aircraft at one moment. */
  readonly offered = computed(() => this.wholeDay() ? this.choices.filter(c => c.id === 'buildings') : this.choices);
  readonly legend = [40, 50, 60, 70].map((level, i) => ({ level, colour: FOOTPRINT_COLOURS[i] }));
  readonly titles: Partial<Record<Choice, string>> = {
    weather: tr('Clouds, fog and rain of the airport report of that moment: their height and amount are real, not their shape'),
    sound:   tr('Louder with the calculated level, but made up: it is not a recording, and not the real loudness'),
  };
  readonly card    = signal<AircraftCard | null>(null);
  readonly station = signal<StationCard | null>(null);
  readonly roomy   = window.innerWidth > 900;

  /** Whole flights of a day. */
  readonly wholeDay = computed(() => this.source.mode() === 'tracks');
  readonly dayText  = signal('');
  private tip?: TrackTip;
  private mouse: [number, number] | null = null;
  readonly dayRuns  = signal(false);
  readonly flight   = computed(() => this.wholeDay() ? this.history.selected() : null);

  private map?: ml.Map;
  private readonly scene = new Scene3d();
  private readonly carpet = new NoiseCarpet(this.scene.scene, this.scene.shared);
  private readonly weather = new WeatherLayer(this.scene.scene, this.scene.shared);
  private readonly day     = new WholeDay(this.scene.scene, this.scene.shared);
  private readonly volumes = new CorridorVolumes(this.scene.scene, this.scene.shared);
  /** Counts the grounds received: what stands on the airport is placed again. */
  private readonly groundSet = signal(0);
  private readonly sound   = new MadeUpSound();
  private look: Look = LOOKS.day;
  private cloudLight = exactly(LOOKS.day.clouds);
  private painted = '';
  private report: unknown = undefined;
  private dayStart = 0;
  private readonly footprints = new Footprints(({ icao24, altitudeFt }, utc) => this.source.mode() === 'replay'
    ? this.api.getHistoryFootprint(icao24, Math.round(utc)) : this.api.getFootprintProfile(icao24, altitudeFt));
  private readonly still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private readonly rig   = new CameraRig(this.still);
  private dragged: [number, number] | null = null;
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
    effect(() => {
      const asked = this.locator.asked();
      if (!this.loading()) untracked(() => { if (asked) this.showStation(asked.station); else this.unlight(); });
    });
    effect(() => { const a = this.airport.active(); untracked(() => this.goTo(a.icao, a.lat, a.lon)); });
    effect(() => { this.light(); this.shown(); if (!this.loading()) untracked(() => this.paintSky(this.shownUtc())); });
    effect(() => { this.wholeDay(); if (!this.loading()) untracked(() => this.changeMode()); });
    effect(() => {
      this.history.shown(); this.history.colourBy(); this.history.checks(); this.history.selected();
      if (this.wholeDay() && !this.loading()) untracked(() => this.drawDay());
    });
    effect(() => { if (this.shown().sound) this.sound.start(); else this.sound.stop(); });
    effect(() => { const d = this.aero.data(), view = this.aero.view(); if (!this.loading()) untracked(() => this.aero3d?.show(d, { ...view, shown: l => view.shown.includes(l) })); });
    effect(() => {
      this.groundSet();
      const view = this.aero.view(), corridors = this.aero.keptCorridors().filter(c => view.shown.includes(c.kind === 'SID' ? 'depCorridors' : 'appCorridors'));
      if (!this.loading()) untracked(() => this.volumes.show(corridors, c => c.kind === 'SID' ? '#2dd4bf' : '#a78bfa', (lat, lon) => this.frame.toLocal(lat, lon), this.ground.at(0, 0), view.strength));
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
      this.problem.set(tr('This browser or computer cannot show the map in 3D.'));
      return;
    }
    ml.setWorkerUrl(new URL('maplibre/maplibre-gl-worker.mjs', document.baseURI).href);   // copied from the package, see angular.json
    ml.addProtocol(CITY, cityLights as ml.AddProtocolAction);
    this.map = new ml.Map({
      container: this.stage.nativeElement, style: mapStyle(), ...this.openingView(), maxPitch: MAX_PITCH, fadeDuration: 0,
      attributionControl: { customAttribution: [TRAFFIC_CREDIT, MODELS_CREDIT] }, canvasContextAttributes: { antialias: true },
    });
    // A slow picture must not hold everything: the landscape fills in by itself.
    this.map.once('style.load', () => this.start());
    this.map.once('load', () => this.veil.set(false));
    this.unveil = setTimeout(() => this.veil.set(false), VEIL_MS);
    this.map.on('webglcontextlost', () => this.problem.set(tr('The graphics card has stopped the 3D view.')));
    this.map.on('click', e => {
      if (this.wholeDay()) this.history.selectedId.set(this.flightsAt(e.point.x, e.point.y)[0]?.id ?? null); else this.pick(e.point.x, e.point.y);
    });
    this.tip = new TrackTip(this.stage.nativeElement);
    this.map.on('mousemove', e => { this.mouse = [e.point.x, e.point.y]; });
    this.map.on('mouseout', () => { this.mouse = null; this.tip?.hide(); });
    this.listenToHand(this.map.getCanvas());
    this.pointsSub = this.points.points$.subscribe(all => { this.features = all.features; this.setStations(); });
  }

  ngOnDestroy(): void {
    this.stopFrames?.();
    clearTimeout(this.unveil);
    this.pointsSub?.unsubscribe();
    this.home()?.place?.stop();
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    this.source.selected.set(null);
    this.stations.forEach(s => s.column.remove());
    this.carpet.dispose();
    this.weather.dispose();
    this.day.clear();
    this.volumes.clear();
    this.unlight();
    this.sound.stop();
    this.footprints.clear();
    this.tip?.remove();
    this.aero.use3d(null);
    this.aero3d?.remove();
    this.map?.remove();
    ml.removeProtocol(CITY);
  }

  private start(): void {
    this.map!.addLayer(this.scene);
    this.aero3d = new Aero3d(this.map!, this.scene.id, this.labelBox.nativeElement, aeroCredit(this.aero.data()?.credit ?? tr('official aeronautical publication')));
    this.aero.use3d(at => { this.go('free'); this.map?.flyTo({ center: [at[1], at[0]], zoom: Math.max(this.map.getZoom(), 11.5), duration: 1200 }); });
    this.paintSky(this.shownUtc());
    this.scene.beforeDraw = () => this.draw();
    this.go('airport', ARRIVAL);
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
    this.home()?.place?.stop();
    this.home.set(null);
    this.found.set([]);
    this.locator.done();
    if (!this.loading()) this.go('airport', ARRIVAL);
    Ground.load(this.frame).then(
      ground => { if (place === this.place) this.setGround(ground); },
      () => undefined);   // no relief on the map either: see Ground.flat
  }

  private setGround(ground: Ground): void {
    this.groundSet.update(n => n + 1);
    this.ground    = this.scene.ground = ground;
    this.carpet.setGround(ground);
    this.report = undefined;
    if (this.wholeDay() && !this.loading()) this.drawDay();
    this.footprints.clear();
    this.home.update(h => h && { ...h, z: ground.at(h.x, h.y) });
    this.pastPaths = new WeakMap();
    this.livePaths.clear();
    this.setStations();
  }

  // ── Every image ─────────────────────────────────────────────────────────

  private readonly paint = ({ nowMs, replayed, states }: MapFrame): void => {
    const dt = Math.min(100, nowMs - this.lastMs) / 1000;
    this.scene.shared.clock.value += dt;
    this.lastMs = nowMs;
    const utc = this.shownUtc();
    this.states = new Map(states.map(a => [a.icao24, a]));
    if (replayed !== this.replayed) { this.replayed = replayed; this.footprints.clear(); }
    this.poses  = states.flatMap(a => this.poseOf(a, utc, replayed) ?? []);
    for (const icao24 of this.livePaths.keys()) if (replayed || !this.states.has(icao24)) this.livePaths.delete(icao24);
    const chosen = replayed ? states.find(a => this.replay.takeSelection(a.icao24)) : undefined;   // in the list of flights
    if (chosen) this.select(chosen.icao24);
    this.aim(dt);
    if (nowMs - this.toldMs >= TELL_EVERY_MS) { this.toldMs = nowMs; this.tell(utc); }
    this.carpet.show(this.shown().noise ? this.footprints.of(this.noisy(), utc, nowMs) : []);
    const range = this.history.range();   // none while the day loads, or after a failure
    if (this.wholeDay()) this.day.show(this.dayRuns() && range ? utc - range.from : null);
    this.weather.move(dt, this.scene.shared.eye.value.z, this.cloudLight);
    for (const s of this.stations) s.column.show(s.level, s.colour, this.shown().columns && !this.standsAt(s), dt);
    this.map!.triggerRepaint();
  };
  private replayed = false;

  /** Aircraft whose noise may reach the ground here: the one selected, then the closest ones. */
  private noisy(): NoiseSource[] {
    const far = (p: Pose) => p.icao24 === this.source.selected() ? -1 : Math.hypot(p.x, p.y);
    return this.poses.filter(p => !p.onGround && isAircraft(p.kind) && p.height < NOISY_BELOW_M && far(p) < GROUND_M / 2).sort((a, b) => far(a) - far(b))
      .map(p => ({ icao24: p.icao24, x: p.x, y: p.y, heading: p.heading, altitudeFt: (this.states.get(p.icao24)?.baroAltitude ?? p.z) * FEET }));
  }

  /** A column around the eye would hide everything. */
  private standsAt(s: Station): boolean {
    const home = this.camera() === 'ground' ? this.home() : null;
    return home !== null && Math.hypot(home.x - s.x, home.y - s.y) < 900;
  }

  /** Null without an altitude: its place in the air would be invented. */
  private poseOf(a: InterpolatedAircraft, utc: number, replayed: boolean): Pose | null {
    if (!a.onGround && a.baroAltitude === null) return null;
    const [x, y] = this.frame.toLocal(a.lat, a.lon), ground = this.ground.at(x, y);
    const past = replayed ? this.replay.flightOf(a.icao24) : undefined;
    const path = past ? this.pathOf(past) : this.record(a, utc, x, y);
    const z    = path.at(utc)?.[2] ?? Math.max(ground, a.onGround ? ground : a.baroAltitude!);
    const { pitch, bank, climb } = path.attitude(utc, past ? past.kind === 'Arrival' : (a.verticalRate ?? 0) < 0);
    return {
      icao24: a.icao24, kind: this.source.kindOf(a.icao24), type: this.source.typeOf(a.icao24), callsign: a.callsign, x, y, z, heading: a.heading * Math.PI / 180, pitch, bank,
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
    const utc = this.source.moment().utc;
    if (this.source.mode() !== 'replay')
      return [...this.livePaths].map(([id, path]) => ({ id, path, utc, colour: LIVE_TRAIL }));
    const trails: Trail[] = this.replay.flights().filter(t => utc >= t.startUtc - BEFORE_S && utc <= t.endUtc + BEFORE_S + TRAIL_S).map(t => ({ t, path: this.pathOf(t) }))
      .filter(({ path }) => path.t.length > 1 && utc >= path.start + path.t[0] && utc <= path.end + TRAIL_S)
      .map(({ t, path }) => ({ id: t.id, path, utc, colour: TRAIL_COLOURS[t.kind] }));
    return this.replay.fullTracks() ? [...trails, ...trails.filter(t => utc <= t.path.end).map(t => ({ ...t, id: `${t.id} whole`, whole: true }))] : trails;
  }

  private draw(): void {
    this.scene.showAircraft(this.poses);
    const trails = this.trails();
    this.scene.showTrails(this.shown().trails ? trails : []);
    this.scene.showCurtains(this.shown().curtains ? trails.filter(t => !t.whole) : []);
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
    if (this.lit) this.put(this.lit.label, this.goal!.x, this.goal!.y, this.goal!.z + 330, null, -16);
    for (const m of this.aero3d?.marks ?? []) { const [x, y] = this.frame.toLocal(m.lat, m.lon); this.put(m.el, x, y, this.ground.at(x, y), null, -12); }
    for (const s of this.stations) if (this.wholeDay()) s.label.style.display = 'none'; else this.put(s.label, s.x, s.y, s.z + s.column.height, null, -26);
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

  // ── Sky, weather and whole day ──────────────────────────────────────────

  /** The moment shown. While a whole day goes by, the light follows it. */
  private shownUtc(): number {
    const range = this.history.range();
    if (!this.wholeDay() || !range) return this.source.moment().utc;
    if (!this.dayRuns()) return this.history.selected()?.startUtc ?? range.to - 1;
    const part = (this.scene.shared.clock.value - this.dayStart) / DAY_LASTS_S;
    if (part >= 1) this.dayRuns.set(false);
    return range.from + Math.min(1, part) * (range.to - range.from);
  }

  /** Paints the landscape again only when its light has changed: it is a lot of work. */
  private paintSky(utc: number): void {
    // One day has many weathers: none is shown for all of them.
    const report  = !this.shown().weather || this.wholeDay() ? null : this.source.mode() === 'live' ? this.metar.current() : this.history.reportAt(utc);
    const weather = report ? readWeather(report) : CLEAR;
    if (report !== this.report) {
      this.report = report;
      this.weather.show(weather, this.ground.at(0, 0));
    }
    const sun  = sunAt(utc, this.frame.lat, this.frame.lon), light = this.light();
    const dark = light === 'real' ? darkness(sun.altitude) : { day: 0, dusk: 1, night: 2 }[light];
    if (light === 'real') this.scene.lightFrom(sun.azimuth, sun.altitude); else this.scene.lightFrom(230, dark === 2 ? -20 : dark ? 6 : 35);
    const cover = Math.max(0, ...weather.clouds.map(c => c.cover)), fog = Math.round(haze(weather.visibility) * 5) / 5;
    if (this.painted === (this.painted = `${dark} ${cover} ${fog}`)) return;
    this.look = covered(lookOf(dark), cover > .5 ? cover : 0, fog);
    this.cloudLight = exactly(this.look.clouds);
    this.scene.setLook(this.look);
    lightMap(this.map!, this.look);
  }

  private changeMode(): void {
    const whole = this.wholeDay();
    if (whole === this.rig.wide) return;   // nothing new
    this.rig.wide = whole;
    this.select(null);
    if (whole) this.playDay(); else this.day.clear();
    if (this.camera() !== 'free' || whole) this.go('airport', this.view() ?? ARRIVAL);
  }

  playDay(): void {
    this.history.selectedId.set(null);
    this.dayStart = this.scene.shared.clock.value;
    this.dayRuns.set(!this.still);
  }

  private drawDay(): void {
    const range = this.history.range(), selected = this.history.selected()?.id, byAltitude = this.history.colourBy() === 'altitude', byVerdict = this.history.colourBy() === 'verdict';
    if (!range) return this.day.clear();
    if (selected) this.dayRuns.set(false);   // seen at once, not when its hour comes
    this.day.draw(this.history.shown().map(t => ({
      path: this.pathOf(t), strong: !selected || t.id === selected,
      colour: byAltitude ? (z: number) => bandColour(z * FEET) : byVerdict ? () => this.history.verdictColour(t.id) : () => TRAIL_COLOURS[t.kind],
    })), range.from);
  }

  about(t: HistoryTrack): string { return [t.aircraftType, t.registration, t.kind].filter(Boolean).join(' · '); }
  times(t: HistoryTrack): string { return `${airportTime(t.startUtc, this.history.timezone())} to ${airportTime(t.endUtc, this.history.timezone())}`; }

  // ── Stations ────────────────────────────────────────────────────────────

  // ── Cameras ─────────────────────────────────────────────────────────────

  /** @param from Comes from there; from where the eye is when it is not given. */
  go(id: CameraId, from: Shot | null = this.view()): void {
    if (!this.map || this.loading() && id !== 'airport') return;
    if (id === 'ground' && !this.home()) this.listenAt(this.closestStation());
    if (id === 'ground' && this.camera() !== 'ground') this.select(null);   // room for the window of the place
    this.camera.set(id);
    this.rig.use(id, from, this.scene.shared.clock.value, from === ARRIVAL);
    const free = id === 'free';
    for (const hand of [this.map.dragPan, this.map.dragRotate, this.map.scrollZoom, this.map.touchZoomRotate, this.map.touchPitch, this.map.doubleClickZoom, this.map.keyboard])
      if (free) hand.enable(); else hand.disable();
    this.scene.hidden = null;
    this.scene.enlarge = free || id === 'airport' || id === 'station' ? 1 : CLOSE_UP;
    if (free) this.release(); else { this.map.setMaxPitch(180); this.map.setCenterClampedToGround(false); }
  }

  // ── Where is this station? ──────────────────────────────────────────────
  private goal: { x: number; y: number; z: number } | null = null;
  private lit: { light: StationLight; label: HTMLButtonElement } | null = null;

  /** Goes around it, under a beam of light with its name. */
  private showStation(station: StationPlace): void {
    this.unlight();
    const [x, y] = this.frame.toLocal(station.lat, station.lon), label = this.label('m3__found-station'), { id, name } = stationSign(station);
    this.goal = { x, y, z: this.ground.at(x, y) };
    label.textContent = [id, name].filter(Boolean).join(' · ');
    label.title = tr('Close');
    label.onclick = () => this.locator.done();
    this.lit = { label, light: new StationLight(this.scene.scene, this.scene.shared, x, y, (px, py) => this.ground.at(px, py)) };
    this.select(null);
    if (!this.wholeDay() && this.stations.some(s => s.feature.properties.id === station.id)) this.stationId = station.id;
    this.go('station');
  }

  private unlight(): void {
    this.lit?.light.remove();
    this.lit?.label.remove();
    this.lit = null;
  }

  /** Gives the map back to the person, where it is, but not with the eye turned to the sky. */
  private release(): void {
    const map = this.map!, up = map.getPitch() > MAX_PITCH - 1, center = up ? this.eyeOnMap() : map.getCenter();
    map.setVerticalFieldOfView(FOV);
    map.setCenterClampedToGround(true);
    if (up) map.jumpTo({ pitch: 70, center, zoom: 14 });
    map.setMaxPitch(MAX_PITCH);
  }

  private eyeOnMap(): ml.LngLat {
    const { x, y } = this.scene.shared.eye.value;
    return new ml.LngLat(...this.frame.toLngLat(x, y));
  }

  /** Where the eye is now, also when the person has moved it. */
  private view(): Shot | null {
    if (this.camera() !== 'free') return this.rig.current;
    if (!this.map) return null;
    const { x, y, z } = this.scene.shared.eye.value, center = this.map.getCenter(), [tx, ty] = this.frame.toLocal(center.lat, center.lng);
    return { eye: [x, y, z], target: [tx, ty, this.ground.at(tx, ty)], fov: this.map.getVerticalFieldOfView() };
  }

  private aim(dt: number): void {
    const id = this.camera(), map = this.map!;
    if (id === 'free') return;
    if (id === 'follow' || id === 'cockpit') this.keepAnAircraft();
    const plane = this.poses.find(p => p.icao24 === this.source.selected()) ?? null;
    if (!plane && (id === 'follow' || id === 'cockpit')) return this.go('airport');
    this.scene.hidden = id === 'cockpit' ? plane!.icao24 : null;
    if (!this.goal && id === 'station') return this.go('airport');
    const shot = this.rig.shot({ now: this.scene.shared.clock.value, dt, plane, home: id === 'station' ? this.goal : this.home(), heard: this.heard(), ground: (x, y) => this.ground.at(x, y) });
    if (!shot) return;
    if (map.getVerticalFieldOfView() !== shot.fov) map.setVerticalFieldOfView(shot.fov);
    const at = ([x, y]: readonly number[]) => new ml.LngLat(...this.frame.toLngLat(x, y));
    const options = map.calculateCameraOptionsFromTo(at(shot.eye), shot.eye[2], at(shot.target), shot.target[2]);
    if (Number.isFinite(options.zoom)) map.jumpTo(options);
  }

  /** The aircraft followed has landed or left: takes the most interesting one. */
  private keepAnAircraft(): void {
    if (this.poses.some(p => p.icao24 === this.source.selected())) return;
    const best = this.poses.filter(p => isAircraft(p.kind))
      .sort((a, b) => interest(b) - interest(a))[0];
    if (!best) return;
    this.select(best.icao24);
    this.rig.restart();
  }

  /** From the ground: the loudest aircraft there, else the closest one in the air. */
  private heard(): Pose | null {
    const home = this.home();
    if (!home) return null;
    const loudest = this.levelAt(home)?.contributions?.reduce((a, b) => b.lp_dB > a.lp_dB ? b : a).icao24.toLowerCase();
    const far = (p: Pose) => Math.hypot(p.x - home.x, p.y - home.y);
    return this.poses.find(p => p.icao24.toLowerCase() === loudest)
      ?? this.poses.filter(p => !p.onGround).sort((a, b) => far(a) - far(b))[0] ?? null;
  }

  /** Only some flights are played: the others are not heard either. */
  private heardAt(place: ListeningPlace | null, utc: number): PointNoiseLiveItem | null | undefined {
    return place?.at(utc, this.replay.speed(), this.replay.chosen() ? icao24 => this.replay.plays(icao24, utc) : null);
  }

  private levelAt({ station, place }: Home): PointNoiseLiveItem | null {
    const item = station ? this.noise.getLatest(station)
      : this.source.mode() === 'replay' ? this.heardAt(place, Math.floor(this.source.moment().utc)) : null;
    return item?.hasData ? item : null;
  }

  private closestStation(): string {
    return [...this.stations].sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))[0]?.feature.properties.id ?? '';
  }

  /** At this station. */
  listenAt(id: string): void {
    const s = this.stations.find(s => s.feature.properties.id === id);
    if (s) this.settle({ name: s.feature.properties.name, x: s.x, y: s.y, z: s.z, station: id, place: null });
  }

  /** At an address found. */
  listenTo(address: Address): void {
    const [x, y] = this.frame.toLocal(address.lat, address.lon);
    this.found.set([]);
    this.search.set(null);
    this.settle({ name: address.name, x, y, z: this.ground.at(x, y), station: null, place: new ListeningPlace(this.api, address) });
  }

  private settle(home: Home): void {
    this.home()?.place?.stop();
    this.home.set(home);
    if (this.camera() === 'ground') this.go('ground');
  }

  lookUp(id: string): void { this.listenAt(id); this.select(null); this.go('ground'); }

  async find(text: string): Promise<void> {
    if (!text.trim()) return;
    this.search.set(tr('Searching…'));
    this.found.set([]);
    try {
      const found = await findAddresses(text.trim(), this.airport.active());
      this.found.set(found);
      this.search.set(found.length ? null : tr('No address found near this airport.'));
    } catch { this.search.set(tr('The search does not answer. Try again in a moment.')); }
  }

  /** Dragging turns the view around, or takes the map in hand when the camera moves by itself. */
  private listenToHand(canvas: HTMLElement): void {
    canvas.addEventListener('pointerdown', e => { this.dragged = [e.clientX, e.clientY]; });
    canvas.addEventListener('wheel', e => { if (this.camera() === 'airport' || this.camera() === 'station') this.go('free'); else this.rig.closer(e.deltaY); }, { passive: true });
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
  }
  private readonly onUp   = () => { this.dragged = null; };
  private readonly onMove = (e: PointerEvent) => {
    if (!this.dragged || this.camera() === 'free') return;
    const [dx, dy] = [e.clientX - this.dragged[0], e.clientY - this.dragged[1]];
    if (this.camera() === 'station' && Math.hypot(dx, dy) > 8) this.go('free');
    else if (this.rig.turn(dx, dy)) this.dragged = [e.clientX, e.clientY];
    else if (this.camera() === 'airport' && Math.hypot(dx, dy) > 8) this.go('free');
  };

  private setStations(): void {
    this.stations.forEach(s => { s.label.remove(); s.column.remove(); });
    if (!this.labelBox) return;
    this.stations = this.features.map(feature => {
      const [lon, lat] = feature.geometry.coordinates, [x, y] = this.frame.toLocal(lat, lon);
      const label = this.label('m3__level');
      label.onclick = () => { this.select(null); this.stationId = feature.properties.id; this.tell(this.source.moment().utc); };
      return { feature, x, y, z: this.ground.at(x, y), label, level: null, colour: NO_LEVEL, column: new LevelColumn(this.scene.scene, this.scene.shared, x, y, this.ground.at(x, y)) };
    });
    if (!this.stations.some(s => s.feature.properties.id === this.stationId)) this.stationId = null;
    this.places.set(this.stations.map(s => ({ id: s.feature.properties.id, name: s.feature.properties.name })).sort((a, b) => a.name.localeCompare(b.name)));
  }

  // ── Windows ─────────────────────────────────────────────────────────────

  select(icao24: string | null): void {
    this.stationId = null;
    this.station.set(null);
    this.source.selected.set(icao24);
    if (!icao24) this.card.set(null);
  }

  /** A view that follows an aircraft ends with its window. */
  closeCard(): void {
    if (this.camera() === 'follow' || this.camera() === 'cockpit') this.go('airport');
    this.select(null);
  }

  /** The aircraft under the mouse, else the closest one: they are small. */
  private pick(x: number, y: number): void {
    const near = this.poses.flatMap(p => {
      const at = this.scene.toPage(p.x, p.y, p.z);
      return at ? [{ icao24: p.icao24, far: Math.hypot(at[0] - x, at[1] - y) }] : [];
    }).sort((a, b) => a.far - b.far)[0];
    this.select(near && near.far < 26 ? near.icao24 : null);
  }

  /** Flights of the day whose trail passes here, the closest first. */
  private flightsAt(x: number, y: number): HistoryTrack[] {
    const near: { track: HistoryTrack; far: number }[] = [];
    for (const track of this.history.shown()) {
      const path = this.pathOf(track), last = path.t.length - 1;
      let before: [number, number] | null = null, far = Infinity;
      for (let i = 0; i <= last; i = i === last ? last + 1 : Math.min(last, i + TIP_STEP_S)) {
        const at = this.scene.toPage(path.x[i], path.y[i], path.z[i]);
        if (at && before) far = Math.min(far, toSegment(x, y, before, at));
        before = at;
      }
      if (far <= TIP_REACH_PX) near.push({ track, far });
    }
    return near.sort((a, b) => a.far - b.far).map(n => n.track);
  }

  /** The view turns by itself: what is under a mouse that does not move changes too. */
  private nameFlight(): void {
    const flights = this.wholeDay() && this.mouse && !this.loading() ? this.flightsAt(...this.mouse) : [];
    if (flights.length) this.tip!.show(flights[0], flights.length - 1, this.history.timezone(), ...this.mouse!); else this.tip?.hide();
    if (this.wholeDay()) this.map!.getCanvas().style.cursor = flights.length ? 'pointer' : '';
  }

  /** A few times per second: levels, and what the open window says. */
  private tell(utc: number): void {
    this.nameFlight();
    this.paintSky(utc);
    const flights = this.history.shown().length;
    this.dayText.set(!this.wholeDay() ? '' : this.history.loading() ? tr('Loading the flights…')
      : `${this.dayRuns() ? airportClock(utc, this.history.timezone()).slice(0, 5) + ' · ' : ''}${tr(flights === 1 ? '{0} flight' : '{0} flights', flights)}`);
    for (const s of this.stations) {
      const { id, name } = s.feature.properties, item = this.noise.getLatest(id), level = item?.hasData ? Math.round(item.lpTotal_dB) : null;
      write(s.label, level === null ? '–' : String(level));
      s.level  = level;
      s.label.style.background = s.colour = level === null ? NO_LEVEL : NOISE_COLOURS[noiseCategory(item!.lpTotal_dB)];
      const title = level === null ? tr('{0}: no level now', name) : tr('{0}: {1} dB(A), calculated', name, level);
      if (s.label.title !== title) s.label.title = title;
      if (id === this.stationId)
        this.station.set({ name, about: s.feature.properties.isPublic === false ? tr('Virtual station, yours only') : tr('Virtual station'),
                           level, colour: s.label.style.background, aircraft: item?.aircraftCount ?? 0 });
    }
    const home = this.camera() === 'ground' ? this.home() : null;
    if (home) {
      const item = this.levelAt(home);
      this.station.set({ name: home.name, about: home.station ? tr('Virtual station, from the ground') : [home.place!.address.town, tr('from the ground')].filter(Boolean).join(', '),
                         level: item && Math.round(item.lpTotal_dB), colour: item ? NOISE_COLOURS[noiseCategory(item.lpTotal_dB)] : NO_LEVEL, aircraft: item?.aircraftCount ?? 0 });
    } else if (!this.stationId && this.station()) this.station.set(null);
    // What is heard where the person stands, else at the loudest station.
    const levels = this.camera() === 'ground' ? [this.station()?.level ?? null] : this.stations.map(s => s.level);
    const quiet  = this.wholeDay() || this.source.mode() === 'replay' && !this.replay.playing();
    this.sound.play(quiet ? null : levels.reduce<number | null>((a, l) => l !== null && l > (a ?? 0) ? l : a, null));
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
        heard = { id, level, colour: NOISE_COLOURS[noiseCategory(level)], station: this.points.getFeatureById(id)?.properties.name ?? id };
    }
    const climb = Math.round((pose?.climb ?? 0) * 60 * FEET / 50) * 50;
    return {
      name: labelLines(a)[0], heard: heard && { ...heard, level: Math.round(heard.level) },
      about: [flight?.aircraftType ?? TRAFFIC_KINDS[this.source.kindOf(a.icao24)].label, flight?.registration, flight && PASSAGES[flight.kind].label].filter(Boolean).join(' · '),
      altitude: a.onGround ? tr('On the ground') : a.baroAltitude === null ? tr('Unknown') : `${(Math.round(a.baroAltitude * FEET / 10) * 10).toLocaleString(locale())} ft`,
      speed: a.velocity === null ? tr('Unknown') : `${Math.round(a.velocity * KNOTS)} kt`,
      climb: a.onGround ? '–' : `${climb > 0 ? '+' : ''}${climb.toLocaleString(locale())} ft/min`,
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

  /** Why there is no level here. */
  silent(): string {
    const place = this.camera() === 'ground' ? this.home()?.place : null;
    if (place && this.source.mode() !== 'replay') return tr('The level of an address is calculated for past flights only');
    return place?.error() ?? tr('No level now: no aircraft heard, or no data');
  }
  openedStation(): string | null { return this.camera() === 'ground' ? null : this.stationId; }

  toggle(id: Choice): void { this.shown.update(s => ({ ...s, [id]: !s[id] })); }
}

const VEIL_MS = 4000;

function toSegment(x: number, y: number, [ax, ay]: [number, number], [bx, by]: [number, number]): number {
  const dx = bx - ax, dy = by - ay, along = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(ax + along * dx - x, ay + along * dy - y);
}
/** Further, the map draws the horizon badly when somebody moves it. */
const MAX_PITCH = 84;
/** In the air, near the airport. */
const interest = (p: Pose): number => (p.onGround ? 0 : 3) - Math.hypot(p.x, p.y) / 8000;

/** Higher ones are left out: each one is a request to the server. */
const NOISY_BELOW_M = 6000;

/** The estimated ends of a flight are outside its recorded time. */
const BEFORE_S = 1800;

function write(element: HTMLElement, text: string): void { if (element.textContent !== text) element.textContent = text; }
