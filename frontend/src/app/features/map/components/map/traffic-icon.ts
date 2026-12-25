import { tr } from '../../../../core/i18n/i18n';
import * as L from 'leaflet';
import { TrafficKind } from '../../../../core/models/traffic.models';

/** How each kind is called, its sign in lists and titles, and its size on the map (px). */
export const TRAFFIC_KINDS: Record<TrafficKind, { label: string; sign: string; size: number }> = {
  Jet:            { label: tr('Aircraft'),              sign: '✈',  size: 42 },
  QuadJet:        { label: tr('Four-engine jet'),       sign: '✈',  size: 60 },
  WideBody:       { label: tr('Wide-body jet'),         sign: '✈',  size: 54 },
  NarrowBody:     { label: tr('Narrow-body jet'),       sign: '✈',  size: 42 },
  RegionalJet:    { label: tr('Regional jet'),          sign: '✈',  size: 36 },
  BusinessJet:    { label: tr('Business jet'),          sign: '✈',  size: 32 },
  Fighter:        { label: tr('Fighter or jet trainer'), sign: '✈', size: 30 },
  QuadPropeller:  { label: tr('Four-engine propeller'), sign: '🛩', size: 48 },
  LargePropeller: { label: tr('Large propeller'),       sign: '🛩', size: 40 },
  TwinPropeller:  { label: tr('Twin propeller'),        sign: '🛩', size: 34 },
  LightPropeller: { label: tr('Light propeller'),       sign: '🛩', size: 30 },
  Helicopter:     { label: tr('Helicopter'),            sign: '🚁', size: 38 },
  Glider:         { label: tr('Glider'),                sign: '🪂', size: 38 },
  Balloon:        { label: tr('Balloon'),               sign: '🎈', size: 38 },
  FireVehicle:    { label: tr('Fire vehicle'),          sign: '🚒', size: 44 },
  BirdControl:    { label: tr('Bird control'),          sign: '🐦', size: 44 },
  ServiceVehicle: { label: tr('Airport vehicle'),       sign: '🚙', size: 44 },
  Beacon:         { label: tr('Fixed beacon'),          sign: '📡', size: 44 },
};

/** False for airport vehicles and beacons: no photo, no route, no noise. */
export const isAircraft = (kind: TrafficKind): boolean =>
  !['FireVehicle', 'BirdControl', 'ServiceVehicle', 'Beacon'].includes(kind);

/** Marker of the map: seen from above, nose towards the heading. */
export function buildTrafficIcon(kind: TrafficKind, headingDeg: number, onGround: boolean): L.DivIcon {
  const { size } = TRAFFIC_KINDS[kind];
  return L.divIcon({
    className:   '',
    html:        `<div class="aircraft-icon" data-kind="${kind}">${trafficSvg(kind, headingDeg, onGround)}</div>`,
    iconSize:    [size, size],
    iconAnchor:  [size / 2, size / 2],
    popupAnchor: [0, -size / 2 - 2],
  });
}

export function trafficSvg(kind: TrafficKind, headingDeg = 0, onGround = false, size = TRAFFIC_KINDS[kind].size): string {
  const turn = kind === 'Balloon' || kind === 'Beacon' ? 0 : headingDeg;   // no front
  return `<svg xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 100 100" width="${size}" height="${size}"
      style="transform:rotate(${turn}deg);display:block;overflow:visible;
             filter:drop-shadow(0 1px 3px rgba(0,0,0,.6))">${shape(kind, onGround)}</svg>`;
}

function shape(kind: TrafficKind, onGround: boolean): string {
  const body = onGround ? '#94a3b8' : '#1d4ed8';
  const dark = onGround ? '#64748b' : '#1e3a8a';
  switch (kind) {
    case 'Helicopter':     return helicopter(body, dark);
    case 'Glider':         return glider(body, dark);
    case 'Balloon':        return BALLOON;
    case 'FireVehicle':    return FIRE_VEHICLE;
    case 'BirdControl':    return BIRD_CONTROL;
    case 'ServiceVehicle': return SERVICE_VEHICLE;
    case 'Beacon':         return BEACON;
    case 'Fighter':        return fighter(body, dark);
    case 'Jet':            return plane(PLANES.NarrowBody, body, dark);
    default:               return plane(PLANES[kind], body, dark);
  }
}

/** An aeroplane seen from above, in a box of 100 by 100. Every x is a distance from the axis. */
interface Plane {
  /** Half width of the fuselage, then where the nose and the tail end. */
  body: number; nose: number; end: number;
  /** Half span, front of the wing at the root and at the tip, then chord at the root and at the tip. */
  span: number; root: number; tip: number; chord: number; tipChord: number;
  /** Half span of the tail, and where it starts. */
  tail: number; tailAt: number;
  engines: { x: number; y: number; r: number }[];
  propellers?: boolean;
}

const PLANES = {
  // A380, 747
  QuadJet: {
    body: 6.5, nose: 6, end: 94, span: 48, root: 34, tip: 66, chord: 25, tipChord: 5, tail: 18, tailAt: 80,
    engines: [{ x: 18, y: 45, r: 3.6 }, { x: 32, y: 54, r: 3.6 }],
  },
  // 777, A330
  WideBody: {
    body: 6, nose: 5, end: 95, span: 47, root: 36, tip: 65, chord: 20, tipChord: 4, tail: 17, tailAt: 81,
    engines: [{ x: 18, y: 45, r: 5 }],
  },
  // 737, A320
  NarrowBody: {
    body: 4.6, nose: 9, end: 92, span: 42, root: 39, tip: 60, chord: 17, tipChord: 5, tail: 17, tailAt: 79,
    engines: [{ x: 16, y: 46, r: 4.6 }],
  },
  // CRJ, Embraer: thin, engines at the back
  RegionalJet: {
    body: 4.8, nose: 5, end: 94, span: 38, root: 44, tip: 62, chord: 15, tipChord: 5, tail: 17, tailAt: 86,
    engines: [{ x: 9.5, y: 70, r: 4 }],
  },
  // Citation, Falcon: short, straight wings, engines at the back
  BusinessJet: {
    body: 6.5, nose: 10, end: 90, span: 45, root: 46, tip: 56, chord: 16, tipChord: 7, tail: 21, tailAt: 81,
    engines: [{ x: 12.5, y: 65, r: 5 }],
  },
  // C-130, A400M
  QuadPropeller: {
    body: 8, nose: 8, end: 93, span: 48, root: 34, tip: 37, chord: 15, tipChord: 9, tail: 21, tailAt: 80,
    engines: [{ x: 18, y: 31, r: 3.6 }, { x: 33, y: 32, r: 3.6 }], propellers: true,
  },
  // ATR, Dash 8
  LargePropeller: {
    body: 6, nose: 6, end: 94, span: 47, root: 39, tip: 41, chord: 13, tipChord: 7, tail: 19, tailAt: 84,
    engines: [{ x: 19, y: 35, r: 4.5 }], propellers: true,
  },
  // King Air, DA42
  TwinPropeller: {
    body: 7, nose: 14, end: 88, span: 47, root: 40, tip: 44, chord: 16, tipChord: 8, tail: 21, tailAt: 77,
    engines: [{ x: 18, y: 36, r: 5.5 }], propellers: true,
  },
  // Cessna 172, PC-12
  LightPropeller: {
    body: 7.5, nose: 18, end: 88, span: 47, root: 35, tip: 36, chord: 17, tipChord: 14, tail: 20, tailAt: 76,
    engines: [{ x: 0, y: 20, r: 7 }], propellers: true,
  },
} satisfies Partial<Record<TrafficKind, Plane>>;

function plane(p: Plane, body: string, dark: string): string {
  const paint = `fill="${body}" stroke="${dark}" stroke-width="1.5" stroke-linejoin="round"`;
  /** Both sides at once: out to the tip, back to the axis, and the mirror of it. */
  const surface = (span: number, root: number, tip: number, chord: number, tipChord: number) =>
    `<path d="M50 ${root} L${50 + span} ${tip} V${tip + tipChord} L50 ${root + chord} L${50 - span} ${tip + tipChord} V${tip}Z" ${paint}/>`;
  const engines = p.engines.flatMap(e => (e.x ? [50 - e.x, 50 + e.x] : [50]).map(x => p.propellers
    ? `<ellipse cx="${x}" cy="${e.y + 5}" rx="${e.r * 0.8}" ry="9" fill="${dark}"/>
       <rect x="${x - e.r * 2}" y="${e.y - 6}" width="${e.r * 4}" height="3" rx="1.5" fill="${dark}"/>`
    : `<rect x="${x - e.r}" y="${e.y - 7}" width="${e.r * 2}" height="15" rx="${e.r * 0.8}" fill="${dark}"/>`)).join('');
  const { body: w, nose, end } = p;
  return `${engines}
    ${surface(p.span, p.root, p.tip, p.chord, p.tipChord)}
    ${surface(p.tail, p.tailAt, p.tailAt + 6, 9, 4)}
    <path d="M50 ${nose} C${50 + w} ${nose + 2} ${50 + w} ${nose + 12} ${50 + w} ${nose + 18} V${end - 24}
      C${50 + w} ${end - 10} ${50 + w * 0.3} ${end} 50 ${end} C${50 - w * 0.3} ${end} ${50 - w} ${end - 10} ${50 - w} ${end - 24}
      V${nose + 18} C${50 - w} ${nose + 12} ${50 - w} ${nose + 2} 50 ${nose}Z" ${paint}/>
    <path d="M${50 - w * 0.6} ${nose + 9} Q50 ${nose + 5} ${50 + w * 0.6} ${nose + 9} L${50 + w * 0.5} ${nose + 12} H${50 - w * 0.5}Z" fill="${dark}"/>`;
}

const fighter = (body: string, dark: string) => `
    <path d="M50 4 C54 14 55 24 56 34 L88 70 V78 L60 76 L72 90 V94 L50 90 L28 94 V90 L40 76 L12 78 V70 L44 34 C45 24 46 14 50 4Z"
      fill="${body}" stroke="${dark}" stroke-width="1.5" stroke-linejoin="round"/>
    <ellipse cx="50" cy="29" rx="3" ry="8" fill="${dark}"/>
    <path d="M50 62 V90" stroke="${dark}" stroke-width="3"/>`;

const helicopter = (body: string, dark: string) => `
    <rect x="47" y="52" width="6" height="38" rx="2" fill="${body}" stroke="${dark}" stroke-width="1.5"/>
    <rect x="38" y="84" width="24" height="4" rx="2" fill="${dark}"/>
    <ellipse cx="50" cy="42" rx="14" ry="22" fill="${body}" stroke="${dark}" stroke-width="1.5"/>
    <path d="M39 33 Q50 17 61 33 Q50 38 39 33Z" fill="${dark}"/>
    <g fill="${dark}" opacity="0.8" transform="rotate(35,50,44)">
      <rect x="6" y="42" width="88" height="4" rx="2"/><rect x="48" y="0" width="4" height="88" rx="2"/>
    </g>
    <circle cx="50" cy="44" r="5" fill="${dark}"/>`;

const glider = (body: string, dark: string) => `
    <path d="M2 42 L50 36 L98 42 L98 45 L50 47 L2 45Z" fill="${body}" stroke="${dark}" stroke-width="1.2"/>
    <path d="M50 18 C54 18 54 34 53 46 L51.5 84 L48.5 84 L47 46 C46 34 46 18 50 18Z"
      fill="${body}" stroke="${dark}" stroke-width="1.2"/>
    <rect x="37" y="80" width="26" height="5" rx="2" fill="${body}" stroke="${dark}" stroke-width="1.2"/>`;

const BALLOON = `
    <path d="M50 8 C76 8 84 30 78 46 C73 58 60 66 57 72 L43 72 C40 66 27 58 22 46 C16 30 24 8 50 8Z"
      fill="#f97316" stroke="#9a3412" stroke-width="1.5"/>
    <path d="M50 8 C62 20 62 52 54 72 L46 72 C38 52 38 20 50 8Z" fill="#fde68a"/>
    <path d="M44 72 L45 82 M56 72 L55 82" stroke="#78350f" stroke-width="1.5"/>
    <rect x="43" y="82" width="14" height="10" rx="2" fill="#78350f"/>`;

const WHEELS = (left: number, front: number, rear: number) => [front, rear].map(y => `
    <rect x="${left - 4}" y="${y}" width="6" height="12" rx="2" fill="#1e293b"/>
    <rect x="${100 - left - 2}" y="${y}" width="6" height="12" rx="2" fill="#1e293b"/>`).join('');

/** Red truck with a ladder. */
const FIRE_VEHICLE = `${WHEELS(34, 24, 66)}
    <rect x="34" y="10" width="32" height="80" rx="5" fill="#dc2626" stroke="#7f1d1d" stroke-width="2"/>
    <path d="M38 17 H62 L60 27 H40Z" fill="#bae6fd" stroke="#7f1d1d" stroke-width="1"/>
    <rect x="37" y="30" width="11" height="5" rx="1.5" fill="#2563eb"/>
    <rect x="52" y="30" width="11" height="5" rx="1.5" fill="#2563eb"/>
    <path d="M44 40 V86 M56 40 V86 M44 46 H56 M44 54 H56 M44 62 H56 M44 70 H56 M44 78 H56"
      stroke="#f8fafc" stroke-width="3" fill="none"/>`;

const car = (body: string, dark: string, load: string) => `${WHEELS(32, 24, 64)}
    <rect x="32" y="12" width="36" height="76" rx="9" fill="${body}" stroke="${dark}" stroke-width="2"/>
    <path d="M37 32 Q50 25 63 32 L60 42 H40Z" fill="#bae6fd" stroke="${dark}" stroke-width="1"/>
    <rect x="38" y="43" width="24" height="5" rx="2" fill="#f97316" stroke="${dark}" stroke-width="0.8"/>${load}`;

/** Yellow car with a bird on the roof. */
const BIRD_CONTROL = car('#facc15', '#713f12', `
    <path d="M50 59 Q43 49 35 57 Q43 56 47 65 L44 79 L50 74 L56 79 L53 65 Q57 56 65 57 Q57 49 50 59Z"
      fill="#1e293b"/>`);

/** Yellow car with a checkered roof, as on the apron. */
const SERVICE_VEHICLE = car('#facc15', '#713f12', `
    <rect x="38" y="53" width="24" height="24" fill="#f8fafc" stroke="#1e293b" stroke-width="1"/>
    <path d="M38 53h8v8h-8z M54 53h8v8h-8z M46 61h8v8h-8z M38 69h8v8h-8z M54 69h8v8h-8z" fill="#1e293b"/>`);

const BEACON = `
    <path d="M50 42 L64 88 H36Z" fill="#94a3b8" stroke="#475569" stroke-width="2"/>
    <circle cx="50" cy="38" r="7" fill="#475569"/>
    <path d="M34 54 A23 23 0 0 1 34 22 M66 22 A23 23 0 0 1 66 54 M24 62 A36 36 0 0 1 24 14 M76 14 A36 36 0 0 1 76 62"
      fill="none" stroke="#475569" stroke-width="4" stroke-linecap="round"/>`;
