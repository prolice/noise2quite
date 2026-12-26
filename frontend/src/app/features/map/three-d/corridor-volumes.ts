import * as THREE from 'three';
import { RouteCorridor } from '../../../core/models/route-check.models';
import { GLOW, SharedUniforms, exactly, free, geometry } from './glow';

const FOOT_M = 0.3048;
/** A place of the scene: metres east, north and up. */
type Place = (lat: number, lon: number) => [number, number];

/**
 * The corridors as volumes of light: a flight is inside when it is between these walls, above this floor and under this lid.
 * Edges are bright, faces faint; walls carry a line every 1,000 ft and every mile, so that sizes can be read.
 */
export class CorridorVolumes {
  private readonly drawn = new THREE.Group();

  constructor(scene: THREE.Scene, private readonly shared: SharedUniforms) { scene.add(this.drawn); }

  /** @param base Altitude of the airport (m): the heights of a corridor are counted from it. */
  show(corridors: readonly RouteCorridor[], colour: (c: RouteCorridor) => string, place: Place, base: number, strength: number): void {
    this.clear();
    const seen = new Set<string>();   // routes that share a corridor: once, or their lights add up
    for (const c of corridors) {
      const key = c.ring.map(p => p.join(',')).join(' ');
      if (seen.has(key) || c.axis.length < 2 || c.lowFt?.length !== c.axis.length) continue;
      seen.add(key);
      const mesh = new THREE.Mesh(volumeGeometry(c, place, base), new THREE.ShaderMaterial({
        ...GLOW,
        uniforms: { colour: { value: exactly(colour(c)) }, power: { value: strength * (c.kind === 'SID' ? .45 : 1.9) }, glow: this.shared.glow },
        vertexShader: `
          attribute float across, high, along, wall; varying float u, h, a, w;
          void main() { u = across; h = high; a = along; w = wall; gl_Position = projectionMatrix * vec4(position, 1.); }`,
        fragmentShader: `
          uniform vec3 colour; uniform float power, glow; varying float u, h, a, w;
          void main() {
            float edge = smoothstep(.9, 1., abs(u * 2. - 1.));
            float level = w * smoothstep(.9, 1., abs(fract(h / 1000.) * 2. - 1.));
            float mile  = smoothstep(.94, 1., abs(fract(a) * 2. - 1.));
            gl_FragColor = vec4(colour * (.035 + edge * .5 + level * .14 + mile * .1) * power * mix(1., .8, glow), 1.);
          }`,
      }));
      mesh.frustumCulled = false;
      this.drawn.add(mesh);
    }
  }

  clear(): void { for (const m of [...this.drawn.children]) free(m); }
  remove(): void { this.clear(); this.drawn.removeFromParent(); }
}

/** Four long faces (two walls, floor and lid) and the two ends. */
export function volumeGeometry(c: RouteCorridor, place: Place, base: number): THREE.BufferGeometry {
  const n = c.axis.length, at: number[] = [], across: number[] = [], high: number[] = [], along: number[] = [], wall: number[] = [], faces: number[] = [];
  const step = c.lengthNm / Math.max(1, n - 1);
  const corner = (i: number, left: boolean, top: boolean, u: number, isWall: boolean) => {
    const [lat, lon] = c.ring[left ? i : 2 * n - 1 - i], [x, y] = place(lat, lon), ft = top ? c.highFt[i] : c.lowFt[i];
    at.push(x, y, base + ft * FOOT_M); across.push(u); high.push(ft); along.push(i * step); wall.push(isWall ? 1 : 0);
  };
  // Each face has its own corners: `across` runs from one of its edges to the other.
  const strip = (a: [boolean, boolean], b: [boolean, boolean], isWall: boolean) => {
    const first = across.length;
    for (let i = 0; i < n; i++) { corner(i, a[0], a[1], 0, isWall); corner(i, b[0], b[1], 1, isWall); }
    for (let i = 0; i < n - 1; i++) { const q = first + i * 2; faces.push(q, q + 1, q + 2, q + 1, q + 3, q + 2); }
  };
  strip([true, false], [true, true], true);      // left wall
  strip([false, false], [false, true], true);    // right wall
  strip([true, true], [false, true], false);     // lid
  strip([true, false], [false, false], false);   // floor
  for (const i of [0, n - 1]) {                  // the ends
    const q = across.length;
    corner(i, true, false, 0, true); corner(i, true, true, 0, true); corner(i, false, false, 1, true); corner(i, false, true, 1, true);
    faces.push(q, q + 1, q + 2, q + 1, q + 3, q + 2);
  }
  return geometry(at, faces, { across: [across, 1], high: [high, 1], along: [along, 1], wall: [wall, 1] });
}
