import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as L from 'leaflet';
import { BasemapService } from '../services/basemap.service';
import { availableBasemaps, BASEMAP_LOOKS, DEFAULT_BASEMAP_ID, getBasemapById } from './basemap.models';

const isCarto = (b: { urlTemplate: string }) => b.urlTemplate.includes('cartocdn.com');

describe('Base maps', () => {
  beforeEach(() => localStorage.clear());

  it('leaves the CARTO maps out without a key', () => {
    const maps = availableBasemaps('');
    expect(maps.filter(isCarto)).toEqual([]);
    expect(maps.some(b => b.id === DEFAULT_BASEMAP_ID)).toBe(true);
  });

  it('sends the key with every CARTO tile, and to nobody else', () => {
    const maps = availableBasemaps('a+b');
    expect(maps.filter(isCarto)).toHaveLength(10);
    for (const b of maps) expect(b.urlTemplate.endsWith('.png?key=a%2Bb'), b.id).toBe(isCarto(b));
  });

  it('goes back to the default map when the saved one is not offered', () => {
    localStorage.setItem('n2q_map_settings', JSON.stringify({ currentBasemapId: 'gone', defaultBasemapId: 'gone', basemapOpacity: .6 }));
    const service = new BasemapService();
    expect(getBasemapById('gone')).toBeUndefined();
    expect(service.currentBasemapId()).toBe(DEFAULT_BASEMAP_ID);
    expect(service.defaultBasemapId()).toBe(DEFAULT_BASEMAP_ID);
    expect(service.basemapOpacity()).toBe(.6);
  });

  it('changes the look of any map, remembers it, and goes back to normal', () => {
    const map = L.map(document.createElement('div'));
    const shown = () => map.getContainer().dataset['basemap'];
    const service = new BasemapService();
    service.attach(map);
    expect(shown()).toBe('normal');

    for (const { id } of BASEMAP_LOOKS) {
      service.setBasemapLook(id);
      expect(shown()).toBe(id);
      expect(new BasemapService().basemapLook()).toBe(id);
    }
    service.setCurrentBasemap('osmfr');
    expect(shown()).toBe('dark-gray');

    service.resetSettings();
    expect(shown()).toBe('normal');
    expect(new BasemapService().basemapLook()).toBe('normal');
  });

  it('has a filter in the styles for every look but the normal one', () => {
    const styles = readFileSync('src/styles.scss', 'utf8');
    for (const { id } of BASEMAP_LOOKS.filter(l => l.id !== 'normal'))
      expect(styles.includes(`[data-basemap='${id}']`) || (id === 'dark' && styles.includes("[data-basemap^='dark']")), id).toBe(true);
  });

  it('shows the normal map when the saved look is unknown', () => {
    localStorage.setItem('n2q_map_settings', JSON.stringify({ currentBasemapId: 'hot', basemapLook: 'sepia' }));
    const service = new BasemapService();
    expect(service.currentBasemapId()).toBe('hot');
    expect(service.basemapLook()).toBe('normal');
  });
});
