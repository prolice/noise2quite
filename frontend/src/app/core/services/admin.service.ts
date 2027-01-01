import { FeatureSettings, FeatureSettingsAnswer, SweepPoint } from '../models/setting.models';
import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import {
  PaginatedResult,
  UserListItem,
  AdminUserDetail,
  AccessLevelDto,
  PermissionDto,
  PermissionOverride,
  AdminUserQuery,
  SetAccessLevelRequest,
  SetAccountStatusRequest,
  SetPermissionOverrideRequest,
} from '../models/admin.models';
import { Listening, PrivateStation, Station, StationTrial } from '../models/station.models';
import { MeasureCampaign, MeasureDay, MeasureHour, MeasureOverview } from '../models/measure.models';
import { AirportReportDay, AirportReportHead, NightAsk, NightOverview, NightRun, NightRuns } from '../models/night.models';

/**
 * AdminService – wraps all /api/admin endpoints for the admin panel.
 */
import { AirportCoast, AirportProposal, AirportSheet, AirportState, AirportSurvey, LandReturnChoice } from '../models/airport-admin.models';
import { RouteDocument, RouteDocumentsAsked } from '../models/route-proof.models';
@Injectable({ providedIn: 'root' })
export class AdminService {
  private readonly http = inject(HttpClient);
  private readonly base = `${environment.apiBaseUrl}/api/admin`;

  // ── Airports ────────────────────────────────────────────────────────────────

  /** The named points and published routes of an airport, from the file kept by the administrator. */
  loadRoutes(icao: string, file: unknown): Observable<{ fixes: number; procedures: number }> {
    return this.http.put<{ fixes: number; procedures: number }>(`${environment.apiBaseUrl}/api/airports/${icao}/procedures`, file);
  }

  getAirportStates(): Observable<AirportState[]> {
    return this.http.get<AirportState[]>(`${this.base}/airports`);
  }

  /** The sheet of an airport that is not on the site yet, filled in from the world list. */
  proposeAirport(icao: string): Observable<AirportProposal> {
    return this.http.get<AirportProposal>(`${this.base}/airports/${encodeURIComponent(icao)}/proposal`);
  }

  saveAirport(sheet: AirportSheet): Observable<AirportState> {
    return this.http.put<AirportState>(`${this.base}/airports/${sheet.icao}`, sheet);
  }

  /** What counts as land around it, as it is kept. */
  getAirportCoast(icao: string): Observable<AirportCoast> {
    return this.http.get<AirportCoast>(`${this.base}/airports/${icao}/coast`);
  }
  /** Reads its coast in OpenStreetMap and keeps it. */
  surveyCoast(icao: string): Observable<AirportCoast> {
    return this.http.post<AirportCoast>(`${this.base}/airports/${icao}/coast`, null);
  }
  saveLandReturn(icao: string, choice: LandReturnChoice): Observable<AirportState> {
    return this.http.put<AirportState>(`${this.base}/airports/${icao}/land-return`, choice);
  }

  /** Reads its runways and stands in OpenStreetMap. */
  surveyAirport(icao: string): Observable<AirportSurvey> {
    return this.http.post<AirportSurvey>(`${this.base}/airports/${icao}/ground`, null);
  }

  deleteAirport(icao: string): Observable<void> {
    return this.http.delete<void>(`${this.base}/airports/${icao}`);
  }

  // ── Settings ────────────────────────────────────────────────────────────────

  /** How many private noise points one user may have. */
  getPrivatePointsLimit(): Observable<{ maxPerUser: number }> {
    return this.http.get<{ maxPerUser: number }>(`${this.base}/private-points`);
  }

  setPrivatePointsLimit(maxPerUser: number): Observable<void> {
    return this.http.put<void>(`${this.base}/private-points`, { maxPerUser });
  }

  // ── Night runs ──────────────────────────────────────────────────────────────

  getNights(days: number): Observable<NightOverview> {
    return this.http.get<NightOverview>(`${this.base}/nights`, { params: { days } });
  }

  getNightRuns(): Observable<NightRuns> { return this.http.get<NightRuns>(`${this.base}/nights/runs`); }
  getNightRun(id: string): Observable<NightRun> { return this.http.get<NightRun>(`${this.base}/nights/runs/${encodeURIComponent(id)}`); }
  getAirportReport(): Observable<AirportReportHead> { return this.http.get<AirportReportHead>(`${this.base}/nights/report`); }
  getAirportReportDay(date: string): Observable<AirportReportDay> { return this.http.get<AirportReportDay>(`${this.base}/nights/report/${date}`); }
  askNightRun(ask: NightAsk): Observable<void> { return this.http.post<void>(`${this.base}/nights/runs`, ask); }

  // ── Stations ────────────────────────────────────────────────────────────────

  // ── Charts an account hands in to open the check of the routes flown ───────
  getRouteDocuments(): Observable<RouteDocumentsAsked> { return this.http.get<RouteDocumentsAsked>(`${this.base}/route-documents`); }
  setRouteDocuments(sourcePage: string | null, documents: RouteDocument[]): Observable<{ accounts: number }> {
    return this.http.put<{ accounts: number }>(`${this.base}/route-documents`, { sourcePage, documents });
  }
  removeRouteDocuments(): Observable<void> { return this.http.delete<void>(`${this.base}/route-documents`); }

  // ── Measured levels ───────────────────────────────────────────────────────
  getMeasures(): Observable<MeasureOverview> { return this.http.get<MeasureOverview>(`${this.base}/measures`); }
  getMeasureDay(date: string): Observable<MeasureDay> { return this.http.get<MeasureDay>(`${this.base}/measures/days/${date}`); }
  getMeasureHour(station: number, hour: number): Observable<MeasureHour> { return this.http.get<MeasureHour>(`${this.base}/measures/stations/${station}/hours/${hour}`); }
  getMeasureCsv(station: number, date: string): Observable<Blob> { return this.http.get(`${this.base}/measures/stations/${station}/days/${date}/csv`, { responseType: 'blob' }); }
  /** `untilLocal`: yyyy-MM-ddTHH:mm in the time of the airport. Changes the campaign that runs, or starts one. */
  setMeasureCampaign(untilLocal: string): Observable<MeasureCampaign> { return this.http.put<MeasureCampaign>(`${this.base}/measures/campaign`, { untilLocal }); }
  stopMeasureCampaign(): Observable<void> { return this.http.post<void>(`${this.base}/measures/campaign/stop`, {}); }
  newMeasureKey(): Observable<{ key: string }> { return this.http.post<{ key: string }>(`${this.base}/measures/key`, {}); }
  removeMeasureKey(): Observable<void> { return this.http.delete<void>(`${this.base}/measures/key`); }
  removeMeasureDay(date: string): Observable<void> { return this.http.delete<void>(`${this.base}/measures/days/${date}`); }

  /** The settings of a function of the site, those by default, and what is accepted. */
  getFeatureSettings(path: string): Observable<FeatureSettingsAnswer> { return this.http.get<FeatureSettingsAnswer>(`${this.base}/${path}/settings`); }
  setFeatureSettings(path: string, settings: FeatureSettings): Observable<void> { return this.http.put<void>(`${this.base}/${path}/settings`, settings); }
  tryFeature<R>(path: string, question: object): Observable<R> { return this.http.post<R>(`${this.base}/${path}/trial`, question); }
  sweepForecast(settings: FeatureSettings, name: string): Observable<SweepPoint[]> { return this.http.post<SweepPoint[]>(`${this.base}/forecast/sweep`, { settings, name }); }

  getStations(): Observable<Station[]> { return this.http.get<Station[]>(`${this.base}/stations`); }
  /** Only the station `zoneOf` takes the zone of the settings: the others keep theirs. */
  setStations(pointIds: string[], listening: Listening, zoneOf: string | null): Observable<void> { return this.http.put<void>(`${this.base}/stations`, { pointIds, ...listening, zoneOf }); }
  tryStation(pointId: string, date: string, listening: Listening): Observable<StationTrial> { return this.http.post<StationTrial>(`${this.base}/stations/trial`, { pointId, date, ...listening }); }
  getPrivateStations(): Observable<PrivateStation[]> { return this.http.get<PrivateStation[]>(`${this.base}/stations/private`); }
  publishStation(id: string, as: { id: string; name: string }): Observable<void> { return this.http.post<void>(`${this.base}/stations/private/${encodeURIComponent(id)}/publish`, as); }

  // ── Users ───────────────────────────────────────────────────────────────────

  getUsers(query: AdminUserQuery = {}): Observable<PaginatedResult<UserListItem>> {
    let params = new HttpParams();
    if (query.search)        params = params.set('search', query.search);
    if (query.accessLevelId) params = params.set('accessLevelId', query.accessLevelId.toString());
    if (query.status)        params = params.set('status', query.status);
    if (query.provider)      params = params.set('provider', query.provider);
    if (query.page)          params = params.set('page', query.page.toString());
    if (query.pageSize)      params = params.set('pageSize', query.pageSize.toString());

    return this.http.get<PaginatedResult<UserListItem>>(`${this.base}/users`, { params });
  }

  getUser(id: string): Observable<AdminUserDetail> {
    return this.http.get<AdminUserDetail>(`${this.base}/users/${id}`);
  }

  setAccessLevel(userId: string, req: SetAccessLevelRequest): Observable<void> {
    return this.http.put<void>(`${this.base}/users/${userId}/access-level`, req);
  }

  setStatus(userId: string, req: SetAccountStatusRequest): Observable<void> {
    return this.http.put<void>(`${this.base}/users/${userId}/status`, req);
  }

  getUserPermissionOverrides(userId: string): Observable<PermissionOverride[]> {
    return this.http.get<PermissionOverride[]>(`${this.base}/users/${userId}/permissions`);
  }

  setPermissionOverride(userId: string, req: SetPermissionOverrideRequest): Observable<void> {
    return this.http.post<void>(`${this.base}/users/${userId}/permissions`, req);
  }

  removePermissionOverride(userId: string, permissionId: number): Observable<void> {
    return this.http.delete<void>(`${this.base}/users/${userId}/permissions/${permissionId}`);
  }

  /** Sends a reset link to the user by email. */
  triggerPasswordReset(userId: string): Observable<void> {
    return this.http.post<void>(`${this.base}/users/${userId}/reset-password`, {});
  }

  resetTwoFactor(userId: string): Observable<void> {
    return this.http.delete<void>(`${this.base}/users/${userId}/two-factor`);
  }

  deleteUser(userId: string): Observable<void> {
    return this.http.delete<void>(`${this.base}/users/${userId}`);
  }

  // ── Access Levels ───────────────────────────────────────────────────────────

  getAccessLevels(): Observable<AccessLevelDto[]> {
    return this.http.get<AccessLevelDto[]>(`${this.base}/access-levels`);
  }

  /** Replace the full permission list of an access level. */
  updateAccessLevel(id: number, permissionIds: number[]): Observable<void> {
    return this.http.put<void>(`${this.base}/access-levels/${id}`, { permissionIds });
  }

  /** Add a single permission to an access level (idempotent). */
  addAccessLevelPermission(levelId: number, permissionId: number): Observable<void> {
    return this.http.post<void>(`${this.base}/access-levels/${levelId}/permissions/${permissionId}`, {});
  }

  /** Remove a single permission from an access level (idempotent). */
  removeAccessLevelPermission(levelId: number, permissionId: number): Observable<void> {
    return this.http.delete<void>(`${this.base}/access-levels/${levelId}/permissions/${permissionId}`);
  }

  // ── Permissions ─────────────────────────────────────────────────────────────

  getPermissions(): Observable<PermissionDto[]> {
    return this.http.get<PermissionDto[]>(`${this.base}/permissions`);
  }
}

