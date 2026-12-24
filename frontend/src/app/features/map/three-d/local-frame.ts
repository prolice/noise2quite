const CIRCUMFERENCE_M = 2 * Math.PI * 6_371_008.8;   // the Earth of MapLibre

/** Position on the square of the web maps, 0 to 1 in both directions. */
export function mercator(lat: number, lon: number): [number, number] {
  return [(lon + 180) / 360, (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2];
}

/**
 * Metres east and north of a place. The whole 3D scene uses them: positions on the web maps have too
 * many figures for a graphics card.
 */
export class LocalFrame {
  readonly origin: [number, number];
  /** Size of a metre on the square of the web maps. */
  readonly metre: number;

  constructor(readonly lat: number, readonly lon: number) {
    this.origin = mercator(lat, lon);
    this.metre  = 1 / (CIRCUMFERENCE_M * Math.cos(lat * Math.PI / 180));
  }

  toLocal(lat: number, lon: number): [number, number] {
    const [x, y] = mercator(lat, lon);
    return [(x - this.origin[0]) / this.metre, (this.origin[1] - y) / this.metre];
  }

  /** Longitude, then latitude: the order of MapLibre. */
  toLngLat(x: number, y: number): [number, number] {
    const [u, v] = [this.origin[0] + x * this.metre, this.origin[1] - y * this.metre];
    return [u * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * v))) * 180 / Math.PI];
  }
}
