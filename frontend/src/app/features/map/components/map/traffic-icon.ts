import * as L from 'leaflet';
import { TrafficKind } from '../../../../core/models/traffic.models';

/** How each kind is called, and the sign it has in lists and titles. */
export const TRAFFIC_KINDS: Record<TrafficKind, { label: string; sign: string }> = {
  Jet:            { label: 'Aircraft',        sign: '✈' },
  Propeller:      { label: 'Propeller',       sign: '🛩' },
  Helicopter:     { label: 'Helicopter',      sign: '🚁' },
  Glider:         { label: 'Glider',          sign: '🪂' },
  Balloon:        { label: 'Balloon',         sign: '🎈' },
  FireVehicle:    { label: 'Fire vehicle',    sign: '🚒' },
  BirdControl:    { label: 'Bird control',    sign: '🐦' },
  ServiceVehicle: { label: 'Airport vehicle', sign: '🚙' },
  Beacon:         { label: 'Fixed beacon',    sign: '📡' },
};

/** False for airport vehicles and beacons: no photo, no route, no noise. */
export const isAircraft = (kind: TrafficKind): boolean =>
  !['FireVehicle', 'BirdControl', 'ServiceVehicle', 'Beacon'].includes(kind);

/** Marker of the map: seen from above, nose towards the heading. */
export function buildTrafficIcon(kind: TrafficKind, headingDeg: number, onGround: boolean): L.DivIcon {
  return L.divIcon({
    className:   '',
    html:        `<div class="aircraft-icon" data-kind="${kind}">${trafficSvg(kind, headingDeg, onGround)}</div>`,
    iconSize:    [44, 44],
    iconAnchor:  [22, 22],
    popupAnchor: [0, -24],
  });
}

export function trafficSvg(kind: TrafficKind, headingDeg = 0, onGround = false, size = 44): string {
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
    case 'Propeller':      return propeller(body, dark);
    case 'Helicopter':     return helicopter(body, dark);
    case 'Glider':         return glider(body, dark);
    case 'Balloon':        return BALLOON;
    case 'FireVehicle':    return FIRE_VEHICLE;
    case 'BirdControl':    return BIRD_CONTROL;
    case 'ServiceVehicle': return SERVICE_VEHICLE;
    case 'Beacon':         return BEACON;
    default:               return jet(body, dark, onGround ? '#78909c' : '#1e40af');
  }
}

const jet = (body: string, dark: string, wnglet: string) => `
    <polygon points="50,36  12,62  13,66  50,52  87,66  88,62"
      fill="${body}" stroke="${dark}" stroke-width="1" stroke-linejoin="round"/>
    <polygon points="12,62  10,60  9,64  13,66"
      fill="${wnglet}" stroke="${dark}" stroke-width="0.8"/>
    <polygon points="88,62  91,60  91,64  87,66"
      fill="${wnglet}" stroke="${dark}" stroke-width="0.8"/>
    <ellipse cx="27" cy="57" rx="4.5" ry="7.5"
      fill="${dark}" stroke="${dark}" stroke-width="0.5" transform="rotate(-22,27,57)"/>
    <ellipse cx="27" cy="56" rx="3" ry="5.5"
      fill="${body}" stroke="none" transform="rotate(-22,27,56)"/>
    <ellipse cx="73" cy="57" rx="4.5" ry="7.5"
      fill="${dark}" stroke="${dark}" stroke-width="0.5" transform="rotate(22,73,57)"/>
    <ellipse cx="73" cy="56" rx="3" ry="5.5"
      fill="${body}" stroke="none" transform="rotate(22,73,56)"/>
    <ellipse cx="50" cy="51" rx="4" ry="37"
      fill="${body}" stroke="${dark}" stroke-width="1.2"/>
    <ellipse cx="50" cy="16" rx="3" ry="4.5" fill="${dark}"/>
    <ellipse cx="50" cy="21" rx="2" ry="1.5" fill="${wnglet}" opacity="0.7"/>
    <polygon points="50,76  33,86  34,89  50,82  66,89  67,86"
      fill="${body}" stroke="${dark}" stroke-width="0.9" stroke-linejoin="round"/>
    <rect x="48.2" y="74" width="3.6" height="12" rx="1.5" fill="${dark}"/>`;

const propeller = (body: string, dark: string) => `
    <rect x="10" y="37" width="80" height="13" rx="6" fill="${body}" stroke="${dark}" stroke-width="1.5"/>
    <path d="M50 18 C57 18 57 34 56 48 L53 84 L47 84 L44 48 C43 34 43 18 50 18Z"
      fill="${body}" stroke="${dark}" stroke-width="1.5"/>
    <rect x="33" y="76" width="34" height="9" rx="4" fill="${body}" stroke="${dark}" stroke-width="1.5"/>
    <rect x="45" y="31" width="10" height="9" rx="3" fill="${dark}"/>
    <rect x="32" y="14" width="36" height="4" rx="2" fill="${dark}"/>`;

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
