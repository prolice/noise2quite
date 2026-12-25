/** The content security policy of the site allows what the site uses, and no script from elsewhere. */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { environment } from '../../environments/environment.production';
import { availableBasemaps } from './models/basemap.models';
import { BASEMAP_3D } from '../features/map/three-d/basemap-3d';

const read   = (path: string) => readFileSync(path, 'utf8');
const policy = Object.fromEntries((JSON.parse(read('public/staticwebapp.config.json')).globalHeaders['Content-Security-Policy'] as string)
  .split('; ').map(rule => [rule.split(' ')[0], rule.split(' ').slice(1)]));
const allowed = (url: string) => policy['connect-src'].some((source: string) => {
  const host = new URL(url).host;
  return source.startsWith('https://*.') ? host.endsWith(source.slice('https://*'.length)) : source === `https://${host}`;
});

describe('Content security policy', () => {
  it('lets every base map load', () => {
    for (const map of availableBasemaps('key'))
      expect(allowed(map.urlTemplate.replace('{s}', map.subdomains?.[0] ?? '').replace(/[{}]/g, '')), map.id).toBe(true);
    for (const url of Object.values(BASEMAP_3D)) expect(allowed(url.replace(/[{}]/g, '')), url).toBe(true);
  });

  it('lets the site reach the API and the address search', () => {
    expect(allowed(environment.apiBaseUrl)).toBe(true);
    expect(allowed('https://nominatim.openstreetmap.org/search')).toBe(true);
    expect(allowed('https://evil.example')).toBe(false);
  });

  it('runs the scripts of the site only', () => {
    expect(policy['script-src']).toEqual(["'self'"]);
    expect(read('src/index.html')).not.toMatch(/<script(?![^>]*\bsrc=)|\son\w+="/);
  });

  it('has no script in the templates, which the policy would block', () => {
    const files = (readdirSync('src/app', { recursive: true }) as string[]).filter(f => /\.(html|ts)$/.test(f) && !f.endsWith('.spec.ts'));
    for (const f of files) {
      const text = read(join('src/app', f));
      expect(text, f).not.toMatch(/\son(click|load|error|input|change)="/);
      expect(text, f).not.toContain('unpkg.com');
    }
  });
});
