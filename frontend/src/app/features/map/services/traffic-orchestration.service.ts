import { Injectable, inject, OnDestroy, signal } from '@angular/core';
import {
  BehaviorSubject,
  Subject,
  Subscription,
  timer,
  of,
} from 'rxjs';
import {
  exhaustMap,
  catchError,
  takeUntil,
  tap,
} from 'rxjs/operators';
import { ApiService } from '../../../core/services/api.service';
import { TrackLevel,
  AircraftState,
  WindowViewResponse,
  WindowTrailPoint,
  WindowViewItem,    // used by _buildTrackFromItem parameter type
} from '../../../core/models/traffic.models';
import { AircraftInterpolationService } from './aircraft-interpolation.service';
import { InterpolatedTrajectoryPoint } from '../../../core/models/trajectory.models';
import { DebugPanelService } from '../../../core/services/debug-panel.service';

/** The server prepares the view once per poll; reading it does not compute anything. */
const READ_INTERVAL_MS = 4_000;

/**
 * TrafficOrchestrationService
 * ════════════════════════════
 * Single owner of the traffic timer and HTTP calls. Reads the view the server prepared,
 * hands the track of each aircraft to the interpolation service, and publishes the rest.
 *
 * Each track goes from 90 s before the display time up to the last poll, so the animation
 * loop slides along it on its own until the next read. No position is computed here.
 */
@Injectable({ providedIn: 'root' })
export class TrafficOrchestrationService implements OnDestroy {

  private readonly api           = inject(ApiService);
  private readonly interpolation = inject(AircraftInterpolationService);
  private readonly debug         = inject(DebugPanelService);

  // ── State ──────────────────────────────────────────────────────────────────

  /** Aircraft list from the latest viewport GET (for map rendering). */
  readonly aircraft$ = new BehaviorSubject<AircraftState[]>([]);

  /** Reads completed, failed ones included. */
  readonly pollCompletedCount$ = new BehaviorSubject<number>(0);

  /** Trajectory level the server uses for the map and every noise figure. */
  readonly level = signal<TrackLevel>('SmoothedInterpolated');

  /** Latest GET window/view response (aircraft + tier info). */
  readonly windowView$ = new BehaviorSubject<WindowViewResponse | null>(null);

  private _enabled  = false;
  private _destroy$ = new Subject<void>();

  private _readSub?: Subscription;

  get enabled(): boolean { return this._enabled; }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  /** Start reading. */
  enable(): void {
    if (this._enabled) return;
    this._enabled = true;
    this.debug.info('[Orchestration] enabled');
    this._readSub = timer(0, READ_INTERVAL_MS)
      .pipe(
        takeUntil(this._destroy$),
        exhaustMap(() => this._read()),   // a slow answer never piles up requests
      )
      .subscribe();
  }

  /** Stop all timers and clear state. */
  disable(): void {
    if (!this._enabled) return;
    this._enabled = false;
    this._destroy$.next();
    this._readSub?.unsubscribe();
    this.aircraft$.next([]);
    this.windowView$.next(null);
    this.interpolation.reset();
    this.debug.info('[Orchestration] disabled');
  }

  ngOnDestroy(): void { this.disable(); }

  /** Reads the view. An error is logged and never ends the timer. */
  private _read() {
    return this.api.getWindowView().pipe(
      catchError(err => {
        this.debug.warn(
          `[Orchestration] GET window/view error: ${(err as Error)?.message ?? String(err)}`
        );
        return of(null as WindowViewResponse | null);
      }),
      tap((view: WindowViewResponse | null) => {
        // Always increment — even on error — so the splash screen dismisses
        this.pollCompletedCount$.next(this.pollCompletedCount$.value + 1);

        if (view?.level) {
          this.level.set(view.level);
          this.interpolation.holdPositions = view.level === 'Raw';
        }

        if (!view?.aircraft) {
          this.debug.warn('[Orchestration] GET view returned nothing — skipping frame');
          return;
        }

        this.windowView$.next(view);

        // Convert WindowViewItem → AircraftState for downstream consumers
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
        const serverNowMs = view.serverNowUtc
          ? new Date(view.serverNowUtc).getTime()
          : null;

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
            `tier=${s.tierUsed} p0=${s.selectedPointUtc ?? s.timestamp} ` +
            `p1=${s.nextPointUtc ?? 'none'}`
          );
        }
      }),
    );
  }

  /**
   * Builds a time-ordered `InterpolatedTrajectoryPoint[]` from a `WindowViewItem`.
   *
   * The full series spans:
   *   [Tdisplay − TrailDuration .. Tdisplay]  ← backward trail
   *   [Tdisplay]                               ← p0 (display position)
   *   [Tdisplay .. serverNow]                  ← forward trail (look-ahead)
   *
   * Having 60 s of look-ahead data means the 80 ms animation loop always
   * evaluates at `renderNowMs − 60 s` well within the series range, giving
   * smooth Catmull-Rom interpolation with no end-of-series clamping.
   */
  private _buildTrackFromItem(item: WindowViewItem): InterpolatedTrajectoryPoint[] {
    const isRaw   = item.tierUsed === 'RawTrajectory';
    const tier    = isRaw ? 'Interpolated' : 'SmoothedInterpolated';
    const quality = 'Good';

    const sample = (p: WindowTrailPoint): InterpolatedTrajectoryPoint => ({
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
        t: item.selectedPointUtc ?? item.timestamp, lat: item.lat, lon: item.lon, alt: item.altitude,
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



