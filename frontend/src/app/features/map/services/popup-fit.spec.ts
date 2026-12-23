import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as L from 'leaflet';
import { keepPopupFitted } from './popup-fit';

describe('keepPopupFitted', () => {
  let resized: () => void;
  const disconnect = vi.fn();
  const pans: (boolean | undefined)[] = [];
  const popup = { options: { autoPan: true }, isOpen: () => true, update: () => pans.push(popup.options.autoPan) };

  beforeEach(() => {
    pans.length = 0;
    vi.useFakeTimers();
    vi.stubGlobal('ResizeObserver', class { constructor(f: () => void) { resized = f; } observe() {} disconnect = disconnect; });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('measures the popup again at each change, and moves the map only after a click', () => {
    const content = document.createElement('div');
    const stop = keepPopupFitted(popup as unknown as L.Popup, content);
    resized();
    vi.advanceTimersByTime(5000);
    resized();
    content.click();
    resized();
    expect(pans).toEqual([true, false, true]);
    expect(popup.options.autoPan).toBe(true);
    stop();
    expect(disconnect).toHaveBeenCalled();
  });
});
