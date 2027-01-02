import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal, ɵresolveComponentResources as resolveResources } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { readFileSync, readdirSync } from 'node:fs';
import * as L from 'leaflet';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AddressZoneComponent } from '../components/noise-zones/address-zone.component';
import { NoiseZonesWindowComponent } from '../components/noise-zones/noise-zones-window.component';
import { NOISE_ZONE_AIRPORTS, NoiseZones, NoiseZonesLayer, NoiseZonesService, ZoneSet, approvedOn, bandAt, bandLevel, bandName, publishedOn, zoneColour } from './noise-zones';

const file = (icao: string) => JSON.parse(readFileSync(`public/noise-zones/${icao.toLowerCase()}.json`, 'utf8')) as NoiseZones;
const setOf = (icao: string, id: string): ZoneSet => file(icao).sets.find(s => s.id === id)!;
const at = (set: ZoneSet, lat: number, lon: number) => bandAt(set, { lat, lon })?.id ?? null;
const words = (e: HTMLElement) => e.textContent!.replace(/\s+/g, ' ').trim();

describe('the official noise zones', () => {
  it('has one file for each airport of the list, and no other', () => {
    expect(readdirSync('public/noise-zones').sort()).toEqual(NOISE_ZONE_AIRPORTS.map(a => `${a.toLowerCase()}.json`).sort());
    expect(NOISE_ZONE_AIRPORTS.map(a => file(a).sets.map(s => s.id))).toEqual([['lden', 'bxl'], ['peb', 'pdlt'], ['peb', 'pdlt'], ['pebfr']]);
  });

  it.each(NOISE_ZONE_AIRPORTS)('gives %s levels that follow one another, a colour each and a source', icao => {
    for (const s of file(icao).sets) {
      expect(s.source.licence && s.source.url.startsWith('https://')).toBeTruthy();
      expect(new Set(s.bands.map(b => zoneColour(s, b))).size).toBe(s.bands.length);
      s.bands.slice(1).forEach((b, i) => { if (s.id !== 'bxl') expect(b.max).toBe(s.bands[i].min); });
      expect(s.bands.every(b => b.polygons.length > 0 && !bandLevel(b).includes('undefined'))).toBe(true);
    }
  });

  it('finds the zone of a place: on the runway, near it, and far away', () => {
    for (const [icao, lat, lon] of [['EBCI', 50.4592, 4.4538], ['EBLG', 50.6374, 5.4432]] as const) {
      expect([at(setOf(icao, 'peb'), lat, lon), at(setOf(icao, 'pdlt'), lat, lon), at(setOf(icao, 'peb'), lat + .3, lon)]).toEqual(["A'", 'A', null]);
    }
    expect([at(setOf('EBBR', 'bxl'), 50.8467, 4.3525), at(setOf('EBBR', 'lden'), 50.8467, 4.3525)]).toEqual(['0', null]);   // Grand-Place
  });

  it('never puts a place in two zones of a set', () => {
    for (const s of NOISE_ZONE_AIRPORTS.flatMap(a => file(a).sets)) {
      const all = s.bands.flatMap(b => b.polygons.flat(2)), lats = all.map(p => p[0]), lons = all.map(p => p[1]);
      const [south, west] = [lats, lons].map(v => v.reduce((a, b) => Math.min(a, b))), [north, east] = [lats, lons].map(v => v.reduce((a, b) => Math.max(a, b)));
      for (let i = 0; i < 400; i++) {
        const p = { lat: south + (north - south) * ((i * .618034) % 1), lon: west + (east - west) * (i / 400) };
        expect(s.bands.filter(b => bandAt({ ...s, bands: [b] }, p)).length).toBeLessThanOrEqual(1);
      }
    }
  });

  it('says the levels, and the day of each zone when they differ', () => {
    const peb = setOf('EBCI', 'peb');
    expect(peb.bands.map(b => `${bandName(peb, b)}: ${bandLevel(b)}`)).toEqual(['Zone A′: 70 dB(A) or more', 'Zone B′: 66 to 70 dB(A)', 'Zone C′: 61 to 66 dB(A)', 'Zone D′: 56 to 61 dB(A)']);
    expect(publishedOn(peb).map(p => p.zones)).toEqual(['A′, B′, C′', 'D′']);
    expect(setOf('EBBR', 'bxl').bands.map(bandLevel)).toEqual(['100 dB(A) by day, 90 at night', '90 dB(A) by day, 80 at night', '80 dB(A) by day, 70 at night']);
  });

  it('keeps the levels and the words of the plan of Nice apart from those of Wallonia', () => {
    const nice = setOf('LFMN', 'pebfr');
    expect(nice.bands.map(bandLevel)).toEqual(['70 dB(A) or more', '65 to 70 dB(A)', '56 to 65 dB(A)', '50 to 56 dB(A)']);
    expect([at(nice, 43.658, 7.215), at(nice, 43.72, 7.1)]).toEqual(['A', null]);
    expect([approvedOn(nice), publishedOn(nice)]).toEqual([expect.stringContaining('2005'), []]);
  });

  it('draws them with their source, and leaves nothing behind', () => {
    const map = L.map(document.createElement('div')).setView([50.46, 4.45], 11), layer = new NoiseZonesLayer(map);
    const credits = () => map.attributionControl.getContainer()!.textContent!;
    layer.show(setOf('EBCI', 'peb')); layer.show(setOf('EBCI', 'pdlt'));
    expect(credits().match(/Service public de Wallonie/g)).toHaveLength(1);
    layer.remove();
    expect(credits()).not.toContain('Wallonie');
    map.remove();
  });
});

describe('the noise zones on the screen', () => {
  let http: HttpTestingController;
  beforeAll(() => resolveResources(() => Promise.resolve('')));
  beforeEach(() => { TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] }); http = TestBed.inject(HttpTestingController); });

  it('reads a file once, again after a failure, and never for an airport without one', async () => {
    const zones = TestBed.inject(NoiseZonesService);
    expect(await zones.of('EHBK')).toBeNull();
    const failed = zones.of('EBCI');
    http.expectOne('noise-zones/ebci.json').flush('', { status: 500, statusText: 'no' });
    await expect(failed).rejects.toBeTruthy();
    const [a, b] = [zones.of('EBCI'), zones.of('EBCI')];
    http.expectOne('noise-zones/ebci.json').flush(file('EBCI'));
    expect(await a).toBe(await b);
    http.verify();
  });

  it('shows the plan chosen, and the zone under the mouse', async () => {
    const fixture = TestBed.createComponent(NoiseZonesWindowComponent), map = L.map(document.createElement('div')).setView([50.46, 4.45], 11);
    Object.assign(fixture.componentInstance, { map: signal(map) });   // signal inputs are not known without the compiler of Angular
    fixture.detectChanges();
    http.expectOne('noise-zones/ebci.json').flush(file('EBCI'));
    await fixture.whenStable(); fixture.detectChanges();
    expect(words(fixture.nativeElement)).toContain('Zone D′56 to 61 dB(A)');
    expect(words(fixture.nativeElement)).toContain('only a letter signed by SOWAER is official');
    map.fire('mousemove', { latlng: L.latLng(50.4592, 4.4538) }); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.nz__here').textContent).toContain('Zone A′ 70 dB(A) or more');
    fixture.nativeElement.querySelectorAll('.nz__choice button')[1].click(); fixture.detectChanges();
    expect(words(fixture.nativeElement)).toContain('Zone D55 to 60 dB(A)');
    fixture.destroy(); map.remove();
  });

  async function address(icao: string, lat: number, lon: number): Promise<string> {
    const fixture = TestBed.createComponent(AddressZoneComponent);
    Object.assign(fixture.componentInstance, { place: signal({ lat, lon }), icao: signal(icao) });
    fixture.detectChanges();
    http.match(`noise-zones/${icao.toLowerCase()}.json`).forEach(r => r.flush(file(icao)));
    await fixture.whenStable(); fixture.detectChanges();
    return words(fixture.nativeElement);
  }
  it('says the zone of an address, or that it is outside', async () => {
    expect(await address('EBCI', 50.4592, 4.4538)).toContain('Noise exposure planZone A′ 70 dB(A) or more');
    expect(await address('EBCI', 50.61, 4.542)).toContain('Noise exposure planOutside the zones under 56 dB(A)');
    const brussels = await address('EBBR', 50.8467, 4.3525);
    expect(brussels).toContain('Brussels zonesZone 0 80 dB(A) by day, 70 at night');
    expect(brussels).not.toContain('SOWAER');
    const nice = await address('LFMN', 43.658, 7.215);
    expect(nice).toContain('Noise exposure plan of 2005Zone A 70 dB(A) or more');
    expect(nice).toContain('at the prefecture');
    expect(nice).not.toContain('SOWAER');
    expect(await address('EHBK', 50.91, 5.77)).toBe('');
  });
});
