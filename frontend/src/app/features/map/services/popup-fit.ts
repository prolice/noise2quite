import type * as L from 'leaflet';

/** Time after a click during which the map may move to show the whole popup. */
const AFTER_CLICK_MS = 3000;

/**
 * Leaflet measures a popup only when it opens. This keeps it in place when its content changes size:
 * another tab, a photo that arrives. The map moves for it only just after opening or after a click,
 * not to be pulled back while the user looks elsewhere. Returns the function that stops it.
 */
export function keepPopupFitted(popup: L.Popup, content: HTMLElement): () => void {
  let clickedAt = performance.now();
  const onClick  = () => { clickedAt = performance.now(); };
  const observer = new ResizeObserver(() => {
    if (!popup.isOpen()) return;
    const { autoPan } = popup.options;
    popup.options.autoPan = autoPan && performance.now() - clickedAt < AFTER_CLICK_MS;
    popup.update();
    popup.options.autoPan = autoPan;
  });
  content.addEventListener('click', onClick, true);
  observer.observe(content);
  return () => {
    observer.disconnect();
    content.removeEventListener('click', onClick, true);
  };
}
