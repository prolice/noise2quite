import { HttpInterceptorFn } from '@angular/common/http';

/** The airport of an address that names none. The server has the same (Airports.DefaultIcao). */
export const DEFAULT_AIRPORT = 'EBCI';
const KEY = 'n2q.airport';

/** "#/map?airport=EBLG&mode=tracks" → "EBLG". */
export function airportIn(hash: string): string | null {
  const code = new URLSearchParams(hash.split('?')[1] ?? '').get('airport')?.toUpperCase();
  return code && /^[A-Z0-9]{4}$/.test(code) ? code : null;
}

/** The address first, so that a link opens what its author saw; then the last choice in this tab, then in this browser. */
function read(): string {
  const asked = airportIn(location.hash);
  try {
    if (asked) keep(asked);
    return asked ?? sessionStorage.getItem(KEY) ?? localStorage.getItem(KEY) ?? DEFAULT_AIRPORT;
  } catch { return asked ?? DEFAULT_AIRPORT; }
}
function keep(code: string): void {
  try { sessionStorage.setItem(KEY, code); localStorage.setItem(KEY, code); } catch { /* until the page closes */ }
}

const current = read();
/** The airport of this page. It never changes: another one loads the page again, so that nothing of the first one stays. */
export const airportCode = (): string => current;

/** What to add to an address so that somebody else opens it on this airport. */
export const airportQuery = (): Record<string, string> => ({ airport: current });

/** The map of another airport, or the same page for it. */
export function chooseAirport(code: string, page = '/map'): void {
  if (code === current) return;
  keep(code);
  location.hash = `${page}?airport=${code}`;
  location.reload();
}

/** This airport is no longer on the site. */
export function forgetAirport(): void {
  if (current !== DEFAULT_AIRPORT) chooseAirport(DEFAULT_AIRPORT);
}

/** A link to another airport, opened in a page that is already there, only changes what follows the "#". */
export function watchAddress(): void {
  addEventListener('hashchange', () => { const asked = airportIn(location.hash); if (asked && asked !== current) { keep(asked); location.reload(); } });
}

/** Every request says which airport it is about. An account belongs to none. */
export const airportInterceptor: HttpInterceptorFn = (req, next) =>
  next(current === DEFAULT_AIRPORT || !req.url.includes('/api/') || req.url.includes('/api/auth/') || req.params.has('airport')
    ? req : req.clone({ setParams: { airport: current } }));
