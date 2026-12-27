import { tr } from '../../../core/i18n/i18n';
import { signal } from '@angular/core';
import { Subscription } from 'rxjs';
import { NoiseTimeline } from '../../../core/models/traffic.models';
import { ApiService } from '../../../core/services/api.service';
import { FoundPlace, placeLines } from '../services/address-search';
import { noiseAt, onlyAircraft } from '../services/noise-tick.service';

/** The server gives 10 minutes at a time. */
const PART_S = 600, RETRY_MS = 10_000, MAX_PARTS = 12;
/** The server refuses what is further from the airport (degrees of latitude). */
const NEAR_DEG = 0.4;

export interface Address { name: string; town: string; lat: number; lon: number; }

/** Addresses near the airport. Asked once per search, never while typing: a rule of the free service. */
export async function findAddresses(text: string, near: { lat: number; lon: number }): Promise<Address[]> {
  const wide = NEAR_DEG / Math.cos(near.lat * Math.PI / 180);
  const answer = await fetch('https://nominatim.openstreetmap.org/search?' + new URLSearchParams({
    q: text, format: 'jsonv2', addressdetails: '1', limit: '5', bounded: '1',
    viewbox: [near.lon - wide, near.lat + NEAR_DEG, near.lon + wide, near.lat - NEAR_DEG].map(v => v.toFixed(3)).join(','),
  }), { credentials: 'omit' });
  if (!answer.ok) throw new Error(`Addresses ${answer.status}`);
  // About 10 m: no exact address goes to the server.
  return (await answer.json() as (FoundPlace & { lat: string; lon: string })[]).map(place => {
    const [name, town] = placeLines(place);
    return { name, town, lat: +(+place.lat).toFixed(4), lon: +(+place.lon).toFixed(4) };
  });
}

/** Level at an address, second by second. Only the server computes it, for past flights. */
export class ListeningPlace {
  readonly error = signal<string | null>(null);
  /** Null: no traffic data in this part. */
  private readonly parts = new Map<number, NoiseTimeline | null>();
  private asked: { start: number; request: Subscription } | null = null;
  private retryAt = 0;

  constructor(private readonly api: ApiService, readonly address: Address) {}

  /**
   * Null when it is not known (yet), or when nothing is heard: that is not silence.
   * @param keep Given when only some flights are played: the aircraft that count.
   */
  at(utc: number, speed: number, keep: ((icao24: string) => boolean) | null = null): ReturnType<typeof noiseAt> extends Map<string, infer T> ? T | null : never {
    const start = Math.floor(utc / PART_S) * PART_S, soon = Math.floor((utc + 20 * Math.max(1, speed)) / PART_S) * PART_S;
    if (!this.parts.has(start)) this.load(start); else if (!this.parts.has(soon)) this.load(soon);
    const part = this.parts.get(start);
    const levels = part ? noiseAt(part, utc * 1000) : null;
    const item = levels ? [...(keep ? onlyAircraft(levels, keep) : levels).values()][0] : undefined;
    return item?.hasData ? item : null;
  }

  stop(): void { this.asked?.request.unsubscribe(); this.asked = null; }

  private load(start: number): void {
    if (this.asked?.start === start || Date.now() < this.retryAt) return;
    this.stop();   // the time has jumped
    const request = new Subscription();
    this.asked = { start, request };
    request.add(this.api.getHistoryNoiseAt(this.address.lat, this.address.lon, start, PART_S / 60).subscribe({
      next: part => {
        this.asked = null;
        this.error.set(null);
        this.parts.set(start, part);
        if (this.parts.size > MAX_PARTS) this.parts.delete(this.parts.keys().next().value!);
      },
      error: () => { this.asked = null; this.retryAt = Date.now() + RETRY_MS; this.error.set(tr('The level could not be loaded.')); },
    }));
  }
}
