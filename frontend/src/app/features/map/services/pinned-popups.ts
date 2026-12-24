import * as L from 'leaflet';
import { makeDraggable } from './draggable';

/** What a pinned window takes over from its popup. */
export interface PinnedContent {
  /** Class of the popup, for the same look. */
  className: string;
  content:   HTMLElement;
  /** Where the popup is on the screen. */
  at:        DOMRect;
  onClose:   () => void;
}

/**
 * Popups that the user pinned: windows of the screen, no longer of the map. They stay where they
 * are when the map moves, when their aircraft leaves, and when another popup opens.
 */
export class PinnedPopups {
  private readonly windows = new Map<string, { element: HTMLElement; close: () => void }>();

  /** @param handles what the user can hold to move a window. */
  constructor(private readonly area: HTMLElement, private readonly handles: string) {}

  has(key: string): boolean { return this.windows.has(key); }

  pin(key: string, { className, content, at, onClose }: PinnedContent): void {
    this.close(key);
    const element = document.createElement('div');
    element.className = `pinned-popup ${className}`;
    const frame = document.createElement('div');
    frame.className = 'leaflet-popup-content-wrapper';
    const body = document.createElement('div');
    body.className = 'leaflet-popup-content';
    body.append(content);
    frame.append(body);
    element.append(frame);

    const room = this.area.getBoundingClientRect();
    element.style.left = `${at.left - room.left}px`;
    element.style.top  = `${at.top - room.top}px`;
    // The map must not take the clicks and the wheel for itself.
    L.DomEvent.disableClickPropagation(element);
    L.DomEvent.disableScrollPropagation(element);
    this.area.append(element);

    const release = makeDraggable(element, this.handles, false, true);
    this.windows.set(key, { element, close: () => { release(); element.remove(); onClose(); } });
  }

  close(key: string): void {
    const pinned = this.windows.get(key);
    this.windows.delete(key);   // first: closing asks who is still pinned
    pinned?.close();
  }

  closeAll(): void { for (const key of [...this.windows.keys()]) this.close(key); }

  /** Shows which window is about what was clicked. */
  flash(key: string): void {
    this.windows.get(key)?.element.animate?.(
      [{ outline: '3px solid #38bdf8' }, { outline: '3px solid transparent' }], { duration: 900, easing: 'ease-in' });
  }
}
