import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as L from 'leaflet';
import { describe, expect, it } from 'vitest';
import { PANES, PaneName, paneOf } from './map-panes';

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(f => f.isDirectory() ? files(join(dir, f.name)) : [join(dir, f.name)]);

describe('the order of the map', () => {
  const inFront = (front: PaneName | number, back: PaneName | number) => {
    const z = (p: PaneName | number) => typeof p === 'number' ? p : PANES[p];
    expect(z(front), `${front} over ${back}`).toBeGreaterThan(z(back));
  };

  it('keeps what is read above what is looked at', () => {
    const [OVERLAY, MARKERS, TOOLTIPS, POPUPS] = [400, 600, 650, 700];
    inFront('footprintLabels', MARKERS);
    inFront('footprintLabels', 'trackBundlePane');
    inFront(TOOLTIPS, 'footprintLabels');
    inFront(OVERLAY, 'footprintPane');
    inFront('footprintPane', 'aero-airspace');
    for (const route of ['aero-sid', 'aero-star', 'aero-approach', 'aero-runways', 'trackBundlePane'] as const) inFront('aero-names', route);
    for (const pane of Object.keys(PANES) as PaneName[]) { if (pane !== 'densityPane') inFront(pane, 'densityPane'); inFront(POPUPS, pane); }
    expect(new Set(Object.values(PANES)).size).toBe(Object.keys(PANES).length);
  });

  it('gives each pane its place, quiet for the mouse unless asked', () => {
    const map = L.map(document.createElement('div'));
    expect([paneOf(map, 'footprintLabels').style.zIndex, paneOf(map, 'footprintLabels').style.pointerEvents]).toEqual(['620', 'none']);
    expect(paneOf(map, 'aero-navaids', true).style.pointerEvents).toBe('');
    map.remove();
  });

  it('is written in one place only', () => {
    const code = files('src/app/features').filter(f => /\.(ts|scss)$/.test(f) && !f.endsWith('.spec.ts') && !f.endsWith('map-panes.ts') && /features.(map|forecast|which-aircraft)/.test(f));
    expect(code.length).toBeGreaterThan(40);
    for (const f of code) expect(readFileSync(f, 'utf8').match(/z-index:\s*\d{3,}|zIndex\s*[=:]\s*'?\d{3,}|createPane\(/g), f).toBeNull();
    expect(readFileSync('src/styles.scss', 'utf8').match(/z-index:\s*\d{3,}/g)).toBeNull();
  });
});
