import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Listening, Station } from '../../../core/models/station.models';
import { BASEMAP_3D } from '../../map/three-d/basemap-3d';
import { exactly } from '../../map/three-d/glow';
import { LocalFrame, mercator } from '../../map/three-d/local-frame';
import { Flown, hears } from './station-figures';

export const SCENE_COLOURS = { heard: '#59d0ff', gained: '#ffb224', lost: '#ff6b8a', unheard: '#6b7c99' };
const RINGS = 14, SIDES = 72, TRAIL = 9, MOVING = 40;
/** A flight leaves every so many seconds, and goes so many times faster than in reality. */
const EVERY_S = 0.55, FASTER = 32;

/** What a station hears, over the real flights of a day. Metres around the station, z up; the ground is drawn flat. */
export class StationScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene  = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(42, 1, 10, 90_000);
  private readonly controls: OrbitControls;
  private readonly ground = new THREE.Group();
  private readonly signs  = new THREE.Group();
  private readonly shell  = this.surface(0.085, SCENE_COLOURS.heard);
  private readonly wires  = this.lines(0.34, SCENE_COLOURS.heard);
  private readonly ghost  = this.lines(0.42, '#ffffff');
  private readonly mast: THREE.Mesh;
  private readonly pulses: THREE.Mesh[] = [];
  private readonly tracks = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.5, depthWrite: false }));
  private readonly dots: THREE.Points;
  private readonly trails: THREE.LineSegments;
  private readonly beams: THREE.LineSegments;
  private readonly sizes: ResizeObserver;
  private readonly clock = new THREE.Clock();

  private flights: Flown[] = [];
  private present: Listening | null = null;
  private tried: Listening | null = null;
  /** The cone as it is drawn: it follows the one asked. */
  private drawn = { angle: 5, length: 0.5 };
  private frame = 0;
  private time = 0;
  private lastPulse = 0;
  private gone = false;

  /** @param tick The flight that has just left, a few times per second. */
  constructor(private readonly host: HTMLElement, private readonly still: boolean, private readonly pick: (id: string) => void, private readonly tick: (f: Flown | null) => void) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;   // every colour comes out as it is written
    this.renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    this.renderer.domElement.setAttribute('aria-hidden', 'true');
    host.append(this.renderer.domElement);
    this.scene.background = exactly('#050a18');
    this.scene.fog = new THREE.Fog(exactly('#050a18'), 16_000, 42_000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(-8_500, -11_500, 6_200);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    Object.assign(this.controls, { enableDamping: true, maxPolarAngle: 1.52, minDistance: 700, maxDistance: 30_000, autoRotate: !still, autoRotateSpeed: 0.45 });
    this.controls.target.set(0, 0, 1_300);
    this.controls.addEventListener('start', () => { this.controls.autoRotate = false; });

    this.mast = new THREE.Mesh(new THREE.SphereGeometry(70, 20, 14), new THREE.MeshBasicMaterial({ color: exactly('#ffffff') }));
    this.mast.position.z = 60;
    for (let i = 0; i < 4; i++) {
      const pulse = new THREE.Mesh(new THREE.RingGeometry(0.93, 1, 72), new THREE.MeshBasicMaterial({ color: exactly(SCENE_COLOURS.heard), transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }));
      pulse.position.z = 12; pulse.userData['age'] = 9;
      this.pulses.push(pulse);
    }
    this.dots   = new THREE.Points(this.buffer(MOVING), new THREE.PointsMaterial({ size: 11, sizeAttenuation: false, vertexColors: true, map: spot(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.trails = new THREE.LineSegments(this.buffer(MOVING * TRAIL * 2), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.beams  = new THREE.LineSegments(this.buffer(MOVING * 2), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending }));
    for (const o of [this.dots, this.trails, this.beams, this.tracks]) o.frustumCulled = false;
    this.scene.add(this.ground, this.signs, this.shell, this.wires, this.ghost, this.mast, ...this.pulses, this.tracks, this.dots, this.trails, this.beams);

    const canvas = this.renderer.domElement;
    let from = [0, 0];
    canvas.addEventListener('pointerdown', e => from = [e.clientX, e.clientY]);
    canvas.addEventListener('click', e => { if (Math.hypot(e.clientX - from[0], e.clientY - from[1]) < 5) this.clicked(e); });
    this.sizes = new ResizeObserver(() => this.resize());
    this.sizes.observe(host);
    this.resize();
    this.renderer.setAnimationLoop(() => this.draw());
  }

  /** Another station: the pictures of the ground and the signs around it. The names of `others` are what is written. */
  place(station: Station, others: Station[]): void {
    const local = new LocalFrame(station.lat, station.lon);
    empty(this.ground); empty(this.signs);
    this.photos(local, 12, 3, 0);
    this.photos(local, 14, 2, 4);
    for (const s of others) {
      const [x, y] = local.toLocal(s.lat, s.lon), here = s.id === station.id;
      if (Math.hypot(x, y) > 13_000) continue;
      const sign = new THREE.Sprite(new THREE.SpriteMaterial({ map: label(s.name, here), depthTest: false, transparent: true, sizeAttenuation: false }));
      sign.scale.set(...(here ? [0.075, 0.0281] : [0.052, 0.0195]) as [number, number], 1);
      sign.center.set(0.5, here ? -0.6 : -0.1);
      sign.position.set(x, y, 30);
      sign.renderOrder = here ? 3 : 2;
      sign.userData['id'] = s.id;
      this.signs.add(sign);
    }
    this.fly([]);
  }

  fly(flights: Flown[]): void {
    this.flights = flights;
    this.time = 0;
    const xyz: number[] = [];
    for (const f of flights) for (let i = 1; i < f.at.length; i++) {
      const [a, b] = [f.at[i - 1], f.at[i]];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 2_000) xyz.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    }
    this.tracks.geometry.dispose();
    this.tracks.geometry = new THREE.BufferGeometry();
    this.tracks.geometry.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
    this.tracks.geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(xyz.length), 3));
    this.colour();
  }

  listen(present: Listening, tried: Listening): void {
    this.present = present; this.tried = tried;
    this.ghost.visible = present.coneHalfAngleDeg !== tried.coneHalfAngleDeg || present.influenceRadiusKm !== tried.influenceRadiusKm;
    if (this.ghost.visible) this.wire(this.ghost, present.coneHalfAngleDeg, present.influenceRadiusKm);
    this.colour();
  }

  stop(): void {
    this.gone = true;
    this.renderer.setAnimationLoop(null);
    this.sizes.disconnect(); this.controls.dispose();
    empty(this.ground); empty(this.signs);
    this.scene.traverse(o => { const m = o as THREE.Mesh; m.geometry?.dispose(); (m.material as THREE.Material | undefined)?.dispose(); });
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  // ── Colours ───────────────────────────────────────────────────────────────

  private stateOf(x: number, y: number, z: number): keyof typeof SCENE_COLOURS {
    const now = !!this.present && hears(x, y, z, this.present), then = !!this.tried && hears(x, y, z, this.tried);
    return now && then ? 'heard' : then ? 'gained' : now ? 'lost' : 'unheard';
  }

  private colour(): void {
    const at = this.tracks.geometry.getAttribute('position'), to = this.tracks.geometry.getAttribute('color');
    if (!at || !this.tried) return;
    for (let i = 0; i < at.count; i += 2) {
      const state = this.stateOf((at.getX(i) + at.getX(i + 1)) / 2, (at.getY(i) + at.getY(i + 1)) / 2, (at.getZ(i) + at.getZ(i + 1)) / 2);
      const c = INK[state], k = state === 'unheard' ? 0.6 : state === 'heard' ? 0.85 : 1;
      for (const n of [i, i + 1]) to.setXYZ(n, c.r * k, c.g * k, c.b * k);
    }
    to.needsUpdate = true;
  }

  // ── Every image ───────────────────────────────────────────────────────────

  private draw(): void {
    if (this.gone) return;
    const dt = Math.min(0.1, this.clock.getDelta()), follow = this.still ? 1 : 1 - Math.exp(-dt * 7);
    if (this.tried) {
      const [angle, length] = [this.tried.coneHalfAngleDeg, this.tried.influenceRadiusKm];
      if (Math.abs(angle - this.drawn.angle) > 0.02 || Math.abs(length - this.drawn.length) > 0.002) {
        this.drawn = { angle: this.drawn.angle + (angle - this.drawn.angle) * follow, length: this.drawn.length + (length - this.drawn.length) * follow };
        this.shape(this.shell.geometry, this.drawn.angle, this.drawn.length);
        this.wire(this.wires, this.drawn.angle, this.drawn.length);
      }
    }
    if (!this.still) this.move(dt);
    this.controls.update(dt);
    this.renderer.render(this.scene, this.camera);
  }

  private move(dt: number): void {
    this.time += dt;
    const [spots, trails, beams] = [new Pen(this.dots), new Pen(this.trails), new Pen(this.beams)];
    const count = this.flights.length, round = count * EVERY_S + 12, now = count ? this.time % round : 0;
    let heard = false;
    const last = Math.min(count - 1, Math.floor(now / EVERY_S));
    for (let i = last; i >= 0 && i > last - MOVING; i--) {
      const f = this.flights[i].at, t = f[0][3] + (now - i * EVERY_S) * FASTER;
      if (t > f[f.length - 1][3]) continue;
      let n = 1;
      while (n < f.length - 1 && f[n][3] < t) n++;
      const [a, b] = [f[n - 1], f[n]], k = Math.max(0, Math.min(1, (t - a[3]) / Math.max(0.01, b[3] - a[3])));
      const p = [0, 1, 2].map(v => a[v] + (b[v] - a[v]) * k), state = this.stateOf(p[0], p[1], p[2]), c = INK[state];
      spots.add(p, c, state === 'unheard' ? 0.55 : 1);
      for (let j = 0, from = p; j < TRAIL && n - 1 - j >= 0; j++) {
        const to = f[n - 1 - j];
        trails.add(from, c, 1 - j / TRAIL); trails.add(to, c, 1 - (j + 1) / TRAIL);
        from = to;
      }
      if (state === 'heard' || state === 'gained') { heard = true; beams.add(p, c, 0.9); beams.add([0, 0, 60], c, 0.25); }
    }
    for (const pen of [spots, trails, beams]) pen.done();
    if (heard && this.time - this.lastPulse > 0.55) { this.lastPulse = this.time; this.pulses.reduce((a, b) => a.userData['age'] > b.userData['age'] ? a : b).userData['age'] = 0; }
    for (const pulse of this.pulses) {
      const age = pulse.userData['age'] += dt, k = Math.min(1, age / 1.8);
      pulse.scale.setScalar(80 + 1_500 * k);
      (pulse.material as THREE.MeshBasicMaterial).opacity = 0.75 * (1 - k);
    }
    this.mast.scale.setScalar(heard ? 1.35 : 1);
    if (Math.floor(this.time * 4) !== Math.floor((this.time - dt) * 4)) this.tick(count ? this.flights[last] : null);
  }

  private clicked(e: MouseEvent): void {
    const box = this.renderer.domElement.getBoundingClientRect(), ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((e.clientX - box.x) / box.width * 2 - 1, 1 - (e.clientY - box.y) / box.height * 2), this.camera);
    const id = ray.intersectObjects(this.signs.children)[0]?.object.userData['id'];
    if (id) this.pick(id);
  }

  private resize(): void {
    const [w, h] = [this.host.clientWidth, this.host.clientHeight];
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // ── Shapes ────────────────────────────────────────────────────────────────

  private surface(opacity: number, colour: string): THREE.Mesh {
    const shape = new THREE.BufferGeometry(), index: number[] = [];
    for (let r = 0; r < RINGS; r++) for (let s = 0; s < SIDES; s++) {
      const a = r * (SIDES + 1) + s, b = a + SIDES + 1;
      index.push(a, b, a + 1, b, b + 1, a + 1);
    }
    shape.setIndex(index);
    shape.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array((RINGS + 1) * (SIDES + 1) * 3), 3));
    const mesh = new THREE.Mesh(shape, new THREE.MeshBasicMaterial({ color: exactly(colour), transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }));
    mesh.frustumCulled = false;
    return mesh;
  }

  /** From the microphone along the side, then over the top: the part of a ball that is heard. */
  private profile(angle: number, lengthKm: number): [number, number][] {
    const half = angle * Math.PI / 180, length = lengthKm * 1000;
    return Array.from({ length: RINGS + 1 }, (_, r) => {
      if (r <= 2) return [Math.sin(half) * length * r / 2, Math.cos(half) * length * r / 2];
      const a = half * (1 - (r - 2) / (RINGS - 2));
      return [Math.sin(a) * length, Math.cos(a) * length];
    });
  }

  private shape(geometry: THREE.BufferGeometry, angle: number, lengthKm: number): void {
    const at = geometry.getAttribute('position');
    this.profile(angle, lengthKm).forEach(([flat, up], r) => {
      for (let s = 0; s <= SIDES; s++) { const a = s / SIDES * 2 * Math.PI; at.setXYZ(r * (SIDES + 1) + s, flat * Math.cos(a), flat * Math.sin(a), up + 5); }
    });
    at.needsUpdate = true;
  }

  private lines(opacity: number, colour: string): THREE.LineSegments {
    const l = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: exactly(colour), transparent: true, opacity, depthWrite: false }));
    l.frustumCulled = false;
    return l;
  }

  private wire(lines: THREE.LineSegments, angle: number, lengthKm: number): void {
    const xyz: number[] = [], side = this.profile(angle, lengthKm);
    const add = (flat: number, up: number, a: number) => xyz.push(flat * Math.cos(a), flat * Math.sin(a), up + 5);
    for (const r of [1, 2, 5, 8, 11]) for (let s = 0; s < SIDES; s++) for (const n of [s, s + 1]) add(...side[r], n / SIDES * 2 * Math.PI);
    for (let m = 0; m < 12; m++) for (let r = 1; r <= RINGS; r++) for (const n of [r - 1, r]) add(...side[n], m / 12 * 2 * Math.PI);
    const known = lines.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (known?.array.length === xyz.length) { known.set(xyz); known.needsUpdate = true; }
    else lines.geometry.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  }

  private photos(local: LocalFrame, zoom: number, around: number, up: number): void {
    const n = 2 ** zoom, [u, v] = mercator(local.lat, local.lon).map(p => Math.floor(p * n)), loader = new THREE.TextureLoader();
    for (let i = u - around; i <= u + around; i++) for (let j = v - around; j <= v + around; j++) {
      const side = 1 / n / local.metre, x = (( i + 0.5) / n - local.origin[0]) / local.metre, y = (local.origin[1] - (j + 0.5) / n) / local.metre;
      const tile = new THREE.Mesh(new THREE.PlaneGeometry(side, side), new THREE.MeshBasicMaterial({ color: exactly('#0b1530'), depthWrite: up === 0, polygonOffset: up > 0, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
      tile.position.set(x, y, up);
      if (up) tile.visible = false;
      this.ground.add(tile);
      loader.load(BASEMAP_3D.photos.replace('{z}', `${zoom}`).replace('{x}', `${i}`).replace('{y}', `${j}`), map => {
        if (!tile.parent) { map.dispose(); return; }
        map.anisotropy = 8;
        const m = tile.material as THREE.MeshBasicMaterial;
        m.map = map; m.color.setRGB(0.4, 0.44, 0.52); m.needsUpdate = true;   // dark, so that the light of the tracks is seen
        tile.visible = true;
      }, undefined, () => { /* the ground stays plain */ });
    }
  }

  private buffer(count: number): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    for (const name of ['position', 'color']) g.setAttribute(name, new THREE.Float32BufferAttribute(new Float32Array(count * 3), 3));
    g.setDrawRange(0, 0);
    return g;
  }
}

const INK = Object.fromEntries(Object.entries(SCENE_COLOURS).map(([k, c]) => [k, exactly(c)])) as Record<keyof typeof SCENE_COLOURS, THREE.Color>;

/** Writes points one after the other in a buffer that is already on the graphics card. */
class Pen {
  private n = 0;
  constructor(private readonly on: THREE.Points | THREE.LineSegments) {}
  add(p: number[], c: THREE.Color, k: number): void {
    this.on.geometry.getAttribute('position').setXYZ(this.n, p[0], p[1], p[2]);
    this.on.geometry.getAttribute('color').setXYZ(this.n++, c.r * k, c.g * k, c.b * k);
  }
  done(): void {
    this.on.geometry.setDrawRange(0, this.n);
    for (const name of ['position', 'color']) this.on.geometry.getAttribute(name).needsUpdate = true;
  }
}

function empty(group: THREE.Group): void {
  for (const o of [...group.children] as (THREE.Mesh | THREE.Sprite)[]) {
    group.remove(o);
    const m = o.material as THREE.MeshBasicMaterial;
    m.map?.dispose(); m.dispose();
    if (o instanceof THREE.Mesh) o.geometry.dispose();
  }
}

function drawing(w: number, h: number, draw: (pen: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  draw(canvas.getContext('2d')!);
  return new THREE.CanvasTexture(canvas);
}
const spot = () => drawing(64, 64, pen => {
  const g = pen.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, '#fff'); g.addColorStop(0.35, 'rgba(255,255,255,.85)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  pen.fillStyle = g; pen.fillRect(0, 0, 64, 64);
});
const label = (text: string, here: boolean) => drawing(256, 96, pen => {
  pen.fillStyle = here ? '#fff' : 'rgba(10,20,48,.78)';
  pen.beginPath(); pen.roundRect(28, 12, 200, 72, 36); pen.fill();
  pen.fillStyle = here ? '#14235a' : '#cfe2ff';
  pen.font = '700 44px system-ui, sans-serif'; pen.textAlign = 'center'; pen.textBaseline = 'middle';
  pen.fillText(text, 128, 50, 180);
});
