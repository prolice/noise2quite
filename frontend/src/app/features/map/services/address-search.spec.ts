import * as L from 'leaflet';
import { placeHtml, placeLines, showAddress } from './address-search';

const address = { house_number: '12', road: 'Rue du Try', hamlet: 'La Roche', village: 'Court-Saint-Etienne', state: 'Walloon Brabant', postcode: '1490', country: 'Belgium' };

describe('address search', () => {
  it('orders the lines from the street to the country, without repeating a name', () => {
    expect(placeLines({ display_name: '12, Rue du Try, La Roche', address })).toEqual(
      ['Rue du Try 12', '1490 Court-Saint-Etienne', 'La Roche · Walloon Brabant · Belgium']);
    expect(placeLines({ display_name: 'Namur, Belgium', name: 'Namur', address: { city: 'Namur', state: 'Namur', country: 'Belgium' } }))
      .toEqual(['Namur', 'Namur', 'Belgium']);
    expect(placeLines({ display_name: 'Somewhere, Belgium' })).toEqual(['Somewhere', '', '']);
  });

  it('writes names as text, whatever they contain', () => {
    const bad  = '<img src=x onerror="alert(1)">Rue de la Loi';
    const list = document.createElement('div');
    list.innerHTML = placeHtml({ display_name: bad, address: { road: bad, city: bad } });
    expect(list.querySelector('img')).toBeNull();
    expect(list.textContent).toBe(bad + bad);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const map = L.map(host, { zoomAnimation: false, fadeAnimation: false }).setView([50, 4], 10);
    showAddress(map, { name: bad, center: [50.4, 4.4], bbox: [[50.3, 4.3], [50.5, 4.5]] });
    const popup = host.querySelector('.leaflet-popup-content')!;
    expect(popup.querySelector('img')).toBeNull();
    expect(popup.textContent).toContain(bad);
    expect(popup.textContent).toContain('50.40000, 4.40000');

    popup.querySelector('button')!.click();
    expect(host.querySelector('.leaflet-popup-content')).toBeNull();
    map.remove();
    host.remove();
  });

  it('puts under the address what is said of it, and stops it with the popup', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const map = L.map(host, { zoomAnimation: false, fadeAnimation: false }).setView([50, 4], 10), element = document.createElement('p'), destroy = vi.fn();
    const extra = vi.fn(() => ({ element, destroy }));
    showAddress(map, { name: 'x', center: [50.4, 4.4], bbox: [[50.3, 4.3], [50.5, 4.5]], properties: { display_name: 'x', address } }, extra);
    expect(extra).toHaveBeenCalledWith({ lat: 50.4, lon: 4.4, title: 'Rue du Try 12', town: '1490 Court-Saint-Etienne' }, expect.any(Function));
    expect(host.querySelector('.adr')!.lastElementChild).toBe(element);
    expect(destroy).not.toHaveBeenCalled();
    host.querySelector<HTMLButtonElement>('.adr button')!.click();
    expect(destroy).toHaveBeenCalledOnce();
    map.remove();
    host.remove();
  });
});
