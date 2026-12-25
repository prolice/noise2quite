import { beforeEach, describe, expect, it } from 'vitest';
import * as L from 'leaflet';
import { BasemapService } from '../services/basemap.service';
import { availableBasemaps, DEFAULT_BASEMAP_ID, getBasemapById } from './basemap.models';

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

  it('darkens any map, remembers it, and goes back to normal', () => {
    const map = L.map(document.createElement('div')), classes = map.getContainer().classList;
    const service = new BasemapService();
    service.attach(map);
    expect(classes.contains('basemap-dark')).toBe(false);

    service.setBasemapLook('dark-gray');
    service.setCurrentBasemap('osmfr');
    expect(classes.contains('basemap-dark') && classes.contains('basemap-gray')).toBe(true);
    expect(new BasemapService().basemapLook()).toBe('dark-gray');

    service.setBasemapLook('dark');
    expect(classes.contains('basemap-dark')).toBe(true);
    expect(classes.contains('basemap-gray')).toBe(false);

    service.resetSettings();
    expect(classes.contains('basemap-dark')).toBe(false);
    expect(new BasemapService().basemapLook()).toBe('normal');
  });

  it('shows the normal map when the saved look is unknown', () => {
    localStorage.setItem('n2q_map_settings', JSON.stringify({ currentBasemapId: 'hot', basemapLook: 'sepia' }));
    const service = new BasemapService();
    expect(service.currentBasemapId()).toBe('hot');
    expect(service.basemapLook()).toBe('normal');
  });
});
