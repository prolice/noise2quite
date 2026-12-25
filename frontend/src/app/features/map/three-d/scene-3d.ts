import type { CustomLayerInterface, CustomRenderMethodInput, Map as MapLibre } from 'maplibre-gl';
import * as THREE from 'three';
import { TrafficKind } from '../../../core/models/traffic.models';
import { TRAFFIC_KINDS } from '../components/map/traffic-icon';
import { aircraftModel, lengthOf } from './aircraft-model';
import { Airliners, airlinerOf } from './airliners';
import { liveryOf } from './liveries';
import type { Look } from './basemap-3d';
import { FlightPath } from './flight-path';
import { SharedUniforms, curtain, curtainGeometry, free, lamp, ribbon, ribbonGeometry, sharedUniforms, starField } from './glow';
import { Ground } from './ground';
import { LocalFrame } from './local-frame';

/** One aircraft where the scene must draw it. Metres around the airport, angles in radians. */
export interface Pose {
  icao24: string; kind: TrafficKind;
  /** ICAO type, such as B738; null when it is not known. */
  type: string | null; callsign: string | null;
  x: number; y: number; z: number;
  heading: number; pitch: number; bank: number;
  /** m/s; the climb too. */
  speed: number; climb: number;
  onGround: boolean;
  /** Height above the ground below (m). */
  height: number;
}

/** A line of light to show, with the time to show it at. */
export interface Trail { id: string; path: FlightPath; colour: string; utc: number; /** All of it, faint, whatever the time. */ whole?: boolean; }

export const TRAIL_S = 300;
/** Smaller than this on screen, an aircraft would be lost: it is drawn larger than it is. */
const SEEN_FROM_M = 1150;

interface Plane { model: THREE.Group; is: string; /** Drawn until the real shape is there. */ drawn: THREE.Object3D | null; strobe: ReturnType<typeof lamp>; landing: ReturnType<typeof lamp>; phase: number; }

/** What moves above the map: drawn by Three.js in the picture of MapLibre, with its depth, so that a hill hides what is behind it. */
export class Scene3d implements CustomLayerInterface {
  readonly id = 'traffic'; readonly type = 'custom'; readonly renderingMode = '3d';

  readonly scene  = new THREE.Scene();
  readonly shared: SharedUniforms = sharedUniforms();
  private readonly camera  = new THREE.Camera();
  private readonly ambient = new THREE.HemisphereLight('#dfe9ff', '#6a5a50', 1);
  private readonly sun     = new THREE.DirectionalLight('#ffffff', 2);
  private readonly planes  = new Map<string, Plane>();
  private readonly airliners = new Airliners();
  private readonly trails   = new PathLayer(this.scene, ribbonGeometry, ({ colour, whole }) =>
    ribbon(this.shared, { colour: new THREE.Color(colour).multiplyScalar(whole ? .45 : 1), life: whole ? 1e9 : TRAIL_S, width: 7 }));
  private readonly curtains = new PathLayer(this.scene, path => curtainGeometry(path, (x, y) => this.ground.at(x, y)), ({ colour }) =>
    curtain(new THREE.Color(colour), TRAIL_S, this.shared));
  /** Where the relief is. */
  ground = Ground.flat;
  private renderer?: THREE.WebGLRenderer;
  private map?: MapLibre;
  private toMap = new THREE.Matrix4();
  private readonly project = new THREE.Matrix4();
  private readonly point   = new THREE.Vector4();

  /** Called for each picture, once the point of view is known: for what follows it. */
  beforeDraw: () => void = () => undefined;
  /** Drawn larger when seen from afar. Not when the view follows one closely. */
  enlarge = 1;
  /** Aircraft that must not be drawn: the one that the view is in. */
  hidden: string | null = null;

  constructor() {
    this.sun.position.set(-.8, -.6, .5);
    this.ambient.position.set(0, 0, 1);   // the sky is above, and here z goes up
    this.scene.add(this.ambient, this.sun, starField(this.shared));
  }

  /** Another airport: the metres are counted from there. */
  setFrame(frame: LocalFrame): void {
    this.toMap = new THREE.Matrix4().makeTranslation(frame.origin[0], frame.origin[1], 0)
      .multiply(new THREE.Matrix4().makeScale(frame.metre, -frame.metre, frame.metre));
    this.clear();
  }

  setLook(look: Look): void {
    [this.sun.intensity, this.ambient.intensity] = [look.sun[0], look.ambient];
    this.sun.color.set(look.sun[1]);
    this.shared.glow.value  = look.glow;
    this.shared.stars.value = look.stars;
  }

  /** Degrees; the azimuth from the north. At night the light comes from high up, as the moon would give it. */
  lightFrom(azimuth: number, altitude: number): void {
    const a = azimuth * Math.PI / 180, up = Math.max(6, altitude) * Math.PI / 180;
    if (altitude < -6) this.sun.position.set(-.8, -.6, .5);
    else this.sun.position.set(Math.sin(a) * Math.cos(up), Math.cos(a) * Math.cos(up), Math.sin(up));
  }

  // ── MapLibre ────────────────────────────────────────────────────────────

  onAdd(map: MapLibre, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.map = map;
    this.renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl as WebGL2RenderingContext });
    this.renderer.autoClear = false;
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;   // the map shares the picture: nothing converts it at the end
  }

  render(gl: WebGLRenderingContext | WebGL2RenderingContext, input: CustomRenderMethodInput): void {
    this.project.fromArray(input.defaultProjectionData.mainMatrix as unknown as number[]).multiply(this.toMap);
    this.camera.projectionMatrix.copy(this.project);
    this.camera.projectionMatrixInverse.copy(this.project).invert();
    const eye = new THREE.Vector4(0, 0, 1, 0).applyMatrix4(this.camera.projectionMatrixInverse);
    this.shared.eye.value.set(eye.x / eye.w, eye.y / eye.w, eye.z / eye.w);
    this.shared.view.value.set(gl.drawingBufferWidth, gl.drawingBufferHeight);
    this.beforeDraw();
    this.renderer!.resetState();
    this.renderer!.render(this.scene, this.camera);
  }

  onRemove(): void {
    this.clear();
    free(this.scene);
    this.airliners.dispose();
    this.renderer?.dispose();
    this.renderer = undefined;
  }

  private clear(): void {
    for (const p of this.planes.values()) free(p.model);
    this.planes.clear();
    this.trails.show([]);
    this.curtains.show([]);
  }

  // ── What it shows ───────────────────────────────────────────────────────

  /** Where a place of the scene is on the page (pixels); null when it is behind the eye. */
  toPage(x: number, y: number, z: number): [number, number] | null {
    const p = this.point.set(x, y, z, 1).applyMatrix4(this.project), canvas = this.map?.getCanvas();
    if (p.w <= 0 || !canvas) return null;
    return [(p.x / p.w * .5 + .5) * canvas.clientWidth, (.5 - p.y / p.w * .5) * canvas.clientHeight];
  }

  distanceTo(p: { x: number; y: number; z: number }): number {
    const e = this.shared.eye.value;
    return Math.hypot(e.x - p.x, e.y - p.y, e.z - p.z);
  }

  showAircraft(poses: readonly Pose[]): void {
    const seen = new Set<string>(), clock = this.shared.clock.value;
    for (const p of poses) {
      seen.add(p.icao24);
      let plane = this.planes.get(p.icao24);
      if (plane && plane.is !== whatIs(p)) { free(plane.model); plane = undefined; }
      if (!plane) this.planes.set(p.icao24, plane = this.build(p));
      const { model } = plane, shape = plane.drawn && this.airliners.get(p.type, liveryOf(p.callsign, p.type));
      if (shape) {
        free(plane.drawn!);
        plane.drawn = null;
        model.add(shape);
      }
      // Like on the flat map, a small aircraft is drawn smaller than a large one, but not lost.
      const far = this.distanceTo(p) / SEEN_FROM_M * this.enlarge * (TRAFFIC_KINDS[p.kind].size / 42) * 38 / lengthOf(p.kind);
      model.scale.setScalar(Math.max(1.15, far));
      model.position.set(p.x, p.y, p.z);
      model.rotation.set(p.pitch, p.bank, -p.heading, 'ZXY');
      model.visible = p.icao24 !== this.hidden;
      plane.strobe.material.uniforms['power'].value  = (clock * 1.1 + plane.phase) % 1 < .09 ? 1.3 : 0;
      plane.landing.material.uniforms['power'].value = !p.onGround && p.height < 900 ? this.shared.glow.value : 0;
    }
    for (const [icao24, plane] of this.planes) if (!seen.has(icao24)) { free(plane.model); this.planes.delete(icao24); }
  }

  private build(p: Pose): Plane {
    const known = airlinerOf(p.type), kind = known ? 'NarrowBody' : p.kind, model = aircraftModel(kind, liveryOf(p.callsign, p.type));
    const half  = lengthOf(kind) / 2, end = (known?.length ?? half * 2) / 2, up = half * .2, drawn = model.children[0];
    const at = (colour: string, radius: number, x: number, y: number, z: number) => {
      const light = lamp(colour, radius, this.shared);
      light.position.set(x, y, z);
      model.add(light);
      return light;
    };
    const [x, y, z] = known?.tip ?? [half * .89, -half * .26, up];
    at('#ff3030', 9, -x, y, z);
    at('#35ff6a', 9, x, y, z);
    const strobe = at('#ffffff', 26, 0, -end, up), landing = at('#fff3d0', 34, 0, half * .63, up * .4);
    this.scene.add(model);
    return { model, is: whatIs(p), drawn, strobe, landing, phase: parseInt(p.icao24.slice(-2), 16) / 256 || 0 };
  }

  showTrails(trails: readonly Trail[]): void { this.trails.show(trails); }
  showCurtains(trails: readonly Trail[]): void { this.curtains.show(trails); }
}

/** A new model is needed when this changes. The type and the callsign may come late in Live. */
const whatIs = (p: Pose): string => `${p.kind} ${p.type} ${p.callsign?.slice(0, 4)}`;

/** One drawing for each path, kept from one picture to the next. */
class PathLayer {
  private readonly drawn = new Map<string, { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>; path: FlightPath; size: number; first: number }>();

  constructor(private readonly scene: THREE.Scene, private readonly shape: (path: FlightPath) => THREE.BufferGeometry,
              private readonly material: (trail: Trail) => THREE.ShaderMaterial) {}

  show(trails: readonly Trail[]): void {
    const seen = new Set<string>();
    for (const trail of trails) {
      const { id, path } = trail, [size, first] = [path.t.length, path.t[0]];
      seen.add(id);
      let d = this.drawn.get(id);
      if (d && d.path !== path) { free(d.mesh); d = undefined; }
      if (!d) {
        const mesh = new THREE.Mesh(this.shape(path), this.material(trail));
        mesh.frustumCulled = false;
        this.scene.add(mesh);
        this.drawn.set(id, d = { mesh, path, size, first });
      } else if (d.size !== size || d.first !== first) {   // in Live, the path grows
        d.mesh.geometry.dispose();
        d.mesh.geometry = this.shape(path);
        [d.size, d.first] = [size, first];
      }
      d.mesh.material.uniforms['now'].value = trail.whole ? 1e8 : trail.utc - path.start;
    }
    for (const [id, d] of this.drawn) if (!seen.has(id)) { free(d.mesh); this.drawn.delete(id); }
  }
}
