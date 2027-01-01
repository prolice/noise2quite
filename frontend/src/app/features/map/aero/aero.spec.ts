import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AeroData, AeroLayer, NavaidKind, PublicAeroData } from '../../../core/models/aero.models';
import { AERO_3D_COLOURS, AeroView, aeroPieces } from './aero-3d';
import { REFERENCES, REF_GROUPS } from '../../docs/references';
import { DOCS_DE } from '../../docs/text-de';
import { DOCS_EN } from '../../docs/text-en';
import { DOCS_FR } from '../../docs/text-fr';
import { DOCS_NL } from '../../docs/text-nl';
import { NM, ahead, arrowsAlong, bearing, localizerBeam, metresBetween, rounded, runwayOutline, runwaysOf, serves } from './aero-geometry';
import { shortList } from './aero-layers.service';
import { NAVAID_NAMES, fixSymbol, navaidSymbol } from './aero-symbols';

describe('geometry of the airport layers', () => {
  const thr06: [number, number] = [50.45685, 4.442492], thr24: [number, number] = [50.464675, 4.469431];

  it('finds the published length and heading of the runway between its thresholds', () => {
    expect(bearing(thr06, thr24)).toBeCloseTo(65.47, 0);
    expect(metresBetween(thr06, thr24)).toBeGreaterThan(2000);
    expect(metresBetween(thr06, thr24)).toBeLessThan(3055);   // the thresholds are inside the pavement
  });

  it('goes ahead by the distance asked, on the bearing asked', () => {
    const p = ahead(thr06[0], thr06[1], 65.47, 10 * NM);
    expect(metresBetween(thr06, p)).toBeCloseTo(10 * NM, -1);
    expect(bearing(thr06, p)).toBeCloseTo(65.47, 1);
  });

  it('draws a runway as wide as said', () => {
    const [a, , , d] = runwayOutline(thr06, thr24, 45);
    expect(metresBetween(a, d)).toBeCloseTo(45, 0);
  });

  it('points the beam of the landing system at the threshold, from where the aircraft come', () => {
    const beam = localizerBeam(thr24, 245.47);
    expect(beam.outline[0]).toEqual(thr24);
    expect(bearing(thr24, beam.outline[2])).toBeCloseTo(65.47, 0);   // runway 24 is approached from the north-east
    expect(metresBetween(thr24, beam.outline[1])).toBeCloseTo(10 * NM, -2);
  });

  it('puts an arrow on the long legs only', () => {
    const far = ahead(thr24[0], thr24[1], 65, 6 * NM), near = ahead(far[0], far[1], 65, 1 * NM);
    const arrows = arrowsAlong([thr24, far, near]);
    expect(arrows).toHaveLength(1);
    expect(arrows[0].bearing).toBeCloseTo(65, 0);
  });

  it('rounds the corners without moving the ends, and never cuts more than a third of a leg', () => {
    const corner = ahead(thr24[0], thr24[1], 65, 5 * NM), end = ahead(corner[0], corner[1], 155, 5 * NM);
    const line = rounded([thr24, corner, end]);
    expect(line[0]).toEqual(thr24);
    expect(line.at(-1)).toEqual(end);
    expect(line.length).toBeGreaterThan(8);
    expect(Math.min(...line.map(p => metresBetween(p, corner)))).toBeLessThan(1.5 * NM);
    expect(metresBetween(line[1], corner)).toBeLessThanOrEqual(5 * NM / 3 + 1);
    expect(rounded([thr24, end])).toEqual([thr24, end]);
  });
});

describe('signs of the airport layers', () => {
  const kinds = Object.keys(NAVAID_NAMES) as NavaidKind[];

  it('has a sign of its own for every kind of beacon and of point', () => {
    const signs = [...kinds.map(k => navaidSymbol(k)), fixSymbol('waypoint'), fixSymbol('waypoint', true), fixSymbol('iaf'), fixSymbol('if'), fixSymbol('faf'), fixSymbol('hold')];
    for (const s of signs) expect(s).toMatch(/^<svg[^>]*aria-hidden="true"/);
    expect(new Set(signs).size).toBe(signs.length);
  });

  it('names several routes to one point once', () => {
    expect(shortList(['SOPOK 6U', 'SOPOK 2Y'])).toBe('SOPOK 6U · 2Y');
    expect(shortList(['GOS 2A'])).toBe('GOS 2A');
    expect(shortList(['RNP 06', 'GOS 2Z'])).toBe('RNP 06 · GOS 2Z');
    expect(shortList(['GOS 2A', 'GOS 2Z', 'RNP 06'])).toBe('GOS 2A · 2Z · RNP 06');
  });
});

describe('runways of a route', () => {
  it('knows a route that serves two runways side by side', () => {
    expect(runwaysOf('04L/R')).toEqual(['04L', '04R']);
    expect(runwaysOf('22L/22R')).toEqual(['22L', '22R']);
    expect(runwaysOf('')).toEqual([]);
    expect(['04L', '04R', '22L', null].map(r => serves('04L/R', r))).toEqual([true, true, false, true]);
    expect(serves('', '24')).toBe(true);
  });
});

describe.each([['ebci', 'EBCI', 1], ['eblg', 'EBLG', 2], ['ebbr', 'EBBR', 3]] as const)('data of %s', (file, icao, runways) => {
  const text = readFileSync(`public/aero/${file}.json`, 'utf8');
  const d = JSON.parse(text) as PublicAeroData & Partial<AeroData>;
  const inBelgium = ([lat, lon]: readonly [number, number]) => lat > 49 && lat < 52 && lon > 2 && lon < 7;

  it('says where it comes from, and of which date', () => {
    expect(d.icao).toBe(icao);
    expect(d.runways.length).toBe(runways);
    expect(d.airac).toMatch(/AIRAC/);
    expect(d.credit).toBeTruthy();
    expect(d.sources.length).toBeGreaterThan(0);
    for (const s of d.sources) expect(s.url).toMatch(/^https:\/\//);
  });

  it('publishes no named point and no route: the server sends them to the accounts allowed only', () => {
    expect(d.fixes).toBeUndefined();
    expect(d.procedures).toBeUndefined();
    for (const name of ['SOPOK', 'NIVOR', 'BULUX', 'CI001', 'ALHUV', 'LG011', '"path"', '"via"']) expect(text).not.toContain(name);
  });

  it('keeps every position around Belgium', () => {
    const all: [number, number][] = [...d.navaids.map(n => [n.lat, n.lon] as [number, number]), ...d.airspaces.flatMap(a => a.ring), ...d.runways.flatMap(r => r.ends.map(e => [e.lat, e.lon] as [number, number]))];
    expect(all.length).toBeGreaterThan(200);
    expect(all.filter(p => !inBelgium(p))).toEqual([]);
  });

  it('knows every kind of beacon it holds', () => {
    for (const n of d.navaids) expect(NAVAID_NAMES[n.kind], n.id).toBeTruthy();
  });
});

describe('data of Nice', () => {
  const text = readFileSync('public/aero/lfmn.json', 'utf8'), d = JSON.parse(text) as PublicAeroData & Partial<AeroData>;

  it('says its source and date, and publishes no route', () => {
    expect([d.icao, d.fixes, d.procedures]).toEqual(['LFMN', undefined, undefined]);
    expect(d.credit).toContain('SIA');
    expect(d.airac).toContain('24 DEC 2026');
    for (const name of ['ORKAC', 'BASIP', '"path"', '"via"']) expect(text).not.toContain(name);
  });

  it('keeps every position around Nice, with beacons of a known kind', () => {
    for (const n of d.navaids) expect(NAVAID_NAMES[n.kind], n.id).toBeTruthy();
    const all: [number, number][] = [...d.navaids.map(n => [n.lat, n.lon] as [number, number]), ...d.airspaces.flatMap(a => a.ring), ...d.runways.flatMap(r => r.ends.map(e => [e.lat, e.lon] as [number, number]))];
    expect(all.filter(([lat, lon]) => lat < 42 || lat > 45 || lon < 5 || lon > 9.5)).toEqual([]);
  });
});

describe('airport layers in 3D', () => {
  const d: AeroData = { ...(JSON.parse(readFileSync('public/aero/ebci.json', 'utf8')) as PublicAeroData), fixes: [],
    procedures: [{ id: 'ONE 1A', kind: 'SID', runway: '24', via: ['AAAAA'], path: [[50.46, 4.47], [50.4, 4.2], [50.3, 4.3]] },
                 { id: 'TWO 2B', kind: 'SID', runway: '06', via: [], path: [[50.45, 4.44], [50.5, 4.6]], approximate: true },
                 { id: 'IN 7A',  kind: 'STAR', runway: '', via: [], path: [[50.7, 4.3], [50.47, 4.48]] }] };
  const view = (shown: AeroLayer[], runway: string | null = null): AeroView => ({ shown: l => shown.includes(l), runway, names: true, strength: 1 });
  const kinds = (shown: AeroLayer[], runway: string | null = null) => aeroPieces(d, view(shown, runway)).map(p => p.properties.kind);

  it('draws only the layers chosen, with longitude first', () => {
    expect(kinds([])).toEqual([]);
    expect(kinds(['runways'])).toEqual(['runway', 'axis', 'axis']);
    expect(kinds(['navaids'])).toEqual(['beam', 'beam-half']);
    expect(new Set(kinds(['airspace']))).toEqual(new Set(['ctr', 'tma']));
    const runway = aeroPieces(d, view(['runways']))[0].geometry.coordinates[0] as [number, number][];
    expect(runway[0][0]).toBeCloseTo(4.44, 1);
    expect(runway[0][1]).toBeCloseTo(50.46, 1);
  });

  it('keeps the routes of the runway chosen, and those that serve every runway', () => {
    expect(kinds(['sid', 'star'])).toEqual(['sid', 'sid', 'star']);
    expect(kinds(['sid', 'star'], '24')).toEqual(['sid', 'star']);
    expect(aeroPieces(d, view(['sid'])).map(p => p.properties.dashed)).toEqual([false, true]);
  });

  it('has a colour for every kind of line', () => {
    for (const k of ['sid', 'star', 'app', 'ctr', 'tma', 'axis', 'beam']) expect(AERO_3D_COLOURS[k]).toMatch(/^#/);
  });
});

describe('references', () => {
  it('have a link to their publisher, and what they say in every language', () => {
    expect(new Set(REFERENCES.map(r => r.id)).size).toBe(REFERENCES.length);
    for (const r of REFERENCES) {
      expect(r.url, r.id).toMatch(/^https:\/\//);
      expect(REF_GROUPS).toContain(r.group);
      for (const docs of [DOCS_EN, DOCS_FR, DOCS_NL, DOCS_DE]) expect(docs.refs[r.id].length, r.id).toBeGreaterThan(20);
    }
  });
});
