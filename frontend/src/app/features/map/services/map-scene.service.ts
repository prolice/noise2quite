import { Injectable, OnDestroy, inject, signal } from '@angular/core';
import { haversineM } from '../../../core/geo/geo';
import { TrafficKind } from '../../../core/models/traffic.models';
import { AirportService } from '../../../core/services/airport.service';
import { AircraftInterpolationService, InterpolatedAircraft, TrailPoint } from './aircraft-interpolation.service';
import { ReplayService } from './replay.service';
import { TrackHistoryService } from './track-history.service';
import { TrafficOrchestrationService } from './traffic-orchestration.service';

export type MapMode = 'live' | 'replay' | 'tracks';

/** The aircraft of one image. */
export interface MapFrame {
  /** Clock of the browser that never goes back (ms). */
  nowMs:    number;
  replayed: boolean;
  states:   InterpolatedAircraft[];
}

const TRAIL_EVERY_MS = 500;

/**
 * What the map shows now: the mode, the time, the aircraft and the one selected. It knows nothing of
 * how they are drawn, so that the flat map and the 3D one show the same thing at the same moment.
 *
 * Provided by the map component: it lives as long as the map.
 */
@Injectable()
export class MapSceneService implements OnDestroy {
  private readonly replay        = inject(ReplayService);
  private readonly history       = inject(TrackHistoryService);
  private readonly interpolation = inject(AircraftInterpolationService);
  private readonly orchestration = inject(TrafficOrchestrationService);
  private readonly airport       = inject(AirportService);

  readonly mode     = signal<MapMode>('live');
  /** icao24 of the aircraft whose popup is open. */
  readonly selected = signal<string | null>(null);
  /** icao24 of the aircraft pinned last, whose window stays when its popup closes. */
  readonly pinned   = signal<string | null>(null);
  /** Writes in the debug panel how the position of the selected aircraft is found. */
  readonly traced   = signal(false);

  /** Aircraft in the air in Live. */
  airborne = 0;

  private readonly startedMs = Date.now() - performance.now();
  private readonly painters  = new Set<(frame: MapFrame) => void>();
  private request: number | null = null;
  private recordedMs = 0;
  private readonly recordedAt = new Map<string, { lat: number; lon: number }>();

  /** The time, on a clock that a change of hour does not move. */
  nowMs(): number { return this.startedMs + performance.now(); }

  /** Calls `paint` for every image, until the function returned is called. */
  onFrame(paint: (frame: MapFrame) => void): () => void {
    this.painters.add(paint);
    return () => this.painters.delete(paint);
  }

  start(): void {
    this.request ??= requestAnimationFrame(this.tick);
  }

  stop(): void {
    if (this.request !== null) cancelAnimationFrame(this.request);
    this.request = null;
    this.recordedAt.clear();
    this.recordedMs = 0;
  }

  ngOnDestroy(): void { this.stop(); this.painters.clear(); }

  private readonly tick = () => {
    const nowMs    = this.nowMs();
    const replayed = this.mode() === 'replay';
    const states   = replayed ? this.replay.frame() : this.mode() === 'tracks' ? []
      : this.interpolation.getBestVisibleStates(nowMs, this.traced() ? this.selected() : null);
    if (this.mode() === 'live') {
      this.airborne = states.filter(a => !a.onGround).length;
      this.recordTrails(states, nowMs);
    }
    this.request = requestAnimationFrame(this.tick);   // before the painters: one of them may stop it
    for (const paint of this.painters) paint({ nowMs, replayed, states });
  };

  /** In Live, the trail is where the aircraft was shown: twice per second, or sooner when it moved. */
  private recordTrails(states: InterpolatedAircraft[], nowMs: number): void {
    const due = nowMs - this.recordedMs >= TRAIL_EVERY_MS;
    for (const a of states) {
      if (a.onGround) continue;
      const last = this.recordedAt.get(a.icao24);
      if (!due && last && haversineM(last.lat, last.lon, a.lat, a.lon) < AircraftInterpolationService.TRAIL_DIST_M) continue;
      this.interpolation.recordTrailPoint(a.icao24, a.lat, a.lon, nowMs);
      this.recordedAt.set(a.icao24, { lat: a.lat, lon: a.lon });
    }
    if (due) this.recordedMs = nowMs;
  }

  /** Its last 90 seconds, up to where it is. */
  trail(a: InterpolatedAircraft, nowMs: number): TrailPoint[] {
    return this.mode() === 'replay' ? this.replay.trail(a) : this.interpolation.getTrailPoints(a.icao24, nowMs, a.lat, a.lon);
  }

  /** What it is, for its picture. */
  kindOf(icao24: string): TrafficKind {
    return this.mode() === 'replay' ? this.replay.flightOf(icao24)?.traffic ?? 'Jet' : this.orchestration.kindOf(icao24);
  }

  /** Its ICAO type, such as B738. */
  typeOf(icao24: string): string | null {
    return this.mode() === 'replay' ? this.replay.flightOf(icao24)?.aircraftType ?? null : this.orchestration.typeOf(icao24);
  }

  /** When its flight of the replay started; null in Live. */
  flightStart(icao24: string): number | null {
    return this.mode() === 'replay' ? this.replay.flightOf(icao24)?.startUtc ?? null : null;
  }

  /** The moment shown (Unix seconds), and the time zone to write it in. */
  moment(): { utc: number; timezone: string } {
    if (this.mode() === 'tracks') return { utc: this.history.weatherAt(), timezone: this.history.timezone() };
    return this.mode() === 'replay'
      ? { utc: this.replay.now(), timezone: this.history.timezone() }
      : { utc: this.orchestration.displayTimeMs() / 1000, timezone: this.airport.active().timezone };
  }
}
