import * as THREE from 'three';
import { Observable, Subscription } from 'rxjs';
import { FootprintProfileDto } from '../../../core/models/footprint.models';
import { FOOTPRINT_COLOURS } from '../services/noise-footprint-layer.service';
import { SharedUniforms, free, geometry } from './glow';
import { GROUND_CELLS, GROUND_M, Ground } from './ground';

/** An aircraft that makes noise on the ground. */
export interface NoiseSource { icao24: string; x: number; y: number; heading: number; altitudeFt: number; }

/** Aircraft drawn together, the closest first. */
export const MAX_SOURCES = 6;
/** The server allows 120 costly requests per minute, and the levels need some too. */
const EVERY_MS = 1000;
/** Asked again from this change of altitude (feet), and hidden from this one: it would be wrong. */
const NEW_FT = 300, WRONG_FT = 1200;
/** In a replay, a profile does not serve longer (seconds). */
const NEW_S = 180;
const THRESHOLDS = [40, 50, 60, 70];
const DIRECTIONS = 180;

interface Known { profile: FootprintProfileDto | null; altitudeFt: number; utc: number; }

/** Asks the server for the footprints, one at a time: nothing is computed here. */
export class Footprints {
  private readonly known = new Map<string, Known>();
  private request: Subscription | null = null;
  private askedMs = -Infinity;

  constructor(private readonly ask: (source: NoiseSource, utc: number) => Observable<FootprintProfileDto>) {}

  /** Those that can be drawn now. `sources`: the most important first. */
  of(sources: readonly NoiseSource[], utc: number, nowMs: number): { source: NoiseSource; profile: FootprintProfileDto }[] {
    const wanted = sources.slice(0, MAX_SOURCES);
    const change = (s: NoiseSource) => {
      const k = this.known.get(s.icao24);
      return !k ? Infinity : Math.max(Math.abs(s.altitudeFt - k.altitudeFt) / NEW_FT, Math.abs(utc - k.utc) / NEW_S);
    };
    const next = wanted.filter(s => change(s) >= 1).sort((a, b) => change(b) - change(a))[0];
    if (next && !this.request && nowMs - this.askedMs >= EVERY_MS) this.load(next, utc, nowMs);
    return wanted.flatMap(source => {
      const k = this.known.get(source.icao24);
      return k?.profile && Math.abs(source.altitudeFt - k.altitudeFt) < WRONG_FT && Math.abs(utc - k.utc) < NEW_S * 2 ? [{ source, profile: k.profile }] : [];
    });
  }

  /** Another airport or mode. */
  clear(): void {
    this.request?.unsubscribe();
    this.request = null;
    this.known.clear();
  }

  private load(source: NoiseSource, utc: number, nowMs: number): void {
    this.askedMs = nowMs;
    const keep = (profile: FootprintProfileDto | null) => {
      this.request = null;
      this.known.set(source.icao24, { profile, altitudeFt: source.altitudeFt, utc });
      if (this.known.size > 60) this.known.delete(this.known.keys().next().value!);
    };
    const request = this.request = new Subscription();
    // Without an answer it is asked again when the aircraft has moved, not at once.
    request.add(this.ask(source, utc).subscribe({ next: keep, error: () => keep(null) }));
  }
}

/** The four radii (m) in one direction, for the graphics card: from the nose, clockwise. */
export function radiiOf(profile: FootprintProfileDto): Float32Array {
  const out = new Float32Array(DIRECTIONS * 4);
  for (let i = 0; i < DIRECTIONS; i++) THRESHOLDS.forEach((level, k) => {
    const radii = profile.radiiMetersByThresh[profile.thresholdsDb.indexOf(level)];
    out[i * 4 + k] = radii?.[Math.round(i * 360 / DIRECTIONS / profile.azimuthStepDeg) % radii.length] ?? 0;
  });
  return out;
}

/**
 * The footprints laid on the relief. Between two thresholds of the server the colour goes from one to
 * the other; where two footprints meet, the louder one is shown.
 */
export class NoiseCarpet {
  private readonly radii   = new THREE.DataTexture(new Float32Array(DIRECTIONS * MAX_SOURCES * 4), DIRECTIONS, MAX_SOURCES, THREE.RGBAFormat, THREE.FloatType);
  /** x, y, heading, and 1 when it is used. */
  private readonly sources = Array.from({ length: MAX_SOURCES }, () => new THREE.Vector4());
  private readonly drawn: (FootprintProfileDto | null)[] = Array(MAX_SOURCES).fill(null);
  private readonly material: THREE.ShaderMaterial;
  private mesh?: THREE.Mesh;

  constructor(private readonly scene: THREE.Scene, shared: SharedUniforms) {
    this.material = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { radii: { value: this.radii }, source: { value: this.sources }, clock: shared.clock, colours: { value: FOOTPRINT_COLOURS.map(c => new THREE.Color(c)) } },
      vertexShader: 'varying vec3 p; void main() { p = position; gl_Position = projectionMatrix * vec4(position, 1.); }',
      fragmentShader: `
        uniform sampler2D radii; uniform vec4 source[${MAX_SOURCES}]; uniform vec3 colours[5]; uniform float clock; varying vec3 p;
        float between(float d, float outer, float inner) { return clamp(log(outer / d) / log(outer / max(inner, 1.) + 1e-4), 0., 1.); }
        void main() {
          float level = 0., wave = 0.;
          for (int i = 0; i < ${MAX_SOURCES}; i++) {
            if (source[i].w < .5) continue;
            vec2 d2 = p.xy - source[i].xy; float d = max(1., length(d2));
            float a = mod((atan(d2.x, d2.y) - source[i].z) / 6.2831853 + 2., 1.) * ${DIRECTIONS}.;
            int n = int(floor(a));
            vec4 r = mix(texelFetch(radii, ivec2(n % ${DIRECTIONS}, i), 0), texelFetch(radii, ivec2((n + 1) % ${DIRECTIONS}, i), 0), fract(a));
            if (d > r.x) continue;
            float l = d > r.y ? 40. + 10. * between(d, r.x, r.y) : d > r.z ? 50. + 10. * between(d, r.y, r.z) : d > r.w ? 60. + 10. * between(d, r.z, r.w) : 70.;
            if (l > level) { level = l; wave = pow(.5 + .5 * sin(d * .021 - clock * 5.), 5.); }
          }
          if (level < 40.) discard;
          float s = (level - 40.) / 10.; int k = int(min(s, 3.)); vec3 c = mix(colours[k], colours[k + 1], clamp(s - float(k), 0., 1.));
          float line = level < 69.99 ? 1. - smoothstep(0., 1.4, abs(fract(s + .5) - .5) * 10. / max(fwidth(level), 1e-4)) : 0.;
          gl_FragColor = vec4(c * (1. + wave * .4), clamp((.16 + .1 * s) * (.75 + wave * .5) + line * .45, 0., .8));
        }`,
    });
  }

  /** Follows the relief of another place. */
  setGround(ground: Ground): void {
    if (this.mesh) { this.mesh.geometry.dispose(); this.mesh.removeFromParent(); }
    const place: number[] = [], faces: number[] = [], wide = GROUND_CELLS + 1;
    for (let j = 0; j < wide; j++) for (let i = 0; i < wide; i++) {
      const x = (i / GROUND_CELLS - 0.5) * GROUND_M, y = (j / GROUND_CELLS - 0.5) * GROUND_M;
      place.push(x, y, ground.at(x, y) + ABOVE_M);
      if (i < GROUND_CELLS && j < GROUND_CELLS) { const q = j * wide + i; faces.push(q, q + 1, q + wide, q + 1, q + wide + 1, q + wide); }
    }
    this.mesh = new THREE.Mesh(geometry(place, faces, {}), this.material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  show(footprints: readonly { source: NoiseSource; profile: FootprintProfileDto }[]): void {
    if (this.mesh) this.mesh.visible = footprints.length > 0;
    this.sources.forEach((s, i) => {
      const f = footprints[i];
      if (!f) { s.w = 0; return; }
      s.set(f.source.x, f.source.y, f.source.heading, 1);
      if (this.drawn[i] === f.profile) return;
      this.drawn[i] = f.profile;
      (this.radii.image.data as Float32Array).set(radiiOf(f.profile), i * DIRECTIONS * 4);
      this.radii.needsUpdate = true;
    });
  }

  dispose(): void { if (this.mesh) free(this.mesh); this.material.dispose(); this.radii.dispose(); }
}
/** The map draws the relief with less detail far away: a little higher, or it would show through. */
const ABOVE_M = 14;
