import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as L from 'leaflet';
import { PinnedPopups } from './pinned-popups';

describe('PinnedPopups', () => {
  let area: HTMLElement, pins: PinnedPopups;
  const pin = (key: string, onClose = vi.fn()) => {
    const content = document.createElement('p');
    content.innerHTML = `<b class="head">${key}</b><button>x</button>`;
    pins.pin(key, { className: 'look', content, at: { left: 300, top: 120 } as DOMRect, onClose });
    return onClose;
  };

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    document.body.innerHTML = '<div class="map-container"></div>';
    area = document.querySelector('.map-container')!;
    pins = new PinnedPopups(area, '.head');
  });
  afterEach(() => { pins.closeAll(); vi.unstubAllGlobals(); });

  it('keeps several windows, each where its popup was, with its content', () => {
    pin('a'); pin('b');
    const windows = [...area.querySelectorAll<HTMLElement>('.pinned-popup.look')];
    expect(windows.map(w => w.querySelector('.head')!.textContent)).toEqual(['a', 'b']);
    expect([windows[0].style.left, windows[0].style.top]).toEqual(['300px', '120px']);
  });

  it('closes one, once, and leaves the others', () => {
    const a = pin('a'), b = pin('b');
    pins.close('a'); pins.close('a');
    expect(a).toHaveBeenCalledOnce();
    expect(b).not.toHaveBeenCalled();
    expect([pins.has('a'), pins.has('b')]).toEqual([false, true]);
    pins.closeAll();
    expect(b).toHaveBeenCalledOnce();
    expect(area.children).toHaveLength(0);
  });

  it('is no longer pinned when it closes, so that its owner can open a popup again', () => {
    const seen: boolean[] = [];
    pin('a', vi.fn(() => { seen.push(pins.has('a')); }));
    pins.close('a');
    expect(seen).toEqual([false]);
  });

  it('keeps its clicks from the map, which would close the other popup', () => {
    const map = L.map(area, { center: [50, 4], zoom: 5 }), heard = vi.fn();
    map.on('click mousedown', heard);
    pin('a');
    const button = area.querySelector('button')!;
    for (const type of ['mousedown', 'click']) button.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    expect(heard).not.toHaveBeenCalled();
    area.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(heard).toHaveBeenCalledOnce();
    pins.closeAll();
    map.remove();
  });
});
