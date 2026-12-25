import * as THREE from 'three';

/** What shines adds its light to the picture behind it. */
export const GLOW = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide } as const;

/** A colour that comes out exactly as it is written, to match a legend: Three.js would convert it. */
export const exactly = (colour: string): THREE.Color => new THREE.Color().setStyle(colour, THREE.LinearSRGBColorSpace);

/** Read by every shader of the scene. */
export interface SharedUniforms {
  /** Seconds since the start: for what moves by itself. */
  clock: THREE.IUniform<number>;
  /** Strength of the lights, by day less than by night. */
  glow:  THREE.IUniform<number>;
  /** Size of the picture (pixels). */
  view:  THREE.IUniform<THREE.Vector2>;
  eye:   THREE.IUniform<THREE.Vector3>;
  stars: THREE.IUniform<number>;
}
export const sharedUniforms = (): SharedUniforms => ({
  clock: { value: 0 }, glow: { value: 1 }, view: { value: new THREE.Vector2(1, 1) }, eye: { value: new THREE.Vector3() }, stars: { value: 0 },
});

export interface RibbonOptions {
  colour: THREE.Color;
  /** Width on screen (pixels). */
  width: number;
  /** How long the light stays (seconds of the time given to `now`). */
  life: number;
  /** Once passed, the light never goes out completely. */
  stays?: boolean;
  /** Shared by several ribbons, or its own. */
  now?: THREE.IUniform<number>;
}

/** A line of light, as wide near as far, that knows when each of its points was passed. */
export function ribbon(shared: SharedUniforms, o: RibbonOptions): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    ...GLOW,
    uniforms: { now: o.now ?? { value: 0 }, view: shared.view, glow: shared.glow, colour: { value: o.colour }, wide: { value: o.width }, life: { value: o.life } },
    vertexShader: `
      attribute vec3 ahead; attribute float side, passed; uniform vec2 view; uniform float wide; varying float s, t;
      void main() {
        vec4 a = projectionMatrix * vec4(position, 1.), b = projectionMatrix * vec4(ahead, 1.);
        vec2 d = (b.xy / max(b.w, 1e-6) - a.xy / max(a.w, 1e-6)) * view;
        d = length(d) > 1e-6 ? normalize(d) : vec2(1, 0);
        a.xy += vec2(-d.y, d.x) * side * wide / view * a.w;
        gl_Position = a; s = side; t = passed;
      }`,
    fragmentShader: `
      uniform float now, life, glow; uniform vec3 colour; varying float s, t;
      void main() {
        float age = now - t; if (age < 0.) discard;
        float f = ${o.stays ? '.16 + .84 * exp(-age / life)' : 'max(0., 1. - age / life)'};
        float core = exp(-s * s * 22.), halo = exp(-s * s * 3.5) - .03;
        gl_FragColor = vec4(mix(colour, vec3(1), core * .6 * f) * (core + halo * .45) * f * mix(.75, 1., glow), 1.);
      }`,
  });
}

/** Metres, and seconds. */
export interface Path { x: number[]; y: number[]; z: number[]; t: number[]; }

export function ribbonGeometry({ x, y, z, t }: Path): THREE.BufferGeometry {
  const place: number[] = [], ahead: number[] = [], side: number[] = [], passed: number[] = [], faces: number[] = [], last = t.length - 1;
  for (let i = 0; i <= last; i++) {
    const a = Math.max(0, i - 1), b = Math.min(last, i + 1);
    for (const s of [-1, 1]) {
      place.push(x[i], y[i], z[i]);
      ahead.push(x[i] + x[b] - x[a], y[i] + y[b] - y[a], z[i] + z[b] - z[a]);
      side.push(s); passed.push(t[i]);
    }
    if (i < last && t[i + 1] - t[i] <= HOLE_S) { const q = i * 2; faces.push(q, q + 1, q + 2, q + 1, q + 3, q + 2); }
  }
  return geometry(place, faces, { ahead: [ahead, 3], side: [side, 1], passed: [passed, 1] });
}
/** No line where nobody knows the way. */
const HOLE_S = 5;

/** A curtain of light from the path to the ground, with a line every 1,000 ft: the altitude can be read. */
export function curtain(colour: THREE.Color, life: number, shared: SharedUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    ...GLOW, uniforms: { now: { value: 0 }, glow: shared.glow, colour: { value: colour }, life: { value: life } },
    vertexShader: `
      attribute float passed, top, high; varying float t, v, m;
      void main() { t = passed; v = top; m = top * high; gl_Position = projectionMatrix * vec4(position, 1.); }`,
    fragmentShader: `
      uniform float now, glow, life; uniform vec3 colour; varying float t, v, m;
      void main() {
        float age = now - t; if (age < 0. || age > life) discard;
        float line = smoothstep(.93, 1., abs(fract(m / 304.8) * 2. - 1.));
        gl_FragColor = vec4(colour * (.07 + .3 * v * v * v + line * .16) * (1. - age / life) * mix(.8, .75, glow), 1.);
      }`,
  });
}

export function curtainGeometry({ x, y, z, t }: Path, ground: (x: number, y: number) => number): THREE.BufferGeometry {
  const place: number[] = [], passed: number[] = [], top: number[] = [], high: number[] = [], faces: number[] = [], step = 2;
  for (let i = 0; i < t.length; i += step) {
    const g = ground(x[i], y[i]), q = passed.length;
    place.push(x[i], y[i], z[i], x[i], y[i], g);
    passed.push(t[i], t[i]); top.push(1, 0); high.push(z[i] - g, z[i] - g);
    if (i + step < t.length && t[i + step] - t[i] <= HOLE_S + step) faces.push(q, q + 1, q + 2, q + 1, q + 3, q + 2);
  }
  return geometry(place, faces, { passed: [passed, 1], top: [top, 1], high: [high, 1] });
}

export function geometry(place: number[], faces: number[] | null, more: Record<string, [number[], number]>): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(place, 3));
  for (const [name, [values, size]] of Object.entries(more)) g.setAttribute(name, new THREE.Float32BufferAttribute(values, size));
  if (faces) g.setIndex(faces);
  return g;
}

/** A point of light that always faces the eye. The scene has no usual camera, so that THREE.Sprite cannot be used. */
export function lamp(colour: string, radius: number, shared: SharedUniforms): THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
    ...GLOW,
    uniforms: { colour: { value: new THREE.Color(colour) }, radius: { value: radius }, power: { value: 1 }, view: shared.view },
    vertexShader: `
      uniform float radius; uniform vec2 view; varying vec2 at;
      void main() {
        at = position.xy * 2.; vec4 p = projectionMatrix * modelMatrix * vec4(0, 0, 0, 1);
        p.xy += position.xy * radius / view * p.w * 2.; p.z -= .0002 * p.w; gl_Position = p;
      }`,
    fragmentShader: `
      uniform vec3 colour; uniform float power; varying vec2 at;
      void main() { float g = max(0., 1. - length(at)); g *= g; gl_FragColor = vec4((colour * g + vec3(g * g * g)) * power, 1.); }`,
  }));
  mesh.frustumCulled = false;
  return mesh;
}

export function starField(shared: SharedUniforms): THREE.Points {
  const place: number[] = [], bright: number[] = [];
  let seed = 7;   // the same sky at each visit
  const next = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let i = 0; i < 1400; i++) {
    const turn = next() * 2 * Math.PI, up = .03 + next() * .97, flat = Math.sqrt(1 - up * up);
    place.push(Math.cos(turn) * flat, Math.sin(turn) * flat, up);
    bright.push(next());
  }
  const points = new THREE.Points(geometry(place, null, { bright: [bright, 1] }), new THREE.ShaderMaterial({
    ...GLOW,
    uniforms: { eye: shared.eye, stars: shared.stars, clock: shared.clock },
    vertexShader: `
      attribute float bright; uniform vec3 eye; uniform float clock; varying float b;
      void main() {
        b = (.35 + .65 * bright * bright) * (.8 + .2 * sin(clock * 2. + bright * 90.));
        vec4 p = projectionMatrix * vec4(eye + position * 20000., 1.); p.z = p.w * .99999;
        gl_Position = p; gl_PointSize = 1. + bright * bright * 2.4;
      }`,
    fragmentShader: `uniform float stars; varying float b; void main() { gl_FragColor = vec4(vec3(.85, .92, 1.) * stars * b, 1.); }`,
  }));
  points.frustumCulled = false;
  return points;
}

/** Everything that this object keeps on the graphics card. */
export function free(object: THREE.Object3D): void {
  object.traverse(o => {
    const mesh = o as THREE.Mesh;
    if (mesh.userData['shared']) return;   // others still show it
    mesh.geometry?.dispose();
    for (const m of [mesh.material ?? []].flat()) m.dispose();
  });
  object.removeFromParent();
}
