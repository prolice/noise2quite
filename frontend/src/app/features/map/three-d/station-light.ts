import * as THREE from 'three';
import { GLOW, SharedUniforms, exactly, free, geometry } from './glow';

/** Height of the beam (m), and reach of the waves on the ground. */
const BEAM_M = 1500, WAVE_M = 900;

/** Shows where a station is: a beam up to the sky, and waves that run over the relief around it. */
export class StationLight {
  private readonly group = new THREE.Group();
  private readonly since = { value: 0 };

  constructor(private readonly scene: THREE.Scene, private readonly shared: SharedUniforms, x: number, y: number, ground: (x: number, y: number) => number) {
    const uniforms = { clock: shared.clock, since: this.since, colour: { value: exactly('#22d3ee') } };
    this.since.value = shared.clock.value;

    const beam = new THREE.Mesh(new THREE.CylinderGeometry(9, 26, 1, 32, 1, true).rotateX(Math.PI / 2).translate(0, 0, .5), new THREE.ShaderMaterial({
      ...GLOW, uniforms,
      vertexShader: `uniform float clock, since; varying float h;
        void main() { h = position.z; float up = 1. - exp(-(clock - since) * 2.2); gl_Position = projectionMatrix * modelMatrix * vec4(position.xy, position.z * up, 1.); }`,
      fragmentShader: `uniform vec3 colour; uniform float clock; varying float h;
        void main() { float w = .7 + .3 * sin(h * 60. - clock * 9.); gl_FragColor = vec4(mix(colour, vec3(1), .35) * (1. - h) * (1. - h) * w, 1.); }`,
    }));
    beam.position.set(x, y, ground(x, y));
    beam.scale.z = BEAM_M;

    // The waves follow the relief.
    const place: number[] = [], far: number[] = [], turn: number[] = [], faces: number[] = [], rings = 24, parts = 72;
    for (let r = 0; r <= rings; r++) for (let p = 0; p <= parts; p++) {
      const a = p / parts * 2 * Math.PI, d = r / rings * WAVE_M, [px, py] = [x + Math.sin(a) * d, y + Math.cos(a) * d];
      place.push(px, py, ground(px, py) + 9); far.push(r / rings); turn.push(p / parts);
      if (r < rings && p < parts) { const q = r * (parts + 1) + p, n = q + parts + 1; faces.push(q, n, q + 1, q + 1, n, n + 1); }
    }
    const waves = new THREE.Mesh(geometry(place, faces, { far: [far, 1], turn: [turn, 1] }), new THREE.ShaderMaterial({
      ...GLOW, uniforms,
      vertexShader: 'attribute float far, turn; varying float f, t; void main() { f = far; t = turn; gl_Position = projectionMatrix * vec4(position, 1.); }',
      fragmentShader: `uniform vec3 colour; uniform float clock, since; varying float f, t;
        void main() {
          float age = clock - since, wave = fract(f * 3. - age * .55), ring = smoothstep(.8, 1., wave) * step(f, age * .8);
          float sweep = pow(fract(t - age * .22), 6.) * .5, edge = smoothstep(.985, 1., f) + smoothstep(.012, 0., abs(f - .5)) * .5;
          gl_FragColor = vec4(colour * ((ring * .8 + sweep) * (1. - f) + edge * .35), 1.);
        }`,
    }));
    for (const mesh of [beam, waves]) { mesh.frustumCulled = false; this.group.add(mesh); }
    scene.add(this.group);
  }

  remove(): void { free(this.group); }
}
