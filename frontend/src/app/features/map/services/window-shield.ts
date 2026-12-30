import * as L from 'leaflet';

/** What belongs to the map itself. Everything else in its container is a window, a bar or a dialog over it. */
const MAP_PARTS = '.leaflet-pane, .leaflet-control-container, canvas';
/** Leaflet starts a move, a zoom or a selection with these. */
const STARTS = ['mousedown', 'touchstart', 'dblclick', 'contextmenu', 'wheel'] as const;
const stop = (e: Event) => e.stopPropagation();

type Fire = (e: Event, type: string, targets?: unknown[]) => void;

/**
 * The mouse inside a window never acts on the map behind it: no zoom with the wheel, no move, no click, and
 * nothing lights up under it. For every window over the map, those opened later too. The page itself still hears
 * the clicks: that is how a menu closes. Returns the function that stops it.
 */
export function shieldWindows(map: L.Map): () => void {
  const area = map.getContainer();
  const windowOf = (target: EventTarget | null): Element | null => {
    let e = target instanceof Element ? target : null;
    const popup = e?.closest('.leaflet-popup, .leaflet-control');
    if (popup && area.contains(popup)) return popup;
    while (e && e.parentElement !== area) e = e.parentElement;
    return e && !e.matches(MAP_PARTS) ? e : null;
  };

  const guarded = new Set<Element>();
  const guard = (e: Element) => {
    if (guarded.has(e) || e.matches(MAP_PARTS)) return;
    guarded.add(e);
    for (const type of STARTS) e.addEventListener(type, stop, { passive: true });
  };
  const release = (e: Element) => { if (guarded.delete(e)) for (const type of STARTS) e.removeEventListener(type, stop); };
  const opened = new MutationObserver(changes => {
    for (const c of changes) {
      c.removedNodes.forEach(n => { if (n instanceof Element && n.parentElement !== area) release(n); });
      c.addedNodes.forEach(n => { if (n instanceof Element && n.parentElement === area) guard(n); });
    }
  });
  for (const e of Array.from(area.children)) guard(e);
  opened.observe(area, { childList: true });

  // Leaflet protects the text of its popups only, not their head.
  const onPopup = ({ popup }: L.PopupEvent) => popup.getElement()?.addEventListener('wheel', stop, { passive: true });
  map.on('popupopen', onPopup);

  // A move that began on the map goes on when it crosses a window: a zone being drawn.
  let pressed = false;
  const down = () => { pressed = true; }, up = () => { pressed = false; };
  area.addEventListener('mousedown', down);
  window.addEventListener('mouseup', up);

  // The other events must reach the page: Leaflet is told not to hear them.
  const leaflet = map as unknown as { _fireDOMEvent: Fire };
  const fire = leaflet._fireDOMEvent;
  let inside = false;
  leaflet._fireDOMEvent = function (this: unknown, e, type, targets) {
    const over = type !== 'mouseup' && !pressed && !targets ? windowOf(e.target) : null;
    // A popup is a part of the map for its own clicks: only what is under it stays quiet.
    if (over && (type === 'mousemove' || !over.matches('.leaflet-popup, .leaflet-control'))) {
      if (type === 'mousemove' && !inside) { inside = true; map.fire('mouseout'); }
      return;
    }
    if (type === 'mousemove') inside = false;
    fire.call(map, e, type, targets);
  };

  return () => {
    opened.disconnect();
    for (const e of [...guarded]) release(e);
    map.off('popupopen', onPopup);
    area.removeEventListener('mousedown', down);
    window.removeEventListener('mouseup', up);
    leaflet._fireDOMEvent = fire;
  };
}
