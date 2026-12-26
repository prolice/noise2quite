import { ReportMap, Sketch, sketch } from '../../../core/report/map-picture';
import { DrawnPass, drawNumbers, drawTracks } from '../../map/report/station-map';
import { LDEN_STEPS, stepOf } from '../nights/night-figures';

/** The two pictures of the airport report: the level of every station, and the loudest flights. Places are [lat, lon]. */
export interface AirportPlaces {
  /** Both ends of each runway. */
  runways: [[number, number], [number, number]][];
  stations: { id: string; lat: number; lon: number; lden: number | null }[];
}

/** Same colours as the console, light theme: one hue, from low to high. */
export const STEPS = ['#e6f0fd', '#b6d5f8', '#84b9f3', '#338ced', '#1b64be', '#0e3d7e'], STEP_NAMES = ['< 45', '45–50', '50–55', '55–60', '60–65', '≥ 65'];

export const placesOf = (d: AirportPlaces): [number, number][] => [...d.stations.map((s): [number, number] => [s.lat, s.lon]), ...d.runways.flat()];

type Point = [number, number];
function crosses(a: Point, b: Point, c: Point, d: Point): boolean {
  const side = (p: Point, q: Point, r: Point) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b);
}

/**
 * Where the name of each dot goes: around it, away from the other dots, from what is `kept` free and from the names
 * already placed, each joined to its dot by a line that crosses no other. Some stations are 500 m apart.
 * @returns The centre of each name.
 */
export function namePlaces(dots: readonly Point[], kept: readonly Point[], width: number, height: number, wide: number, tall: number): Point[] {
  const boxes: Point[] = [];
  dots.forEach((dot, i) => {
    let best: Point = [dot[0], dot[1] - 18], least = Infinity;
    for (let reach = 16; reach <= 96; reach += 8) for (let a = 0; a < 360; a += 15) {
      const cx = dot[0] + (reach + wide / 4) * Math.cos(a * Math.PI / 180), cy = dot[1] + reach * Math.sin(a * Math.PI / 180);
      if (cx < wide / 2 + 6 || cx > width - wide / 2 - 6 || cy < tall / 2 + 6 || cy > height - tall / 2 - 22) continue;
      const hits = [...dots, ...kept].filter(([x, y]) => Math.abs(x - cx) < wide / 2 + 7 && Math.abs(y - cy) < tall / 2 + 7).length
        + boxes.filter(([x, y]) => Math.abs(x - cx) < wide + 2 && Math.abs(y - cy) < tall + 2).length;
      // Lines that cross make a name look like that of its neighbour.
      const crossed = boxes.filter((b, k) => crosses(dot, [cx, cy], dots[k], b)).length, cost = hits * 100 + crossed * 40 + reach;
      if (cost < least) { least = cost; best = [cx, cy]; }
    }
    boxes.push(best);
  });
  return boxes;
}

function runways({ c, path }: Sketch, d: AirportPlaces): void {
  for (const way of d.runways) { path(way); c.lineWidth = 8; c.strokeStyle = 'rgba(255, 255, 255, .95)'; c.stroke(); path(way); c.lineWidth = 4.5; c.strokeStyle = '#334155'; c.stroke(); }
}

/** Every station with its Lden: the colour of its dot, and the figure beside its name. */
export async function drawLevelMap(d: AirportPlaces): Promise<ReportMap | null> {
  const map = await sketch(placesOf(d), 13, 9, 900, 470);
  if (!map) return null;
  const { c, at, width, height } = map, wide = 52, tall = 16;
  runways(map, d);
  const dots = d.stations.map(s => at([s.lat, s.lon])), along = d.runways.flatMap(([a, b]) => [0, 0.25, 0.5, 0.75, 1].map(t => at([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])));
  const names = namePlaces(dots, along, width, height, wide, tall);
  names.forEach(([x, y], i) => { c.beginPath(); c.moveTo(dots[i][0], dots[i][1]); c.lineTo(x, y); c.lineWidth = 1; c.strokeStyle = '#475569'; c.stroke(); });
  d.stations.forEach((s, i) => {
    const step = s.lden === null ? null : stepOf(s.lden, LDEN_STEPS), [x, y] = names[i];
    c.beginPath(); c.arc(dots[i][0], dots[i][1], 6, 0, 2 * Math.PI); c.fillStyle = step === null ? '#ffffff' : STEPS[step]; c.fill(); c.lineWidth = 1.4; c.strokeStyle = '#0f172a'; c.stroke();
    c.beginPath(); c.roundRect(x - wide / 2, y - tall / 2, wide, tall, 4); c.fillStyle = '#ffffff'; c.fill(); c.lineWidth = 0.8; c.strokeStyle = '#94a3b8'; c.stroke();
    c.textBaseline = 'middle'; c.fillStyle = '#0f172a';
    c.font = '500 10px sans-serif'; c.textAlign = 'left'; c.fillText(s.id, x - wide / 2 + 4, y + 1, wide - 24);
    c.font = '700 10.5px sans-serif'; c.textAlign = 'right'; c.fillText(s.lden === null ? '–' : s.lden.toFixed(0), x + wide / 2 - 4, y + 1);
  });
  return map.done();
}

/** The tracks of the loudest flights, each with its number in the table where it was the loudest. */
export async function drawFlightMap(d: AirportPlaces, passes: readonly DrawnPass[]): Promise<ReportMap | null> {
  if (!passes.length) return null;
  const map = await sketch([...placesOf(d), ...passes.map(p => p.loudest)], 13, 9);
  if (!map) return null;
  runways(map, d);
  drawTracks(map, passes);
  map.stations(d.stations);
  drawNumbers(map, passes);
  return map.done();
}
