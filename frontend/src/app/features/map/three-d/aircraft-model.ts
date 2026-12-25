import * as THREE from 'three';
import { TrafficKind } from '../../../core/models/traffic.models';
import { exactly } from './glow';
import { Livery } from './liveries';

/** What the model of each kind looks like. The base is a jet of 38 m, nose towards +y, wheels at z = 0. */
interface Shape {
  /** Length (m). */
  length: number;
  engines?: 'wing' | 'four' | 'tail' | 'none';
  /** Straight wings above the body, with this number of propellers. */
  propellers?: number;
}
const SHAPES: Partial<Record<TrafficKind, Shape>> = {
  QuadJet: { length: 70, engines: 'four' }, WideBody: { length: 62 }, NarrowBody: { length: 38 }, Jet: { length: 38 },
  RegionalJet: { length: 32, engines: 'tail' }, BusinessJet: { length: 19, engines: 'tail' }, Fighter: { length: 15, engines: 'none' },
  QuadPropeller: { length: 30, propellers: 4 }, LargePropeller: { length: 27, propellers: 2 }, TwinPropeller: { length: 13, propellers: 2 },
  LightPropeller: { length: 8, propellers: 1 }, Glider: { length: 7, propellers: 0 },
};
const BASE_M = 38;
/** From the wheels to the middle of the body. */
const HIGH_M = 4;

type Point = [number, number];

/** A model at its real size, in the colours of its airline when they are known. */
export function aircraftModel(kind: TrafficKind, livery?: Livery | null): THREE.Group {
  const model = new THREE.Group(), body = new THREE.Group();
  const paint = (color: string) => new THREE.MeshStandardMaterial({ color: livery ? exactly(color) : color, roughness: .35, metalness: .15, side: THREE.DoubleSide });
  const white = paint(livery?.body ?? '#f4f7fb'), blue = paint(livery?.finTop ?? livery?.fin ?? '#1d4ed8');
  const wings = livery?.wings ? paint(livery.wings) : white, cowls = livery ? paint(livery.engines) : blue;
  const dark  = new THREE.MeshStandardMaterial({ color: '#1a2233', roughness: .3, side: THREE.DoubleSide });
  const disc  = new THREE.MeshStandardMaterial({ color: '#cbd5e1', transparent: true, opacity: .35, side: THREE.DoubleSide, depthWrite: false });
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material, x = 0, y = 0, z = 0) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.frustumCulled = false;
    body.add(mesh);
    return mesh;
  };
  const slab = (points: Point[], depth: number, material: THREE.Material, x = 0, y = 0, z = 0) =>
    add(new THREE.ExtrudeGeometry(new THREE.Shape(points.map(p => new THREE.Vector2(...p))), { depth, bevelEnabled: false }), material, x, y, z);
  const turned = (profile: Point[], material: THREE.Material) => add(new THREE.LatheGeometry(profile.map(p => new THREE.Vector2(...p)), 28), material);

  const shape = SHAPES[kind];
  if (shape) {
    const straight = shape.propellers !== undefined, wingZ = straight ? 1.7 : -.9;
    turned([[0, 19.5], [.7, 19], [1.35, 17.6], [1.85, 15.5], [2, 13], [2, -7], [1.7, -11], [1, -16], [.3, -19], [0, -19.2]], white);
    add(new THREE.SphereGeometry(1.5, 16, 8, 0, Math.PI * 2, 0, 1.1), dark, 0, 16.4, .75).scale.set(.95, 1.3, .7);
    const engine = (x: number, y: number, z: number) => {
      add(new THREE.CylinderGeometry(1.15, .8, 4.6, 20), cowls, x, y, z);
      add(new THREE.CircleGeometry(1, 20), dark, x, y + 2.32, z).rotation.x = -Math.PI / 2;
    };
    const propeller = (x: number, y: number, z: number) => { add(new THREE.CircleGeometry(3.1, 28), disc, x, y, z).rotation.x = -Math.PI / 2; };
    for (const s of [-1, 1]) {
      slab(straight ? [[s, 4.4], [s * 20, 3.2], [s * 20, .6], [s, .2]] : [[s * 1.5, 5.5], [s * 17, -4.5], [s * 17, -6.2], [s * 6, -2.6], [s * 1.5, -2.4]], .45, wings, 0, 0, wingZ);
      slab(straight ? [[s * .3, -15.4], [s * 7, -16], [s * 7, -18.2], [s * .3, -18.6]] : [[s * .6, -14], [s * 6.6, -17.6], [s * 6.6, -18.8], [s * .6, -17.6]], .25, white, 0, 0, straight ? 5.6 : .5);
      if (!straight) slab([[0, 0], [2.4, -1.4], [2.4, -2.4], [0, -1.9]], .2, blue, s * 17, -4.4, -.7).rotation.y = -Math.PI / 2;
      if (!straight && (shape.engines ?? 'wing') === 'wing') engine(s * 5.6, 3.6, -2.2);
      if (shape.engines === 'four') { engine(s * 5.6, 3.6, -2.2); engine(s * 11, .2, -2); }
      if (shape.engines === 'tail') engine(s * 2.9, -9.5, 1);
      if ((shape.propellers ?? 0) >= 2) for (const x of shape.propellers === 4 ? [6, 12] : [6]) {
        add(new THREE.CylinderGeometry(.75, .5, 5, 16), cowls, s * x, 4, wingZ - .3);
        propeller(s * x, 6.7, wingZ - .3);
      }
    }
    if (shape.propellers === 1) propeller(0, 19.7, 0);
    slab([[0, -11.5], [7.2, -17.2], [7.2, -19.4], [0, -17.6]], .3, blue, .15, 0, 1.2).rotation.y = -Math.PI / 2;
    body.scale.setScalar(shape.length / BASE_M);
  } else if (kind === 'Helicopter') {
    turned([[0, 5], [1, 4.4], [1.35, 2.6], [1.3, -.5], [.35, -3], [.22, -8], [0, -8.2]], white);
    add(new THREE.SphereGeometry(1.25, 16, 10), dark, 0, 3.1, .3);
    slab([[0, -6.8], [2, -8.2], [2, -9], [0, -8.2]], .15, blue).rotation.y = -Math.PI / 2;
    add(new THREE.CylinderGeometry(.16, .16, 1.2, 8).rotateX(Math.PI / 2), dark, 0, .8, 1.7);
    add(new THREE.CircleGeometry(6, 40), disc, 0, .8, 2.3);
    for (const s of [-1, 1]) add(new THREE.BoxGeometry(.14, 5, .14), dark, s * 1.1, .8, -2.1);
  } else if (kind === 'Balloon') {
    add(new THREE.SphereGeometry(9, 28, 20), new THREE.MeshStandardMaterial({ color: '#dc2626', roughness: .7 }), 0, 0, 16);
    add(new THREE.BoxGeometry(2, 2, 1.6), dark, 0, 0, 2);
  } else {   // vehicles and beacons
    add(new THREE.BoxGeometry(2.6, 7, 2), new THREE.MeshStandardMaterial({ color: kind === 'FireVehicle' ? '#dc2626' : '#facc15', roughness: .5 }));
    add(new THREE.BoxGeometry(2.4, 2, 1), dark, 0, 1.6, 1.4);
  }

  const long = (shape?.length ?? BASE_M) / BASE_M;
  body.position.z = kind === 'Helicopter' ? 2.2 : shape ? HIGH_M * long : 1.2;
  model.add(body);
  return model;
}

/** Real length (m), for the lights at its ends and the views that follow it. */
export const lengthOf = (kind: TrafficKind): number => SHAPES[kind]?.length ?? (kind === 'Balloon' ? 20 : kind === 'Helicopter' ? 13 : 7);
