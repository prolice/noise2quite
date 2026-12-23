import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import { NoiseMeasurementCollection, NoiseMeasurementFeature, PointNoiseResponse, PointNoiseHistoryResponse, PointNoiseLiveItem, VisibleAircraftPosition, NoiseDebugRequest, NoiseDebugResult } from '../models/geo-json.models';
import { TrackLevel, TrafficResponse, DelayedTrafficResponse, SmoothedTrafficResponse, WindowSmoothCacheRequest, WindowSmoothCacheStats, WindowViewResponse } from '../models/traffic.models';
import { NoiseDataResponse } from '../models/noise.models';
import { AircraftTypeResponse, FlightRouteInfo } from '../models/wikidata.models';
import { AirportDto, ActiveAirportDto, SetActiveAirportRequest } from '../models/airport.models';
import { RawTrackResponse, InterpolatedTrackResponse } from '../models/trajectory.models';
import { FootprintProfileDto } from '../models/footprint.models';

/** Shape stored in / returned from the JSON file. */
export interface VirtualNoisePointRaw {
  id:                string;
  name:              string;
  lat:               number;
  lon:               number;
  enabled:           boolean;
  influenceRadiusKm: number;
}

@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);
  private readonly base = environment.apiBaseUrl;

  getPoints(): Observable<NoiseMeasurementCollection> {
    return this.http.get<NoiseMeasurementCollection>(`${this.base}/api/points`);
  }

  getPointById(id: string): Observable<NoiseMeasurementFeature> {
    return this.http.get<NoiseMeasurementFeature>(`${this.base}/api/points/${id}`);
  }

  /**
   * GET /api/traffic – live aircraft states for the visible bounding box.
   * Uses toFixed(6) to guarantee dot-decimal regardless of browser locale.
   */
  getTraffic(lamin: number, lomin: number, lamax: number, lomax: number): Observable<TrafficResponse> {
    const params = new HttpParams()
      .set('lamin', lamin.toFixed(6))
      .set('lomin', lomin.toFixed(6))
      .set('lamax', lamax.toFixed(6))
      .set('lomax', lomax.toFixed(6));
    return this.http.get<TrafficResponse>(`${this.base}/api/traffic`, { params });
  }

  /**
   * GET /api/traffic/delayed – returns the snapshot from ~60 s ago.
   * The backend buffer covers the fixed EBCI bounding box; no bbox params needed.
   * Returns null when the buffer is not yet warm (HTTP 204).
   * @deprecated Use getTrafficDelayedSmooth() for smoothed-track positions.
   */
  getTrafficDelayed(): Observable<DelayedTrafficResponse | null> {
    return this.http.get<DelayedTrafficResponse | null>(
      `${this.base}/api/traffic/delayed`,
      { observe: 'body' }
    );
  }

  /**
   * GET /api/traffic/delayed/smooth
   * Delayed snapshot (~60 s) whose positions are derived from the
   * Gaussian+Chaikin smoothed track — same quality as
   * /api/tracks/{icao}/interpolated/smooth.
   * Aircraft without a usable smoothed track are omitted.
   * Returns null when the store is not yet warm (HTTP 204).
   *
   * @param trail When true, each aircraft carries a short trailing polyline
   *              (last ~3 min of smoothed points) for immediate polyline
   *              rendering without extra per-icao calls.
   */
  getTrafficDelayedSmooth(trail = false): Observable<SmoothedTrafficResponse | null> {
    const params = trail ? new HttpParams().set('trail', 'true') : new HttpParams();
    return this.http.get<SmoothedTrafficResponse | null>(
      `${this.base}/api/traffic/delayed/smooth`,
      { observe: 'body', params }
    );
  }

  /**
   * GET /api/traffic/revision
   * Returns the current backend traffic revision number and the UTC timestamp
   * of the last snapshot ingest.  Frontends use this to detect when smoothed
   * tracks are stale and should be force-reloaded.
   */
  getTrafficRevision(): Observable<{ revision: number; updatedAtUtc: string }> {
    return this.http.get<{ revision: number; updatedAtUtc: string }>(
      `${this.base}/api/traffic/revision`
    );
  }

  /**
   * GET /api/aircraft/noise/{aircraftType}
   * Returns certified EPNdB noise data from noise_raw.csv.
   * Falls back to the nearest match when an exact type is not found.
   */
  getAircraftNoise(aircraftType: string): Observable<NoiseDataResponse> {
    return this.http.get<NoiseDataResponse>(
      `${this.base}/api/aircraft/noise/${encodeURIComponent(aircraftType)}`
    );
  }

  /**
   * GET /api/aircraft/{icao24}/enrich?typeHint=...
   * Resolves Wikidata metadata + noise data in one call.
   * typeHint: ICAO designator, model name, IATA code, or raw icao24 hex.
   */
  getAircraftEnrich(
    icao24:        string,
    typeHint?:     string,
    callsign?:     string,
    originCountry?: string
  ): Observable<AircraftTypeResponse> {
    let url = `${this.base}/api/aircraft/${encodeURIComponent(icao24)}/enrich`;
    const params: string[] = [];
    if (typeHint)      params.push(`typeHint=${encodeURIComponent(typeHint)}`);
    if (callsign)      params.push(`callsign=${encodeURIComponent(callsign)}`);
    if (originCountry) params.push(`originCountry=${encodeURIComponent(originCountry)}`);
    if (params.length) url += '?' + params.join('&');
    return this.http.get<AircraftTypeResponse>(url);
  }

  /**
   * GET /api/aircraft/{icao24}/flightinfo
   * Returns the most recent flight route (origin/destination) for an aircraft.
   * Emits null when no data is available (HTTP 204).
   */
  getFlightInfo(icao24: string, callsign?: string): Observable<FlightRouteInfo | null> {
    let url = `${this.base}/api/aircraft/${encodeURIComponent(icao24)}/flightinfo`;
    if (callsign) url += `?callsign=${encodeURIComponent(callsign)}`;
    return this.http.get<FlightRouteInfo | null>(url, { observe: 'body' });
  }

  /** GET /api/points/noise – latest computed Lp for ALL virtual noise points. */
  getAllPointsNoise(): Observable<PointNoiseResponse[]> {
    return this.http.get<PointNoiseResponse[]>(`${this.base}/api/points/noise`);
  }

  /** GET /api/points/{id}/noise – latest Lp for a single point (204 → null). */
  getPointNoise(id: string): Observable<PointNoiseResponse | null> {
    return this.http.get<PointNoiseResponse | null>(
      `${this.base}/api/points/${encodeURIComponent(id)}/noise`);
  }

  /** GET /api/points/{id}/history – last 24 h at one point, in steps of `resolution` seconds. */
  getPointNoiseHistory(id: string, resolution: number): Observable<PointNoiseHistoryResponse> {
    return this.http.get<PointNoiseHistoryResponse>(
      `${this.base}/api/points/${encodeURIComponent(id)}/history`, { params: { resolution } });
  }

  /**
   * POST /api/points/noise/compute
   * Client-driven: send exact visible aircraft positions, get per-point Lp back.
   * This ensures noise is computed from the same positions shown on screen,
   * regardless of live/delayed mode.
   */
  computeNoiseFromVisible(aircraft: VisibleAircraftPosition[]): Observable<PointNoiseLiveItem[]> {
    return this.http.post<PointNoiseLiveItem[]>(
      `${this.base}/api/points/noise/compute`,
      { aircraft }
    );
  }

  /**
   * POST /api/points/noise/debug
   * Returns a full step-by-step acoustic trace for one aircraft → one VNP.
   */
  computeNoiseDebug(req: NoiseDebugRequest): Observable<NoiseDebugResult> {
    return this.http.post<NoiseDebugResult>(
      `${this.base}/api/points/noise/debug`,
      req
    );
  }

  // ── Track / Trajectory tiers ────────────────────────────────────────────────

  /**
   * Tier 1 — Raw (30 s)
   * GET /api/tracks/{icao24}
   * Returns the full ADS-B history at ~30 s granularity, including outlier flags.
   */
  getRawTrack(icao24: string): Observable<RawTrackResponse> {
    return this.http.get<RawTrackResponse>(
      `${this.base}/api/tracks/${encodeURIComponent(icao24)}`);
  }

  /**
   * Tier 2 — Interpolated (4 s)
   * GET /api/tracks/{icao24}/interpolated
   * Catmull-Rom spline on raw valid (non-outlier) points at 4-second steps.
   * Pass useCase='FollowLive'|'FullTrack' to record provenance for the debug tab.
   */
  getInterpolatedTrack(
    icao24:       string,
    from?:        Date,
    to?:          Date,
    stepSeconds = 4,
    useCase?:     'FollowLive' | 'FullTrack'
  ): Observable<InterpolatedTrackResponse> {
    let params = new HttpParams().set('stepSeconds', stepSeconds);
    if (from)    params = params.set('from', from.toISOString());
    if (to)      params = params.set('to',   to.toISOString());
    if (useCase) params = params.set('useCase', useCase);
    return this.http.get<InterpolatedTrackResponse>(
      `${this.base}/api/tracks/${encodeURIComponent(icao24)}/interpolated`,
      { params });
  }

  /**
   * Tier 3 — Smooth Interpolated (4 s) — INCREMENTAL
   * GET /api/tracks/{icao24}/interpolated/smooth?since=...
   * Fetches only points newer than `since`, allowing the frontend to append
   * new smoothed points without re-fetching the full 10-minute window.
   * Use this for the fast track-refresh loop (~5 s) to propagate turns quickly.
   */
  getSmoothedInterpolatedTrackSince(
    icao24:       string,
    since:        Date,
    to?:          Date,
    stepSeconds = 4,
    useCase?:     'FollowLive' | 'FullTrack'
  ): Observable<InterpolatedTrackResponse> {
    let params = new HttpParams()
      .set('since', since.toISOString())
      .set('stepSeconds', stepSeconds);
    if (to)      params = params.set('to', to.toISOString());
    if (useCase) params = params.set('useCase', useCase);
    return this.http.get<InterpolatedTrackResponse>(
      `${this.base}/api/tracks/${encodeURIComponent(icao24)}/interpolated/smooth`,
      { params });
  }

  /**
   * Tier 3 — Smooth Interpolated (4 s)
   * GET /api/tracks/{icao24}/interpolated/smooth
   * Catmull-Rom spline on Gaussian + Chaikin pre-smoothed points at 4-second steps.
   * Preferred tier for noise computation.
   * Pass useCase='FollowLive'|'FullTrack' to record provenance for the debug tab.
   */
  getSmoothedInterpolatedTrack(
    icao24:       string,
    from?:        Date,
    to?:          Date,
    stepSeconds = 4,
    useCase?:     'FollowLive' | 'FullTrack'
  ): Observable<InterpolatedTrackResponse> {
    let params = new HttpParams().set('stepSeconds', stepSeconds);
    if (from)    params = params.set('from', from.toISOString());
    if (to)      params = params.set('to',   to.toISOString());
    if (useCase) params = params.set('useCase', useCase);
    return this.http.get<InterpolatedTrackResponse>(
      `${this.base}/api/tracks/${encodeURIComponent(icao24)}/interpolated/smooth`,
      { params });
  }

  // ── VNP CRUD ────────────────────────────────────────────────────────────────

  /** GET /api/points/admin – all points including disabled */
  getAllPointsRaw(): Observable<VirtualNoisePointRaw[]> {
    return this.http.get<VirtualNoisePointRaw[]>(`${this.base}/api/points/admin`);
  }

  /** POST /api/points/admin – create */
  createPoint(p: VirtualNoisePointRaw): Observable<VirtualNoisePointRaw> {
    return this.http.post<VirtualNoisePointRaw>(`${this.base}/api/points/admin`, p);
  }

  /** PUT /api/points/admin/{id} – update */
  updatePoint(p: VirtualNoisePointRaw): Observable<VirtualNoisePointRaw> {
    return this.http.put<VirtualNoisePointRaw>(
      `${this.base}/api/points/admin/${encodeURIComponent(p.id)}`, p);
  }

  /** DELETE /api/points/admin/{id} – delete */
  deletePoint(id: string): Observable<void> {
    return this.http.delete<void>(
      `${this.base}/api/points/admin/${encodeURIComponent(id)}`);
  }

  // ── Footprint profile ────────────────────────────────────────────────────

  /**
   * GET /api/traffic/{icao24}/footprint-profile
   *
   * Returns the polar noise footprint profile for the selected aircraft.
   * The profile is cached server-side by altitude bucket (300 ft) + weather.
   *
   * @param icao24   24-bit Mode-S address (upper-case hex).
   * @param altFt    Optional: override the altitude used for the computation (feet).
   *                 When absent the server derives it from the latest traffic snapshot.
   */
  getFootprintProfile(icao24: string, altFt?: number): Observable<FootprintProfileDto> {
    let params = new HttpParams();
    if (altFt !== undefined) params = params.set('altFt', altFt.toFixed(0));
    return this.http.get<FootprintProfileDto>(
      `${this.base}/api/traffic/${encodeURIComponent(icao24)}/footprint-profile`,
      { params });
  }

  // ── Airport endpoints ────────────────────────────────────────────────────

  /** GET /api/airports/search?q=…&max=10 */
  searchAirports(q: string, max = 10): Observable<AirportDto[]> {
    const params = new HttpParams().set('q', q).set('max', max);
    return this.http.get<AirportDto[]>(`${this.base}/api/airports/search`, { params });
  }

  /** GET /api/airports/active */
  getActiveAirport(): Observable<ActiveAirportDto> {
    return this.http.get<ActiveAirportDto>(`${this.base}/api/airports/active`);
  }

  /** PUT /api/airports/active */
  setActiveAirport(req: SetActiveAirportRequest): Observable<ActiveAirportDto> {
    return this.http.put<ActiveAirportDto>(`${this.base}/api/airports/active`, req);
  }

  // ── Window pipeline (deterministic traffic pipeline) ─────────────────────

  /**
   * POST /api/traffic/window/smooth-cache
   *
   * Triggers Tier 2 smooth cache computation for [nowUtc − lag .. nowUtc].
   * Call every 4 s; immediately follow with getWindowView().
   *
   * @param displayLagSeconds How far behind now Tdisplay sits (default 60).
   */
  postWindowSmoothCache(displayLagSeconds = 60): Observable<WindowSmoothCacheStats> {
    const body: WindowSmoothCacheRequest = { displayLagSeconds };
    return this.http.post<WindowSmoothCacheStats>(
      `${this.base}/api/traffic/window/smooth-cache`, body);
  }

  /**
   * GET /api/traffic/window/view?displayLagSeconds=60
   *
   * Reads the latest Tier 2 snapshot and returns each aircraft's position
   * at Tdisplay = nowUtc − displayLagSeconds.
   * Returns null when the cache is not yet warm (HTTP 204).
   */
  getWindowView(displayLagSeconds = 60): Observable<WindowViewResponse | null> {
    const params = new HttpParams().set('displayLagSeconds', displayLagSeconds);
    return this.http.get<WindowViewResponse | null>(
      `${this.base}/api/traffic/window/view`,
      { observe: 'body', params });
  }

  /** PUT /api/traffic/level: moves the map and every noise figure, for all visitors. */
  setTrackLevel(level: TrackLevel): Observable<{ level: TrackLevel }> {
    return this.http.put<{ level: TrackLevel }>(`${this.base}/api/traffic/level`, { level });
  }
}

