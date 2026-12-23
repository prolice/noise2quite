import * as L from 'leaflet';
import { showGeocodeResult } from './geocode-result';

describe('showGeocodeResult', () => {
  it('writes the name as text, whatever it contains', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const map  = L.map(host, { zoomAnimation: false, fadeAnimation: false }).setView([50, 4], 10);
    const name = '<img src=x onerror="alert(1)">Rue de la Loi';

    showGeocodeResult(map, { name, center: [50.4, 4.4], bbox: [[50.3, 4.3], [50.5, 4.5]] });

    const popup = host.querySelector('.leaflet-popup-content')!;
    expect(popup.querySelector('img')).toBeNull();
    expect(popup.textContent).toBe(name);
    map.remove();
    host.remove();
  });
});
