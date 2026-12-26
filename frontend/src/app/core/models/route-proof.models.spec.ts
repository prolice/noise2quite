import { describe, expect, it } from 'vitest';
import { chartsProblem, fingerprint, looksLikePdf, RouteDocument } from './route-proof.models';

const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
const HASH = 'a'.repeat(64);
const chart = (over: Partial<RouteDocument> = {}): RouteDocument => ({ id: 'SID01', title: 'Departures 06', url: 'https://p.example/a.pdf', sha256: HASH, ...over });

describe('charts handed in', () => {
  it('computes the fingerprint the server compares', async () => {
    // SHA-256 of "abc", from the standard.
    expect(await fingerprint(bytes('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('tells a PDF from a page saved under that name', () => {
    expect(looksLikePdf(bytes('%PDF-1.6\n…'))).toBe(true);
    expect(looksLikePdf(bytes('<!doctype html>'))).toBe(false);
    expect(looksLikePdf(bytes(''))).toBe(false);
  });

  it('accepts a complete list', () => {
    expect(chartsProblem('', [chart()])).toBe('');
    expect(chartsProblem('https://p.example/EBCI', [chart(), chart({ id: 'SID02', sha256: 'b'.repeat(64) })])).toBe('');
  });

  it.each([
    ['no chart', '', []],
    ['a page that is not https', 'http://p.example', [chart()]],
    ['a name with a space', '', [chart({ id: 'SID 01' })]],
    ['no title', '', [chart({ title: ' ' })]],
    ['an address that is not https', '', [chart({ url: 'javascript:alert(1)' })]],
    ['no fingerprint', '', [chart({ sha256: '' })]],
    ['the same name twice', '', [chart(), chart({ id: 'sid01', sha256: 'b'.repeat(64) })]],
    ['the same file twice', '', [chart(), chart({ id: 'SID02' })]],
  ] as [string, string, RouteDocument[]][])('refuses %s', (_, page, documents) => {
    expect(chartsProblem(page, documents)).not.toBe('');
  });
});
