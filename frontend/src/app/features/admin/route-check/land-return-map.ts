import { ReportMap, sketch } from '../../../core/report/map-picture';
import { LandReturn } from '../../../core/models/route-check.models';

export interface ReturnDot { lat: number; lon: number; status: LandReturn['status']; number: number | null }
const COLOUR: Record<LandReturn['status'], string> = { Above: '#1d6fd0', Below: '#c2410c', Unknown: '#64748b' };

/** The coast with a mark for each return: a dot, a ring when its altitude is not known, a triangle for a low one. Null when there is nothing to show or the browser cannot draw. */
export async function drawReturnMap(dots: readonly ReturnDot[]): Promise<ReportMap | null> {
  const map = await sketch(dots.map(d => [d.lat, d.lon] as [number, number]), 12, 8);
  if (!map) return null;
  const { c, at } = map, low = dots.filter(d => d.status === 'Below');
  for (const dot of dots) if (dot.status !== 'Below') {
    const [x, y] = at([dot.lat, dot.lon]), known = dot.status === 'Above';
    c.beginPath(); c.arc(x, y, known ? 4.5 : 4, 0, 2 * Math.PI);
    c.fillStyle = known ? COLOUR.Above : '#ffffff'; c.fill(); c.lineWidth = known ? 1.3 : 2; c.strokeStyle = known ? '#ffffff' : COLOUR.Unknown; c.stroke();
  }
  for (const dot of low) {
    const [x, y] = at([dot.lat, dot.lon]), r = 8;
    c.beginPath(); c.moveTo(x, y - r); c.lineTo(x + r, y + r * 0.75); c.lineTo(x - r, y + r * 0.75); c.closePath();
    c.fillStyle = COLOUR.Below; c.fill(); c.lineWidth = 1.5; c.strokeStyle = '#ffffff'; c.stroke();
  }
  // Beside its triangle, unless it would cover another number.
  c.font = '700 11px sans-serif'; c.textAlign = 'left'; c.textBaseline = 'middle';
  const written: [number, number][] = [];
  for (const dot of low) {
    const [x, y] = at([dot.lat, dot.lon]);
    if (written.some(([a, b]) => Math.abs(a - x) < 24 && Math.abs(b - y) < 12)) continue;
    written.push([x, y]);
    c.lineWidth = 3.5; c.strokeStyle = 'rgba(255, 255, 255, .95)'; c.strokeText(String(dot.number), x + 10, y); c.fillStyle = '#7c2d12'; c.fillText(String(dot.number), x + 10, y);
  }
  return map.done();
}
