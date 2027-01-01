import * as L from 'leaflet';
import { directionText, distanceText, nauticalText, sightOf } from './distance';
import { Leg, Ruler } from './ruler';
import { levelAt, loudestOf } from './sky-pass';

describe('an aircraft seen from a place', () => {
  const place = { lat: 50, lon: 4 };

  it('gives both distances, the angle and where to look', () => {
    const s = sightOf(place, { lat: 50 + 3000 / 111_194.93, lon: 4 }, 4150, 150);
    expect(s.ground_m).toBeCloseTo(3000, 0);
    expect(s.up!.height_m).toBe(4000);
    expect(s.up!.direct_m).toBeCloseTo(5000, 0);
    expect(s.up!.angle_deg).toBeCloseTo(53.13, 1);
    expect(s.bearing_deg).toBeCloseTo(0, 5);
  });

  it('invents no height, and never looks under the ground', () => {
    expect(sightOf(place, { lat: 50, lon: 4.1 }, null, 150).up).toBeNull();
    expect(sightOf(place, { lat: 50, lon: 4.1 }, 900, null).up).toBeNull();
    expect(sightOf(place, { lat: 50, lon: 4.1 }, 100, 150).up!.angle_deg).toBe(0);
    expect(sightOf(place, place, 1150, 150).up!.angle_deg).toBe(90);
  });

  it('writes them', () => {
    expect([distanceText(850.4), distanceText(999.6), distanceText(3421), distanceText(123_456)]).toEqual(['850 m', '1.00 km', '3.42 km', '123 km']);
    expect(nauticalText(1852)).toBe('1.00 NM');
    expect([directionText(45), directionText(359.8), directionText(200)]).toEqual(['45° north-east', '0° north', '200° south']);
  });

  it('reads the level of a second, and the loudest one', () => {
    const heard = { startUtc: 1000, groundM: 150, runs: [{ first: -5, lp_dB: [40, 41] }, { first: 60, lp_dB: [50, 62.5, 55] }] };
    expect([levelAt(heard, 995.9), levelAt(heard, 1061.2), levelAt(heard, 1000), levelAt(heard, 1063)]).toEqual([40, 62.5, null, null]);
    expect(loudestOf(heard)).toEqual({ level: 62.5, utc: 1061 });
    expect(loudestOf({ ...heard, runs: [] })).toBeNull();
  });
});

describe('the ruler', () => {
  let host: HTMLElement, map: L.Map, ruler: Ruler, legs: Leg[], points: number, measuring: boolean;
  const onMap = vi.fn();
  const press = (type: string, x: number, y: number, target: Element = host) => {
    for (const t of type === 'click' ? ['pointerdown', 'click'] : [type]) target.dispatchEvent(new MouseEvent(t, { bubbles: true, clientX: x, clientY: y }));
  };
  beforeEach(() => {
    host = document.body.appendChild(document.createElement('div'));
    map  = L.map(host, { zoomAnimation: false, fadeAnimation: false }).setView([50, 4], 10);
    map.on('click', onMap); onMap.mockClear();
    ruler = new Ruler(map, (l, p, m) => { legs = l; points = p; measuring = m; });
    ruler.start();
  });
  afterEach(() => { ruler.remove(); map.remove(); host.remove(); });

  it('adds the parts, and keeps the clicks for itself', () => {
    press('click', 0, 0); press('click', 100, 0); press('click', 100, 100);
    expect([points, legs.length, measuring]).toEqual([3, 2, true]);
    expect(legs[0].m).toBeCloseTo(map.distance(map.containerPointToLatLng([0, 0]), map.containerPointToLatLng([100, 0])), -2);
    expect(Math.round(legs[1].deg)).toBe(180);
    expect(onMap).not.toHaveBeenCalled();
  });

  it('ends with a double click, without another point, and gives the map back', () => {
    press('click', 0, 0); press('click', 100, 0); press('click', 101, 0); press('dblclick', 101, 0);
    expect([points, measuring]).toEqual([2, false]);
    press('click', 200, 0);
    expect(points).toBe(2);
    expect(onMap).toHaveBeenCalledOnce();
  });

  it('leaves alone a move of the map and a window over it', () => {
    host.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 0 }));
    host.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 90, clientY: 0 }));
    const over = host.appendChild(document.createElement('section'));
    press('click', 5, 5, over);
    expect(points).toBe(0);
  });

  it('takes the last point back', () => {
    press('click', 0, 0); press('click', 100, 0);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace' }));
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
    expect(points).toBe(0);
  });
});
