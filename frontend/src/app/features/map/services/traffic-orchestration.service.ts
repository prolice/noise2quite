import { Injectable, inject, OnDestroy, signal } from '@angular/core';
import { BehaviorSubject, EMPTY, Subject, Subscription, defer, fromEvent, merge, of, timer } from 'rxjs';
import { catchError, map, repeat, startWith, switchMap, tap } from 'rxjs/operators';
import { ApiService } from '../../../core/services/api.service';
import { TrackLevel,
  AircraftState,
  LiveView,
  TrafficKind,
  LiveTrackPoint,
  LiveAircraft,    // used by _buildTrackFromItem parameter type
} from '../../../core/models/traffic.models';
import { AircraftInterpolationService } from './aircraft-interpolation.service';
import { InterpolatedTrajectoryPoint } from '../../../core/models/trajectory.models';
import { DebugPanelService } from '../../../core/services/debug-panel.service';
import { retryDelayMs } from '../../../core/services/retry-delay';

/** Longest wait between two reads. */
const READ_INTERVAL_MS = 15_000;
/**
 * The server has something new every 30 s, plus the time it takes. It is read as soon as it is
 * there: the end of a track still changes, and the aircraft shown must not reach that part.
 */
const SERVER_PERIOD_MS = 32_000;
/** While it is late. */
const LATE_READ_MS = 2_000;
/** Later than this, it is not coming soon. */
const MAX_LATE_MS = 10_000;
/** While the server has nothing to show yet. */
const FIRST_READ_RETRY_MS = 5_000;

/**
 * TrafficOrchestrationService
 * ════════════════════════════
 * Single owner of the live data: reads GET /api/live, hands the track of each aircraft to the
 * interpolation service, and publishes the rest (noise included, see NoiseTickService).
 *
 * Tracks and noise go up to the last poll, so the map slides along them on its own between
 * two reads. No position and no level is computed here. Nothing is read while the page is hidden.
 */
@Injectable({ providedIn: 'root' })
export class TrafficOrchestrationService implements OnDestroy {

  private readonly api           = inject(ApiService);
  private readonly interpolation = inject(AircraftInterpolationService);
  private readonly debug         = inject(DebugPanelService);

  // ── State ──────────────────────────────────────────────────────────────────

  /** Aircraft list from the latest read (for map rendering). */
  readonly aircraft$ = new BehaviorSubject<AircraftState[]>([]);

  /** Reads completed, failed ones included. */
  readonly pollCompletedCount$ = new BehaviorSubject<number>(0);

  /** Trajectory level the server uses for the map and every noise figure. */
  readonly level = signal<TrackLevel>('SmoothedInterpolated');

  /** Latest answer of the server; null when stopped. */
  readonly view$ = new BehaviorSubject<LiveView | null>(null);

  /** Reads that failed in a row; 0 as soon as the server answers. */
  readonly failures = signal(0);

  private _kinds = new Map<string, TrafficKind>();
  private _types = new Map<string, string>();

  private _enabled  = false;
  private readonly _refresh$ = new Subject<void>();
  /** Clock of this computer minus that of the server. */
  private _clockOffsetMs = 0;

  private _readSub?: Subscription;

  get enabled(): boolean { return this._enabled; }

  /** What `icao24` is, for its picture: an aircraft unless the server says otherwise. */
  kindOf(icao24: string): TrafficKind { return this._kinds.get(icao24) ?? 'Jet'; }

  /** Its ICAO type, such as B738; null when the server does not know it. */
  typeOf(icao24: string): string | null { return this._types.get(icao24) ?? null; }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  /** Start reading. */
  enable(): void {
    if (this._enabled) return;
    this._enabled = true;
    this.debug.info('[Orchestration] enabled');
    const visibility$ = fromEvent(document, 'visibilitychange').pipe(startWith(null));
    this._readSub = merge(visibility$, this._refresh$)
      .pipe(switchMap(() => document.hidden ? EMPTY : this._readForever()))
      .subscribe();
  }

  /** Stop all timers and clear state. */
  disable(): void {
    if (!this._enabled) return;
    this._enabled = false;
    this._readSub?.unsubscribe();
    this.aircraft$.next([]);
    this.view$.next(null);
    this.failures.set(0);
    this.interpolation.reset();
    this.debug.info('[Orchestration] disabled');
  }

  ngOnDestroy(): void { this.disable(); }

  /** Time shown on the map, on the server's clock. */
  displayTimeMs(): number {
    return Date.now() - this._clockOffsetMs - (this.view$.value?.displayLagSeconds ?? 100) * 1000;
  }

  /** Reads now, without waiting for the next turn: a point was just changed. */
  refresh(): void { this._refresh$.next(); }

  /** The next read starts after the answer to the previous one: they never pile up. */
  private _readForever() {
    return this._read().pipe(
      repeat({ delay: () => timer(
        this.failures() ? retryDelayMs(this.failures())
        : this.view$.value ? this._untilNextMs(this.view$.value) : FIRST_READ_RETRY_MS) }));
  }

  private _untilNextMs(view: LiveView): number {
    const due = Date.parse(view.cacheComputedAtUtc ?? '') + SERVER_PERIOD_MS - (Date.now() - this._clockOffsetMs);
    if (!(due > -MAX_LATE_MS)) return READ_INTERVAL_MS;
    return Math.min(READ_INTERVAL_MS, Math.max(LATE_READ_MS, due));
  }

  /** An error is logged and never ends the reads. */
  private _read() {
    return defer(() => this.api.getLive(this.view$.value?.version ?? 0)).pipe(
      tap(() => this.failures.set(0)),
      catchError(err => {
        this.failures.update(n => n + 1);
        this.debug.warn(
          `[Orchestration] GET live error: ${(err as Error)?.message ?? String(err)}`
        );
        return of(null as LiveView | null);
      }),
      tap((view: LiveView | null) => {
        // Always increment — even on error — so the splash screen dismisses
        this.pollCompletedCount$.next(this.pollCompletedCount$.value + 1);

        if (view?.level) {
          this.level.set(view.level);
          this.interpolation.holdPositions = view.level === 'Raw';
        }

        if (!view) return;   // nothing newer
        this._clockOffsetMs = Date.now() - Date.parse(view.serverNowUtc);
        this.interpolation.displayDelayMs.set(view.displayLagSeconds * 1000);
        this._kinds = new Map(view.aircraft.map(a => [a.icao24, a.kind]));
        this._types = new Map(view.aircraft.flatMap(a => a.type ? [[a.icao24, a.type]] : []));
        this.view$.next(view);

        // Convert LiveAircraft → AircraftState for downstream consumers
        // (aircraft count badge, legacy bindings, etc.)
        const aircraft: AircraftState[] = view.aircraft.map(item => ({
          icao24:        item.icao24,
          callsign:      item.callsign,
          originCountry: null,
          longitude:     item.lon,
          latitude:      item.lat,
          baroAltitude:  item.altitude,
          velocity:      item.velocity,
          trueTrack:     item.heading,
          onGround:      item.onGround,
          verticalRate:  item.verticalRate,
        }));
        this.aircraft$.next(aircraft);

        // Anchor every track to the server's clock, so that the alignment does not wobble with
        // network jitter (TRACKS_REVIEW.md §3.A11). Tracks go first: the snapshot uses them.
        const serverNowMs = Date.parse(view.serverNowUtc);

        for (const item of view.aircraft) {
          const track = this._buildTrackFromItem(item);
          // Use 'smoothInterpolated' when coming from Tier1 (best quality available
          // in this pipeline), 'interpolated' for raw fallback.
          const tier: 'smoothInterpolated' | 'interpolated' =
            item.tierUsed === 'RawTrajectory' ? 'interpolated' : 'smoothInterpolated';
          this.interpolation.pushBackendTrack(item.icao24, track, tier, 'Good', serverNowMs);
        }

        // Push snapshot at Tdisplay so the interpolation service's snapshot
        // ring-buffer is populated (required for checkpoint building).
        const tdisplayMs = new Date(view.displayTimeUtc).getTime();
        this.interpolation.pushSnapshot(tdisplayMs, aircraft);

        // Log tier usage for debug panel
        const tier1Count = view.aircraft.filter(a => a.tierUsed === 'Tier1Interpolated').length;
        const rawCount   = view.aircraft.filter(a => a.tierUsed === 'RawTrajectory').length;
        this.debug.info(
          `[Orchestration] GET OK — ac=${view.aircraftCount} ` +
          `(T1=${tier1Count} RAW=${rawCount}) ` +
          `Tdisplay=${view.displayTimeUtc} ` +
          `serverNow=${view.serverNowUtc} ` +
          `smoothLatest=${view.smoothLatestPointUtc ?? 'none'}`
        );

        // Log sample aircraft p0/p1 for pipeline debugging
        if (view.aircraft.length > 0) {
          const s = view.aircraft[0];
          this.debug.info(
            `[Orchestration] sample[0] ${s.icao24.toUpperCase()} ` +
            `tier=${s.tierUsed} p0=${s.timestamp} ` +
            `p1=${s.nextPointUtc ?? 'none'}`
          );
        }
      }),
    );
  }

  /**
   * Builds a time-ordered `InterpolatedTrajectoryPoint[]` from a `LiveAircraft`.
   *
   * The full series spans:
   *   [Tdisplay − TrailDuration .. Tdisplay]  ← backward trail
   *   [Tdisplay]                               ← p0 (display position)
   *   [Tdisplay .. serverNow]                  ← forward trail (look-ahead)
   *
   * Having look-ahead data means the 80 ms animation loop always
   * evaluates at `renderNowMs − displayDelayMs` well within the series range, giving
   * smooth Catmull-Rom interpolation with no end-of-series clamping.
   */
  private _buildTrackFromItem(item: LiveAircraft): InterpolatedTrajectoryPoint[] {
    const isRaw   = item.tierUsed === 'RawTrajectory';
    const tier    = isRaw ? 'Interpolated' : 'SmoothedInterpolated';
    const quality = 'Good';

    const sample = (p: LiveTrackPoint): InterpolatedTrajectoryPoint => ({
      timestampUtc:   p.t,
      lat:            p.lat,
      lon:            p.lon,
      altM:           p.alt,
      headingDeg:     p.heading ?? null,
      speedMs:        p.velocity,
      verticalRateMs: p.verticalRate,
      onGround:       p.onGround,
      quality,
      tier,
    });

    const points: InterpolatedTrajectoryPoint[] = [
      ...item.trail.map(sample),
      sample({
        t: item.timestamp, lat: item.lat, lon: item.lon, alt: item.altitude,
        heading: item.heading ?? undefined, velocity: item.velocity ?? undefined,
        verticalRate: item.verticalRate ?? undefined, onGround: item.onGround,
      }),
      ...(item.forwardTrail ?? []).map(sample),
    ];

    // Sort ascending, deduplicate by timestamp (keep last occurrence)
    points.sort((a, b) =>
      new Date(a.timestampUtc).getTime() - new Date(b.timestampUtc).getTime()
    );

    const seen = new Map<string, InterpolatedTrajectoryPoint>();
    for (const p of points) seen.set(p.timestampUtc, p);
    return Array.from(seen.values()).sort(
      (a, b) => new Date(a.timestampUtc).getTime() - new Date(b.timestampUtc).getTime()
    );
  }

}



