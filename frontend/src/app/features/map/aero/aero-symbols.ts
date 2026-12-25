import { FixRole, NavaidKind } from '../../../core/models/aero.models';

/**
 * The signs of aeronautical charts (ICAO Annex 4, appendix 2), redrawn: a pilot knows them at once, and each kind of
 * beacon keeps its own shape. 24 × 24, drawn with the colour of the text around them.
 */
const HEX = '12,3.2 19.6,7.6 19.6,16.4 12,20.8 4.4,16.4 4.4,7.6';
const DOT = '<circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/>';
/** A circle made of dots: the NDB. */
const ring = (r: number, n: number) => Array.from({ length: n }, (_, i) => {
  const a = (i / n) * 2 * Math.PI;
  return `<circle cx="${(12 + r * Math.cos(a)).toFixed(2)}" cy="${(12 + r * Math.sin(a)).toFixed(2)}" r=".85" fill="currentColor" stroke="none"/>`;
}).join('');
/** Three blades around the middle: TACAN. */
const BLADES = [90, 210, 330].map(a => `<rect x="9.2" y="1.6" width="5.6" height="4.4" fill="currentColor" stroke="none" transform="rotate(${a - 90} 12 12)"/>`).join('');

const NAVAID: Record<NavaidKind, string> = {
  VOR:    `<polygon points="${HEX}"/>${DOT}`,
  VORDME: `<rect x="2.6" y="3.2" width="18.8" height="17.6" rx=".6"/><polygon points="${HEX}"/>${DOT}`,
  DME:    `<rect x="4" y="4.6" width="16" height="14.8" rx=".6"/>${DOT}`,
  TACAN:  `${BLADES}<polygon points="12,6.4 16.9,9.2 16.9,14.8 12,17.6 7.1,14.8 7.1,9.2"/>${DOT}`,
  VORTAC: `${BLADES}<polygon points="12,6.4 16.9,9.2 16.9,14.8 12,17.6 7.1,14.8 7.1,9.2" fill="currentColor" fill-opacity=".25"/>${DOT}`,
  NDB:    `${ring(9.6, 20)}${ring(6.4, 13)}<circle cx="12" cy="12" r="2.6"/>${DOT}`,
  LOC:    `<path d="M12 2.5 L12 21.5 M12 2.5 L17.5 8 M12 2.5 L6.5 8 M7 14 H17 M8.5 18 H15.5"/>`,
  GP:     `<path d="M4 18 L20 7 M4 18 H20" /><path d="M14.5 18 A10 10 0 0 0 12.6 12.2" stroke-dasharray="1.6 1.6"/>`,
  MARKER: `<ellipse cx="12" cy="12" rx="4.4" ry="9.2" fill="currentColor" fill-opacity=".22"/>${DOT}`,
};

const FIX: Record<FixRole | 'flyover', string> = {
  // Four points curved in: a waypoint of area navigation.
  waypoint: `<path d="M12 2.6 Q13.4 10.6 21.4 12 Q13.4 13.4 12 21.4 Q10.6 13.4 2.6 12 Q10.6 10.6 12 2.6 Z" fill="currentColor" fill-opacity=".9"/>`,
  flyover:  `<circle cx="12" cy="12" r="9.6"/><path d="M12 4 Q13.2 10.8 20 12 Q13.2 13.2 12 20 Q10.8 13.2 4 12 Q10.8 10.8 12 4 Z" fill="currentColor"/>`,
  iaf:      `<polygon points="12,3.4 21,19.4 3,19.4" fill="currentColor"/>`,
  if:       `<polygon points="12,3.4 21,19.4 3,19.4"/>`,
  faf:      `<path d="M12 3 L14.3 9.7 21 12 14.3 14.3 12 21 9.7 14.3 3 12 9.7 9.7 Z" fill="currentColor"/>`,
  hold:     `<rect x="3" y="7" width="18" height="10" rx="5"/><path d="M13 4.6 L16.6 7 13 9.4" fill="none"/>`,
};

const svg = (inner: string, size: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${inner}</svg>`;

export const navaidSymbol = (kind: NavaidKind, size = 24): string => svg(NAVAID[kind], size);
export const fixSymbol = (role: FixRole = 'waypoint', flyOver = false, size = 16): string => svg(FIX[flyOver && role === 'waypoint' ? 'flyover' : role], size);

/** How each kind is said in full. English: the words of the charts. */
export const NAVAID_NAMES: Record<NavaidKind, string> = {
  VOR: 'VOR', VORDME: 'VOR/DME', DME: 'DME', TACAN: 'TACAN', VORTAC: 'VORTAC', NDB: 'NDB', LOC: 'ILS localizer', GP: 'ILS glide path', MARKER: 'Marker',
};
