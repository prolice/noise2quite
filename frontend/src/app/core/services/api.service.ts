import { FlightDensity } from '../models/density.models';
import { RouteCheckDays, RouteCheckFlight, RouteChecks, RouteCorridors } from '../models/route-check.models';
import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import { NoiseMeasurementCollection, NoiseMeasurementFeature, PointNoiseResponse, NoiseIndicators, PointNoiseHistoryResponse, StationNoise, NoiseDebugRequest, NoiseDebugResult, PeriodNoise, StationNights } from '../models/geo-json.models';
import { TrackLevel, DelayedTrafficResponse, SmoothedTrafficResponse, LiveView, NoiseTimeline } from '../models/traffic.models';
import { NoiseForecast } from '../models/forecast.models';
import { FlightAtPlace, FlightNoise, HistoryDays, HistoryTracks, AddressReport, PlaceAnswer, PlaceDay, PlaceOptions } from '../models/history.models';
import { NoiseDataResponse } from '../models/noise.models';
import { AircraftTypeResponse, FlightRouteInfo } from '../models/aircraft.models';
import { AirportDto, ActiveAirportDto } from '../models/airport.models';
import { RawTrackResponse, InterpolatedTrackResponse } from '../models/trajectory.models';
import { FootprintProfileDto } from '../models/footprint.models';

/** A noise point as it is edited. The server chooses the id of a private one. */
export interface VirtualNoisePointRaw {
  id:                string;
  name:              string;
  lat:               number;
  lon:               number;
  enabled:           boolean;
  /** Listening cone; 0 asks for the default. */
  influenceRadiusKm: number;
  coneHalfAngleDeg:  number;
  /** False: only this user sees it. */
  isPublic:          boolean;
  /** Set by the server: it disappears when this user signs out. */
  isTemporary?:      boolean;
}

export interface NoisePointList {
  /** The public ones and those of this user. */
  points:       VirtualNoisePointRaw[];
  privateCount: number;
  maxPrivate:   number;
}

@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);
  private readonly base = environment.apiBaseUrl;

  getPoints(airport?: string): Observable<NoiseMeasurementCollection> {
    return this.http.get<NoiseMeasurementCollection>(`${this.base}/api/points`, { params: airport ? { airport } : {} });
  }

  getPointById(id: string): Observable<NoiseMeasurementFeature> {
    return this.http.get<NoiseMeasurementFeature>(`${this.base}/api/points/${id}`);
  }

  /**
   * GET /api/traffic/delayed – returns the snapshot of the display time.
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
   * Delayed snapshot whose positions are derived from the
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
   * Registry record, certified noise levels and route in one call.
   * typeHint: type written on the photo, for aircraft missing from the registry.
   */
  getAircraftEnrich(
    icao24:    string,
    typeHint?: string,
    callsign?: string,
    route = true
  ): Observable<AircraftTypeResponse> {
    let url = `${this.base}/api/aircraft/${encodeURIComponent(icao24)}/enrich`;
    const params: string[] = [];
    if (typeHint)      params.push(`typeHint=${encodeURIComponent(typeHint)}`);
    if (callsign)      params.push(`callsign=${encodeURIComponent(callsign)}`);
    if (!route)        params.push('route=false');
    if (params.length) url += '?' + params.join('&');
    return this.http.get<AircraftTypeResponse>(url);
  }

  /** GET /api/history/days – the past days this person can see. */
  getHistoryDays(airport?: string): Observable<HistoryDays> {
    return this.http.get<HistoryDays>(`${this.base}/api/history/days`, { params: airport ? { airport } : {} });
  }

  /** GET /api/history/tracks – every passage of a period, in Unix seconds, 48 h at most. */
  getHistoryTracks(from: number, to: number, airport?: string): Observable<HistoryTracks> {
    return this.http.get<HistoryTracks>(`${this.base}/api/history/tracks`, { params: { from, to, ...(airport ? { airport } : {}) } });
  }

  /** GET /api/history/density – the last 1, 7 or 30 days added up. 404 until a day is counted. */
  getFlightDensity(days: number): Observable<FlightDensity> {
    return this.http.get<FlightDensity>(`${this.base}/api/history/density`, { params: { days } });
  }

  /** GET /api/history/noise – every station, second by second. Null without traffic data. */
  getHistoryNoise(from: number, minutes: number): Observable<NoiseTimeline | null> {
    return this.http.get<NoiseTimeline | null>(`${this.base}/api/history/noise`, { params: { from, minutes } });
  }

  /** GET /api/history/noise/at – any place near the airport, second by second. Null without traffic data. */
  getHistoryNoiseAt(lat: number, lon: number, from: number, minutes: number): Observable<NoiseTimeline | null> {
    return this.http.get<NoiseTimeline | null>(`${this.base}/api/history/noise/at`, { params: { lat, lon, from, minutes } });
  }

  /** GET /api/history/points/{id}/noise – one station second by second, one day at most. */
  getHistoryPointNoise(id: string, from: number, to: number): Observable<StationNoise> {
    return this.http.get<StationNoise>(
      `${this.base}/api/history/points/${encodeURIComponent(id)}/noise`, { params: { from, to } });
  }

  /** GET /api/history/points/{id}/levels – Lden of a public station over the last days, up to 366. */
  getHistoryPointLevels(id: string, days: number): Observable<PeriodNoise> {
    return this.http.get<PeriodNoise>(`${this.base}/api/history/points/${encodeURIComponent(id)}/levels`, { params: { days } });
  }

  /** GET /api/history/points/{id}/night – from 23:00 to 07:00, the night that starts this evening (yyyy-MM-dd), or the last complete one. */
  getHistoryPointNight(id: string, evening?: string): Observable<StationNights> {
    return this.http.get<StationNights>(`${this.base}/api/history/points/${encodeURIComponent(id)}/night`, { params: evening ? { date: evening } : {} });
  }

  /** GET /api/history/footprint – of an aircraft at a past moment (Unix seconds). */
  getHistoryFootprint(icao24: string, at: number): Observable<FootprintProfileDto> {
    return this.http.get<FootprintProfileDto>(`${this.base}/api/history/footprint`, { params: { icao24, at } });
  }

  /** GET /api/history/flight/noise – the stations that a past flight made react, in the order it reached them. */
  getHistoryFlightNoise(icao24: string, start: number): Observable<FlightNoise[]> {
    return this.http.get<FlightNoise[]>(`${this.base}/api/history/flight/noise`, { params: { icao24, start } });
  }

  /** POST /api/history/place/aircraft – the aircraft around a past time at a place. Premium. The place is in the body: addresses are written in logs. */
  askWhichAircraft(lat: number, lon: number, at: number, minutes: number): Observable<PlaceAnswer> {
    return this.http.post<PlaceAnswer>(`${this.base}/api/history/place/aircraft`, { lat, lon, at, minutes });
  }

  /** GET /api/history/place/options – what can be asked there. Premium. */
  getPlaceOptions(): Observable<PlaceOptions> {
    return this.http.get<PlaceOptions>(`${this.base}/api/history/place/options`);
  }

  /** POST /api/history/place/day – the flights that went over a place during one day. Premium. */
  askPlaceDay(lat: number, lon: number, date: string): Observable<PlaceDay> {
    return this.http.post<PlaceDay>(`${this.base}/api/history/place/day`, { lat, lon, date });
  }

  /** POST /api/history/place/report – the last recorded day at an address, for everybody. The place is in the body, as above. */
  getAddressReport(lat: number, lon: number, airport: string): Observable<AddressReport> {
    return this.http.post<AddressReport>(`${this.base}/api/history/place/report`, { lat, lon }, { params: { airport } });
  }

  /** POST /api/history/place/flight – the level of one past flight alone at an address, second by second. The place is in the body, as above. */
  getFlightAtPlace(lat: number, lon: number, icao24: string, start: number): Observable<FlightAtPlace> {
    return this.http.post<FlightAtPlace>(`${this.base}/api/history/place/flight`, { lat, lon, icao24, start });
  }

  /** GET /api/forecast – how busy each station should be today and tomorrow, and the last forecasts beside what was heard. Premium. */
  getForecast(): Observable<NoiseForecast> {
    return this.http.get<NoiseForecast>(`${this.base}/api/forecast`);
  }

  /** GET /api/history/route – origin and destination of a past flight. Null when unknown. */
  getHistoryRoute(icao24: string, start: number): Observable<FlightRouteInfo | null> {
    return this.http.get<FlightRouteInfo | null>(`${this.base}/api/history/route`, { params: { icao24, start } });
  }

  /** GET /api/history/route-check – departures and arrivals of a period against the published routes. Only with the proof by charts. `fresh`: computed again, even when the day is kept. */
  getRouteChecks(from: number, to: number, paths = false, fresh = false): Observable<RouteChecks> {
    return this.http.get<RouteChecks>(`${this.base}/api/history/route-check`, { params: { from, to, paths, fresh } });
  }

  /** GET /api/history/route-check/corridors – the corridor of each departure route and approach, for the accounts with the proof. */
  getRouteCorridors(): Observable<RouteCorridors> {
    return this.http.get<RouteCorridors>(`${this.base}/api/history/route-check/corridors`);
  }

  /** GET /api/admin/nights/route-check – the daily route check: each past day, judged and kept or not. */
  getRouteCheckDays(): Observable<RouteCheckDays> {
    return this.http.get<RouteCheckDays>(`${this.base}/api/admin/nights/route-check`);
  }

  /** POST /api/admin/nights/route-check – judge these days again with today's routes and corridor. */
  computeRouteCheckDays(from: string, to: string): Observable<{ done: string[]; skipped: string[] }> {
    return this.http.post<{ done: string[]; skipped: string[] }>(`${this.base}/api/admin/nights/route-check`, { from, to });
  }

  /** GET /api/history/route-check/flight – one flight against its route; with its positions unless told otherwise. */
  getRouteCheckOfFlight(icao24: string, start: number, positions = true): Observable<RouteCheckFlight> {
    return this.http.get<RouteCheckFlight>(`${this.base}/api/history/route-check/flight`, { params: { icao24, start, positions } });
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

  /** GET /api/points/{id}/indicators – Lden, levels by period and the latest aircraft heard. */
  getPointIndicators(id: string): Observable<NoiseIndicators> {
    return this.http.get<NoiseIndicators>(`${this.base}/api/points/${encodeURIComponent(id)}/indicators`);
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

  /** GET /api/points/admin – the points this user sees, including disabled */
  getAllPointsRaw(airport?: string): Observable<NoisePointList> {
    return this.http.get<NoisePointList>(`${this.base}/api/points/admin`, { params: airport ? { airport } : {} });
  }

  /** POST /api/points/admin – create */
  createPoint(p: VirtualNoisePointRaw, airport?: string): Observable<VirtualNoisePointRaw> {
    return this.http.post<VirtualNoisePointRaw>(`${this.base}/api/points/admin`, p, { params: airport ? { airport } : {} });
  }

  /** PUT /api/points/admin/{id} – update */
  updatePoint(p: VirtualNoisePointRaw): Observable<VirtualNoisePointRaw> {
    return this.http.put<VirtualNoisePointRaw>(
      `${this.base}/api/points/admin/${encodeURIComponent(p.id)}`, p);
  }

  /** DELETE /api/points/admin/{id} – delete */
  deletePoint(id: string, airport?: string): Observable<void> {
    return this.http.delete<void>(
      `${this.base}/api/points/admin/${encodeURIComponent(id)}`, { params: airport ? { airport } : {} });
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

  /** GET /api/airports – those a visitor may choose. */
  getAirports(): Observable<ActiveAirportDto[]> {
    return this.http.get<ActiveAirportDto[]>(`${this.base}/api/airports`);
  }

  /** GET /api/airports/active – the airport of this page. */
  getActiveAirport(): Observable<ActiveAirportDto> {
    return this.http.get<ActiveAirportDto>(`${this.base}/api/airports/active`);
  }

  // ── Window pipeline (deterministic traffic pipeline) ─────────────────────

  /** GET /api/live – everything the map shows until the next poll. Null (204) when nothing is newer than `since`. */
  getLive(since: number): Observable<LiveView | null> {
    return this.http.get<LiveView | null>(`${this.base}/api/live`, { params: { since } });
  }

  /** PUT /api/traffic/level: moves the map and every noise figure, for all visitors. */
  setTrackLevel(level: TrackLevel): Observable<{ level: TrackLevel }> {
    return this.http.put<{ level: TrackLevel }>(`${this.base}/api/traffic/level`, { level });
  }
}

