import { DestroyRef, Directive, ElementRef, effect, inject, input } from '@angular/core';
import { MapWindowsService } from './map-windows';

/** The window opened or touched last is above the others, and below the top bar (`--z-front`). */
let front: HTMLElement | null = null;

/**
 * Lets the user move a floating window by the part of it that `handle` matches, inside the map.
 * The window keeps its place in the style sheet: only an offset is added, so it still follows the
 * edge it is attached to. A double click on the handle puts it back. Returns the function that stops it.
 * @param attached the window follows something on the map, which gives its place: a popup.
 * @param held it is where the user wants it from the start, and stays inside the map when it grows.
 */
export function makeDraggable(target: HTMLElement, handle: string, attached = false, held = false): () => void {
  const area = target.closest<HTMLElement>('.map-container') ?? document.body;
  let offset = { x: 0, y: 0 };
  /** Where the user left it. */
  let place: { left: number; top: number } | null = null;
  let grabbed: { pointer: number; x: number; y: number } | null = null;
  let moved = false;

  const moveTo = (x: number, y: number) => {
    const rect  = target.getBoundingClientRect(), room = area.getBoundingClientRect();
    const roof  = area.querySelector('.topbar')?.getBoundingClientRect().bottom ?? room.top;
    const home  = { left: rect.left - offset.x, top: rect.top - offset.y };
    // The top left corner wins when there is not enough room: the handle is there.
    offset = {
      x: Math.round(Math.max(room.left - home.left, Math.min(room.right - rect.width - home.left, x))),
      y: Math.round(Math.max(roof - home.top, Math.min(room.bottom - rect.height - home.top, y))),
    };
    place = { left: home.left + offset.x, top: home.top + offset.y };
    target.style.transform = `translate(${offset.x}px, ${offset.y}px)`;
    target.classList.add('is-moved');
  };
  const reset = () => {
    offset = { x: 0, y: 0 };
    place  = null;
    target.style.transform = '';
    target.classList.remove('is-moved');
  };

  const onHandle = (e: Event) => {
    const at = e.target as Element;
    const found = at.closest(handle);
    return !!found && target.contains(found) && !at.closest('button, a, input, select, label, summary');
  };
  const raise = () => {
    front?.classList.remove('is-front');
    front = target;
    target.classList.add('is-front');
  };
  const onDown = (e: PointerEvent) => {
    if (!attached) raise();
    if (e.button !== 0 || !onHandle(e)) return;
    grabbed = { pointer: e.pointerId, x: e.clientX - offset.x, y: e.clientY - offset.y };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };
  const onMove = (e: PointerEvent) => {
    if (!grabbed || e.pointerId !== grabbed.pointer) return;
    moved = true;
    moveTo(e.clientX - grabbed.x, e.clientY - grabbed.y);
  };
  /** The end of a move is not a click on the map: it would close the popup, or choose a flight. */
  const swallow = (e: Event) => e.stopPropagation();
  const onUp = () => {
    if (moved) {
      window.addEventListener('click', swallow, true);
      setTimeout(() => window.removeEventListener('click', swallow, true));
    }
    moved   = false;
    grabbed = null;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
  };
  /** The map must not move with the window, nor the text be selected. */
  const keep = (e: Event) => {
    if (!onHandle(e)) return;
    e.stopPropagation();
    if (e.type === 'mousedown') e.preventDefault();
    if (e.type === 'dblclick') reset();
  };

  // Folded, or with other content: its top stays where the user left it, even when it hangs from the bottom.
  let shown = false;
  const resized = new ResizeObserver(() => {
    const rect = target.getBoundingClientRect();
    if (!shown && rect.width) raise();   // opened, or called back from the menu
    shown = rect.width > 0;
    if (place && rect.width) moveTo(offset.x + place.left - rect.left, offset.y + place.top - rect.top);
  });
  const onWindow = () => { if (place && target.offsetWidth) moveTo(offset.x, offset.y); };

  reset();
  if (held) { raise(); moveTo(0, 0); }
  target.addEventListener('pointerdown', onDown);
  for (const type of ['mousedown', 'touchstart', 'click', 'dblclick']) target.addEventListener(type, keep);
  if (!attached) {
    resized.observe(target);
    window.addEventListener('resize', onWindow);
  }
  return () => {
    onUp();
    resized.disconnect();
    window.removeEventListener('resize', onWindow);
    target.removeEventListener('pointerdown', onDown);
    for (const type of ['mousedown', 'touchstart', 'click', 'dblclick']) target.removeEventListener(type, keep);
    if (front === target) { front = null; target.classList.remove('is-front'); }
  };
}

/** A floating window that the user can move: `appDraggable=".its-header"`. */
@Directive({ selector: '[appDraggable]', standalone: true })
export class DraggableDirective {
  readonly handle = input.required<string>({ alias: 'appDraggable' });
  private readonly host    = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly windows = inject(MapWindowsService);
  private stop?: () => void;

  constructor() {
    // Started again, the window is back at its place.
    effect(() => { this.windows.tidied(); this.stop?.(); this.stop = makeDraggable(this.host, this.handle()); });
    inject(DestroyRef).onDestroy(() => this.stop?.());
  }
}
