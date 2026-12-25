import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { exactly } from './glow';
import { Livery, PLAIN } from './liveries';

/** Models of amvlab, CC BY 4.0: see public/aircraft/README.md. */
export const MODELS_CREDIT = 'Aircraft: <a href="https://github.com/amvlab/aircraft-models" target="_blank" rel="noopener">amvlab</a> (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>, changed)';

type File = 'b737' | 'a320';
/** Real lengths (m), by ICAO type. */
const LENGTHS: Record<File, Record<string, number>> = {
  b737: { B733: 33.4, B734: 36.4, B735: 31, B736: 31.2, B737: 33.6, B738: 39.5, B739: 42.1, B37M: 35.6, B38M: 39.5, B39M: 42.2, B3XM: 43.8 },
  a320: { A318: 31.4, A319: 33.8, A320: 37.6, A321: 44.5, A19N: 33.8, A20N: 37.6, A21N: 44.5 },
};

/** Where the ends of the wings are (m): to the side, forward, up. */
const TIPS: Record<File, [number, number, number]> = { b737: [17.2, -5.4, 4.1], a320: [17.1, -3.2, 4.2] };

/** The model for this ICAO type and its real size; null when there is none. */
export function airlinerOf(type: string | null | undefined): { file: File; length: number; tip: [number, number, number] } | null {
  for (const file of ['b737', 'a320'] as const) {
    const length = LENGTHS[file][type?.toUpperCase() ?? ''];
    if (length) return { file, length, tip: TIPS[file] };
  }
  return null;
}

/** Numbers of the parts in the files. */
const [BODY, WING, TAILPLANE, FIN, ENGINE] = [0, 1, 2, 3, 4];

/** Longer or shorter as the real ones are: by the cabin, before and behind the wings. The nose, the wings and the tail keep their shape. */
export function lengthened(from: THREE.BufferGeometry, length: number): THREE.BufferGeometry {
  const geometry = from.clone(), at = geometry.getAttribute('position'), part = geometry.getAttribute('part');
  const half = length / 2, was = (geometry.boundingBox ?? bounds(geometry)).max.y, more = half - was;
  for (let i = 0; i < at.count; i++) {
    if (part.getX(i) !== BODY && part.getX(i) !== FIN && part.getX(i) !== TAILPLANE) continue;
    const y = at.getY(i);
    // From the wings (6 m) to where the cabin ends, 6 m before the end of the aircraft.
    at.setY(i, y + Math.sign(y) * more * Math.min(1, Math.max(0, (Math.abs(y) - 6) / (was - 12))));
  }
  geometry.computeBoundingBox();
  return geometry;
}
function bounds(g: THREE.BufferGeometry): THREE.Box3 { g.computeBoundingBox(); return g.boundingBox!; }

/** The colours in the order of the shader, and where one stops. */
export function paintOf(livery: Livery): { colours: THREE.Color[]; cuts: THREE.Vector4 } {
  const { body, belly, rear, cone, fin, finTop, engines, winglets, wings } = livery;
  return {
    colours: [body, belly?.colour ?? body, belly?.line ?? body, rear?.colour ?? body, cone?.colour ?? body, fin, finTop ?? fin, engines, winglets, wings ?? '#ffffff'].map(exactly),
    cuts: new THREE.Vector4(belly?.upTo ?? -1, rear?.from ?? -9, cone?.from ?? -9, 0),
  };
}

function painted(picture: THREE.Texture, geometry: THREE.BufferGeometry, livery: Livery): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ map: picture, roughness: .4, metalness: .05, side: THREE.DoubleSide });
  const { colours, cuts } = paintOf(livery), part = geometry.getAttribute('part'), at = geometry.getAttribute('position');
  let [low, high] = [Infinity, -Infinity];
  for (let i = 0; i < at.count; i++) if (part.getX(i) === BODY) { low = Math.min(low, at.getZ(i)); high = Math.max(high, at.getZ(i)); }
  const size = new THREE.Vector4(geometry.boundingBox!.max.y, low, high, geometry.boundingBox!.max.z);
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, { colours: { value: colours }, cuts: { value: cuts }, size: { value: size } });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float part; varying float piece; varying vec3 place;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\npiece = part; place = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying float piece; varying vec3 place; uniform vec3 colours[10]; uniform vec4 cuts, size;
        vec3 paint() {
          float y = place.y / size.x, z = (place.z - size.y) / (size.z - size.y);   // -1 to 1 along the body, 0 to 1 up
          if (piece < ${BODY}.5) {
            float edge = cuts.x * smoothstep(1., .72, y);   // the chin stays clear
            vec3 c = z < edge ? colours[1] : z < edge + .045 ? colours[2] : colours[0];
            float slant = y - (z - .5) * .06;
            return slant < cuts.z ? colours[4] : slant < cuts.y ? colours[3] : c;
          }
          if (piece < ${WING}.5) return abs(place.x) > 16.7 ? colours[8] : colours[9];
          if (piece < ${TAILPLANE}.5) return colours[9];
          if (piece < ${FIN}.5) return (place.z - size.z) / (size.w - size.z) + (y + .82) * 2.2 > .42 ? colours[6] : colours[5];
          return piece < ${ENGINE}.5 ? colours[7] : vec3(1.);
        }`)
      .replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.rgb *= paint();');
  };
  return material;
}

/** Real shapes of the airliners, read once each, when the first one is shown. */
export class Airliners {
  private readonly files  = new Map<File, { geometry: THREE.BufferGeometry; picture: THREE.Texture } | 'asked' | 'failed'>();
  private readonly shapes = new Map<string, THREE.BufferGeometry>();
  private readonly paints = new Map<string, THREE.Material>();
  private readonly loader = new GLTFLoader();
  private closed = false;

  /** Null until the file is there, or when there is no model for this type: another one is drawn meanwhile. */
  get(type: string | null, livery: Livery | null): THREE.Mesh | null {
    const model = airlinerOf(type);
    if (!model) return null;
    const file = this.files.get(model.file);
    if (!file) this.read(model.file);
    if (!file || file === 'asked' || file === 'failed') return null;
    const size = `${model.file} ${model.length}`, look = `${size} ${JSON.stringify(livery)}`;
    let shape = this.shapes.get(size), paint = this.paints.get(look);
    if (!shape) this.shapes.set(size, shape = lengthened(file.geometry, model.length));
    if (!paint) this.paints.set(look, paint = painted(file.picture, shape, livery ?? PLAIN));
    const mesh = new THREE.Mesh(shape, paint);
    mesh.frustumCulled = false;
    mesh.userData['shared'] = true;
    return mesh;
  }

  private read(name: File): void {
    this.files.set(name, 'asked');
    this.loader.loadAsync(`aircraft/${name}.glb`).then(({ scene }) => {
      const mesh = scene.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>, { geometry } = mesh, picture = mesh.material.map!;
      geometry.setAttribute('part', geometry.getAttribute('_part'));
      geometry.deleteAttribute('_part');
      geometry.computeBoundingBox();
      picture.colorSpace = THREE.NoColorSpace;   // like the rest of the scene: nothing converts the colours at the end
      picture.anisotropy = 4;
      mesh.material.dispose();
      if (this.closed) { geometry.dispose(); picture.dispose(); } else this.files.set(name, { geometry, picture });
    }, (error: unknown) => {
      this.files.set(name, 'failed');            // the drawn model stays
      console.warn(`Aircraft model ${name} not read`, error);
    });
  }

  dispose(): void {
    this.closed = true;
    for (const s of [...this.shapes.values(), ...this.paints.values()]) s.dispose();
    for (const f of this.files.values()) if (typeof f !== 'string') { f.geometry.dispose(); f.picture.dispose(); }
    this.files.clear(); this.shapes.clear(); this.paints.clear();
  }
}
