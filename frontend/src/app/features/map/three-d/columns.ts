import * as THREE from 'three';
import { GLOW, SharedUniforms, exactly, free } from './glow';

/** Height of the column of a level (m). */
export const columnHeight = (level: number): number => Math.max(60, (level - 30) * 13);

/** A column of light above a station, as high as its level. */
export class LevelColumn {
  private readonly mesh: THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>;
  /** Now (m): it goes to its height softly. */
  height = 0;

  constructor(scene: THREE.Scene, shared: SharedUniforms, x: number, y: number, z: number) {
    this.mesh = new THREE.Mesh(new THREE.CylinderGeometry(15, 15, 1, 28, 1, true).rotateX(Math.PI / 2).translate(0, 0, .5), new THREE.ShaderMaterial({
      ...GLOW, uniforms: { colour: { value: new THREE.Color() }, clock: shared.clock },
      vertexShader: 'varying float h; void main() { h = position.z; gl_Position = projectionMatrix * modelMatrix * vec4(position, 1.); }',
      fragmentShader: `
        uniform vec3 colour; uniform float clock; varying float h;
        void main() { float w = .75 + .25 * sin(h * 34. - clock * 7.); gl_FragColor = vec4(colour * (1.15 - h * .85) * w * .8 + smoothstep(.97, 1., h) * .6, 1.); }`,
    }));
    this.mesh.position.set(x, y, z);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  /** @param level Null: not known, or nothing heard. */
  show(level: number | null, colour: string, visible: boolean, dt: number): void {
    this.height += ((level === null || !visible ? 0 : columnHeight(level)) - this.height) * (1 - Math.exp(-dt * 7));
    this.mesh.visible = visible && this.height > 8;
    this.mesh.scale.z = Math.max(1, this.height);
    if (level !== null) this.mesh.material.uniforms['colour'].value.copy(exactly(colour));
  }

  remove(): void { free(this.mesh); }
}
