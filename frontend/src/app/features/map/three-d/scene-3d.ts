import type { CustomLayerInterface, CustomRenderMethodInput, Map as MapLibre } from 'maplibre-gl';
import * as THREE from 'three';
import { TrafficKind } from '../../../core/models/traffic.models';
import { TRAFFIC_KINDS } from '../components/map/traffic-icon';
import { aircraftModel, lengthOf } from './aircraft-model';
import type { Look } from './basemap-3d';
import { FlightPath } from './flight-path';
import { RibbonOptions, SharedUniforms, free, lamp, ribbon, ribbonGeometry, sharedUniforms, starField } from './glow';
import { LocalFrame } from './local-frame';

/** One aircraft where the scene must draw it. Metres around the airport, angles in radians. */
export interface Pose {
  icao24: string; kind: TrafficKind;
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

interface Plane { model: THREE.Group; kind: TrafficKind; strobe: ReturnType<typeof lamp>; landing: ReturnType<typeof lamp>; phase: number; }

/** What moves above the map: drawn by Three.js in the picture of MapLibre, with its depth, so that a hill hides what is behind it. */
export class Scene3d implements CustomLayerInterface {
  readonly id = 'traffic'; readonly type = 'custom'; readonly renderingMode = '3d';

  readonly scene  = new THREE.Scene();
  readonly shared: SharedUniforms = sharedUniforms();
  private readonly camera  = new THREE.Camera();
  private readonly ambient = new THREE.HemisphereLight('#dfe9ff', '#6a5a50', 1);
  private readonly sun     = new THREE.DirectionalLight('#ffffff', 2);
  private readonly planes  = new Map<string, Plane>();
  private readonly trails  = new Map<string, { mesh: ReturnType<typeof ribbon>; path: FlightPath; points: number }>();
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
    this.renderer?.dispose();
    this.renderer = undefined;
  }

  private clear(): void {
    for (const p of this.planes.values()) free(p.model);
    for (const t of this.trails.values()) free(t.mesh);
    this.planes.clear();
    this.trails.clear();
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
      if (plane && plane.kind !== p.kind) { free(plane.model); plane = undefined; }
      if (!plane) this.planes.set(p.icao24, plane = this.build(p));
      const { model } = plane;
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
    const model = aircraftModel(p.kind), half = lengthOf(p.kind) / 2, up = half * .2;
    const at = (colour: string, radius: number, x: number, y: number, z: number) => {
      const light = lamp(colour, radius, this.shared);
      light.position.set(x, y, z);
      model.add(light);
      return light;
    };
    at('#ff3030', 9, -half * .89, -half * .26, up);
    at('#35ff6a', 9, half * .89, -half * .26, up);
    const strobe = at('#ffffff', 26, 0, -half, up), landing = at('#fff3d0', 34, 0, half * .63, up * .4);
    this.scene.add(model);
    return { model, kind: p.kind, strobe, landing, phase: parseInt(p.icao24.slice(-2), 16) / 256 || 0 };
  }

  showTrails(trails: readonly Trail[], options: Pick<RibbonOptions, 'width'> = { width: 7 }): void {
    const seen = new Set<string>();
    for (const { id, path, colour, utc, whole } of trails) {
      seen.add(id);
      let trail = this.trails.get(id);
      if (trail && trail.path !== path) { free(trail.mesh); trail = undefined; }
      if (!trail) {
        const mesh = ribbon(path.x, path.y, path.z, path.t, this.shared, { colour: new THREE.Color(colour).multiplyScalar(whole ? .45 : 1), life: whole ? 1e9 : TRAIL_S, ...options });
        this.scene.add(mesh);
        this.trails.set(id, trail = { mesh, path, points: path.t.length });
      } else if (trail.points !== path.t.length || path.t[0] !== trail.mesh.userData['first']) {
        // In Live, the path grows.
        trail.mesh.geometry.dispose();
        trail.mesh.geometry = ribbonGeometry(path.x, path.y, path.z, path.t);
        trail.points = path.t.length;
      }
      trail.mesh.userData['first'] = path.t[0];
      trail.mesh.material.uniforms['now'].value = whole ? 1e8 : utc - path.start;
    }
    for (const [id, trail] of this.trails) if (!seen.has(id)) { free(trail.mesh); this.trails.delete(id); }
  }
}
