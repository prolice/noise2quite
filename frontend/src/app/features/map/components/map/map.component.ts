import {
  Component,
  OnDestroy,
  AfterViewInit,
  ElementRef,
  ViewChild,
  inject,
  signal,
  computed,
  effect,
  untracked,
  ApplicationRef,
  ComponentRef,
  createComponent,
  EnvironmentInjector,
  HostListener,
  ChangeDetectionStrategy
} from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { FormsModule }  from '@angular/forms';
import * as L from 'leaflet';
import { DomSanitizer } from '@angular/platform-browser';
import { Subscription, of } from 'rxjs';
import { catchError, filter, first } from 'rxjs/operators';

import { MapDataService }  from '../../services/map-data.service';
import { TrafficService }  from '../../services/traffic.service';
import { TRAFFIC_KINDS, buildTrafficIcon, isAircraft, trafficSvg } from './traffic-icon';
import { airportClock, airportUtc, dayLabel, offsetLabel } from '../../services/airport-time';
import { DraggableDirective, makeDraggable } from '../../services/draggable';
import { MapWindowsService, windowsOf } from '../../services/map-windows';
import { StationBeacon } from '../../services/station-beacon';
import { StationLocatorService, stationSign } from '../../services/station-locator';
import { BarMenuComponent, BarMenus } from '../bar-menu/bar-menu.component';
import { PinnedPopups } from '../../services/pinned-popups';
import { AircraftLabel, placeLabels } from './aircraft-label';
import { ReplayNoiseService } from '../../services/replay-noise.service';
import { ReplayService } from '../../services/replay.service';
import { TrackHistoryService } from '../../services/track-history.service';
import { HistoryTrack, PlaceAircraft } from '../../../../core/models/history.models';
import { ReplayBarComponent } from '../replay-bar/replay-bar.component';
import { keepPopupFitted } from '../../services/popup-fit';
import { TrafficOrchestrationService } from '../../services/traffic-orchestration.service';
import { sampleSmoothedTrackAt, nextPointInSeries } from '../../services/smooth-track-sampler';
import { AircraftInterpolationService, InterpolatedAircraft, FuturePosition, TrackSeries, TrackSourceInfo } from '../../services/aircraft-interpolation.service';
import { FlightPositionCacheService } from '../../services/flight-position-cache.service';
import { MapFrame, MapMode, MapSceneService } from '../../services/map-scene.service';
import { Map3dComponent } from '../../three-d/map-3d.component';
import { TrailLayer } from '../../services/trail-layer';
import { NOISE_COLOURS, noiseCategory } from '../../services/noise-level';
import { DebugPanelService, LogEntry } from '../../../../core/services/debug-panel.service';
import { NoiseMeasurementFeature, PointProperties } from '../../../../core/models/geo-json.models';
import { AircraftPopupComponent } from '../aircraft-popup/aircraft-popup.component';
import { CONE_HEIGHTS_M, DEFAULT_CONE, ListeningConeComponent, MAIN_CONE_HEIGHT_M, coneReachM } from '../listening-cone/listening-cone';
import { TrackBundleComponent } from '../track-bundle/track-bundle.component';
import { TrackFilterComponent } from '../track-filter/track-filter.component';
import { TrackSelectionService } from '../../services/track-selection.service';
import { NoisePointPopupComponent } from '../noise-point-popup/noise-point-popup.component';
import { NoiseTickService } from '../../services/noise-tick.service';
import { AuthService } from '../../../../core/auth/auth.service';
import { TrackLevel } from '../../../../core/models/traffic.models';
import { ApiService, VirtualNoisePointRaw } from '../../../../core/services/api.service';
import { AirportService } from '../../../../core/services/airport.service';
import { MetarService } from '../../../../core/services/metar.service';
import { NoiseDebugService } from '../../../../core/services/noise-debug.service';
import { AirportDto, ActiveAirportDto } from '../../../../core/models/airport.models';
import { Params, Router } from '@angular/router';
import { TrafficStatsService } from '../../services/traffic-stats.service';
import { TrackDiagnosticsService } from '../../../../core/services/track-diagnostics.service';
import { BasemapService } from '../../../../core/services/basemap.service';
import { BasemapId, BasemapLook } from '../../../../core/models/basemap.models';
import { ImageUrlService } from '../../../../core/services/image-url.service';
import { Reliability, ReliabilityComponent } from '../../../../core/reliability/reliability.component';
import { WhatsNew, WhatsNewComponent } from '../../../../core/releases/whats-new.component';
import { environment } from '../../../../../environments/environment';
import { OverlayUploadApiService } from '../../../../core/services/overlay-upload.service';
import { addAddressSearch } from '../../services/address-search';
import { OverlayRenderService } from '../../services/overlay-render.service';
import { TrackSyncService, SyncStats } from '../../services/track-sync.service';
import { NoiseFootprintLayerService } from '../../services/noise-footprint-layer.service';
import { FootprintDebugService } from '../../../../core/services/footprint-debug.service';
import { NavbarActionService } from '../../../../core/services/navbar-action.service';
import {
  OverlayUploadDto,
  OverlayLayerType,
  OVERLAY_LAYER_TYPES,
  OVERLAY_LAYER_LABELS,
  UploadProgress,
} from '../../../../core/models/overlay-upload.models';
import { refusalMessage } from '../../../../core/services/refusal-message';
import { HelpComponent } from '../../../../core/help/help.component'; import { storage } from '../../../../core/utils/safe-storage';
import { FlagComponent } from '../../../../shared/components/flag.component';
import { ACCESS_LEVEL_WORDS, LANGUAGES, TextPipe, chooseLanguage, language, tr } from '../../../../core/i18n/i18n';
import { StationTable, StationTableComponent } from '../station-table/station-table.component';
import { AirportLayersComponent } from '../airport-layers/airport-layers.component';
import { AeroLayersService } from '../../aero/aero-layers.service';
import { AERO_LAYERS } from '../../../../core/models/aero.models';
import { ModalFocusDirective } from '../../../../shared/directives/modal-focus.directive';
import { weatherText } from './weather-text';
import { shieldWindows } from '../../services/window-shield';
import { ForecastStore } from '../../../forecast/forecast-store';
import { ForecastWindowComponent } from '../../../forecast/forecast-window.component';
import { WhichAircraftWindow, WhichAircraftWindowComponent } from '../../../which-aircraft/which-aircraft-window.component';

// ── Leaflet default icon fix ──────────────────────────────────────────────────
function fixLeafletIconPaths(): void {
  const iconBase = 'leaflet/';   // copied from the package, see angular.json
  L.Marker.prototype.options.icon = L.icon({
    iconUrl:       `${iconBase}marker-icon.png`,
    iconRetinaUrl: `${iconBase}marker-icon-2x.png`,
    shadowUrl:     `${iconBase}marker-shadow.png`,
    iconSize:    [25, 41],
    iconAnchor:  [12, 41],
    popupAnchor: [1, -34],
    shadowSize:  [41, 41],
  });
}

// ── DMS coordinate formatter ──────────────────────────────────────────────────
function toDMS(deg: number, posDir: string, negDir: string): string {
  const dir = deg >= 0 ? posDir : negDir;
  const abs = Math.abs(deg);
  const d   = Math.floor(abs);
  const mf  = (abs - d) * 60;
  const m   = Math.floor(mf);
  const s   = ((mf - m) * 60).toFixed(1);
  return `${d}° ${m}′ ${s}″ ${dir}`;
}

// ── Clock helpers ─────────────────────────────────────────────────────────────

function utcNow(): string {
  const n  = new Date();
  const hh = String(n.getUTCHours()).padStart(2, '0');
  const mm = String(n.getUTCMinutes()).padStart(2, '0');
  const ss = String(n.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/**
 * Returns the current time in the given IANA timezone (e.g. "Europe/Brussels")
 * formatted as "HH:mm:ss".  Falls back to the browser's local time when the
 * timezone string is empty or unsupported.
 */
function localNow(timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      hour:     '2-digit',
      minute:   '2-digit',
      second:   '2-digit',
      hour12:   false,
      timeZone: timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
    }).format(new Date());
  } catch {
    // Fallback when the IANA id is unrecognised
    const n  = new Date();
    const hh = String(n.getHours()).padStart(2, '0');
    const mm = String(n.getMinutes()).padStart(2, '0');
    const ss = String(n.getSeconds()).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }
}

/**
 * Derive a short UTC-offset label from an IANA timezone, e.g. "UTC+1" or "UTC-5".
 * Used as the label next to the local time display.
 */
function utcOffsetLabel(timezone: string): string {
  if (!timezone) return 'LT';
  try {
    const parts = new Intl.DateTimeFormat('en', {
      timeZone:      timezone,
      timeZoneName:  'shortOffset',
    }).formatToParts(new Date());
    const tzName = parts.find(p => p.type === 'timeZoneName')?.value ?? '';
    // shortOffset returns strings like "GMT+1" or "GMT-5" → rewrite as UTC+1
    return tzName.replace('GMT', 'UTC') || 'LT';
  } catch {
    return 'LT';
  }
}

// ── VNP noise status (used by debug stats panel) ────────────────────────────
/** Live noise status for a single VNP, displayed in the debug stats card. */
interface VnpNoiseStatus {
  pointId:       string;
  pointName:     string;
  lp:            number | null;
  aircraftCount: number;
  hasData:       boolean;
  computing:     boolean;
  /** Human-readable reason for no-data state. */
  reason:        string;
}

// ─────────────────────────────────────────────────────────────────────────────

/** The name of a station is written by its owner. */
const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

// ── VNP config types ──────────────────────────────────────────────────────────
interface VnpFormPoint { id: string; name: string; lat: number; lon: number; enabled: boolean; influenceRadiusKm: number; coneHalfAngleDeg: number; isPublic: boolean; isTemporary?: boolean; }
interface VnpFormState extends VnpFormPoint { isNew: boolean; }

/** What moves a popup: its header, or all of a folded one. */
const POPUP_HANDLES = '.acp__header, .acp__compact, .npp__header, .npp__compact, .track-chooser header, .adr__head';

// The animation loop is driven by `requestAnimationFrame` (typically 60 Hz),
// so no fixed interval constant is needed.

@Component({
  selector: 'app-map',
  standalone: true,
  providers: [MapSceneService],
  imports: [CommonModule, FormsModule, DatePipe, ListeningConeComponent, TrackBundleComponent, TrackFilterComponent, ReplayBarComponent, DraggableDirective, Map3dComponent, BarMenuComponent, WhatsNewComponent, ReliabilityComponent, ForecastWindowComponent, WhichAircraftWindowComponent, StationTableComponent, AirportLayersComponent, ModalFocusDirective, HelpComponent, FlagComponent, TextPipe],
  templateUrl: './map.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./map.component.scss', './top-bar.scss'],
})
export class MapComponent implements AfterViewInit, OnDestroy {
  @ViewChild('mapContainer', { static: true })
  private mapContainer!: ElementRef<HTMLDivElement>;

  private readonly scene         = inject(MapSceneService);
  private readonly mapData       = inject(MapDataService);
  private readonly traffic       = inject(TrafficService);
  private readonly orchestration = inject(TrafficOrchestrationService);
  /** Unified traffic interface: orchestration (new pipeline) or legacy service. */
  private get trafficSvc() {
    return environment.useNewTrafficPipeline ? this.orchestration : this.traffic;
  }
  private readonly interpolation = inject(AircraftInterpolationService);
  private readonly noiseTick     = inject(NoiseTickService);
  private readonly replayNoise   = inject(ReplayNoiseService);
  private readonly debugSvc      = inject(DebugPanelService);
  private readonly appRef        = inject(ApplicationRef);
  private readonly envInjector   = inject(EnvironmentInjector);
  readonly authSvc               = inject(AuthService);
  private readonly router        = inject(Router);
  private readonly api           = inject(ApiService);
  private readonly airportSvc    = inject(AirportService);
  readonly metar                 = inject(MetarService);
  readonly posCache              = inject(FlightPositionCacheService);
  readonly noiseDbg              = inject(NoiseDebugService);
  readonly trafficStats          = inject(TrafficStatsService);
  readonly trackDiag             = inject(TrackDiagnosticsService);
  readonly basemapSvc            = inject(BasemapService);
  readonly imageUrl              = inject(ImageUrlService);
  private readonly overlayApi    = inject(OverlayUploadApiService);
  readonly overlayRender         = inject(OverlayRenderService);
  readonly trackSync             = inject(TrackSyncService);
  private readonly footprint     = inject(NoiseFootprintLayerService);
  readonly footprintDbg          = inject(FootprintDebugService);
  private readonly navAction     = inject(NavbarActionService);

  private map!: L.Map;
  private markersLayer!:         L.LayerGroup;
  private trafficLayer!:         L.LayerGroup;
  private bboxLayer!:            L.LayerGroup;
  /** Dedicated SVG renderer for the debug overlay – never shared with other layers. */
  private debugOverlayRenderer!: L.SVG;

  /** icao24 → Leaflet marker (reused across frames to avoid DOM churn). */
  private aircraftMarkers: Record<string, L.Marker> = {};

  /** icao24 → Angular ComponentRef for the popup (destroyed when marker removed). */
  private popupRefs: Record<string, import('@angular/core').ComponentRef<AircraftPopupComponent>> = {};

  /** pointId → Angular ComponentRef for the noise popup. */
  private noisePopupRefs: Record<string, import('@angular/core').ComponentRef<NoisePointPopupComponent>> = {};

  /** pointId → Leaflet marker (kept for live icon updates). */
  private noiseMarkers: Record<string, L.Marker> = {};

  /** icao24 → debug target dot (CircleMarker). */
  private debugTargets: Record<string, L.CircleMarker> = {};

  /** icao24 → debug dashed line (Polyline). */
  private debugLines: Record<string, L.Polyline> = {};

  /** icao24 → future-position dot (+15 s ahead, orange). */
  private debugFutureDots: Record<string, L.CircleMarker> = {};

  /** icao24 → dotted line from current → future position. */
  private debugFutureLines: Record<string, L.Polyline> = {};

  /**
   * When true the debug overlay draws the full smooth interpolated track
   * (all 4-second points linked) for every aircraft instead of just the
   * next-target dot and the +15 s dead-reckoned arrow.
   */
  readonly showFullTrack = signal(false);

  /**
   * icao24 → "past" portion of the full track polyline.
   * Spans points whose wallMs ≤ marker.evalMs — i.e. the trajectory the
   * aircraft has already flown over. Drawn in violet (Tier3) or sky (Tier2).
   */
  private fullTrackPolylines: Record<string, L.Polyline> = {};

  /**
   * icao24 → "future" portion of the full track polyline (look-ahead).
   * Spans points whose wallMs ≥ marker.evalMs — i.e. the trajectory the
   * aircraft will fly over until now. Drawn dashed orange.
   */
  private fullTrackFuturePolylines: Record<string, L.Polyline> = {};

  /** icao24 → active HTTP subscription for the track fetch. */
  private fullTrackSubs: Record<string, import('rxjs').Subscription> = {};

  /** Interval handle that refreshes full tracks every 30 s while the toggle is on. */
  private _fullTrackRefreshTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * Last monoNow at which the past/future split was refreshed.
   * Rate-limits the per-frame split refresh to once every SPLIT_REFRESH_MS.
   */
  private _lastFullTrackSplitMs = 0;
  private static readonly SPLIT_REFRESH_MS = 200;

  /** Dedicated layer for flight trail polylines (drawn below aircraft markers). */
  private trails!: TrailLayer;

  /**
   * icao24 → last heading rendered.
   * We only rebuild the SVG icon when heading changes by > 1° to avoid
   * unnecessarily replacing DOM nodes on every frame.
   */
  private lastHeading: Record<string, number> = {};
  /** What else the icon of each aircraft depends on. */
  private lastLook: Record<string, string> = {};
  /** Pictures explained in the legend, half of their size on the map at most. */
  readonly trafficLegend = ([
    'QuadJet', 'WideBody', 'NarrowBody', 'RegionalJet', 'BusinessJet', 'Fighter',
    'QuadPropeller', 'LargePropeller', 'TwinPropeller', 'LightPropeller',
    'Helicopter', 'FireVehicle', 'BirdControl', 'ServiceVehicle',
  ] as const).map(kind => ({
    label: TRAFFIC_KINDS[kind].label,
    svg:   inject(DomSanitizer).bypassSecurityTrustHtml(   // constant
      trafficSvg(kind, 0, false, Math.min(28, TRAFFIC_KINDS[kind].size * 0.6))),
  }));

  /** setInterval handle for the debug overlay loop (independent of traffic). */
  private debugOverlayTimerId: number | null = null;

  private noiseSub?:      Subscription;
  private noiseTickSub?:  Subscription;
  private trafficSub?:    Subscription;
  private delaySub?:      Subscription;
  private debugSub?:      Subscription;
  private authSub?:       Subscription;
  private airportSub?:    Subscription;
  private airportSearchTimer: ReturnType<typeof setTimeout> | null = null;

  // ── Live, or whole flights of a past day ───────────────────────────────────
  readonly mode       = this.scene.mode;
  readonly replay     = inject(ReplayService);
  readonly history            = inject(TrackHistoryService);
  readonly trackSelection     = inject(TrackSelectionService);
  /** Off: past flights only. */
  readonly liveEnabled: boolean = environment.live;
  /** The map once it exists, for the components that draw on it. */
  readonly leafletMap = signal<L.Map | null>(null);
  /** Day asked by the address, then the one shown. */
  readonly trackDate  = signal<string | null>(null);
  readonly dayLabel   = dayLabel;
  /** What to start again when Live comes back. */
  private _trafficBefore = true;

  // ── Weather: now, or at the moment shown of the past day ───────────────────
  /** Seconds, not the fractions of the replay: the text changes once per second. */
  private readonly weatherUtc = computed(() => Math.floor(this.mode() === 'replay' ? this.replay.shown() : this.history.weatherAt()));
  readonly weather     = computed(() => this.mode() === 'live' ? this.metar.current() : this.history.reportAt(this.weatherUtc()));
  /** The clocks of the bar. During a replay they show the moment replayed: the time of now would be taken for it. */
  readonly barClock    = computed(() => {
    if (this.mode() !== 'replay' || !this.replay.ready()) return { utc: this.utcClock(), local: this.localClock(), label: this.localClockLabel(), past: false };
    const utc = Math.floor(this.replay.shown()), zone = this.history.timezone();
    return { utc: airportClock(utc, 'UTC'), local: airportClock(utc, zone), label: offsetLabel(utc, zone), past: true };
  });
  readonly weatherTime = computed(() => ({
    local: airportClock(this.weatherUtc(), this.history.timezone()), utc: airportClock(this.weatherUtc(), 'UTC'),
  }));

  /** The 3D map, over the flat one. */
  readonly in3d = signal(false);

  show3d(on: boolean): void {
    if (on === this.in3d()) return;
    if (on) this.windows.show('cameras', 'scene', 'day');
    this.map.closePopup();
    this.pins.closeAll();
    this.in3d.set(on);
    // The flat map draws the tracks once; the 3D one moves.
    if (this.mode() === 'tracks') { if (on) this.scene.start(); else this.scene.stop(); }
  }

  setMode(mode: MapMode): void {
    const before = this.mode();
    if (mode === before || (mode === 'live' && !this.liveEnabled)) return;
    this.map.closePopup();
    this.pins.closeAll();
    if (before === 'live') {
      this._trafficBefore = this.trafficEnabled();
      this.toggleTraffic(false);
      this.noiseTick.stop();
      this.metar.stop();
      this.hideSplash();   // it waits for the live traffic
    } else if (before === 'replay') {
      this.history.weatherAt.set(this.replay.now());   // the tracks keep the weather of this moment
      this.replayNoise.stop();
      this.replay.stop();
      this.scene.stop();
      this.clearAircraftMarkers();
    }
    // Asked from the tracks with some flights left out: only those shown there are played.
    if (mode === 'replay') this.replay.only.set(before === 'tracks' && this.history.shown().length < this.history.flights().length
      ? new Set(this.history.shown().map(t => t.id)) : null);
    this.mode.set(mode);
    if (mode !== 'live') this.windows.show(mode === 'replay' ? 'replay' : 'flights');
    if (mode === 'tracks' && this.in3d()) this.scene.start();
    this.footprint.follow(mode === 'replay' ? () => this.replay.now() : null);
    if (mode === 'replay') {
      this.scene.start();
      if (this.noiseCalcEnabled()) this.replayNoise.start();
    }
    if (mode === 'live') {
      this.history.stop();
      this.trackDate.set(null);
      this.toggleTraffic(this._trafficBefore);
      this.metar.start();
      if (this.noiseCalcEnabled()) this.noiseTick.start();
      this.setAddress(null);
    }
    // The stations lose their level, or wait for the next one.
    this.lastLpRendered = {};
    Object.keys(this.noiseMarkers).forEach(id => this.refreshNoiseMarkerIcon(id, null));
  }

  onTrackDate(date: string): void {
    this.trackDate.set(date);
    this.setAddress({ mode: 'tracks', day: date });
  }

  onReplayMoment(m: { date: string; time: string; speed: number }): void {
    this.trackDate.set(m.date);
    this.setAddress({ mode: 'replay', t: `${m.date}T${m.time}`, speed: m.speed });
  }

  /** From the tracks to the replay, a few seconds after this flight comes in, with its popup open. */
  replayFlight(flight: HistoryTrack): void {
    this.replay.ask(flight.startUtc + 5, flight.icao24);
    this.map.panTo([flight.points[0][1], flight.points[0][2]]);
    this.setMode('replay');
  }

  /** Both draw on the map and stand at the same place: one at a time. */
  toggleFeature(which: 'forecast' | 'which'): void {
    const [asked, other] = which === 'forecast' ? [this.forecastStore, this.whichWindow] : [this.whichWindow, this.forecastStore];
    other.open.set(false);
    asked.open.update(on => !on);
  }

  /** The replay a little before this aircraft is the nearest to the place asked. */
  watchAircraft(aircraft: PlaceAircraft): void {
    this.replay.ask(aircraft.nearestUtc - 30, aircraft.icao24);
    this.setMode('replay');
  }

  /** Keeps the mode and the moment in the address, so that a link or a refresh finds them again. */
  private setAddress(queryParams: Params | null): void {
    void this.router.navigate(['/map'], { queryParams: queryParams ?? {}, replaceUrl: true });
  }

  private hideSplash(): void {
    const hide = (window as unknown as Record<string, unknown>)['n2qHideSplash'];
    if (typeof hide === 'function') (hide as () => void)();
    this.reliability.firstVisit();   // over the splash, it would be the first thing seen
  }

  // ── Template signals ───────────────────────────────────────────────────────
  readonly news           = inject(WhatsNew);
  /** How far the levels can be trusted: told at the first visit. */
  readonly reliability    = inject(Reliability);
  readonly stationTable   = inject(StationTable);
  readonly forecastStore  = inject(ForecastStore);
  readonly whichWindow    = inject(WhichAircraftWindow);
  /** Runways, beacons, routes and airspace of the airport, behind the noise. */
  readonly aero           = inject(AeroLayersService);
  readonly aeroLayers     = AERO_LAYERS;
  /** The corridor layer whose routes are listed in the menu. */
  readonly aeroUnfolded   = signal<string | null>(null);
  readonly aeroNames: Record<string, string> = { runways: tr('Runways'), navaids: tr('Radio beacons'), fixes: tr('Points'), sid: tr('Departure routes'), star: tr('Arrival routes'), approach: tr('Approaches'), depCorridors: tr('Departure corridors'), appCorridors: tr('Approach corridors'), airspace: tr('Controlled airspace') };
  private readonly _aeroAirport = effect(() => { const icao = this.activeAirport().icao; if (icao) untracked(() => this.aero.load(icao)); });
  readonly languages      = LANGUAGES;
  readonly language       = language();
  readonly chooseLanguage = chooseLanguage;
  readonly weatherText    = weatherText;
  readonly isLoading      = signal(true);
  readonly error          = signal<string | null>(null);
  /** The noise points could not be read; they are asked again by themselves. */
  readonly pointsFailed   = this.mapData.failed;
  /** One missed read is not worth a warning: the tracks cover it. */
  readonly connectionLost = computed(() => this.orchestration.failures() >= 2);

  retryNow(): void {
    if (this.pointsFailed()) this.mapData.reload();
    if (this.trafficEnabled()) this.orchestration.refresh();
  }
  // Traffic always-on with a mandatory delay — live mode is removed
  readonly trafficEnabled = signal(true);
  /** Always true — delay is mandatory. Kept as a signal so templates still compile. */
  readonly delayedEnabled = signal(true);
  readonly aircraftCount  = signal(0);
  readonly debugEnabled   = this.scene.traced;
  readonly debugEntries   = signal<LogEntry[]>([]);
  /** Active tab inside the debug panel: 'log' | 'stats' | 'diagnostics' | 'footprint' */
  readonly activeDebugTab = signal<'log' | 'stats' | 'diagnostics' | 'footprint'>('log');
  /** ICAO24 of the currently selected aircraft (popup open). Used to load track diagnostics. */
  readonly selectedIcao24 = this.scene.selected;
  /**
   * Track source info for the currently selected aircraft.
   * Updated whenever the diagnostics tab is activated or the selected aircraft changes.
   * Shows whether the animation is using the smoothed, interpolated, or DR pipeline.
   */
  readonly selectedTrackSourceInfo = signal<TrackSourceInfo | null>(null);

  /**
   * Exposed to the template so the debug panel can bind to tick stats.
   * Returns the current signal value as a plain object snapshot — Angular
   * reads this during change detection and sees a stable value within the
   * same CD cycle because the signal is only updated via tickStats.set()
   * (never mutated in place), preventing NG0100.
   */
  get animTickStats(): import('../../services/aircraft-interpolation.service').TickStats {
    return this.interpolation.tickStats();
  }

  /**
   * Per-tick tier degradation summary — consumed by the right-hand column of
   * the Animation Pipeline debug card ("Why not best tier?").
   */
  get animPipelineSummary(): import('../../../../core/models/tier-decision.models').TierDegradationSummary {
    return this.interpolation.pipelineSummary();
  }

  /**
   * Per-tick timestamp info for the Animation Pipeline debug card.
   * Shows renderNowMs, smoothEvalNowMs and the tolerance used.
   */
  get animPipelineTimeInfo(): import('../../../../core/models/tier-decision.models').PipelineTimeInfo {
    return this.interpolation.pipelineTimeInfo();
  }

  /**
   * Live sync stats from TrackSyncService — revision, divergence counters, etc.
   * Bound via async pipe in the template.
   */
  get syncStats$() { return this.trackSync.stats$; }

  /**
   * True when the mismatch assertion fires: the position from the smoothed
   * TrackSeries differs > 25 m from the checkpoint-chain position for the
   * currently selected aircraft.  Displayed as a warning in the debug panel.
   */
  get pipelinesMismatch(): boolean { return this.interpolation.pipelinesMismatch; }

  /**
   * Whether the new deterministic window pipeline is active.
   * Bound in the debug panel stats card.
   */
  readonly useNewPipeline = environment.useNewTrafficPipeline;

  /**
   * Latest window view response (tier breakdown, display time).
   */
  get liveView() {
    return this.orchestration.view$.value;
  }

  /** When true, the noise-trace sub-mode is active inside the debug panel. */
  readonly noiseDebugMode = signal(false);
  readonly bboxEnabled    = signal(false);
  /** Reactive auth state — bound to the AuthService signals (automatically reactive). */
  readonly isLoggedIn     = computed(() => this.authSvc.isLoggedIn());
  readonly currentUser    = computed(() => this.authSvc.currentUser());
  /** True only when the user holds Feature.SwitchAirport (Admin+). */
  readonly canSwitchAirport = computed(() => this.authSvc.hasPermission('Feature.SwitchAirport'));
  /** True only when the user holds Feature.DebugMode (Admin+). */
  readonly canUseDebug    = computed(() => this.authSvc.hasPermission('Feature.DebugMode'));

  // ── Tools submenu permission guards ──────────────────────────────────────
  /** Sensors panel: requires Feature.ViewVnp (standard users and above). */
  readonly canUseSensors  = computed(() => this.authSvc.hasPermission('Feature.ViewVnp'));
  /** Its three actions each have their own permission, as on the server. */
  readonly canCreateVnp   = computed(() => this.authSvc.hasPermission('Feature.CreateVnp'));
  readonly canEditVnp     = computed(() => this.authSvc.hasPermission('Feature.EditVnp'));
  readonly canDeleteVnp   = computed(() => this.authSvc.hasPermission('Feature.DeleteVnp'));
  /** Without it, the points of this user disappear when they sign out. */
  readonly canForecast    = computed(() => this.authSvc.hasPermission('Feature.ViewNoiseForecast'));
  readonly canIdentify    = computed(() => this.authSvc.hasPermission('Feature.IdentifyAircraft'));
  readonly canKeepVnp     = computed(() => this.authSvc.hasPermission('Feature.KeepVnp'));
  /** The three above are for the user's own points; this one for those that everybody sees. */
  readonly canManagePublicVnp = computed(() => this.authSvc.hasPermission('Feature.ManagePublicVnp'));
  /** Layers panel: requires Feature.UploadOverlay (admin/premium). */
  readonly canUseLayers   = computed(() => this.authSvc.hasPermission('Feature.UploadOverlay'));
  /** Settings panel: requires Feature.SavePersonalConfig (standard users and above). */
  readonly canUseSettings = computed(() => this.authSvc.hasPermission('Feature.SavePersonalConfig'));
  /** True when at least one Tools submenu item is accessible — drives Tools group visibility. */
  readonly canUseAnyTool  = computed(() => this.canUseSensors() || this.canUseLayers() || this.canUseSettings());

  // ── Track level ──────────────────────────────────────────────────────────
  readonly trackLevels: { value: TrackLevel; label: string }[] = [
    { value: 'SmoothedInterpolated', label: tr('Smoothed (reference)') },
    { value: 'Interpolated',         label: tr('Filtered, not smoothed') },
    { value: 'Raw',                  label: tr('Raw data') },
  ];
  readonly trackLevel       = this.orchestration.level;
  /** How far behind real time the map is, in seconds. */
  readonly delayS           = computed(() => this.interpolation.displayDelayMs() / 1000);
  readonly trackLevelError  = signal(false);
  /** The level is shared by all visitors, so only administrators change it. */
  readonly canSetTrackLevel = computed(() => this.authSvc.hasPermission('Feature.ViewAdminPanel'));

  setTrackLevel(select: HTMLSelectElement): void {
    this.trackLevelError.set(false);
    this.api.setTrackLevel(select.value as TrackLevel).subscribe({
      next: res => this.trackLevel.set(res.level),
      error: () => {
        this.trackLevelError.set(true);
        select.value = this.trackLevel();
      },
    });
  }

  // ── Menus of the top bar, and the windows they open ───────────────────────
  readonly menus   = inject(BarMenus);
  readonly windows = inject(MapWindowsService);
  readonly windowList = computed(() => windowsOf(this.mode(), this.in3d()));
  readonly accessLevel = (name?: string | null) => name ? tr(ACCESS_LEVEL_WORDS[name] ?? name) : '';   // one line: see i18n.spec
  readonly modes: Record<MapMode, { icon: string; label: string; about: string }> = {
    live:   { icon: '🔴', label: tr('Live'),   about: tr('The aircraft now, a little late') },
    replay: { icon: '⏪', label: tr('Replay'), about: tr('A past day, played again') },
    tracks: { icon: '〰', label: tr('Tracks'), about: tr('Whole flights of a past day') },
  };
  readonly modeList: MapMode[] = this.liveEnabled ? ['live', 'replay', 'tracks'] : ['replay', 'tracks'];

  showAllWindows(): void { this.windows.show(...this.windowList().map(w => w.id)); }

  // ── Where is this station? ────────────────────────────────────────────────
  readonly locator = inject(StationLocatorService);
  readonly sign    = stationSign;
  readonly stationNames = signal(storage.getItem('n2q.station-names') !== 'off');
  /** The window of the stations lets the map show them. */
  readonly vnpAside = signal(false);
  private beacon?: StationBeacon;
  private readonly _names = effect(() => {
    const on = this.stationNames();
    storage.setItem('n2q.station-names', on ? 'on' : 'off');
    this.mapContainer.nativeElement.classList.toggle('vnp-names-hidden', !on);
  });
  private readonly _locate = effect(() => {
    const asked = this.locator.asked(), map = this.leafletMap();
    if (!map || this.in3d()) return;   // the 3D map does it itself
    untracked(() => {
      if (!asked) { this.beacon?.hide(); return; }
      if (!this.vnpMarkersVisible()) this.toggleVnpMarkers(true);
      this.beacon ??= new StationBeacon(map, () => this.locator.done());
      // Once the window has moved aside.
      setTimeout(() => this.beacon!.show(asked.station, map.getContainer().getBoundingClientRect(), this.inTheWay()));
    });
  });

  /** What stays in front of the map while it goes to a station. */
  private inTheWay(): DOMRect[] {
    return [...document.querySelectorAll('.pinned-popup, .vnp-modal, .map-container app-track-bundle')].map(e => {
      const { width, height, left, top } = e.getBoundingClientRect();
      // On its way to the side: where it will be.
      return e.classList.contains('vnp-modal--aside') ? new DOMRect(window.innerWidth - 12 - width, 60, width, height) : new DOMRect(left, top, width, height);
    }).filter(r => r.width > 0);
  }

  showVnp(p: VnpFormPoint): void {
    if (window.innerWidth <= 768) this.closeVnpConfig(); else this.vnpAside.set(true);
    this.locator.locate(p.id, p);
  }

  readonly mouseCoords    = signal<{ lat: number; lon: number } | null>(null);
  /** UTC clock string updated every second, e.g. "14:32:07". */
  readonly utcClock       = signal<string>(utcNow());
  /** Local time at the active airport, updated every second. */
  readonly localClock     = signal<string>('');
  /** UTC-offset label for the active airport, e.g. "UTC+1". Updated on airport change. */

  /**
   * Per-VNP noise status snapshot used by the debug stats card.
   * Updated on every noise tick result.
   */
  readonly noisePointStatuses = signal<VnpNoiseStatus[]>([]);

  /** Count of VNPs currently producing Lp (for the debug stats summary bar). */
  readonly noiseActiveCount   = () => this.noisePointStatuses().filter(s => s.hasData).length;
  /** Count of VNPs in "computing" state (aircraft on screen but outside radius). */
  readonly noiseComputingCount = () => this.noisePointStatuses().filter(s => s.computing).length;
  /** Count of VNPs with no data and not computing. */
  readonly noiseNoDataCount   = () => this.noisePointStatuses().filter(s => !s.hasData && !s.computing).length;
  readonly localClockLabel = signal<string>('LT');

  // ── Display Settings modal ─────────────────────────────────────────────────
  readonly settingsOpen        = signal(false);
  /** Show/hide the listening cone of each VNP on the map. */
  readonly vnpCirclesVisible   = signal(true);
  /** Show/hide the VNP markers themselves. */
  readonly vnpMarkersVisible   = signal(true);
  /** Enable/disable the noise computation engine (NoiseTickService). */
  readonly noiseCalcEnabled    = signal(true);
  /** Collapse / expand the bottom-right legend card. */
  readonly legendCollapsed     = signal(false);
  /** Collapse / expand the bottom-left disclaimer panel. Folded where it would cover the weather, above it. */
  readonly disclaimerCollapsed = signal(window.innerHeight < 1060);
  /** Collapse / expand the weather. Folded on a phone. */
  readonly metarCollapsed      = signal(window.innerWidth <= 640);

  // ── Airport selector ──────────────────────────────────────────────────────
  /** Expose active airport to the template. */
  readonly activeAirport       = this.airportSvc.active;
  readonly airportSearchQuery  = signal('');
  readonly airportSearchResults= signal<AirportDto[]>([]);
  readonly airportSearchOpen   = signal(false);
  readonly airportSwitching    = signal(false);

  // ── VNP Configuration ─────────────────────────────────────────────────────
  readonly vnpConfigOpen = signal(false);
  readonly defaultCone   = DEFAULT_CONE;
  readonly vnpPlacing    = signal(false);
  readonly vnpSaving     = signal(false);
  readonly vnpPoints     = signal<VnpFormPoint[]>([]);
  readonly vnpForm       = signal<VnpFormState | null>(null);
  readonly vnpFormError  = signal<string | null>(null);
  readonly vnpMaxPrivate = signal(0);
  /** On the server, all airports together. */
  readonly vnpPrivateCount = signal(0);
  readonly vnpLimitReached = computed(() => this.vnpPrivateCount() >= this.vnpMaxPrivate());

  /** When true, a map click during place mode returns to the open form (remap). */
  private _vnpRemapping = false;
  private _vnpPlaceHandler: ((e: L.LeafletMouseEvent) => void) | null = null;

  // ── Upload Overlay State ──────────────────────────────────────────────────
  /** Expose layer types + labels to template */
  readonly overlayLayerTypes  = OVERLAY_LAYER_TYPES;
  readonly overlayLayerLabels = OVERLAY_LAYER_LABELS;

  /** One-line geometry hint shown next to the layer-type dropdown. */
  readonly overlayGeomHints: Record<OverlayLayerType, string> = {
    RunwaysOverlay:  'Polygon / LineString / MultiPolygon',
    NavaidsOverlay:  'Point / MultiPoint',
    FixesOverlay:    'Point / MultiPoint',
    ProceduresSID:   'LineString / MultiLineString (or Point)',
    ProceduresSTAR:  'LineString / MultiLineString (or Point)',
    AirspaceCTR:     'Polygon / MultiPolygon',
    AirspaceOther:   'Polygon / MultiPolygon',
    GenericOverlay:  tr('Any geometry type accepted'),
  };

  readonly uploadedLayers     = signal<OverlayUploadDto[]>([]);
  readonly uploadProgress     = signal<UploadProgress>({ state: 'idle' });
  readonly uploadLayerType    = signal<OverlayLayerType>('RunwaysOverlay');
  readonly uploadIcao         = signal<string>('');
  readonly uploadFile         = signal<File | null>(null);
  readonly overlayPanelOpen   = signal(false);

  private _clockTimer:      ReturnType<typeof setInterval> | null = null;
  /** 4-second interval that records the visible aircraft positions to the JSON cache. */
  private _radarLapTimer:   ReturnType<typeof setInterval> | null = null;

  /** 1-second interval that re-computes the noise debug trace when both aircraft+VNP selected. */
  private _noiseDebugTimer: ReturnType<typeof setInterval> | null = null;

  // ── Popup size preferences (remembered across open/close cycles) ──────────
  /** Last chosen compact state for aircraft popups – applies to every new one opened. */
  private _aircraftPopupCompact = false;
  /** Last chosen compact state for VNP popups – applies to every new one opened. */
  private _vnpPopupCompact = false;

  // ─── Lifecycle ───────────────────────────────────────────────────────────────

  ngAfterViewInit(): void {
    fixLeafletIconPaths();
    this.initMap();
    this.loadPoints();
    // Start METAR polling (fetches immediately, then every 5 min)
    if (this.liveEnabled) this.metar.start();
    // UTC + local airport clock – tick every second
    this._clockTimer = setInterval(() => {
      this.utcClock.set(utcNow());
      const tz = this.airportSvc.active()?.timezone ?? '';
      this.localClock.set(localNow(tz));
    }, 1000);

    // Seed local clock immediately with the default airport timezone (EBCI = Europe/Brussels)
    const initTz = this.airportSvc.active()?.timezone ?? 'Europe/Brussels';
    this.localClockLabel.set(utcOffsetLabel(initTz));
    this.localClock.set(localNow(initTz));

    // ── Radar-lap cache: record visible aircraft every 4 seconds ────────────
    // Uses the highest-quality backend tracks (Tier 3 → Tier 2 → animated fallback)
    // rather than the animated interpolated states, so cached positions reflect
    // the true flight path at the best available precision.
    this._radarLapTimer = setInterval(() => {
      if (!this.map) return;
      const b      = this.map.getBounds();
      const bounds = {
        north: b.getNorth(), south: b.getSouth(),
        west:  b.getWest(),  east:  b.getEast(),
      };
      // Use getBestVisibleStates so the cache always reads the SAME smoothed
      // series as the animation loop (no divergence between marker and polyline).
      const states = this.interpolation.getBestVisibleStates(Date.now());
      this.posCache.recordLap(states, bounds, this.airportSvc.active().icao);
    }, 4_000);

    // ── Auto-start traffic (delay is mandatory and always enabled) ──────────
    if (this.liveEnabled) this.trafficSvc.enable();
    this.scene.onFrame(this.drawFrame);
    this.scene.start();

    this.leafletMap.set(this.map);
    const asked = this.router.parseUrl(this.router.url).queryParamMap;
    if (asked.get('mode') === 'tracks') {
      this.trackDate.set(/^\d{4}-\d\d-\d\d$/.test(asked.get('day') ?? '') ? asked.get('day') : null);
      this.setMode('tracks');
    }
    if (asked.get('mode') === 'replay') {
      const [, date, time] = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)$/.exec(asked.get('t') ?? '') ?? [];
      this.trackDate.set(date ?? null);
      // The time zone of the airport is not known yet: this one is right for Charleroi.
      this.replay.ask(date ? airportUtc(date, time, this.airportSvc.active()?.timezone || 'Europe/Brussels') : null);
      this.replay.setSpeed(+(asked.get('speed') ?? 1));
      this.setMode('replay');
    }
    if (!this.liveEnabled && this.mode() === 'live') this.setMode('replay');
    // From the page of the stations: as soon as they are on the map.
    const wanted = asked.get('station');
    if (wanted) this.kept.add(this.mapData.points$.pipe(filter(all => all.features.some(f => f.properties.id === wanted)), first()).subscribe(() => setTimeout(() => this.locator.locate(wanted))));

    // ── Airport: load active from backend, then react to changes ────────────
    this.airportSvc.loadActive();
    this.airportSub = this.airportSvc.airportChanged$.subscribe(dto => {
      this.onAirportChanged(dto);
    });

    // ── Load uploaded overlays and render enabled ones ───────────────────
    this.loadUploadedLayers();

    // ── Navbar tool actions (bridge from shared navbar to map) ──────────
    this.kept.add(this.navAction.openSensors$.subscribe(() => this.openVnpConfig()));
    this.kept.add(this.navAction.openLayers$.subscribe(() => this.openOverlayPanel()));
    this.kept.add(this.navAction.openSettings$.subscribe(() => this.openSettings()));

    // ── Address search geocoder (lazy-loaded, feature-flagged) ──────────
    void this.initGeocoder();

    // ── Noise marker icon updates ───────────────────────────────────────────
    // Every second, from the timeline sent by the server.
    if (this.mode() === 'live') this.noiseTick.start();
    this.noiseTickSub = this.noiseTick.data$.subscribe(map => {
      const statuses: VnpNoiseStatus[] = [];
      map.forEach((item, pointId) => {
        // "computing" = aircraft in the air on the map, but none heard at this point:
        // all outside its radius, or below MinContributionLp.
        const airborne  = this.scene.airborne;
        const computing = !item.hasData && airborne > 0;

        // No old value: a point without aircraft must not look noisy.
        const displayLp = item.hasData ? item.lpTotal_dB : null;

        this.refreshNoiseMarkerIcon(
          pointId,
          displayLp,
          item.aircraftCount,
          computing
        );

        // Build per-VNP status for the debug stats card
        const feature = this.mapData.getFeatureById?.(pointId);
        const name = feature?.properties?.name ?? pointId;
        let reason = '';
        if (item.hasData) {
          reason = `${item.aircraftCount} aircraft in the cone → Lp computed`;
        } else if (airborne === 0) {
          reason = 'No airborne aircraft visible on map';
        } else if (item.aircraftCount === 0) {
          // Aircraft were evaluated but none reached MinContributionLp
          // (could be outside the cone, or inside but too far/quiet)
          reason = `${airborne} airborne evaluated — all outside the cone or below noise threshold`;
        } else {
          reason = `${airborne} airborne on screen — being computed`;
        }
        statuses.push({
          pointId,
          pointName:     name,
          lp:            displayLp,
          aircraftCount: item.aircraftCount,
          hasData:       item.hasData,
          computing,
          reason,
        });
      });
      if (statuses.length > 0) {
        this.noisePointStatuses.set(statuses.sort((a, b) => a.pointName.localeCompare(b.pointName)));
      }
    });
  }

  /** What listens to services that outlive this page: ended with it, or every visit would stay in memory. */
  private readonly kept = new Subscription();

  ngOnDestroy(): void {
    this.kept.unsubscribe();
    this.scene.stop();
    this.stopDebugOverlayLoop();
    if (this._clockTimer)            clearInterval(this._clockTimer);
    if (this._radarLapTimer)         clearInterval(this._radarLapTimer);
    if (this._noiseDebugTimer)       clearInterval(this._noiseDebugTimer);
    if (this._fullTrackRefreshTimer) clearInterval(this._fullTrackRefreshTimer);
    this.clearFullTracks();
    this.noiseSub?.unsubscribe();
    this.noiseTickSub?.unsubscribe();
    this.trafficSub?.unsubscribe();
    this.delaySub?.unsubscribe();
    this.debugSub?.unsubscribe();
    this.authSub?.unsubscribe();
    this.airportSub?.unsubscribe();
    if (this.airportSearchTimer) clearTimeout(this.airportSearchTimer);
    this.pins?.closeAll();
    Object.keys(this.popupRefs).forEach(id => this.destroyPopupRef(id));
    Object.keys(this.noisePopupRefs).forEach(id => this.destroyNoisePopupRef(id));
    this.replayNoise.stop();
    this.replay.stop();
    this.history.stop();
    this.noiseTick.stop();
    this.metar.stop();
    this.traffic.disable();
    this.orchestration.disable();
    this.footprint.detach();
    this.unshield?.();
    this.map?.remove();
  }

  // ─── Template actions ─────────────────────────────────────────────────────

  toggleTraffic(enabled: boolean): void {
    this.trafficEnabled.set(enabled);
    if (enabled) {
      this.trafficSvc.enable();
      this.scene.start();
    } else {
      this.scene.stop();
      this.trafficSvc.disable();
      this.clearAircraftMarkers();
      this.aircraftCount.set(0);
    }
  }

  /** No-op — delay mode is always active and cannot be disabled. */
  toggleDelay(_enabled: boolean): void { /* delay is mandatory */ }

  toggleDebug(): void {
    this.debugSvc.toggle();
    const isNowEnabled = this.debugSvc.enabled;
    this.debugEnabled.set(isNowEnabled);

    // Show/hide the dedicated pane – never add/remove the layer from the map.
    // Adding/removing detaches the SVG renderer and breaks rendering until
    // a forced redraw (zoom/pan).  Toggling CSS display is instant and safe.
    const pane = this.map?.getPane('debugPane');
    if (pane) {
      pane.style.display = isNowEnabled ? '' : 'none';
    }

    if (isNowEnabled) {
      this.startDebugOverlayLoop();
      this.trafficStats.start();
    } else {
      this.debugSvc.clear();
      this.stopDebugOverlayLoop();
      this.clearDebugOverlay();
      this.trafficStats.stop();
    }
  }

  /** Copies the raw diagnostics JSON to the clipboard. */
  copyDiagJson(data: object): void {
    navigator.clipboard.writeText(JSON.stringify(data, null, 2))
      .then(() => this.debugSvc.info('[Diag] Copied diagnostics JSON to clipboard.'))
      .catch(() => this.debugSvc.warn('[Diag] Clipboard write failed.'));
  }

  clearDebug(): void { this.debugSvc.clear(); }

  // ── Footprint debug panel actions ──────────────────────────────────────────

  /** Copies the active footprint cache key to clipboard. */
  fpCopyCacheKey(): void {
    const key = this.footprintDbg.state().activeCacheKey;
    if (!key) return;
    navigator.clipboard.writeText(key)
      .then(() => this.debugSvc.info(`[Footprint] Cache key copied: ${key}`))
      .catch(() => this.debugSvc.warn('[Footprint] Clipboard write failed.'));
  }

  /** Copies a JSON summary of the last footprint request context to clipboard. */
  fpCopyRequestJson(): void {
    const fp = this.footprintDbg.state();
    const payload = {
      icao24:          fp.selectedIcao24,
      currentAltFt:    fp.currentAltitudeFt,
      profileAltFt:    fp.profileAltitudeFt,
      cacheKey:        fp.activeCacheKey,
      lastRequestUrl:  fp.lastRequestUrl,
      lastLatencyMs:   fp.lastLatencyMs,
      requestState:    fp.requestState,
      lastHttpStatus:  fp.lastHttpStatus,
      requestsTotal:   fp.requestsTotal,
      requestsSuccess: fp.requestsSuccess,
      requestsError:   fp.requestsError,
      cacheHits:       fp.cacheHits,
      cacheMisses:     fp.cacheMisses,
    };
    navigator.clipboard.writeText(JSON.stringify(payload, null, 2))
      .then(() => this.debugSvc.info('[Footprint] Request JSON copied.'))
      .catch(() => this.debugSvc.warn('[Footprint] Clipboard write failed.'));
  }

  /**
   * Force recompute: clears the frontend profile cache so the next tick
   * triggers a fresh backend request (bypasses in-memory cache).
   * Does NOT clear the backend server-side cache.
   */
  fpForceRecompute(): void {
    this.footprint.clearProfileCache();
    this.debugSvc.info('[Footprint] Profile cache cleared — next tick will re-fetch.');
  }

  /** Switches the debug panel to the given tab; loads diagnostics on first activation. */
  switchDebugTab(tab: 'log' | 'stats' | 'diagnostics' | 'footprint'): void {
    this.activeDebugTab.set(tab);

    // Always refresh source info for the selected aircraft when switching tabs —
    // it is displayed on both the stats card and the diagnostics tab.
    const icao24 = this.selectedIcao24();
    if (icao24) {
      const info = this.interpolation.getTrackSourceInfo(icao24, this.scene.nowMs());
      this.selectedTrackSourceInfo.set(info);
    }

    if (tab === 'diagnostics') {
      if (icao24) {
        this.trackDiag.loadAircraftDiag(icao24);
        this.trackDiag.loadPointsDiag(icao24);
        this.debugSvc.info(
          `[FullTrack] ${icao24}: source=${this.selectedTrackSourceInfo()?.source} ` +
          `tier=${this.selectedTrackSourceInfo()?.tier} ` +
          `cps=${this.selectedTrackSourceInfo()?.checkpointCount} ` +
          `coversNow=${this.selectedTrackSourceInfo()?.coversNow} | ` +
          (this.selectedTrackSourceInfo()?.reasons.join(' | ') ?? '')
        );
      }
      this.trackDiag.loadGlobalStats(600);
    }
  }

  /** Toggles the noise-trace sub-mode inside the debug panel. */
  toggleNoiseDebugMode(): void {
    const next = !this.noiseDebugMode();
    this.noiseDebugMode.set(next);
    if (next) {
      this.noiseDbg.enable();
      // 1-second refresh loop: re-run the trace with the latest aircraft position
      if (this._noiseDebugTimer) clearInterval(this._noiseDebugTimer);
      this._noiseDebugTimer = setInterval(() => {
        const a = this.noiseDbg.selectedAircraft();
        if (!a) return;
        // Get the latest interpolated position for the selected aircraft
        const states = this.interpolation.getBestVisibleStates(Date.now());
        const latest = states.find(s => s.icao24 === a.icao24);
        if (latest) this.noiseDbg.refresh(latest);
      }, 1000);
      this.debugSvc.info('[NoiseTrace] Mode ON – click an aircraft then a VNP to start the trace');
    } else {
      if (this._noiseDebugTimer) { clearInterval(this._noiseDebugTimer); this._noiseDebugTimer = null; }
      this.noiseDbg.disable();
      this.debugSvc.info('[NoiseTrace] Mode OFF');
    }
  }

  clearNoiseDebug(): void { this.noiseDbg.clear(); }

  /**
   * Toggles the "full track" overlay in the debug panel.
   *
   * UNIFIED PIPELINE: reads from the same backendTracks cache that drives the
   * animation loop via `interpolation.getBestTrackForDebug()` — NO separate
   * HTTP request is made.  Both the moving marker and the debug polyline are
   * guaranteed to follow the exact same smoothed trajectory.
   *
   * Colour coding:
   *   violet (#a78bfa) — Tier 3 smooth interpolated (same data as animation)
   *   sky    (#38bdf8) — Tier 2 interpolated fallback
   *
   * Refreshes every 15 s (aligned to the traffic poll interval) so the polyline
   * updates as soon as new track data arrives.
   */
  toggleFullTrack(): void {
    const next = !this.showFullTrack();
    this.showFullTrack.set(next);

    if (next) {
      this.refreshAllFullTracks();
      // Refresh every 15 s (poll interval) — cheap: reads from in-memory cache, no HTTP.
      if (this._fullTrackRefreshTimer) clearInterval(this._fullTrackRefreshTimer);
      this._fullTrackRefreshTimer = setInterval(() => this.refreshAllFullTracks(), 15_000);
      this.debugSvc.info('[FullTrack] ON – drawing from unified cache (same as animation)');
    } else {
      if (this._fullTrackRefreshTimer) { clearInterval(this._fullTrackRefreshTimer); this._fullTrackRefreshTimer = null; }
      this.clearFullTracks();
      this.debugSvc.info('[FullTrack] OFF');
    }
  }

  /** Redraws the full smooth track for every currently visible aircraft from the unified cache. */
  private refreshAllFullTracks(): void {
    const states  = this.interpolation.getBestVisibleStates(this.scene.nowMs());
    const visible = new Set(states.map(a => a.icao24));

    // Remove polylines (past + future) for aircraft that have left the viewport
    const stale = new Set<string>([
      ...Object.keys(this.fullTrackPolylines),
      ...Object.keys(this.fullTrackFuturePolylines),
    ]);
    for (const id of stale) {
      if (!visible.has(id)) {
        this.fullTrackPolylines[id]?.remove();
        this.fullTrackFuturePolylines[id]?.remove();
        delete this.fullTrackPolylines[id];
        delete this.fullTrackFuturePolylines[id];
        this.fullTrackSubs[id]?.unsubscribe();
        delete this.fullTrackSubs[id];
      }
    }

    for (const a of states) {
      if (a.onGround) continue;
      this.refreshFullTrack(a.icao24);
    }
  }

  /**
   * Draws (or updates) the full-track polyline for one aircraft, split into
   * two segments that join exactly at the moving marker:
   *
   *   ── PAST (≤ evalMs)    violet (Tier3) / sky (Tier2) — already flown
   *   ── FUTURE (≥ evalMs)  dashed orange — the look-ahead window
   *
   * The split point is the exact wall-clock position of the marker, computed
   * from the same `TrackSeries` the animation loop reads, so the join is
   * always coincident with the aircraft icon.
   *
   * NO HTTP request is made — data comes from `getBestTrackForDebug()`.
   */
  private refreshFullTrack(icao24: string): void {
    const series = this.interpolation.getBestTrackForDebug(icao24);

    if (!series || series.pointCount < 2) {
      this.fullTrackPolylines[icao24]?.remove();
      this.fullTrackFuturePolylines[icao24]?.remove();
      delete this.fullTrackPolylines[icao24];
      delete this.fullTrackFuturePolylines[icao24];
      return;
    }

    const isSmooth   = series.tier === 'smoothInterpolated';
    const pastColor  = isSmooth ? '#a78bfa' : '#38bdf8';  // violet / sky
    const FUTURE_COLOR = '#f97316';                       // orange

    // Marker is at evalMs = monoNow − displayDelayMs (same time the animation reads).
    const evalMs   = this.scene.nowMs() - this.interpolation.displayDelayMs();
    const pts      = series.points;

    // Find the largest index whose wallMs ≤ evalMs (past), or -1 if all future.
    let splitIdx = -1;
    for (let i = 0; i < pts.length; i++) {
      if (pts[i].wallMs <= evalMs) splitIdx = i; else break;
    }

    // Exact interpolated marker position at evalMs (for a seamless join).
    const splitPos = sampleSmoothedTrackAt(series, evalMs);

    const pastLL:   L.LatLngExpression[] = [];
    const futureLL: L.LatLngExpression[] = [];

    if (splitIdx >= 0) {
      for (let i = 0; i <= splitIdx; i++) pastLL.push([pts[i].lat, pts[i].lon]);
      if (splitPos && splitIdx < pts.length - 1) pastLL.push([splitPos.lat, splitPos.lon]);
    }
    if (splitIdx < pts.length - 1) {
      if (splitPos && splitIdx >= 0) futureLL.push([splitPos.lat, splitPos.lon]);
      for (let i = splitIdx + 1; i < pts.length; i++) futureLL.push([pts[i].lat, pts[i].lon]);
    }

    // ── Past polyline (blue/violet) ──────────────────────────────────────
    if (pastLL.length >= 2) {
      const existing = this.fullTrackPolylines[icao24];
      if (existing) {
        existing.setLatLngs(pastLL);
        existing.setStyle({ color: pastColor });
      } else {
        this.fullTrackPolylines[icao24] = L.polyline(pastLL, {
          color: pastColor, weight: 2, opacity: 0.85,
          interactive: false, pane: 'debugPane', renderer: this.debugOverlayRenderer,
        }).addTo(this.map);
      }
    } else {
      this.fullTrackPolylines[icao24]?.remove();
      delete this.fullTrackPolylines[icao24];
    }

    // ── Future polyline (dashed orange — the look-ahead) ────────────
    if (futureLL.length >= 2) {
      const existing = this.fullTrackFuturePolylines[icao24];
      if (existing) {
        existing.setLatLngs(futureLL);
      } else {
        this.fullTrackFuturePolylines[icao24] = L.polyline(futureLL, {
          color: FUTURE_COLOR, weight: 2, opacity: 0.9, dashArray: '6 4',
          interactive: false, pane: 'debugPane', renderer: this.debugOverlayRenderer,
        }).addTo(this.map);
      }
    } else {
      this.fullTrackFuturePolylines[icao24]?.remove();
      delete this.fullTrackFuturePolylines[icao24];
    }
  }

  /** Removes all full-track polylines (past + future) and cancels pending fetches. */
  private clearFullTracks(): void {
    for (const id of Object.keys(this.fullTrackPolylines))       this.fullTrackPolylines[id].remove();
    for (const id of Object.keys(this.fullTrackFuturePolylines)) this.fullTrackFuturePolylines[id].remove();
    for (const id of Object.keys(this.fullTrackSubs))            this.fullTrackSubs[id]?.unsubscribe();
    this.fullTrackPolylines       = {};
    this.fullTrackFuturePolylines = {};
    this.fullTrackSubs            = {};
  }

  /** Triggers a JSON download of the full flight position cache. */
  downloadPositionCache(): void { this.posCache.downloadCache(); }

  // ─── Debug overlay loop (independent of traffic) ──────────────────────────

  /**
   * Starts a 200 ms loop that redraws target dots and dashed lines for all
   * currently interpolated aircraft.  Runs independently of the traffic
   * animation loop so the overlay is always live when debug mode is on.
   */
  private startDebugOverlayLoop(): void {
    if (this.debugOverlayTimerId !== null) return;
    this.debugOverlayTimerId = window.setInterval(() => {
      const states = this.interpolation.getBestVisibleStates(Date.now());
      this.applyDebugOverlay(states);
    }, 200) as unknown as number;
  }

  private stopDebugOverlayLoop(): void {
    if (this.debugOverlayTimerId !== null) {
      window.clearInterval(this.debugOverlayTimerId);
      this.debugOverlayTimerId = null;
    }
  }

  toggleBbox(enabled: boolean): void {
    this.bboxEnabled.set(enabled);
    if (enabled) {
      this.bboxLayer.addTo(this.map);
      this.debugSvc.info('[BBox] Monitoring area overlay ON');
    } else {
      this.bboxLayer.remove();
      this.debugSvc.info('[BBox] Monitoring area overlay OFF');
    }
  }

  login():       void { this.router.navigate(['/login']); }
  logout():      void { this.authSvc.logout(); }
  goToAccount(): void { this.router.navigate(['/account']); }
  goToAdmin():   void { this.router.navigate(['/admin']); }

  /** A click on the map closes the menus. */
  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if ((event.target as Element).isConnected && !(event.target as Element).closest('.topbar')) this.menus.close();
  }

  /** Initialise the address-search geocoder control (Nominatim via leaflet-control-geocoder). */
  private async initGeocoder(): Promise<void> {
    if (!environment.enableAddressSearch) return;
    // Geocoder requires authentication (UseAddressSearch is Member+ only)
    if (!this.authSvc.isLoggedIn()) return;
    try {
      await addAddressSearch(this.map);
      this.debugSvc.info('[Geocoder] Address search enabled (Nominatim).');
    } catch (err) {
      this.debugSvc.warn('[Geocoder] Failed to load leaflet-control-geocoder: ' + String(err));
    }
  }

  // ── Display Settings modal ────────────────────────────────────────────────

  openSettings():  void { this.settingsOpen.set(true); }
  closeSettings(): void { this.settingsOpen.set(false); }

  // ── Upload Overlay panel ──────────────────────────────────────────────────

  openOverlayPanel(): void {
    this.overlayPanelOpen.set(true);
    this.loadUploadedLayers();
  }

  closeOverlayPanel(): void {
    this.overlayPanelOpen.set(false);
    this.uploadProgress.set({ state: 'idle' });
    this.uploadFile.set(null);
  }

  onOverlayFileChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file  = input.files?.[0] ?? null;
    this.uploadFile.set(file);
    this.uploadProgress.set({ state: 'idle' });
  }

  submitOverlayUpload(): void {
    const file = this.uploadFile();
    if (!file) { this.uploadProgress.set({ state: 'error', error: tr('Please select a file.') }); return; }

    const icao = this.uploadIcao().trim().toUpperCase();
    if (icao && !/^[A-Z0-9]{4}$/.test(icao)) {
      this.uploadProgress.set({ state: 'error', error: tr('ICAO must be exactly 4 uppercase letters/digits.') });
      return;
    }

    this.uploadProgress.set({ state: 'uploading' });

    this.overlayApi.uploadFile(this.uploadLayerType(), file, icao || undefined).subscribe({
      next: dto => {
        this.uploadProgress.set({ state: 'success' });
        this.uploadFile.set(null);
        this.uploadedLayers.update(layers => [dto, ...layers]);
        // Render the new layer on the map immediately (it's enabled by default)
        if (dto.enabled) this.renderOverlay(dto);
      },
      error: err => {
        const msg = err?.error?.error ?? err?.message ?? tr('Upload failed. Check server logs.');
        this.uploadProgress.set({ state: 'error', error: msg });
      },
    });
  }

  loadUploadedLayers(): void {
    this.overlayApi.listUploads().subscribe({
      next: layers => {
        this.uploadedLayers.set(layers);
        // Restore enabled layers on map
        for (const layer of layers) {
          if (layer.enabled && !this.overlayRender.isRendered(layer.id)) {
            this.renderOverlay(layer);
          }
        }
      },
      error: () => {
        // Non-fatal — silently ignore
      },
    });
  }

  toggleOverlayEnabled(upload: OverlayUploadDto): void {
    const newState = !upload.enabled;
    this.overlayApi.setEnabled(upload.id, newState).subscribe({
      next: updated => {
        this.uploadedLayers.update(layers =>
          layers.map(l => l.id === updated.id ? updated : l));
        if (newState) {
          this.renderOverlay(updated);
        } else {
          this.overlayRender.remove(updated.id);
        }
      },
      error: () => {},
    });
  }

  reloadOverlayOnMap(upload: OverlayUploadDto): void {
    this.renderOverlay(upload);
  }

  deleteOverlay(upload: OverlayUploadDto): void {
    this.overlayApi.deleteUpload(upload.id).subscribe({
      next: () => {
        this.overlayRender.remove(upload.id);
        this.uploadedLayers.update(layers => layers.filter(l => l.id !== upload.id));
      },
      error: () => {},
    });
  }

  private renderOverlay(upload: OverlayUploadDto): void {
    this.overlayApi.getGeoJson(upload.id).subscribe({
      next: geoJson => this.overlayRender.render(upload, geoJson),
      error: () => {},
    });
  }

  /** Reload all enabled overlays from backend (e.g. after airport switch). */
  private reloadAllOverlays(): void {
    this.overlayRender.removeAll();
    this.overlayApi.listUploads().subscribe({
      next: layers => {
        this.uploadedLayers.set(layers);
        for (const layer of layers) {
          if (layer.enabled) this.renderOverlay(layer);
        }
      },
      error: () => {},
    });
  }

  // ── Basemap delegates (called from Settings modal) ────────────────────────

  /** Switch the active basemap immediately. */
  setCurrentBasemap(id: string): void {
    this.basemapSvc.setCurrentBasemap(id as BasemapId);
  }

  /** Change the startup-default basemap. */
  setDefaultBasemap(id: string): void {
    this.basemapSvc.setDefaultBasemap(id as BasemapId);
  }

  /** Promote the currently-displayed basemap to be the startup default. */
  setCurrentAsDefault(): void {
    this.basemapSvc.setCurrentAsDefault();
  }

  /** Live-adjust tile opacity (clamped 0.20–1.00). */
  setBasemapOpacity(raw: number): void {
    this.basemapSvc.setBasemapOpacity(raw);
  }

  /** Normal, light, gray or dark: for any basemap. */
  setBasemapLook(look: string): void {
    this.basemapSvc.setBasemapLook(look as BasemapLook);
  }

  /** Reset basemap settings to factory defaults. */
  resetBasemapSettings(): void {
    this.basemapSvc.resetSettings();
  }

  // ── Airport selector ──────────────────────────────────────────────────────

  onAirportSearchInput(query: string): void {
    this.airportSearchQuery.set(query);
    if (this.airportSearchTimer) clearTimeout(this.airportSearchTimer);
    if (!query || query.trim().length < 2) {
      this.airportSearchResults.set([]);
      this.airportSearchOpen.set(false);
      return;
    }
    // Debounce 300 ms
    this.airportSearchTimer = setTimeout(() => {
      this.airportSvc.search(query).subscribe(results => {
        this.airportSearchResults.set(results);
        this.airportSearchOpen.set(results.length > 0);
      });
    }, 300);
  }

  selectAirport(airport: AirportDto): void {
    this.airportSearchOpen.set(false);
    this.airportSearchQuery.set('');
    this.airportSwitching.set(true);

    this.airportSvc.switchAirport(airport.icao, 70).subscribe({
      next: dto => {
        this.airportSwitching.set(false);
        this.airportSvc.applyActive(dto);   // triggers onAirportChanged via Subject
      },
      error: () => {
        this.airportSwitching.set(false);
        this.error.set(tr('Failed to switch to airport {0}', airport.icao));
        setTimeout(() => this.error.set(null), 4000);
      }
    });
  }

  /**
   * Called when the active airport changes.
   * 1. Flies the map to the new airport centre.
   * 2. Redraws the bbox overlay.
   * 3. Unloads ALL existing VNP markers and state.
   * 4. Forces a fresh GET /api/points — the backend now serves the new
   *    airport's virtual_noise_points_{icao}.json.
   * 5. Restarts traffic polling with the new bounding box.
   */
  private onAirportChanged(dto: ActiveAirportDto): void {
    this.debugSvc.info(
      `[Airport] Switching to ${dto.icao} – ${dto.name} ` +
      `(${dto.hasVnpFile ? dto.vnpCount + ' VNPs' : 'no VNP file'}) ` +
      `tz=${dto.timezone || 'unknown'}`
    );

    // 0. Update the local clock immediately for the new airport timezone
    const tz = dto.timezone ?? '';
    this.localClockLabel.set(utcOffsetLabel(tz));
    this.localClock.set(localNow(tz));

    // Refresh METAR immediately for the new airport
    if (this.mode() === 'live') this.metar.refresh();

    this.pins.closeAll();   // about the airport before

    // Clear the position cache — old airport data is no longer relevant
    this.posCache.clear();

    // 1. Fly map to new centre
    if (this.map) {
      this.map.flyTo([dto.lat, dto.lon], 11, { duration: 1.2 });
    }

    // 2. Redraw bbox overlay with new bounds
    this.rebuildBboxLayer(dto);

    // 3. Stop noise services while reloading to avoid stale computations
    this.noiseTick.stop();

    // 4. Force fresh fetch from backend (/api/points now serves new airport's VNPs).
    //    loadPoints() unsubscribes the old subscription, then subscribes to
    //    mapData.points$ which will emit the new data when reload() fires.
    this.loadPoints();          // re-subscribe first so the emission is caught
    this.mapData.reload();      // trigger the actual HTTP GET

    // 5. Restart noise services after a short delay (allow points to render)
    setTimeout(() => {
      if (this.noiseCalcEnabled() && this.mode() === 'live') this.noiseTick.start();
    }, 500);

    // 6. Restart traffic polling so it picks up the new bbox immediately
    if (this.trafficEnabled()) {
      this.trafficSvc.disable();
      this.trafficSvc.enable();
    }
  }

  /** Rebuild the bounding-box Leaflet overlay for a given airport DTO. */
  private rebuildBboxLayer(dto: ActiveAirportDto): void {
    this.bboxLayer.clearLayers();

    L.circle([dto.lat, dto.lon], {
      radius:      dto.radiusKm * 1000,
      color:       '#2563eb', weight: 2, opacity: 0.7,
      fillColor:   '#3b82f6', fillOpacity: 0.06,
      dashArray:   '6 4', interactive: false,
    }).addTo(this.bboxLayer);

    L.rectangle(
      [[dto.lamin, dto.lomin], [dto.lamax, dto.lomax]],
      { color: '#7c3aed', weight: 1.5, opacity: 0.6, fill: false,
        dashArray: '8 5', interactive: false }
    ).addTo(this.bboxLayer);

    L.marker([dto.lat, dto.lon], {
      icon: L.divIcon({
        className: '',
        html: `<div class="bbox-centre-marker">✈</div>`,
        iconSize: [28, 28], iconAnchor: [14, 14],
      }),
      interactive: false,
    }).addTo(this.bboxLayer);
  }

  /** Show or hide the listening cones, those of the popup that is open included. */
  toggleVnpCircles(enabled: boolean): void {
    this.vnpCirclesVisible.set(enabled);
    this.mapContainer?.nativeElement.classList.toggle('vnp-cones-hidden', !enabled);
    this.debugSvc.info(`[Settings] VNP cones ${enabled ? 'ON' : 'OFF'}`);
  }

  /**
   * Show/hide all VNP markers (and their popups).
   * Toggles a CSS class on the map container that hides .vnp-marker divIcons.
   */
  toggleVnpMarkers(enabled: boolean): void {
    this.vnpMarkersVisible.set(enabled);
    const container = this.mapContainer?.nativeElement;
    if (container) {
      container.classList.toggle('vnp-markers-hidden', !enabled);
    }
    this.debugSvc.info(`[Settings] VNP markers ${enabled ? 'ON' : 'OFF'}`);
  }

  /**
   * Enable/disable the 1-second noise computation.
   * When disabled the icons keep their last value.
   */
  toggleNoiseCalc(enabled: boolean): void {
    this.noiseCalcEnabled.set(enabled);
    if (enabled && this.mode() === 'live') this.noiseTick.start(); else this.noiseTick.stop();
    if (enabled && this.mode() === 'replay') this.replayNoise.start(); else this.replayNoise.active.set(false);
    this.debugSvc.info(`[Settings] Noise calculation ${enabled ? 'ON' : 'OFF'}`);
  }



  /** Open the modal and load the authoritative list from the backend. */
  openVnpConfig(): void {
    this.vnpForm.set(null);
    this.vnpFormError.set(null);
    this.vnpAside.set(false);
    this.vnpConfigOpen.set(true);

    // Load from API (includes disabled points and the stored cone: 0 is the default)
    this.api.getAllPointsRaw().subscribe({
      next: list => { this.vnpPrivateCount.set(list.privateCount); this.vnpMaxPrivate.set(list.maxPrivate); this.vnpPoints.set(list.points.map(p => ({
        id: p.id, name: p.name,
        lat: p.lat, lon: p.lon,
        enabled: p.enabled,
        influenceRadiusKm: p.influenceRadiusKm, coneHalfAngleDeg: p.coneHalfAngleDeg, isPublic: p.isPublic, isTemporary: p.isTemporary,
      }))); },
      error: () => this.vnpFormError.set(tr('Could not load points from server.')),
    });
  }

  closeVnpConfig(): void {
    if (this.vnpPlacing()) this.cancelPlace();
    this.vnpConfigOpen.set(false);
    this.vnpForm.set(null);
  }

  /**
   * "Place on map" – fully hides the modal, shows only the floating banner.
   * On map click → re-opens modal with coordinates pre-filled.
   */
  startPlace(): void {
    this._vnpRemapping = false;
    this._beginPlaceMode(lat => {
      this.vnpForm.set({
        isNew: true, id: '', name: '',
        lat, lon: lat, // lon patched below
        enabled: true, influenceRadiusKm: 0, coneHalfAngleDeg: 0,   // the defaults
        isPublic: false,
      } as any);
    });
  }

  /**
   * "📍 Pick on map" from within the form – re-enters place mode
   * but returns to the form (editing existing lat/lon) rather than
   * creating a new form entry.
   */
  remapPlace(): void {
    this._vnpRemapping = true;
    this._beginPlaceMode(() => { /* coords set inside _beginPlaceMode */ });
  }

  /** Shared place-mode logic. Fully hides modal until a click is received. */
  private _beginPlaceMode(_unused: (lat: number) => void): void {
    this.vnpPlacing.set(true);   // hides modal via @if(!vnpPlacing())

    if (this._vnpPlaceHandler) this.map.off('click', this._vnpPlaceHandler);

    this._vnpPlaceHandler = (e: L.LeafletMouseEvent) => {
      this.map.off('click', this._vnpPlaceHandler!);
      this._vnpPlaceHandler = null;

      const lat = +e.latlng.lat.toFixed(6);
      const lon = +e.latlng.lng.toFixed(6);

      if (this._vnpRemapping) {
        // Update coords on the already-open form
        const f = this.vnpForm();
        if (f) this.vnpForm.set({ ...f, lat, lon });
      } else {
        // New point form
        this.vnpForm.set({
          isNew: true, id: '', name: '',
          lat, lon, enabled: true, influenceRadiusKm: 0, coneHalfAngleDeg: 0,   // the defaults
          isPublic: this.vnpLimitReached(),   // then only an administrator comes here
        });
      }
      this.vnpFormError.set(null);
      this.vnpPlacing.set(false);  // re-shows modal with coordinates filled
    };

    this.map.once('click', this._vnpPlaceHandler);
  }

  cancelPlace(): void {
    this.vnpPlacing.set(false);
    if (this._vnpPlaceHandler) {
      this.map.off('click', this._vnpPlaceHandler);
      this._vnpPlaceHandler = null;
    }
    // If we were remapping, keep the form open
    if (!this._vnpRemapping) this.vnpForm.set(null);
    this._vnpRemapping = false;
  }

  vnpFormPatch(field: keyof VnpFormPoint, value: unknown): void {
    const f = this.vnpForm();
    if (f) this.vnpForm.set({ ...f, [field]: value });
  }

  vnpCancelForm(): void {
    this.vnpForm.set(null);
    this.vnpFormError.set(null);
  }

  /** Public points are changed by administrators, private ones by their owner, who is the only one to get them. */
  isPublicVnp(id: string): boolean { return this.vnpPoints().find(p => p.id === id)?.isPublic === true; }
  canChangeVnp(p: VnpFormPoint): boolean { return !p.isPublic || this.canManagePublicVnp(); }

  /** Save (create or update). */
  vnpSave(): void {
    const f = this.vnpForm();
    if (!f) return;

    const id   = (f.id ?? '').trim();
    const name = (f.name ?? '').trim();
    if (!id && f.isPublic) { this.vnpFormError.set(tr('ID is required for a public point.')); return; }
    if (!name) { this.vnpFormError.set(tr('Name is required.')); return; }
    if (isNaN(f.lat) || isNaN(f.lon)) { this.vnpFormError.set(tr('Invalid coordinates.')); return; }

    const payload: VirtualNoisePointRaw = {
      id, name,
      lat: f.lat, lon: f.lon,
      enabled: f.enabled,
      influenceRadiusKm: f.influenceRadiusKm,
      coneHalfAngleDeg:  f.coneHalfAngleDeg,
      isPublic: f.isPublic,
    };

    this.vnpSaving.set(true);
    this.vnpFormError.set(null);

    const call$ = f.isNew
      ? this.api.createPoint(payload)
      : this.api.updatePoint(payload);

    call$.subscribe({
      next: saved => {
        this.vnpSaving.set(false);

        const point: VnpFormPoint = {
          id: saved.id, name: saved.name, lat: saved.lat, lon: saved.lon, enabled: saved.enabled,
          influenceRadiusKm: saved.influenceRadiusKm, coneHalfAngleDeg: saved.coneHalfAngleDeg, isPublic: saved.isPublic, isTemporary: saved.isTemporary,
        };
        const wasPrivate = !f.isNew && !this.vnpPoints().find(p => p.id === id)?.isPublic;
        this.vnpPrivateCount.update(n => n + (saved.isPublic ? 0 : 1) - (wasPrivate ? 1 : 0));
        this.vnpPoints.update(pts => f.isNew ? [point, ...pts] : pts.map(p => p.id === id ? point : p));
        this.mapData.reload();          // its marker, its cone and its details
        this.orchestration.refresh();   // its noise is already computed

        this.vnpForm.set(null);
      },
      error: err => {
        this.vnpSaving.set(false);
        this.vnpFormError.set(
          (err.status === 409 || err.status === 400) && typeof err.error === 'string' ? err.error
          : err.status === 429 ? tr('Too many requests. Try again in a minute.')
          : refusalMessage(err, typeof err.error?.detail === 'string' ? err.error.detail : tr('Save failed — check server logs.')));
      },
    });
  }

  vnpEdit(p: VnpFormPoint): void {
    this.vnpForm.set({ ...p, isNew: false });
    this.vnpFormError.set(null);
  }

  /** Delete point from map and backend. */
  vnpDelete(id: string): void {
    this.api.deletePoint(id).subscribe({
      next: () => {
        this.mapData.reload();
        if (!this.vnpPoints().find(p => p.id === id)?.isPublic) this.vnpPrivateCount.update(n => n - 1);
        this.vnpPoints.update(pts => pts.filter(p => p.id !== id));
        if (this.vnpForm()?.id === id) this.vnpForm.set(null);
        this.orchestration.refresh();
      },
      error: () => this.vnpFormError.set(tr('Delete failed — check server logs.')),
    });
  }

  /** Format decimal degrees as DMS string for the status bar. */
  latDMS(deg: number): string { return toDMS(deg, 'N', 'S'); }
  lonDMS(deg: number): string { return toDMS(deg, 'E', 'W'); }

  /** icao24 of the aircraft whose popup is currently open (for live position updates). */
  private _openPopupIcao: string | null = null;

  // ── Popups pinned by the user ──────────────────────────────────────────────
  private pins!: PinnedPopups;
  private readonly pinnedAircraft: Record<string, { ref: ComponentRef<AircraftPopupComponent>; flight: number | null }> = {};
  private readonly aircraftLabels: Record<string, AircraftLabel> = {};
  private _labelsPlacedMs = 0;
  /** They are about the day shown: another one closes them. */
  private readonly _dayPinned = effect(() => {
    this.history.range();
    // The open window of a station too: it holds the day it was opened on.
    untracked(() => { this.pins?.closeAll(); this.map?.closePopup(); });
  });

  /** A click on what is already pinned shows its window, instead of a second one. */
  private showPinInstead(popup: L.Popup, key: string): void {
    const open = popup.openOn.bind(popup);
    popup.openOn = map => {
      if (!this.pins.has(key)) return open(map);
      this.pins.flash(key);
      return popup;
    };
  }

  /** Once the click is over: without its button on the page, the map would take it, and close its popup. */
  private closePin(key: string, then?: () => void): void {
    setTimeout(() => { this.pins.close(key); then?.(); });
  }

  /** The popup becomes a window at the same place, with the same content, and closes. */
  private pinPopup(key: string, popup: L.Popup, content: HTMLElement, onClose: () => void): void {
    const at = popup.getElement()!.querySelector('.leaflet-popup-content-wrapper')!.getBoundingClientRect();
    this.pins.pin(key, { className: popup.options.className!, content, at, onClose });
    popup.close();
    popup.setContent('');   // it would take its content back when it opens again
  }

  /** Wind direction helper — returns a CSS rotation so the arrow points the way the wind blows TO. */
  windArrowDeg(wdir: number | undefined): number {
    // Met convention: wdir is FROM. Arrow should point in the TO direction (+180°).
    return ((wdir ?? 0) + 180) % 360;
  }

  private unshield?: () => void;
  private initMap(): void {
    this.map = L.map(this.mapContainer.nativeElement, {
      center:      [50.455, 4.430],
      zoom:        11,
      zoomControl: false,   // we add our own, offset below the topbar
    });
    this.unshield = shieldWindows(this.map);
    this.pins = new PinnedPopups(this.mapContainer.nativeElement, POPUP_HANDLES);
    // The popups can be moved like the other windows. They still follow what they are about.
    this.map.on('popupopen', ({ popup }) => {
      const box = popup.getElement()?.querySelector<HTMLElement>('.leaflet-popup-content-wrapper');
      if (box) popup.once('remove', makeDraggable(box, POPUP_HANDLES, true));
    });
    // adsb.lol (ODbL) and Mictronics (ODC-By) require to be named where their data are shown.
    this.map.attributionControl?.addAttribution(
      'Traffic: <a href="https://opensky-network.org">OpenSky Network</a>, <a href="https://adsb.lol">adsb.lol</a> (ODbL)'
      + ' · Aircraft: <a href="https://github.com/Mictronics/aircraft-database">Mictronics</a> (ODC-By)');

    // Custom zoom control positioned below the 48px topbar
    L.control.zoom({ position: 'topleft' }).addTo(this.map);

    // Apply persisted (or default) basemap via the basemap service.
    // This replaces the hard-coded tileLayer call.
    this.basemapSvc.attach(this.map);

    // Attach the overlay render service so it can create panes and render GeoJSON
    this.overlayRender.attach(this.map);
    this.aero.attach(this.map);

    // Attach the noise footprint layer service so it can create the dedicated
    // 'footprintPane' and SVG renderer.  Without this call, NoiseFootprintLayerService
    // keeps this.map === null and every select()/update() call returns immediately,
    // making the toggle appear completely non-functional.
    this.footprint.attach(this.map);

    // ── Mouse coordinate tracker ─────────────────────────────────────────────
    this.map.on('mousemove', (e: L.LeafletMouseEvent) => {
      this.mouseCoords.set({ lat: e.latlng.lat, lon: e.latlng.lng });
    });
    this.map.on('mouseout', () => {
      this.mouseCoords.set(null);
    });

    // ── Escape key: deselect aircraft (close popup → hide footprint) ─────────
    this.map.getContainer().addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this._openPopupIcao) {
        const marker = this.aircraftMarkers[this._openPopupIcao];
        if (marker) marker.closePopup();
      }
    });

    this.trails       = new TrailLayer(L.layerGroup().addTo(this.map));   // below markers
    this.markersLayer = L.layerGroup().addTo(this.map);
    this.trafficLayer = L.layerGroup().addTo(this.map);

    // ── Debug overlay – permanent top pane + dedicated SVG renderer ──────────
    // Pane z-index 700 sits above markerPane(600) and tooltipPane(650).
    // Shapes are added DIRECTLY to this.map with pane:'debugPane' —
    // no LayerGroup intermediary, which avoids renderer detachment on remove().
    // Visibility is controlled exclusively via debugPaneEl.style.display.
    const debugPaneEl = this.map.createPane('debugPane');
    debugPaneEl.style.zIndex       = '700';
    debugPaneEl.style.pointerEvents = 'none';
    debugPaneEl.style.display      = 'none';   // hidden until debug is toggled on

    this.debugOverlayRenderer = L.svg({ pane: 'debugPane' });
    (this.debugOverlayRenderer as any).addTo(this.map);  // injects <svg> into pane NOW

    // ── Monitoring area overlay (hidden by default, built from active airport) ─
    this.bboxLayer = L.layerGroup();   // NOT added to map yet – shown on toggle
    // Populate with the current active airport bbox (dynamic, updated on switch)
    this.rebuildBboxLayer(this.airportSvc.active());


    // aircraft$ is now used only to keep the count badge up to date.
    // When the FullTrack debug overlay is ON, also refresh its polylines
    // from the updated cache (no HTTP — reads from backendTracks store).
    this.trafficSub = this.trafficSvc.aircraft$.subscribe(list => {
      this.aircraftCount.set(list.length);
      if (this.showFullTrack()) {
        // Small delay (200 ms) to let pushBackendTrack settle for all aircraft
        // before we read the cache for rendering.
        setTimeout(() => this.refreshAllFullTracks(), 200);
      }
    });

    // ── Hide splash after the first read ─────────────────────────────────────
    // One answer is enough to draw and animate every aircraft.
    // pollCompletedCount$ increments on every poll cycle (success OR error) so
    // the splash always disappears even when the backend is unreachable.
    // The 12-second safety timeout in index.html is a belt-and-suspenders guard.
    this.kept.add(this.trafficSvc.pollCompletedCount$
      .pipe(
        filter(count => count >= 1),
        first(),
      )
      .subscribe(() => this.hideSplash()));

    this.delaySub = this.traffic.delayedMode$.subscribe(_d => {
      // delay is always true — no-op, kept to avoid breaking the subscription chain
    });

    this.debugSub = this.debugSvc.entries$.subscribe(entries => {
      this.debugEntries.set(entries);
    });

    // Sync auth state into local signals so the template can use them
    // (AuthService now uses signals directly — read them in the template or use effect)
    // NOTE: isLoggedIn / currentUser are now computed() — no manual sync needed.
  }

  // ─── Animation loop ────────────────────────────────────────────────────────

  /** One image: markers, popups, footprint and trails, where the scene places the aircraft. */
  private readonly drawFrame = ({ nowMs, replayed, states }: MapFrame): void => {
    if (this.in3d()) return;   // hidden
    this.applyInterpolatedStates(states);

    // ── Footprint: position and heading of the selected aircraft ─────────
    const shown = states.find(a => a.icao24 === this.footprint.selectedIcao());
    if (shown && shown.baroAltitude !== null && (replayed || !shown.onGround)) {
      this.footprint.update(shown.lat, shown.lon, shown.heading, shown.baroAltitude / 0.3048);
    } else if (!replayed && shown?.onGround && this.footprint.footprintEnabled()) {
      this.footprint.deselect();   // it landed: its last footprint would stay on the map
    }

    this.trails.update(states, a => this.scene.trail(a, nowMs));

    // ── Full tracks (debug): the join follows the aircraft, 5 times per second ─
    if (replayed || !this.showFullTrack() || nowMs - this._lastFullTrackSplitMs < MapComponent.SPLIT_REFRESH_MS) return;
    this._lastFullTrackSplitMs = nowMs;
    const visible = new Set(states.filter(a => !a.onGround).map(a => a.icao24));
    visible.forEach(icao24 => this.refreshFullTrack(icao24));
    for (const icao24 of [...Object.keys(this.fullTrackPolylines), ...Object.keys(this.fullTrackFuturePolylines)]) {
      if (visible.has(icao24)) continue;
      this.fullTrackPolylines[icao24]?.remove();
      this.fullTrackFuturePolylines[icao24]?.remove();
      delete this.fullTrackPolylines[icao24];
      delete this.fullTrackFuturePolylines[icao24];
    }
  };

  /**
   * Applies a set of interpolated aircraft states to the Leaflet layer.
   *
   * Optimisations:
   *  – Reuses existing L.Marker instances (setLatLng is cheap, DOM stays intact).
   *  – Only rebuilds the SVG icon when heading changes by > 1° (icon = new DOM node).
   *  – Removes markers that are no longer in the interpolated list.
   */
  private applyInterpolatedStates(states: InterpolatedAircraft[]): void {
    const seen = new Set<string>();

    for (const a of states) {
      seen.add(a.icao24);
      const latlng: L.LatLngExpression = [a.lat, a.lon];
      const existing = this.aircraftMarkers[a.icao24];
      const kind     = this.scene.kindOf(a.icao24);

      if (existing) {
        // ── Update position (always) ─────────────────────────────────────
        existing.setLatLng(latlng);

        // ── Push live state to the open popup (position tab stays current) ──
        if (this._openPopupIcao === a.icao24) {
          const ref = this.popupRefs[a.icao24];
          if (ref) {
            ref.instance.update(a);
            this.tellMoment(ref);
          }
        }

        // ── Its pinned window, as long as it is on the same flight ───────
        const pinned = this.pinnedAircraft[a.icao24];
        if (pinned) {
          const same = pinned.flight === this.scene.flightStart(a.icao24);
          pinned.ref.instance.away.set(!same);
          if (same) {
            pinned.ref.instance.update(a);
            this.tellMoment(pinned.ref);
          }
        }

        // ── Update icon only when it would look different ───────────────
        const prev  = this.lastHeading[a.icao24] ?? -999;
        const look  = `${kind}${a.onGround}`;
        if (Math.abs(a.heading - prev) > 1 || this.lastLook[a.icao24] !== look) {
          existing.setIcon(buildTrafficIcon(kind, a.heading, a.onGround));
          this.lastHeading[a.icao24] = a.heading;
          this.lastLook[a.icao24]    = look;
        }
      } else {
        // ── Create new marker ────────────────────────────────────────────
        const icon   = buildTrafficIcon(kind, a.heading, a.onGround);

        // Popup – no fixed min/maxWidth so compact mode can shrink freely.
        // autoPanPadding: extra bottom padding so the popup stays above the topbar.
        const popup = L.popup({
          maxWidth:       400,
          closeButton:    false,   // the header has its own
          minWidth:       0,
          autoPan:        true,
          autoPanPadding: [20, 60],
          // Clear of the coordinates and of the replay bar
          ...(this.mode() === 'replay' ? { autoPanPaddingTopLeft: [60, 110], autoPanPaddingBottomRight: [20, 150] } as L.PopupOptions : {}),
          className:      'aircraft-leaflet-popup',
        });
        const pinKey = `aircraft ${a.icao24}`;
        this.showPinInstead(popup, pinKey);

        const marker = L.marker(latlng, { icon })
          .bindPopup(popup)
          .addTo(this.trafficLayer);

        // Mount the Angular popup component when the popup opens
        marker.on('popupopen', () => {
          this.destroyPopupRef(a.icao24);
          this._openPopupIcao = a.icao24;
          // Track selected aircraft for the diagnostics tab and track-sync conformity checker
          this.selectedIcao24.set(a.icao24);
          this.trackSync.setSelectedAircraft(a.icao24);
          if (this.activeDebugTab() === 'diagnostics') {
            this.trackDiag.loadAircraftDiag(a.icao24);
            this.trackDiag.loadPointsDiag(a.icao24);
          }

          // ── Noise debug: select this aircraft ────────────────────────────
          if (this.noiseDebugMode()) {
            this.noiseDbg.selectAircraft(a);
            this.debugSvc.info(`[NoiseTrace] Aircraft selected: ${a.callsign ?? a.icao24} (${a.icao24})`);
          }

          // ── Noise footprint: start rendering ─────────────────────────────
          // Unless a pinned aircraft shows its own: there is one at a time.
          if (!a.onGround && a.baroAltitude !== null && !this.footprint.footprintEnabled()) {
            const altFt = (a.baroAltitude / 0.3048);
            this.footprint.select(a.icao24, a.lat, a.lon, a.heading, altFt);
          }

          const host = document.createElement('div');
          const ref  = createComponent(AircraftPopupComponent, {
            environmentInjector: this.envInjector,
            hostElement:         host,
          });
          ref.instance.aircraft = a;
          ref.instance.kind     = this.scene.kindOf(a.icao24);
          ref.instance.pinnable = true;
          ref.instance.pastStart = this.scene.flightStart(a.icao24);
          this.tellMoment(ref);
          // ── Apply remembered compact preference ──────────────────────────
          ref.instance.compact.set(this._aircraftPopupCompact);
          this.appRef.attachView(ref.hostView);
          ref.changeDetectorRef.detectChanges();

          popup.setContent(host);
          this.popupRefs[a.icao24] = ref;

          // Wire up close button in compact mode
          const closeSub = ref.instance.closeRequested.subscribe(() => {
            if (this.pins.has(pinKey)) this.closePin(pinKey); else marker.closePopup();
          });
          ref.instance.pinRequested.subscribe(() => {
            if (this.pins.has(pinKey)) {
              this.closePin(pinKey, () => this.aircraftMarkers[a.icao24]?.openPopup());
              return;
            }
            ref.instance.pinned.set(true);
            delete this.popupRefs[a.icao24];   // closing the popup must not end it
            this.pinnedAircraft[a.icao24] = { ref, flight: this.scene.flightStart(a.icao24) };
            this.pinPopup(pinKey, popup, host, () => {
              delete this.pinnedAircraft[a.icao24];
              closeSub.unsubscribe();
              this.appRef.detachView(ref.hostView);
              ref.destroy();
              if (this.footprint.selectedIcao() === a.icao24) this.footprint.deselect();
            });
          });

          const stopFitting = keepPopupFitted(popup, host);

          // Watch for compact toggle: save the preference.
          const compactSig = ref.instance.compact;
          let prevCompact  = compactSig();
          const pollCompact = setInterval(() => {
            const cur = compactSig();
            if (cur !== prevCompact) {
              prevCompact = cur;
              // ── Persist preference for all future aircraft popups ────────
              this._aircraftPopupCompact = cur;
              ref.changeDetectorRef.detectChanges();
            }
          }, 80);

          // Clean up the interval when popup closes
          marker.once('popupclose', () => {
            clearInterval(pollCompact);
            stopFitting();
            if (!this.pins.has(pinKey)) closeSub.unsubscribe();
          });
        });

        marker.on('popupclose', () => {
          this._openPopupIcao = null;
          this.selectedIcao24.set(null);
          this.trackSync.setSelectedAircraft(null);
          this.destroyPopupRef(a.icao24);
          // ── Hide noise footprint, except that of a pinned aircraft ────────
          if (this.footprint.selectedIcao() === a.icao24 && !this.pins.has(pinKey)) this.footprint.deselect();
        });

        this.aircraftMarkers[a.icao24] = marker;
        this.lastHeading[a.icao24]     = a.heading;
        this.lastLook[a.icao24]        = `${kind}${a.onGround}`;
        if (this.mode() === 'replay' && this.replay.takeSelection(a.icao24)) marker.openPopup();
      }

      if (isAircraft(kind)) (this.aircraftLabels[a.icao24] ??= new AircraftLabel()).show(this.aircraftMarkers[a.icao24].getElement(), a);
    }

    if (performance.now() - this._labelsPlacedMs > 300) {
      this._labelsPlacedMs = performance.now();
      placeLabels(states.filter(a => this.aircraftLabels[a.icao24]).map(a => ({
        label: this.aircraftLabels[a.icao24], ...this.map.latLngToContainerPoint([a.lat, a.lon]), size: TRAFFIC_KINDS[this.scene.kindOf(a.icao24)].size,
      })));
    }

    for (const icao24 of Object.keys(this.pinnedAircraft)) {
      if (!seen.has(icao24)) this.pinnedAircraft[icao24].ref.instance.away.set(true);
    }

    // ── Remove stale markers ─────────────────────────────────────────────────
    for (const icao24 of Object.keys(this.aircraftMarkers)) {
      if (!seen.has(icao24)) {
        this.trafficLayer.removeLayer(this.aircraftMarkers[icao24]);
        this.destroyPopupRef(icao24);
        delete this.aircraftMarkers[icao24];
        delete this.lastHeading[icao24];
        delete this.lastLook[icao24];
        delete this.aircraftLabels[icao24];
        // ── Remove footprint for vanished aircraft ──────────────────────────
        this.footprint.removeAircraft(icao24);
      }
    }
  }

  /** When the aircraft of this popup is where the map shows it. */
  private tellMoment(ref: ComponentRef<AircraftPopupComponent>): void {
    const { utc, timezone } = this.scene.moment();
    ref.instance.setMoment(utc, timezone);
  }

  /** Destroys the Angular ComponentRef for a popup if one exists. */
  private destroyPopupRef(icao24: string): void {
    const ref = this.popupRefs[icao24];
    if (ref) {
      this.appRef.detachView(ref.hostView);
      ref.destroy();
      delete this.popupRefs[icao24];
    }
  }

  // ─── Debug overlay ────────────────────────────────────────────────────────

  /**
   * Removes all debug shapes directly from the map.
   */
  private clearDebugOverlay(): void {
    Object.values(this.debugTargets).forEach(m => m.remove());
    Object.values(this.debugLines).forEach(l  => l.remove());
    Object.values(this.debugFutureDots).forEach(m => m.remove());
    Object.values(this.debugFutureLines).forEach(l => l.remove());
    this.debugTargets     = {};
    this.debugLines       = {};
    this.debugFutureDots  = {};
    this.debugFutureLines = {};
    this.clearFullTracks();
    if (this._fullTrackRefreshTimer) { clearInterval(this._fullTrackRefreshTimer); this._fullTrackRefreshTimer = null; }
    this.showFullTrack.set(false);
  }

  /**
   * Draws the debug overlay shapes on every overlay loop tick (~200 ms).
   *
   * ── SOURCE OF TRUTH ───────────────────────────────────────────────────────
   * Both debug pointers are computed from the SMOOTHED TrackSeries (the same
   * data source used by the animation loop).  This guarantees the marker,
   * polyline, cyan pointer, and orange pointer are always consistent.
   *
   * ── Delayed mode ──────────────────────────────────────────────────────────
   *   • Cyan dot  @ the next smoothed-track point after the time shown (= where the
   *     aircraft is heading to on the smoothed trajectory).
   *     Falls back to targetLat/Lon from the checkpoint chain if no series.
   *   • Cyan dashed line from current interpolated pos → cyan target.
   *   • Orange dot @ smoothed-track position 15 s after the time shown.
   *     Falls back to getFuturePositions(+15 s) dead-reckoning if no series.
   *   • Orange dotted line from current screen pos → +15 s future.
   *
   * ── Live mode ─────────────────────────────────────────────────────────────
   *   (No cyan target — we are already dead-reckoning, no fixed waypoint.)
   *   • Orange dot @ smoothed-track position 15 s after the time shown or DR fallback.
   *   • Orange dotted line from current screen pos → +15 s future.
   */
  private applyDebugOverlay(states: InterpolatedAircraft[]): void {
    const isDelayed = this.interpolation.isDelayedMode;
    // Time shown on the map: a smoothed track is drawn late, and so are its pointers.
    const shownMs   = this.scene.nowMs() - this.interpolation.displayDelayMs();

    // In live mode, remove any leftover cyan target shapes from delayed mode
    if (!isDelayed) {
      Object.values(this.debugTargets).forEach(m => m.remove());
      Object.values(this.debugLines).forEach(l  => l.remove());
      this.debugTargets = {};
      this.debugLines   = {};
    }

    // Fallback orange positions via dead-reckoning (used when no TrackSeries)
    const futurePositions = this.interpolation.getFuturePositions(states, 15_000);
    const futureByIcao    = new Map(futurePositions.map(f => [f.icao24, f]));
    const seen            = new Set<string>();

    for (const a of states) {
      if (a.onGround) continue;
      seen.add(a.icao24);

      const currentLL: L.LatLngExpression = [a.lat, a.lon];

      // ── Retrieve the smoothed TrackSeries (shared with animation loop) ────
      const series = this.interpolation.getBestTrackForDebug(a.icao24);

      // ── DELAYED MODE: cyan "next smoothed-track point" dot + dashed line ──
      if (isDelayed) {
        // Use smoothed series first; fall back to checkpoint-chain target
        const nextSmoothed = nextPointInSeries(series, shownMs);
        const targetLat = nextSmoothed?.lat ?? a.targetLat;
        const targetLon = nextSmoothed?.lon ?? a.targetLon;
        const targetLL: L.LatLngExpression = [targetLat, targetLon];
        const dLat = targetLat - a.lat;
        const dLon = targetLon - a.lon;
        const hasLine = (dLat * dLat + dLon * dLon) > (0.00005 * 0.00005);

        const existingDot = this.debugTargets[a.icao24];
        if (existingDot) {
          existingDot.setLatLng(targetLL);
        } else {
          this.debugTargets[a.icao24] = L.circleMarker(targetLL, {
            radius: 6, color: '#ffffff', fillColor: '#22d3ee',
            fillOpacity: 1, weight: 2,
            interactive: false, pane: 'debugPane', renderer: this.debugOverlayRenderer,
          }).addTo(this.map);
        }

        const existingLine = this.debugLines[a.icao24];
        if (hasLine) {
          if (existingLine) {
            existingLine.setLatLngs([currentLL, targetLL]);
          } else {
            this.debugLines[a.icao24] = L.polyline([currentLL, targetLL], {
              color: '#22d3ee', weight: 2, opacity: 0.85, dashArray: '8 6',
              interactive: false, pane: 'debugPane', renderer: this.debugOverlayRenderer,
            }).addTo(this.map);
          }
        } else if (existingLine) {
          existingLine.remove(); delete this.debugLines[a.icao24];
        }
      }

      // ── Future dot (+15 s) in orange — from smoothed track or DR fallback ─
      // Prefer smoothed series at shownMs + 15 000; fall back to dead-reckoning.
      // Without a series only: the chain follows the real time, not the time shown.
      const smoothedFuture = sampleSmoothedTrackAt(series, shownMs + 15_000);
      const drFuture       = series ? undefined : futureByIcao.get(a.icao24);

      const futureLat = smoothedFuture?.lat ?? drFuture?.lat;
      const futureLon = smoothedFuture?.lon ?? drFuture?.lon;

      if (futureLat !== undefined && futureLon !== undefined) {
        const futureLL: L.LatLngExpression = [futureLat, futureLon];
        const dFLat = futureLat - a.lat;
        const dFLon = futureLon - a.lon;
        const hasFutureLine = (dFLat * dFLat + dFLon * dFLon) > (0.00005 * 0.00005);

        const existingFuture = this.debugFutureDots[a.icao24];
        if (existingFuture) {
          existingFuture.setLatLng(futureLL);
        } else {
          this.debugFutureDots[a.icao24] = L.circleMarker(futureLL, {
            radius: 5, color: '#fff', fillColor: '#f97316',
            fillOpacity: 0.9, weight: 1.5,
            interactive: false, pane: 'debugPane', renderer: this.debugOverlayRenderer,
          }).addTo(this.map);
        }

        const existingFutureLine = this.debugFutureLines[a.icao24];
        if (hasFutureLine) {
          if (existingFutureLine) {
            existingFutureLine.setLatLngs([currentLL, futureLL]);
          } else {
            this.debugFutureLines[a.icao24] = L.polyline([currentLL, futureLL], {
              color: '#f97316', weight: 1.5, opacity: 0.65, dashArray: '3 6',
              interactive: false, pane: 'debugPane', renderer: this.debugOverlayRenderer,
            }).addTo(this.map);
          }
        } else if (existingFutureLine) {
          existingFutureLine.remove(); delete this.debugFutureLines[a.icao24];
        }
      } else {   // the track ends before: no old position
        this.debugFutureDots[a.icao24]?.remove();  delete this.debugFutureDots[a.icao24];
        this.debugFutureLines[a.icao24]?.remove(); delete this.debugFutureLines[a.icao24];
      }
    }

    // ── Clean up shapes for aircraft no longer visible ────────────────────
    for (const icao24 of Object.keys(this.debugTargets)) {
      if (!seen.has(icao24)) { this.debugTargets[icao24].remove(); delete this.debugTargets[icao24]; }
    }
    for (const icao24 of Object.keys(this.debugLines)) {
      if (!seen.has(icao24)) { this.debugLines[icao24].remove(); delete this.debugLines[icao24]; }
    }
    for (const icao24 of Object.keys(this.debugFutureDots)) {
      if (!seen.has(icao24)) { this.debugFutureDots[icao24].remove(); delete this.debugFutureDots[icao24]; }
    }
    for (const icao24 of Object.keys(this.debugFutureLines)) {
      if (!seen.has(icao24)) { this.debugFutureLines[icao24].remove(); delete this.debugFutureLines[icao24]; }
    }
  }

  // ─── Noise points ─────────────────────────────────────────────────────────

  private loadPoints(): void {
    // Unsubscribe any previous subscription before re-subscribing.
    // This prevents stacked subscriptions when the airport changes.
    this.noiseSub?.unsubscribe();

    this.noiseSub = this.mapData.points$.subscribe({
      next: (collection) => {
        this.isLoading.set(false);
        // Clear existing markers before rendering the new set
        this.markersLayer.clearLayers();
        Object.keys(this.noiseMarkers).forEach(id => {
          delete this.noiseMarkers[id];
          this.destroyNoisePopupRef(id);
        });
        this.lastLpRendered = {};
        this.lastAcCount    = {};
        for (const id of this.pinnedStations) {
          if (!collection.features.some(f => f.properties.id === id)) this.pins.close(`station ${id}`);
        }
        collection.features.forEach(f => this.addNoiseMarker(f));
        this.replayNoise.reload();
        this.debugSvc.info(
          `[Points] Loaded ${collection.features.length} VNPs for current airport`
        );
      },
    });
  }

  private readonly pinnedStations = new Set<string>();

  private addNoiseMarker(feature: NoiseMeasurementFeature): void {
    const [lng, lat] = feature.geometry.coordinates;
    const props      = feature.properties;

    const marker = L.marker([lat, lng], {
      icon:        this.buildNoiseIcon(props, null),
      alt:         props.name,
      zIndexOffset: -100,
    });

    const popup = L.popup({
      maxWidth:       400,
      closeButton:    false,   // the header has its own
      minWidth:       0,
      autoPan:        true,
      autoPanPadding: [20, 60],
      className:      'noise-point-leaflet-popup',
    });

    const pinKey = `station ${props.id}`;
    this.showPinInstead(popup, pinKey);
    marker.bindPopup(popup);

    marker.on('popupopen', () => {
      this.destroyNoisePopupRef(props.id);

      // ── Noise debug: select this VNP ──────────────────────────────────
      if (this.noiseDebugMode()) {
        this.noiseDbg.selectVnp(props);
        this.debugSvc.info(`[NoiseTrace] VNP selected: ${props.name} (${props.id})`);
      }
      const host = document.createElement('div');
      host.style.cssText = 'margin:0;padding:0;display:block;overflow:hidden;';
      const ref  = createComponent(NoisePointPopupComponent, {
        environmentInjector: this.envInjector,
        hostElement:         host,
      });
      ref.instance.point = props;
      ref.instance.pinnable = this.mode() !== 'tracks';
      ref.instance.position = [lat, lng];
      ref.instance.live  = this.mode() !== 'tracks';
      ref.instance.past  = this.mode() === 'replay' ? this.history.range() : null;
      ref.instance.timezone = (ref.instance.past ? this.history.timezone() : this.airportSvc.active()?.timezone) || 'UTC';
      // ── Apply remembered compact preference ────────────────────────────
      ref.instance.compact.set(this._vnpPopupCompact);
      this.appRef.attachView(ref.hostView);
      ref.changeDetectorRef.detectChanges();
      popup.setContent(host);
      ref.changeDetectorRef.detectChanges();
      this.noisePopupRefs[props.id] = ref;

      // Wire up close button in compact mode
      const closeSub = ref.instance.closeRequested.subscribe(() => {
        if (this.pins.has(pinKey)) this.closePin(pinKey); else marker.closePopup();
      });
      ref.instance.pinRequested.subscribe(() => {
        if (this.pins.has(pinKey)) {
          this.closePin(pinKey, () => this.noiseMarkers[props.id]?.openPopup());
          return;
        }
        ref.instance.pinned.set(true);
        delete this.noisePopupRefs[props.id];   // closing the popup must not end it
        this.pinnedStations.add(props.id);
        this.pinPopup(pinKey, popup, host, () => {
          this.pinnedStations.delete(props.id);
          closeSub.unsubscribe();
          this.appRef.detachView(ref.hostView);
          ref.destroy();
          this.noiseMarkers[props.id]?.fire('unpin');
        });
      });

      const stopFitting = keepPopupFitted(popup, host);

      // Watch for compact toggle: save the preference.
      const compactSig  = ref.instance.compact;
      let prevCompact   = compactSig();
      const pollCompact = setInterval(() => {
        const cur = compactSig();
        if (cur !== prevCompact) {
          prevCompact = cur;
          // ── Persist preference for all future VNP popups ────────────────
          this._vnpPopupCompact = cur;
          ref.changeDetectorRef.detectChanges();
        }
      }, 80);

      marker.once('popupclose', () => {
        clearInterval(pollCompact);
        stopFitting();
        if (!this.pins.has(pinKey)) closeSub.unsubscribe();
      });
    });

    marker.on('popupclose', () => {
      this.destroyNoisePopupRef(props.id);
    });

    // Its listening cone from above (not interactive): where it hears an aircraft at 600 m.
    // The other heights only show with its popup, not to cover the map with circles.
    const reach = (height: number) => coneReachM(height, props.coneHalfAngleDeg, props.influenceRadiusKm);
    const ring  = (height: number, main = false) => L.circle([lat, lng], {
      radius:      reach(height),
      color:       '#2563eb',
      weight:      main ? 1 : 1.5,
      opacity:     main ? 0.35 : 0.7,
      fillColor:   '#3b82f6',
      fillOpacity: 0.04,
      dashArray:   '4 3',
      interactive: false,
      className:   'vnp-cone',
    });
    if (reach(MAIN_CONE_HEIGHT_M) > 0) ring(MAIN_CONE_HEIGHT_M, true).addTo(this.markersLayer);

    const details = L.layerGroup();
    for (const height of CONE_HEIGHTS_M.filter(h => reach(h) > 0)) {
      details.addLayer(ring(height));
      details.addLayer(L.tooltip({ permanent: true, direction: 'center', className: 'vnp-cone-label' })
        .setLatLng([lat - reach(height) / 111_195, lng]).setContent(tr('aircraft at {0} m', height)));
    }
    marker.on('popupopen',  () => details.addTo(this.markersLayer));
    marker.on('popupclose', () => { if (!this.pins.has(pinKey)) this.markersLayer.removeLayer(details); });
    marker.on('unpin',      () => this.markersLayer.removeLayer(details));
    if (this.pins.has(pinKey)) details.addTo(this.markersLayer);   // the stations were read again

    marker.addTo(this.markersLayer);
    this.noiseMarkers[props.id] = marker;
  }

  /**
   * Cache of last rendered Lp per point (rounded to integer dB).
   * We only rebuild the DOM icon when the displayed value actually changes.
   */
  private lastLpRendered: Record<string, number | null> = {};

  /**
   * Cache of last rendered aircraft count per point.
   */
  private lastAcCount: Record<string, number> = {};

  /** Cache of last rendered computing state per point. */
  private lastComputing: Record<string, boolean> = {};

  /**
   * Rebuild the noise marker icon when the displayed value changes.
   * Called from both the 1s tick subscription and the 15s full-detail subscription.
   *
   * When `lp` is null (computing or no data), we fall back to the last known
   * good value so the sensor always displays its most recent measurement
   * rather than showing '…' or '–' during transient gaps.
   */
  private refreshNoiseMarkerIcon(pointId: string, lp: number | null, aircraftCount = 0, computing = false): void {
    const marker = this.noiseMarkers[pointId];
    if (!marker) return;

    // Round to integer dB for comparison
    const rounded = lp !== null && isFinite(lp) ? Math.round(lp) : null;

    // Skip DOM rebuild if nothing visually changed
    if (rounded   === this.lastLpRendered[pointId]
     && aircraftCount === this.lastAcCount[pointId]
     && computing === this.lastComputing[pointId]) return;

    this.lastLpRendered[pointId] = rounded;
    this.lastAcCount[pointId]    = aircraftCount;
    this.lastComputing[pointId]  = computing;

    const name = this.mapData.getFeatureById?.(pointId)?.properties.name ?? '';
    marker.setIcon(this.buildNoiseIcon({ id: pointId, name }, rounded, aircraftCount > 0, computing));
  }

  /** Build a styled div-icon for a virtual noise point. */
  private buildNoiseIcon(
    station:      { id: string; name: string },
    lp:           number | null,
    hasAircraft = false,
    computing   = false,
  ): L.DivIcon {
    const sign = stationSign(station), short = escapeHtml(sign.id || sign.name), full = escapeHtml([sign.id, sign.name].filter(Boolean).join(' · '));
    const tag  = `<span class="vnp-name">${short}</span>`;
    if (this.mode() === 'tracks') return L.divIcon({ className: 'vnp-dot', html: `<span class="vnp-dot__hit" title="${full}"></span>${tag}`, iconSize: [14, 14], popupAnchor: [0, -8] });

    let cat    = 'none';
    let colour = '#6b7280';
    let label  = '–';

    if (lp !== null && isFinite(lp)) {
      // We have a value (either current or last-known): show it with proper colour
      label = lp.toString();
      const level = noiseCategory(lp);
      cat    = level;
      colour = NOISE_COLOURS[level];
    } else if (computing) {
      // No prior value at all yet but aircraft are being evaluated — show '…'
      cat    = 'computing';
      colour = '#7c3aed';
      label  = '…';
    }
    // else: cat='none', label='–' → grey, no data

    // Show pulse ring whenever aircraft are in scope (computing or active)
    const showPulse = hasAircraft || (computing && lp === null);
    const pulseClass = cat === 'none' ? 'computing' : cat;
    const pulse = showPulse
      ? `<span class="vnp-marker__pulse vnp-marker__pulse--${pulseClass}"></span>`
      : '';

    const title = lp !== null
      ? `${lp} dB(A)${computing ? ` (${tr('computing…')})` : ''}`
      : (computing ? tr('Computing… no prior value yet') : tr('No data'));

    return L.divIcon({
      className: '',
      html: `
        <div class="vnp-marker vnp-marker--${cat}"
             style="background:${colour};border-color:${colour}33"
             title="${full}: ${title}">
          ${pulse}
          <span class="vnp-marker__icon">📡</span>
          <span class="vnp-marker__val">${label}</span>
          <span class="vnp-marker__unit">${lp !== null ? 'dB' : ''}</span>
          ${tag}
        </div>`,
      iconSize:    [56, 36],
      iconAnchor:  [28, 18],
      popupAnchor: [0, -20],
    });
  }

  private destroyNoisePopupRef(pointId: string): void {
    const ref = this.noisePopupRefs[pointId];
    if (ref) {
      this.appRef.detachView(ref.hostView);
      ref.destroy();
      delete this.noisePopupRefs[pointId];
    }
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  private clearAircraftMarkers(): void {
    Object.keys(this.aircraftMarkers).forEach(icao24 => {
      this.trafficLayer.removeLayer(this.aircraftMarkers[icao24]);
      this.destroyPopupRef(icao24);
    });
    this.aircraftMarkers = {};
    this.lastHeading     = {};
    this.lastLook        = {};
    for (const id of Object.keys(this.aircraftLabels)) delete this.aircraftLabels[id];
    for (const pinned of Object.values(this.pinnedAircraft)) pinned.ref.instance.away.set(true);

    // Also clear all flight trail segments
    this.trails.clear();

    // Clear footprint for all aircraft
    this.footprint.deselect();
  }
}
