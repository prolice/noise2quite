import * as THREE from 'three';
import { FlightPath } from './flight-path';
import { GLOW, SharedUniforms, exactly, free, geometry } from './glow';

export interface DayFlight { path: FlightPath; colour: (z: number) => string; /** Others are dimmed. */ strong: boolean; }

/** One day in this time (s), once. */
export const DAY_LASTS_S = 24;
const HOLE_S = 5, STEP = 4;

/** The same hue, as bright as a light: a dark colour adds nothing to the night. */
export function shining(name: string): THREE.Color {
  const c = exactly(name);
  return c.multiplyScalar(1 / Math.max(c.r, c.g, c.b, .01));
}

/** Every flight of a day as light trails, in a single drawing. */
export class WholeDay {
  private mesh?: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly now  = { value: 0 };
  private readonly rest = { value: .16 };

  constructor(private readonly scene: THREE.Scene, private readonly shared: SharedUniforms) {}

  /** @param from Start of the day (Unix seconds). */
  draw(flights: readonly DayFlight[], from: number): void {
    this.clear();
    if (!flights.length) return;
    const mesh = new THREE.Mesh(dayGeometry(flights, from), new THREE.ShaderMaterial({
      ...GLOW,
      uniforms: { now: this.now, rest: this.rest, view: this.shared.view, glow: this.shared.glow },
      vertexShader: `
        attribute vec3 ahead, tint; attribute float side, passed; uniform vec2 view; varying float s, t; varying vec3 c;
        void main() {
          vec4 a = projectionMatrix * vec4(position, 1.), b = projectionMatrix * vec4(ahead, 1.);
          vec2 d = (b.xy / max(b.w, 1e-6) - a.xy / max(a.w, 1e-6)) * view;
          d = length(d) > 1e-6 ? normalize(d) : vec2(1, 0);
          a.xy += vec2(-d.y, d.x) * side * 5. / view * a.w;
          gl_Position = a; s = side; t = passed; c = tint;
        }`,
      fragmentShader: `
        uniform float now, rest, glow; varying float s, t; varying vec3 c;
        void main() {
          float age = now - t; if (age < 0.) discard;
          float f = rest + (1. - rest) * exp(-age / 1500.), core = exp(-s * s * 22.), halo = exp(-s * s * 3.5) - .03;
          gl_FragColor = vec4(mix(c, vec3(max(c.r, max(c.g, c.b))), core * .5 * f) * (core + halo * .4) * f * mix(.8, 1., glow), 1.);
        }`,
    }));
    mesh.frustumCulled = false;
    this.scene.add(this.mesh = mesh);
  }

  /** @param seconds Since the start of the day; null: the whole day at once. */
  show(seconds: number | null): void {
    this.now.value  = seconds ?? 1e7;
    this.rest.value = seconds === null ? .35 : .16;
  }

  clear(): void { if (this.mesh) free(this.mesh); this.mesh = undefined; }
}

export function dayGeometry(flights: readonly DayFlight[], from: number): THREE.BufferGeometry {
  const place: number[] = [], ahead: number[] = [], side: number[] = [], passed: number[] = [], tint: number[] = [], faces: number[] = [];
  const colours = new Map<string, THREE.Color>();
  for (const { path: { x, y, z, t, start }, colour, strong } of flights) {
    const last = t.length - 1, kept = t.map((_, i) => i).filter(i => i % STEP === 0 || i === last || t[i + 1] - t[i] > HOLE_S || t[i] - t[i - 1] > HOLE_S);
    kept.forEach((i, k) => {
      const [a, b] = [kept[Math.max(0, k - 1)], kept[Math.min(kept.length - 1, k + 1)]], name = colour(z[i]), q = side.length;
      let c = colours.get(name);
      if (!c) colours.set(name, c = shining(name));
      const power = strong ? 1 : .015;   // a hundred of them add up on the axis of the runway
      for (const s of [-1, 1]) {
        place.push(x[i], y[i], z[i]);
        ahead.push(x[i] + x[b] - x[a], y[i] + y[b] - y[a], z[i] + z[b] - z[a]);
        side.push(s); passed.push(start - from + t[i]); tint.push(c.r * power, c.g * power, c.b * power);
      }
      if (k < kept.length - 1 && t[kept[k + 1]] - t[i] <= HOLE_S) faces.push(q, q + 1, q + 2, q + 1, q + 3, q + 2);
    });
  }
  return geometry(place, faces, { ahead: [ahead, 3], side: [side, 1], passed: [passed, 1], tint: [tint, 3] });
}
