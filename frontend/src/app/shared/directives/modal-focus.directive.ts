import { AfterViewInit, Directive, ElementRef, EventEmitter, OnDestroy, Output, inject } from '@angular/core';

const STOPS = ':is(a[href], button, input, select, textarea, [tabindex="0"]):not(:disabled)';

/**
 * The keyboard in a window that covers the page: the focus enters it, Tab stays inside, Escape closes it, and the focus
 * goes back where it was. While aria-modal is not "true", the page behind is in use and Tab goes everywhere.
 */
@Directive({ selector: '[appModalFocus]', standalone: true, host: { tabindex: '-1', '(keydown)': 'onKey($event)' } })
export class ModalFocusDirective implements AfterViewInit, OnDestroy {
  @Output() readonly escape = new EventEmitter<void>();
  private readonly box    = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  /** The entry of a menu goes away with its menu: then the button of the menu. */
  private readonly before = document.activeElement?.closest('app-bar-menu')?.querySelector<HTMLElement>('.bm__button') ?? document.activeElement as HTMLElement | null;

  ngAfterViewInit(): void { this.box.focus({ preventScroll: true }); }
  ngOnDestroy(): void {
    if (this.box.contains(document.activeElement) || document.activeElement === document.body) this.before?.focus({ preventScroll: true });
  }

  onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') { e.stopPropagation(); this.escape.emit(); return; }
    if (e.key !== 'Tab' || this.box.getAttribute('aria-modal') !== 'true') return;
    const stops = [...this.box.querySelectorAll<HTMLElement>(STOPS)].filter(x => x.getClientRects().length);
    const first = stops[0], last = stops.at(-1), at = document.activeElement;
    if (e.shiftKey ? at === first || at === this.box : at === last) { e.preventDefault(); (e.shiftKey ? last : first)?.focus(); }
  }
}
