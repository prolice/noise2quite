import * as THREE from 'three';
import { MetarObservation } from '../../../core/models/metar.models';
import { SharedUniforms, geometry } from './glow';

export interface CloudLayer {
  /** Part of the sky, 0 to 1. */
  cover: number;
  /** Height above the airport (m). */
  base: number;
}
export interface Weather3d {
  clouds: CloudLayer[];
  /** Metres. Infinity when it is more than what is measured. */
  visibility: number;
  /** 0 to 1. */
  rain: number; snow: number;
  /** Metres per second, towards the east and the north. */
  wind: [number, number];
}

export const CLEAR: Weather3d = { clouds: [], visibility: Infinity, rain: 0, snow: 0, wind: [0, 0] };
const COVER: Record<string, number> = { FEW: .25, SCT: .45, BKN: .75, OVC: 1, VV: 1 };
const MILE = 1609.344, FOOT = 0.3048, KNOT = 0.514444;

/** What a weather report lets draw. */
export function readWeather(m: MetarObservation | null | undefined): Weather3d {
  if (!m) return CLEAR;
  const clouds = [...(m.clouds ?? '').matchAll(/\b(FEW|SCT|BKN|OVC|VV)(\d{3})/g)].map(([, kind, feet]) => ({ cover: COVER[kind], base: Math.max(30, +feet * 100 * FOOT) }));
  const falls  = (m.wxString ?? '').split(' ').filter(w => !w.startsWith('VC'));   // VC: around, not here
  const much   = (codes: RegExp) => Math.max(0, ...falls.filter(w => codes.test(w)).map(w => w.startsWith('-') ? .4 : w.startsWith('+') ? 1 : .7));
  const from   = ((m.wdir ?? 0) + 180) * Math.PI / 180, speed = m.wdirVariable ? 0 : (m.wspd ?? 0) * KNOT;
  return {
    clouds, rain: much(/RA|DZ|GR|GS/), snow: much(/SN|SG|PL/),
    visibility: m.visib == null || m.visibRaw?.endsWith('+') ? Infinity : m.visib * MILE,
    wind: [Math.sin(from) * speed, Math.cos(from) * speed],
  };
}

/** How thick the fog looks, 0 to 1: nothing from 8 km, everything under 300 m. */
export const haze = (visibility: number): number =>
  visibility >= 8000 ? 0 : Math.min(1, Math.log(8000 / Math.max(300, visibility)) / Math.log(8000 / 300));

const WIDE_M = 60_000, MAX_LAYERS = 3, SLICES = 3, FOG_SLICES = 4, DROPS = 1600, BOX_M = 90;

/** Clouds, fog and rain of the report. The report gives their height and amount, not their shape. */
export class WeatherLayer {
  private readonly group  = new THREE.Group();
  private readonly slices: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>[] = [];
  private readonly drops: THREE.LineSegments<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly noise  = cloudPicture();
  private readonly moved  = { value: new THREE.Vector2() };
  private readonly light  = { value: new THREE.Color('#ffffff') };
  private weather = CLEAR;
  private ceiling = 0;

  constructor(scene: THREE.Scene, shared: SharedUniforms) {
    const plane = new THREE.PlaneGeometry(WIDE_M, WIDE_M);
    for (let i = 0; i < MAX_LAYERS * SLICES + FOG_SLICES; i++) {
      const slice = new THREE.Mesh(plane, new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, side: THREE.DoubleSide,
        uniforms: { noise: { value: this.noise }, moved: this.moved, light: this.light, eye: shared.eye, cover: { value: 0 }, thick: { value: 0 }, seen: { value: 1e6 } },
        vertexShader: 'varying vec3 p; void main() { vec4 w = modelMatrix * vec4(position, 1.); p = w.xyz; gl_Position = projectionMatrix * w; }',
        fragmentShader: `
          uniform sampler2D noise; uniform vec2 moved; uniform vec3 light, eye; uniform float cover, thick, seen; varying vec3 p;
          void main() {
            vec2 q = (p.xy - moved) / 9000.;
            float n = texture2D(noise, q).r * .62 + texture2D(noise, q * 3.7 + .31).r * .27 + texture2D(noise, q * 13. + .7).r * .11;
            float d = distance(p, eye), a = smoothstep(1. - cover, 1.22 - cover, n) * thick;
            a *= seen < 1e5 ? 1. - exp(-d / seen) : 1.;                  // fog: thicker further away
            a *= smoothstep(${(WIDE_M / 2).toFixed(1)}, ${(WIDE_M / 4).toFixed(1)}, length(p.xy)) * smoothstep(0., 260., d);
            if (a < .004) discard;
            gl_FragColor = vec4(light * (.82 + .3 * n), a);
          }`,
      }));
      slice.frustumCulled = false;
      slice.visible = false;
      slice.renderOrder = 5;   // over the light trails, which are behind most of the time
      this.slices.push(slice);
      this.group.add(slice);
    }
    this.group.add(this.drops = rain(shared));
    this.drops.visible = false;
    scene.add(this.group);
  }

  show(weather: Weather3d, airport_m: number): void {
    this.weather = weather;
    this.ceiling = airport_m + Math.min(1500, ...weather.clouds.map(c => c.base));
    const fog = haze(weather.visibility);
    this.slices.forEach((s, i) => {
      const layer = weather.clouds[Math.floor(i / SLICES)], f = i - MAX_LAYERS * SLICES, u = s.material.uniforms;
      if (f >= 0) {
        s.visible = fog > 0;
        s.position.z = airport_m + 35 + f * 45;
        [u['cover'].value, u['thick'].value, u['seen'].value] = [1.1, fog * .5, Math.min(9e4, weather.visibility)];
      } else {
        s.visible = layer !== undefined;
        if (!layer) return;
        const k = i % SLICES;
        s.position.z = airport_m + layer.base + k * 45;
        [u['cover'].value, u['thick'].value, u['seen'].value] = [layer.cover * (1.05 - k * .12), .55, 1e6];
      }
    });
    const falling = Math.max(weather.rain, weather.snow);
    this.drops.visible = falling > 0;
    this.drops.geometry.setDrawRange(0, Math.round(DROPS * falling) * 2);
    const u = this.drops.material.uniforms;
    [u['speed'].value, u['long'].value, u['power'].value] = weather.snow > weather.rain ? [1.6, .14, .8] : [9, .9, .4];
    u['wind'].value.set(...weather.wind);
  }

  move(dt: number, eyeHeight: number, light: THREE.Color): void {
    if (!this.group.visible) return;
    this.moved.value.x += this.weather.wind[0] * dt;
    this.moved.value.y += this.weather.wind[1] * dt;
    this.light.value.copy(light);
    // The rain falls from the clouds, not above them.
    this.drops.visible = Math.max(this.weather.rain, this.weather.snow) > 0 && eyeHeight < this.ceiling;
    // From above, the ground must still be seen: it is what this map is for.
    this.slices.forEach((s, i) => {
      if (!s.visible || i >= MAX_LAYERS * SLICES) return;
      s.material.uniforms['thick'].value = eyeHeight > s.position.z ? .16 : .55;
    });
  }

  set visible(on: boolean) { this.group.visible = on; }

  dispose(): void {
    this.slices[0].geometry.dispose();
    this.slices.forEach(s => s.material.dispose());
    this.drops.geometry.dispose();
    this.drops.material.dispose();
    this.noise.dispose();
    this.group.removeFromParent();
  }
}

/** Drops in a box that goes with the eye. */
function rain(shared: SharedUniforms): THREE.LineSegments<THREE.BufferGeometry, THREE.ShaderMaterial> {
  const place: number[] = [], tail: number[] = [];
  for (let i = 0; i < DROPS; i++) {
    const p = [Math.random(), Math.random(), Math.random()];
    place.push(...p, ...p);
    tail.push(0, 1);
  }
  const drops = new THREE.LineSegments(geometry(place, null, { tail: [tail, 1] }), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { eye: shared.eye, clock: shared.clock, wind: { value: new THREE.Vector2() }, speed: { value: 9 }, long: { value: .9 }, power: { value: .4 } },
    vertexShader: `
      attribute float tail; uniform vec3 eye; uniform vec2 wind; uniform float clock, speed, long; varying float a;
      void main() {
        vec3 fall = vec3(wind, -speed), p = position * ${BOX_M.toFixed(1)} + fall * clock;
        vec3 q = mod(p - eye, ${BOX_M.toFixed(1)}) - ${(BOX_M / 2).toFixed(1)};
        a = smoothstep(${(BOX_M / 2).toFixed(1)}, 10., length(q)) * smoothstep(1.5, 5., length(q));
        gl_Position = projectionMatrix * vec4(eye + q - normalize(fall) * tail * long, 1.);
      }`,
    fragmentShader: 'uniform float power; varying float a; void main() { gl_FragColor = vec4(.82, .88, 1., a * power); }',
  }));
  drops.frustumCulled = false;
  drops.renderOrder = 6;
  return drops;
}

/** Soft random spots that repeat without a seam. */
export function cloudPicture(side = 256): THREE.DataTexture {
  let seed = 11;
  const next = () => (seed = seed * 16807 % 2147483647) / 2147483647, sum = new Float32Array(side * side);
  for (let cells = 4, power = .5; cells <= 64; cells *= 2, power /= 2) {
    const grid = Array.from({ length: cells * cells }, next), at = (x: number, y: number) => grid[y % cells * cells + x % cells];
    for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
      const [u, v] = [i / side * cells, j / side * cells], [x, y] = [Math.floor(u), Math.floor(v)], [a, b] = [u - x, v - y].map(k => k * k * (3 - 2 * k));
      sum[j * side + i] += power * ((at(x, y) * (1 - a) + at(x + 1, y) * a) * (1 - b) + (at(x, y + 1) * (1 - a) + at(x + 1, y + 1) * a) * b);
    }
  }
  // The same share of every value, so that "a quarter of the sky" covers a quarter of it.
  const order = Uint32Array.from(sum, (_, i) => i).sort((a, b) => sum[a] - sum[b]), bytes = new Uint8Array(side * side * 4);
  order.forEach((at, rank) => bytes.fill(rank / order.length * 256, at * 4, at * 4 + 4));
  const picture = new THREE.DataTexture(bytes, side, side);
  picture.wrapS = picture.wrapT = THREE.RepeatWrapping;
  picture.magFilter = THREE.LinearFilter;
  picture.minFilter = THREE.LinearMipmapLinearFilter;
  picture.generateMipmaps = true;
  picture.needsUpdate = true;
  return picture;
}
