import { describe, expect, it } from 'vitest';
import { MetarObservation } from '../../../core/models/metar.models';
import { LOOKS } from './basemap-3d';
import { FlightPath } from './flight-path';
import { Ground } from './ground';
import { loudness } from './made-up-sound';
import { covered, darkness, lookOf, sunAt } from './sun';
import { cloudPicture, haze, readWeather } from './weather-3d';
import { dayGeometry, shining } from './whole-day';

const utc = (text: string) => Date.parse(text) / 1000, [LAT, LON] = [50.46, 4.45];

describe('sun', () => {
  it('is where the almanac puts it at Charleroi', () => {
    const noon = sunAt(utc('2026-12-21T11:40:00Z'), LAT, LON);
    expect(noon.altitude).toBeCloseTo(90 - LAT - 23.44, 0);
    expect(Math.abs(noon.azimuth - 180)).toBeLessThan(1);
    expect(sunAt(utc('2026-06-21T11:44:00Z'), LAT, LON).altitude).toBeCloseTo(90 - LAT + 23.44, 0);
    // Rises in the south-east at about 08:43 and sets at about 16:38, local time
    expect(sunAt(utc('2026-12-23T07:15:00Z'), LAT, LON).altitude).toBeLessThan(-2);
    expect(sunAt(utc('2026-12-23T08:10:00Z'), LAT, LON).altitude).toBeGreaterThan(1);
    expect(sunAt(utc('2026-12-23T08:10:00Z'), LAT, LON).azimuth).toBeCloseTo(133, -1);
    expect(sunAt(utc('2026-12-23T17:10:00Z'), LAT, LON).altitude).toBeLessThan(-3);
  });

  it('is high at noon on the equator, and up at midnight in the far north in summer', () => {
    expect(sunAt(utc('2026-03-20T12:07:00Z'), 0, 0).altitude).toBeGreaterThan(88);
    expect(sunAt(utc('2026-06-21T23:00:00Z'), 78, 15).altitude).toBeGreaterThan(10);
  });

  it('gives the light of the day, the dusk and the night, and steps between them', () => {
    expect([20, -2, -30].map(darkness)).toEqual([0, 1, 2]);
    expect(lookOf(0)).toEqual(LOOKS.day);
    expect(lookOf(1)).toEqual(LOOKS.dusk);
    expect(lookOf(2)).toEqual(LOOKS.night);
    const seen = new Set(Array.from({ length: 400 }, (_, i) => darkness(20 - i / 8)));
    expect(seen.size).toBe(17);
    const half = lookOf(1.5);
    expect(half.photos.brightness).toBeCloseTo((LOOKS.dusk.photos.brightness + LOOKS.night.photos.brightness) / 2);
    expect(half.sky['sky-color']).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('hides the stars behind the clouds and brings the fog closer', () => {
    expect(covered(LOOKS.night, 0, 0)).toEqual(LOOKS.night);
    expect(covered(LOOKS.night, 1, 0).stars).toBeLessThan(.3);
    expect(covered(LOOKS.day, 0, 1).sky['fog-ground-blend'] as number).toBeLessThan(.1);
  });
});

describe('recorded weather', () => {
  const report = (more: Partial<MetarObservation>) => readWeather({ observedAtUtc: '', ...more });

  it('reads clouds, visibility, rain and wind of the report', () => {
    const w = report({ clouds: 'SCT006 BKN008', visib: 2.8, visibRaw: '2.8', wxString: '-DZRA BR', wdir: 270, wspd: 10 });
    expect(w.clouds.map(c => Math.round(c.base))).toEqual([183, 244]);
    expect(w.clouds[1].cover).toBeGreaterThan(w.clouds[0].cover);
    expect(w.visibility).toBeCloseTo(4506, 0);
    expect([w.rain, w.snow]).toEqual([.4, 0]);
    expect(w.wind[0]).toBeCloseTo(5.14, 1);   // from the west, so towards the east
    expect(w.wind[1]).toBeCloseTo(0, 5);
  });

  it('draws nothing for a clear sky, a missing report, or a shower that is not here', () => {
    expect(report({ clouds: 'CAVOK', visib: 6, visibRaw: '6+' })).toMatchObject({ clouds: [], visibility: Infinity, rain: 0, snow: 0 });
    expect(readWeather(null).clouds).toEqual([]);
    expect(report({ wxString: 'VCSH' }).rain).toBe(0);
    expect(report({ wxString: '+SN' })).toMatchObject({ rain: 0, snow: 1 });
  });

  it('makes the fog thicker when one sees less far', () => {
    expect([Infinity, 9000, 100].map(haze)).toEqual([0, 0, 1]);
    expect(haze(1000)).toBeGreaterThan(haze(4000));
  });

  it('covers the part of the sky that the report gives', () => {
    const p = cloudPicture(64).image.data as Uint8Array, over = (v: number) => Array.from({ length: 4096 }, (_, i) => p[i * 4]).filter(x => x > v * 256).length / 4096;
    expect(over(.75)).toBeCloseTo(.25, 1);
    expect(over(.25)).toBeCloseTo(.75, 1);
  });
});

describe('whole day', () => {
  it('draws every flight at its time, without a line over what nobody recorded', () => {
    const flight = (start: number, hole = false) => {
      const path = new FlightPath(start, Ground.flat);
      for (let s = 0; s <= 40; s++) if (!hole || s < 15 || s > 28) path.push(s, s * 100, 0, 1000);
      return { path, colour: () => '#ff0000', strong: true };
    };
    const g = dayGeometry([flight(5000), flight(9000, true)], 4000), passed = g.getAttribute('passed').array;
    expect(Math.min(...passed)).toBe(1000);
    expect(Math.max(...passed)).toBe(5040);
    const x = g.getAttribute('position').array, faces = g.index!.array;
    for (let i = 0; i < faces.length; i += 3) expect(Math.abs(x[faces[i] * 3] - x[faces[i + 2] * 3])).toBeLessThanOrEqual(500);
  });

  it('makes a dark colour shine without changing its hue', () => {
    const c = shining('#1e3a8a');
    expect(c.b).toBeCloseTo(1);
    expect(c.r / c.b).toBeCloseTo(0x1e / 0x8a, 2);
  });
});

describe('made-up sound', () => {
  it('is silent without a level, and louder with a higher one', () => {
    expect([null, 20].map(loudness)).toEqual([0, 0]);
    expect(loudness(80)).toBeGreaterThan(loudness(60));
    expect(loudness(200)).toBeLessThanOrEqual(1);
  });
});
