import * as L from 'leaflet';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shieldWindows } from './window-shield';

describe('windows over the map', () => {
  let area: HTMLElement, map: L.Map, release: () => void;
  const heard = vi.fn(), page = vi.fn();
  const act = (on: Element, type: string) => on.dispatchEvent(type === 'wheel' ? new WheelEvent(type, { bubbles: true, deltaY: 100 }) : new MouseEvent(type, { bubbles: true, cancelable: true }));
  const open = () => { const w = document.createElement('section'); w.innerHTML = '<header></header><button></button>'; area.append(w); return w.querySelector('button')!; };

  beforeEach(() => {
    area = document.createElement('div');
    document.body.append(area);
    area.append(document.createElement('nav'));
    map = L.map(area, { center: [50, 4], zoom: 5, zoomAnimation: false, fadeAnimation: false });
    release = shieldWindows(map);
    for (const type of ['click', 'dblclick', 'mousedown', 'mousemove', 'contextmenu']) map.on(type, heard);
    area.addEventListener('wheel', heard);
    document.addEventListener('click', page);
  });
  afterEach(() => { release(); clearTimeout((map.scrollWheelZoom as unknown as { _timer?: number })._timer); map.remove(); area.remove(); document.removeEventListener('click', page); vi.clearAllMocks(); });

  it.each(['click', 'dblclick', 'mousedown', 'mousemove', 'contextmenu', 'wheel'])('keep %s for themselves, also when opened later', async type => {
    const button = open();
    await Promise.resolve();   // the observer
    act(button, type);
    act(area.querySelector('nav')!, type);
    expect(heard).not.toHaveBeenCalled();
    act(map.getPane('mapPane')!, type);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('let the page hear the click: that is how a menu closes', async () => {
    const button = open();
    await Promise.resolve();
    act(button, 'click');
    expect(page).toHaveBeenCalledTimes(1);
  });

  it('put out what was lit on the map when the mouse comes in, once', async () => {
    const out = vi.fn(), button = open();
    await Promise.resolve();
    map.on('mouseout', out);
    act(map.getPane('mapPane')!, 'mousemove');
    act(button, 'mousemove');
    act(button, 'mousemove');
    expect(out).toHaveBeenCalledTimes(1);
  });

  it('do not stop a move that began on the map', async () => {
    const button = open();
    await Promise.resolve();
    act(map.getPane('mapPane')!, 'mousedown');
    heard.mockClear();
    act(button, 'mousemove');
    expect(heard).toHaveBeenCalledTimes(1);
    act(button, 'mouseup');
    act(button, 'mousemove');
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
