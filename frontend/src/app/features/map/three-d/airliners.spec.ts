import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { aircraftModel } from './aircraft-model';
import { airlinerOf, lengthened, paintOf } from './airliners';
import { PLAIN, liveryOf } from './liveries';

describe('livery', () => {
  it('follows the airline of the callsign', () => {
    expect(liveryOf('RYR12AB', 'B738')!.belly).toBeDefined();
    expect(liveryOf(' wmt4kc ', 'A21N')).toBe(liveryOf('WZZ81', 'A320'));
    expect(liveryOf('PGT5EF', 'B738')!.fin).not.toBe(liveryOf('BEL2A', 'A320')!.fin);
    expect(liveryOf('BAF611', 'A400')!.wings).toBeDefined();
  });

  it('is not guessed: another airline, a registration, no callsign, or the Airbus of Lauda under a Ryanair callsign', () => {
    for (const callsign of ['TAY012', 'BELUGA', 'OOABC', '', null, undefined]) expect(liveryOf(callsign, 'B738')).toBeNull();
    expect(liveryOf('RYR3XY', 'A320')).toBeNull();
    expect(liveryOf('RYR3XY', null)).toBeNull();
  });

  it('gives the shader ten colours, and cuts that nothing reaches when the body has one colour', () => {
    const plain = paintOf(PLAIN), ryanair = paintOf(liveryOf('RYR1', 'B738')!);
    expect(plain.colours).toHaveLength(10);
    expect(plain.cuts.toArray().slice(0, 3)).toEqual([-1, -9, -9]);
    expect(ryanair.colours[1].getHexString(THREE.LinearSRGBColorSpace)).toBe('0b2a6f');
  });

  it('also paints the drawn model, which is all there is for an A400M', () => {
    const colours = (m: THREE.Group) => { const c = new Set<string>(); m.traverse(o => { const x = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined; if (x) c.add(x.color.getHexString(THREE.LinearSRGBColorSpace)).add(x.color.getHexString()); }); return c; };
    expect(colours(aircraftModel('QuadPropeller', liveryOf('BAF611', 'A400')))).toContain('b0b7be');
    expect(colours(aircraftModel('QuadPropeller'))).toContain('1d4ed8');
  });
});

describe('airliner', () => {
  it('has a model for the 737 and A320 families only', () => {
    expect(airlinerOf('b38m')).toMatchObject({ file: 'b737', length: 39.5 });
    expect(airlinerOf('A21N')).toMatchObject({ file: 'a320', length: 44.5 });
    for (const type of ['B77L', 'R44', '', null]) expect(airlinerOf(type)).toBeNull();
  });

  it('gets its real length by the cabin alone', () => {
    const g = new THREE.BufferGeometry();
    const at = [19, 15, 5, 0, -5, -15, -19, 8, 4];
    g.setAttribute('position', new THREE.Float32BufferAttribute(at.flatMap(y => [0, y, 0]), 3));
    g.setAttribute('part', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 3, 2, 1, 4], 1));
    const long = lengthened(g, 44), y = Array.from(at, (_, i) => long.getAttribute('position').getY(i));
    expect(y).toEqual([22, 18, 5, 0, -5, -18, -22, 8, 4]);   // nose, fin and tailplane as they were; wings and engines in place
    expect(g.getAttribute('position').getY(0)).toBe(19);
    expect(lengthened(g, 32).boundingBox!.max.y).toBe(16);
  });
});
