/** Colours of an airline, seen on photos of its aircraft. No logo and no name: they are trademarks. */
export interface Livery {
  body: string;
  /** Under the body, up to this part of its height, with a thin line above. */
  belly?: { colour: string; upTo: number; line: string };
  /** Behind this place: -1 at the tail, 1 at the nose. */
  rear?: { colour: string; from: number }; cone?: { colour: string; from: number };
  fin: string;
  /** Its top, above a slanting line. */
  finTop?: string;
  engines: string; winglets: string;
  /** Grey unless told otherwise. */
  wings?: string;
}

/** Of an airline that is not in the list. */
export const PLAIN: Livery = { body: '#ffffff', fin: '#ffffff', engines: '#ffffff', winglets: '#ffffff' };

const RYANAIR: Livery = { body: '#ffffff', belly: { colour: '#0b2a6f', upTo: .4, line: '#f1c933' }, fin: '#0b2a6f', engines: '#ffffff', winglets: '#0b2a6f' };
const WIZZ: Livery = {
  body: '#ffffff', rear: { colour: '#d0108c', from: .1 }, cone: { colour: '#1c2690', from: -.7 },
  fin: '#1c2690', finTop: '#d0108c', engines: '#d0108c', winglets: '#d0108c',
};
const PEGASUS: Livery  = { body: '#ffffff', fin: '#fdb913', engines: '#ffffff', winglets: '#fdb913' };
const BRUSSELS: Livery = { body: '#ffffff', fin: '#ffffff', finTop: '#e2122f', engines: '#ffffff', winglets: '#ffffff' };
const BELGIAN_AIR_FORCE: Livery = { body: '#b0b7be', fin: '#b0b7be', engines: '#979fa7', winglets: '#b0b7be', wings: '#a3abb3' };

/** By the three letters that start the callsign: who sells the flight, not always who owns the aircraft. */
const BY_AIRLINE: Record<string, Livery> = { WZZ: WIZZ, WMT: WIZZ, WUK: WIZZ, PGT: PEGASUS, BEL: BRUSSELS, BAF: BELGIAN_AIR_FORCE };

/** Null: not one of these airlines. */
export function liveryOf(callsign: string | null | undefined, type: string | null | undefined): Livery | null {
  const airline = /^([A-Z]{3})\d/.exec(callsign?.trim().toUpperCase() ?? '')?.[1];
  if (!airline) return null;
  // The Airbus that fly for Ryanair are painted for Lauda.
  if (airline === 'RYR') return type?.startsWith('B7') || type?.startsWith('B3') ? RYANAIR : null;
  return BY_AIRLINE[airline] ?? null;
}
