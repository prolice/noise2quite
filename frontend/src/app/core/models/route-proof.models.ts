/** One official chart an account hands in: where to download it. `receivedUtc`: when this account sent the file in force. */
export interface RouteChart { id: string; title: string; url: string; receivedUtc: string | null }

/** `GET /api/user/route-proof`. See RouteProofService on the server. */
export interface RouteProofState {
  airport: string;
  /** The account may open the check at all (Premium and above). */
  permitted: boolean;
  /** It already receives the routes: nothing to hand in. */
  exempt: boolean;
  /** An administrator said which charts are asked for. */
  open: boolean;
  granted: boolean;
  sourcePage: string | null;
  documents: RouteChart[];
}

/** What the administrator sets: the fingerprint is the SHA-256 of the file in force, in hexadecimal. */
export interface RouteDocument { id: string; title: string; url: string; sha256: string }
export interface RouteDocumentsAsked { airport: string; sourcePage: string | null; documents: RouteDocument[]; setUtc: string | null; accounts: number }

/** Same as RouteProofService.MaxBytes and MaxDocuments. */
export const MAX_CHART_BYTES = 8_000_000, MAX_CHARTS = 6;

export const looksLikePdf = (file: ArrayBuffer) => new TextDecoder('latin1').decode(file.slice(0, 5)) === '%PDF-';

export async function fingerprint(file: ArrayBuffer): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', file))].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** What is wrong with the list the administrator typed, or '' — the server checks the same. */
export function chartsProblem(sourcePage: string, documents: RouteDocument[]): string {
  const https = (address: string) => { try { return new URL(address).protocol === 'https:'; } catch { return false; } };
  if (!documents.length || documents.length > MAX_CHARTS) return `Give 1 to ${MAX_CHARTS} charts.`;
  if (sourcePage.trim() && !https(sourcePage.trim())) return 'The page of the publisher must be an https address.';
  for (const [i, d] of documents.entries()) {
    const name = d.id.trim() || `in row ${i + 1}`;
    if (!/^[A-Za-z0-9_-]{1,24}$/.test(d.id.trim())) return `Chart ${name}: give a short name of letters, digits, - and _.`;
    if (!d.title.trim() || d.title.trim().length > 80) return `Chart ${name}: give a title of 80 characters at most.`;
    if (!https(d.url.trim())) return `Chart ${name}: the address must start with https://.`;
    if (!/^[0-9a-f]{64}$/i.test(d.sha256.trim())) return `Chart ${name}: choose the file in force to compute its fingerprint.`;
    if (documents.some((o, j) => j < i && o.id.trim().toLowerCase() === d.id.trim().toLowerCase())) return `Chart ${name} is given twice.`;
    if (documents.some((o, j) => j < i && o.sha256.trim().toLowerCase() === d.sha256.trim().toLowerCase())) return `Chart ${name} has the fingerprint of another one.`;
  }
  return '';
}
