import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import * as L from 'leaflet';
import { firstValueFrom } from 'rxjs';
import { locale, tr } from '../../../core/i18n/i18n';
import { paneOf } from './map-panes';

/**
 * peb, pdlt: the noise exposure plan and the long-term plan of the Walloon airports, from a forecast;
 * pebfr: the noise exposure plan of a French airport, which limits what is built and has levels of its own;
 * lden: contours computed for a past year; bxl: the zones of the Brussels order of 1999, each with a limit per aircraft.
 */
export type ZoneSetId = 'peb' | 'pdlt' | 'pebfr' | 'lden' | 'bxl';
/** min, max: its Lden in dB(A); max null: no upper limit; both null: this set is not about Lden. */
export interface ZoneBand { id: string; min: number | null; max: number | null; published?: string; polygons: [number, number][][][] }
export interface ZoneSet { id: ZoneSetId; year?: number; approved?: string; source: { name: string; url: string; licence: string }; bands: ZoneBand[] }
/** public/noise-zones/<icao>.json, made by scripts/update-noise-zones.py. In a set no zone covers another one; the loudest is first. */
export interface NoiseZones { icao: string; sets: ZoneSet[] }

/** The airports that have a file. */
export const NOISE_ZONE_AIRPORTS: readonly string[] = ['EBBR', 'EBCI', 'EBLG', 'LFMN'];

/** The colours of the Walloon plans are those of the official map. */
const COLOURS: Record<ZoneSetId, readonly string[]> = {
  peb:  ['#e60000', '#ff9d00', '#0070ff', '#3fbf00'],
  pdlt: ['#e60000', '#ff9d00', '#0070ff', '#3fbf00'],
  pebfr: ['#e60000', '#ff9d00', '#0070ff', '#3fbf00'],
  lden: ['#6b21a8', '#be185d', '#ea580c', '#f59e0b', '#facc15'],
  bxl:  ['#be185d', '#ea580c', '#0891b2'],
};
export const zoneColour = (set: ZoneSet, band: ZoneBand): string => COLOURS[set.id][set.bands.indexOf(band)];

/** The most that one aircraft may make in each zone of the Brussels order: by day (7:00 to 23:00), at night. */
export const BRUSSELS_LIMITS: Record<string, readonly [day: number, night: number]> = { 0: [80, 70], 1: [90, 80], 2: [100, 90] };

/** Who says officially where a house is. Null: these zones are no plan. */
export function officialNote(set: ZoneSet): string | null {
  switch (set.id) {
    case 'peb': case 'pdlt': return tr('For information only: for a given house, only a letter signed by SOWAER is official.');
    case 'pebfr':            return tr('For information only: the official plan can be read at the town halls concerned and at the prefecture.');
    default:                 return null;
  }
}

export function setName(set: ZoneSet): string {
  switch (set.id) {
    case 'peb':  return tr('Noise exposure plan');
    case 'pdlt': return tr('Long-term plan');
    case 'pebfr': return tr('Noise exposure plan of {0}', set.approved!.slice(0, 4));
    case 'lden': return tr('Noise in {0}', set.year!);
    case 'bxl':  return tr('Brussels zones');
  }
}
export function setAbout(set: ZoneSet): string {
  switch (set.id) {
    case 'peb':  return tr('Official zones, from the traffic of today and a ten-year forecast. They decide what help residents may ask for.');
    case 'pdlt': return tr('The furthest limits that the noise of the airport may reach. New homes built there need sound insulation.');
    case 'pebfr': return tr('Official zones, from the traffic expected at that time. They limit what may be built. The help for sound insulation depends on another plan.');
    case 'lden': return tr('Computed from the flights of {0}. It is not a noise exposure plan: it gives no right to any help.', set.year!);
    case 'bxl':  return tr('Three zones of the Brussels Region, each with the most noise that one aircraft may make (order of 27 May 1999).');
  }
}
/** "61 – 66 dB(A)", "70 dB(A) or more". */
export function bandLevel(band: ZoneBand): string {
  if (band.min === null) {
    const [day, night] = BRUSSELS_LIMITS[band.id];
    return tr('{0} dB(A) by day, {1} at night', day, night);
  }
  return band.max === null ? tr('{0} dB(A) or more', band.min) : tr('{0} to {1} dB(A)', band.min, band.max);
}
/** The name of a zone; the contours of a year have none. */
export const bandName = (set: ZoneSet, band: ZoneBand): string => set.id === 'lden' ? 'Lden' : tr('Zone {0}', band.id.replace('\'', '′'));

const dayOf = (d: string): string => new Date(`${d}T12:00:00Z`).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
export const approvedOn = (set: ZoneSet): string | null => set.approved ? dayOf(set.approved) : null;

/** The days when these zones were published, the latest first: after a revision some zones keep their former date. */
export function publishedOn(set: ZoneSet): { day: string; zones: string }[] {
  const days = [...new Set(set.bands.flatMap(b => b.published ?? []))].sort().reverse();
  return days.map(d => ({
    day: dayOf(d),
    zones: set.bands.filter(b => b.published === d).map(b => b.id.replace('\'', '′')).join(', '),
  }));
}

/** Crossed an odd number of times by a line to the east: inside, holes included. */
const insideRings = (rings: [number, number][][], lat: number, lon: number): boolean => rings.reduce((inside, ring) => {
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [aLat, aLon] = ring[i], [bLat, bLon] = ring[j];
    if ((aLat > lat) !== (bLat > lat) && lon < (bLon - aLon) * (lat - aLat) / (bLat - aLat) + aLon) inside = !inside;
  }
  return inside;
}, false);
export const bandAt = (set: ZoneSet, at: { lat: number; lon: number }): ZoneBand | null =>
  set.bands.find(b => b.polygons.some(p => insideRings(p, at.lat, at.lon))) ?? null;

@Injectable({ providedIn: 'root' })
export class NoiseZonesService {
  private readonly http = inject(HttpClient);
  private readonly read = new Map<string, Promise<NoiseZones>>();
  /** The window, and the zones with it. */
  readonly open = signal(false);

  /** Null: this airport has no zones. Refused when they cannot be read; the next call tries again. */
  async of(icao: string): Promise<NoiseZones | null> {
    if (!NOISE_ZONE_AIRPORTS.includes(icao)) return null;
    let asked = this.read.get(icao);
    if (!asked) {
      asked = firstValueFrom(this.http.get<NoiseZones>(`noise-zones/${icao.toLowerCase()}.json`));
      this.read.set(icao, asked);
      asked.catch(() => this.read.delete(icao));
    }
    return asked;
  }
}

/** The zones of one set, under the routes and the stations. Their source is named on the map as long as they are there. */
export class NoiseZonesLayer {
  private group?: L.LayerGroup;

  constructor(private readonly map: L.Map) { paneOf(map, 'noiseZonesPane'); }

  show(set: ZoneSet): void {
    this.remove();
    const { name, url, licence } = set.source;
    const attribution = `${tr('Noise zones')}: <a href="${url}" target="_blank" rel="noopener">${name}</a> (${licence})`;
    this.group = L.layerGroup(set.bands.map(b => {
      const color = zoneColour(set, b);
      return L.polygon(b.polygons, { pane: 'noiseZonesPane', interactive: false, color, weight: 1.6, opacity: .9, fillColor: color, fillOpacity: .24, attribution });
    })).addTo(this.map);
  }
  remove(): void { this.group?.remove(); this.group = undefined; }
}
