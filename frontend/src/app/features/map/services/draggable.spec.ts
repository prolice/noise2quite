import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeDraggable } from './draggable';

/** jsdom has no layout: this window is 200 × 100, at (50, 500) plus its offset, on a map of 1000 × 800. */
describe('a floating window', () => {
  let panel: HTMLElement, stop: () => void;
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
  const send = (on: EventTarget, type: string, x = 0, y = 0) =>
    on.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }), { pointerId: 1 }));

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    document.body.innerHTML = '<div class="map-container"><header class="topbar"></header><div id="w"><p class="head">Title <button>x</button></p><p class="body"></p></div></div>';
    panel = document.getElementById('w')!;
    document.querySelector('.map-container')!.getBoundingClientRect = () => rect(0, 0, 1000, 800);
    document.querySelector('.topbar')!.getBoundingClientRect = () => rect(0, 0, 1000, 48);
    panel.getBoundingClientRect = () => {
      const [x, y = 0] = (panel.style.transform.match(/-?\d+/g) ?? ['0', '0']).map(Number);
      return rect(50 + x, 500 + y, 200, 100);
    };
    stop = makeDraggable(panel, '.head');
  });
  afterEach(() => { stop(); vi.unstubAllGlobals(); });

  const drag = (from: Element, dx: number, dy: number) => {
    send(from, 'pointerdown', 60, 510); send(window, 'pointermove', 60 + dx, 510 + dy); send(window, 'pointerup');
  };

  it('follows its header, again and again', () => {
    drag(panel.querySelector('.head')!, 100, -50);
    expect(panel.style.transform).toBe('translate(100px, -50px)');
    drag(panel.querySelector('.head')!, 10, 10);
    expect(panel.style.transform).toBe('translate(110px, -40px)');
    send(window, 'pointermove', 900, 700);
    expect(panel.style.transform).toBe('translate(110px, -40px)');
  });

  it('stays on the map, below the top bar', () => {
    drag(panel.querySelector('.head')!, -5000, -5000);
    expect(panel.style.transform).toBe('translate(-50px, -452px)');
    drag(panel.querySelector('.head')!, 5000, 5000);
    expect(panel.style.transform).toBe('translate(750px, 200px)');
  });

  it('held from the start: in front of the others, and it can still be moved', () => {
    stop();
    stop = makeDraggable(panel, '.head', false, true);
    expect(panel.classList.contains('is-front')).toBe(true);
    expect(panel.style.transform).toMatch(/^translate\(0px(, 0px)?\)$/);   // jsdom 31 leaves out a second zero
    drag(panel.querySelector('.head')!, 100, -50);
    expect(panel.style.transform).toBe('translate(100px, -50px)');
  });

  it('is not moved by its buttons nor by its content', () => {
    drag(panel.querySelector('button')!, 100, 100);
    drag(panel.querySelector('.body')!, 100, 100);
    expect(panel.style.transform).toBe('');
  });

  it('does not move the map with it, and goes back with a double click', () => {
    const map = vi.fn();
    document.querySelector('.map-container')!.addEventListener('mousedown', map);
    document.querySelector('.map-container')!.addEventListener('click', map);
    drag(panel.querySelector('.head')!, 100, 0);
    send(document.querySelector('.map-container')!, 'click');      // released beside the window
    send(panel.querySelector('.head')!, 'mousedown');
    expect(map).not.toHaveBeenCalled();
    send(panel.querySelector('.head')!, 'dblclick');
    expect(panel.style.transform).toBe('');
  });
});
