export type CameraId = 'free' | 'airport' | 'follow' | 'cockpit' | 'ground' | 'station';
export type Vec = [number, number, number];

/** Where the eye is, where it looks (metres around the airport), and how wide it sees (degrees). */
export interface Shot { eye: Vec; target: Vec; fov: number; }

/** What a camera can look at. */
export interface Subject { x: number; y: number; z: number; heading: number; pitch: number; onGround: boolean; }
export interface View {
  /** Seconds, on a clock that never stops, and since the last image. */
  now: number; dt: number;
  /** The aircraft followed. */
  plane: Subject | null;
  /** Where the person stands, and the aircraft to look at from there. */
  home: { x: number; y: number; z: number } | null;
  heard: { x: number; y: number; z: number } | null;
  ground: (x: number, y: number) => number;
}

/** The usual lens of the map. */
export const FOV = 36.87;
const CHANGE_S = 1.8, ARRIVAL_S = 7;
/** Above the houses and the trees, which would hide the sky. */
const STANDING_M = 22;

const mix  = (a: number, b: number, k: number) => a + (b - a) * k;
const mix3 = (a: Vec, b: Vec, k: number): Vec => [mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k)];
const soft = (k: number) => k * k * (3 - 2 * k);
/** Closer to `to` by the same share whatever the number of images per second. */
const near = (dt: number, speed: number) => 1 - Math.exp(-dt * speed);

/** Moves the eye. Nothing of the map in here: it only gives positions. */
export class CameraRig {
  id: CameraId = 'free';
  /** `still`: for people who asked their computer for less movement. */
  constructor(private readonly still = false) {}

  /** Around the whole traffic of a day, not only the runway. */
  wide = false;
  private from: Shot | null = null;
  private since = 0;
  private lasts = CHANGE_S;
  private last: Shot | null = null;
  private yaw = 0;
  private lift = 0.2;
  private far = 260;
  private behind: Vec | null = null;
  private towards: Vec | null = null;

  /** @param from Where the eye is now. */
  use(id: CameraId, from: Shot | null, now: number, arrival = false): void {
    this.id    = id;
    this.from  = this.still ? null : from;
    this.since = now;
    this.lasts = arrival ? ARRIVAL_S : CHANGE_S;
    this.yaw   = 0;
    this.lift  = id === 'ground' ? 0 : 0.2;
    this.far   = 260;
    this.restart();
  }

  /** Another aircraft, or a jump of the clock: goes straight there. */
  restart(): void { this.behind = this.towards = null; }

  /** Pixels of the mouse. False when this camera cannot be turned. */
  turn(dx: number, dy: number): boolean {
    if (this.id !== 'follow' && this.id !== 'ground') return false;
    const way = this.id === 'follow' ? 1 : -0.5;
    this.yaw += dx * 0.006 * way;
    this.lift = Math.max(this.id === 'follow' ? -0.15 : -0.6, Math.min(1.3, this.lift + dy * 0.004));
    return true;
  }

  /** False when this camera has no distance. */
  closer(wheel: number): boolean {
    if (this.id !== 'follow') return false;
    this.far = Math.max(70, Math.min(4000, this.far * Math.exp(wheel * 0.001)));
    return true;
  }

  /** Null when it has nothing to look at, or when the person moves the map. */
  shot(view: View): Shot | null {
    const goal = this.goal(view);
    if (!goal) return null;
    const k = this.from ? soft(Math.min(1, (view.now - this.since) / this.lasts)) : 1;
    if (k === 1) this.from = null;
    const shot = this.from ? { eye: mix3(this.from.eye, goal.eye, k), target: mix3(this.from.target, goal.target, k), fov: mix(this.from.fov, goal.fov, k) } : goal;
    shot.eye[2] = Math.max(shot.eye[2], view.ground(shot.eye[0], shot.eye[1]) + 7);
    return this.last = shot;
  }

  /** The last one given. */
  get current(): Shot | null { return this.last; }

  private goal(view: View): Shot | null {
    switch (this.id) {
      case 'airport': return this.airport(view);
      case 'follow':  return view.plane && this.follow(view, view.plane);
      case 'cockpit': return view.plane && this.cockpit(view, view.plane);
      case 'ground':  return view.home && this.fromGround(view, view.home);
      case 'station': return view.home && this.around(view, view.home);
      default:        return null;
    }
  }

  /** Slowly around a station, high enough to see where it is. */
  private around({ now }: View, home: { x: number; y: number; z: number }): Shot {
    const a = Math.PI + (this.still ? 0 : (now - this.since) * 0.09);
    return { eye: [home.x + Math.sin(a) * 1250, home.y + Math.cos(a) * 1250, home.z + 760], target: [home.x, home.y, home.z + 130], fov: FOV };
  }

  private airport({ now, ground }: View): Shot {
    const a = 1.1 + (this.still ? 0 : (now - this.since) * 0.035), up = ground(0, 0);
    if (this.wide) return { eye: [Math.sin(a) * 19000, Math.cos(a) * 19000, up + 9500], target: [0, 0, up + 300], fov: FOV };
    return { eye: [Math.sin(a) * 3300, Math.cos(a) * 3300, up + 960], target: [300, 0, up + 230], fov: FOV };
  }

  private follow({ dt, ground }: View, p: Subject): Shot {
    const a = p.heading + Math.PI + this.yaw, flat = Math.cos(this.lift) * this.far;
    const [x, y] = [Math.sin(a) * flat, Math.cos(a) * flat];
    const goal: Vec = [x, y, Math.max(p.z + Math.sin(this.lift) * this.far, ground(p.x + x, p.y + y) + 12) - p.z];
    this.behind = this.behind ? mix3(this.behind, goal, near(dt, 3)) : goal;
    return { eye: [p.x + this.behind[0], p.y + this.behind[1], p.z + this.behind[2]],
             target: [p.x + Math.sin(p.heading) * 25, p.y + Math.cos(p.heading) * 25, p.z + 8], fov: FOV };
  }

  private cockpit({ ground }: View, p: Subject): Shot {
    const [fx, fy] = [Math.sin(p.heading), Math.cos(p.heading)], down = p.onGround ? -0.03 : p.pitch - 0.09;
    const eye: Vec = [p.x + fx * 20, p.y + fy * 20, 0];
    eye[2] = Math.max(p.z + 3, ground(eye[0], eye[1]) + 7);
    return { eye, target: [eye[0] + fx * 900, eye[1] + fy * 900, eye[2] + Math.tan(down) * 900], fov: 52 };
  }

  private fromGround({ dt, heard }: View, home: { x: number; y: number; z: number }): Shot {
    // Nothing heard: over the airport.
    const goal: Vec = heard ? [heard.x, heard.y, heard.z] : [0, 0, home.z + 600];
    this.towards = this.towards ? mix3(this.towards, goal, near(dt, 2.5)) : goal;
    const eye: Vec = [home.x, home.y, home.z + STANDING_M], [dx, dy, dz] = this.towards.map((v, i) => v - eye[i]);
    const a  = Math.atan2(dx, dy) + this.yaw;
    // The aircraft in the upper part, the landscape below.
    const up = Math.max(0.06, Math.atan2(dz, Math.hypot(dx, dy) || 1) - 0.24) + this.lift;
    return { eye, target: [eye[0] + Math.sin(a) * Math.cos(up) * 900, eye[1] + Math.cos(a) * Math.cos(up) * 900, eye[2] + Math.sin(up) * 900], fov: 62 };
  }
}
