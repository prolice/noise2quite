import { InterpolatedAircraft } from '../../services/aircraft-interpolation.service';

const FEET = 3.28084;

/** A pressure altitude as a flight level: hundreds of feet above the standard pressure, on three figures. */
export const levelOf = (pressureFt: number): string => 'FL' + String(Math.max(0, Math.round(pressureFt / 100))).padStart(3, '0');

/** Its flight level. On the live map, where the pressure altitude is not known, the altitude above the sea stands for it. */
export function flightLevel(a: Pick<InterpolatedAircraft, 'baroAltitude' | 'pressureFt' | 'onGround'>): string {
  if (a.onGround) return 'GND';
  const ft = a.pressureFt ?? (a.baroAltitude === null ? null : a.baroAltitude * FEET);
  return ft === null ? 'FL---' : levelOf(ft);
}

export function labelLines(a: Pick<InterpolatedAircraft, 'callsign' | 'icao24' | 'baroAltitude' | 'pressureFt' | 'onGround' | 'heading'>): [string, string] {
  const heading = ((Math.round(a.heading) % 360) + 360) % 360;
  return [a.callsign?.trim() || a.icao24.toUpperCase(), `${flightLevel(a)} ${String(heading).padStart(3, '0')}°`];
}

export type LabelSide = 'right' | 'left' | 'below' | 'above';
const SIDES: LabelSide[] = ['right', 'left', 'below', 'above'];
/** Room for a label (px), about what a callsign of seven characters takes. */
const WIDTH = 60, HEIGHT = 24;

interface Placed { x: number; y: number; size: number; label: { side: LabelSide }; }

/** Left and top of the label of an aircraft, on this side of it. */
function corner({ x, y, size }: Placed, side: LabelSide): [number, number] {
  const half = size / 2;
  return side === 'right' ? [x + half, y - HEIGHT / 2] : side === 'left' ? [x - half - WIDTH, y - HEIGHT / 2]
    : side === 'below' ? [x - WIDTH / 2, y + half] : [x - WIDTH / 2, y - half - HEIGHT];
}

/**
 * Turns the labels around their aircraft so that they do not cover each other. A label stays where it
 * is as long as it is free. In a crowd they may still overlap: every aircraft keeps its label.
 */
export function placeLabels(aircraft: Placed[]): void {
  const taken: [number, number][] = [];
  for (const a of aircraft) {
    const free = [a.label.side, ...SIDES].find(side => {
      const [left, top] = corner(a, side);
      return !taken.some(([l, t]) => Math.abs(l - left) < WIDTH && Math.abs(t - top) < HEIGHT);
    });
    a.label.side = free ?? 'right';
    taken.push(corner(a, a.label.side));
  }
}

/**
 * The text beside an aircraft. It lives inside the marker, so it follows it for free, and it lets
 * the clicks through (style sheet): only the aircraft itself answers.
 */
export class AircraftLabel {
  private readonly element = document.createElement('div');
  private readonly name    = document.createElement('b');
  private readonly figures = document.createElement('span');

  /** Where it is around its aircraft. */
  get side(): LabelSide { return this.at; }
  set side(side: LabelSide) { if (side !== this.at) this.element.dataset['side'] = this.at = side; }
  private at: LabelSide = 'right';

  constructor() {
    this.element.className = 'aircraft-label';
    this.element.dataset['side'] = this.at;
    this.element.append(this.name, this.figures);
  }

  /** Called for every frame: the page changes only when the text does. */
  show(marker: HTMLElement | undefined, a: InterpolatedAircraft): void {
    const [name, figures] = labelLines(a);
    if (this.name.textContent !== name)       this.name.textContent = name;
    if (this.figures.textContent !== figures) this.figures.textContent = figures;
    // A new picture of the aircraft empties its marker.
    if (marker && this.element.parentElement !== marker) marker.append(this.element);
  }
}
