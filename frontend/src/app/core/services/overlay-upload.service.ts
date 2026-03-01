import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import { OverlayLayerType, OverlayUploadDto } from '../models/overlay-upload.models';

@Injectable({ providedIn: 'root' })
export class OverlayUploadApiService {
  private readonly http = inject(HttpClient);
  private readonly base = environment.apiBaseUrl;

  /** GET /api/overlays/uploads?icao=... */
  listUploads(icao?: string): Observable<OverlayUploadDto[]> {
    let params = new HttpParams();
    if (icao) params = params.set('icao', icao);
    return this.http.get<OverlayUploadDto[]>(`${this.base}/api/overlays/uploads`, { params });
  }

  /** POST /api/overlays/uploads (multipart/form-data) */
  uploadFile(
    layerType: OverlayLayerType,
    file: File,
    icao?: string,
  ): Observable<OverlayUploadDto> {
    const form = new FormData();
    form.append('layerType', layerType);
    form.append('file', file, file.name);
    if (icao) form.append('icao', icao.toUpperCase());
    return this.http.post<OverlayUploadDto>(`${this.base}/api/overlays/uploads`, form);
  }

  /** GET /api/overlays/uploads/{id}/geojson */
  getGeoJson(id: string): Observable<unknown> {
    return this.http.get(`${this.base}/api/overlays/uploads/${encodeURIComponent(id)}/geojson`);
  }

  /** PUT /api/overlays/uploads/{id}/enabled */
  setEnabled(id: string, enabled: boolean): Observable<OverlayUploadDto> {
    return this.http.put<OverlayUploadDto>(
      `${this.base}/api/overlays/uploads/${encodeURIComponent(id)}/enabled`,
      { enabled }
    );
  }

  /** DELETE /api/overlays/uploads/{id} */
  deleteUpload(id: string): Observable<void> {
    return this.http.delete<void>(
      `${this.base}/api/overlays/uploads/${encodeURIComponent(id)}`
    );
  }
}

