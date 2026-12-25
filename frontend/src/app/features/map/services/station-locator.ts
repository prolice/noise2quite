import { tr } from '../../../core/i18n/i18n';
import { Injectable, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MapDataService } from './map-data.service';

export interface StationPlace { id: string; name: string; lat: number; lon: number }

/** The id of a private station says nothing: its name does. */
export const stationSign = (r: { id: string; name: string }): { id: string; name: string } =>
  /^P-[0-9A-F]{10}$/i.test(r.id) ? { id: '', name: r.name || tr('Private station') } : r;

/** Any window can ask the map, flat or in 3D, to show where a station is. */
@Injectable({ providedIn: 'root' })
export class StationLocatorService {
  private readonly points = toSignal(inject(MapDataService).points$);

  /** Those on the map, by name on the screen. */
  readonly stations = computed<StationPlace[]>(() => (this.points()?.features ?? []).map(f => ({
    id: f.properties.id, name: f.properties.name, lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0],
  })).sort((a, b) => label(a).localeCompare(label(b), 'en', { numeric: true })));

  /** What was asked last. A new object each time: the same station can be asked twice. */
  readonly asked = signal<{ station: StationPlace } | null>(null);

  known(id: string): boolean { return this.stations().some(s => s.id === id); }

  /** @param place For a station that is switched off: the map does not have it. */
  locate(id: string, place?: StationPlace): void {
    const station = place ?? this.stations().find(s => s.id === id);
    if (station) this.asked.set({ station });
  }
  done(): void { this.asked.set(null); }
}

const label = (s: StationPlace): string => { const { id, name } = stationSign(s); return id || name; };
