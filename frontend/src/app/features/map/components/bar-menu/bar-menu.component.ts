import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injectable, Input, computed, inject, signal } from '@angular/core';

/** One menu of the bar is open at a time. */
@Injectable({ providedIn: 'root' })
export class BarMenus {
  readonly open = signal<string | null>(null);
  /** On a small screen, the button that holds all the menus. */
  readonly all  = signal(false);
  close(): void { this.open.set(null); this.all.set(false); }
}

const ITEMS = '.bm__panel :is(button, input, a):not(:disabled)';

/**
 * A drop-down menu of the top bar. A click opens it, then the mouse or the arrows go from one to the next;
 * Escape or a click elsewhere closes it. An item with data-closes closes it too, one that is switched on or off does not.
 * Buttons in a group and not role="menu": the panels also hold titles, clocks and a search field.
 */
@Component({
  selector: 'app-bar-menu',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" class="bm__button" [class.bm__button--on]="isOpen() || active()" [attr.aria-expanded]="isOpen()"
            [attr.aria-label]="spoken()" [title]="hint()" (click)="toggle()" (pointerenter)="follow($event)">
      @if (icon()) { <span class="bm__icon" aria-hidden="true">{{ icon() }}</span> }
      <ng-content select="[barIcon]"/>
      <span class="bm__label">{{ label() }}</span><span class="bm__caret" aria-hidden="true">▾</span>
    </button>
    @if (isOpen()) { <div class="bm__panel" [class.bm__panel--end]="end()" role="group" [attr.aria-label]="hint() || label()" (click)="onItem($event)"><ng-content/></div> }
  `,
  styles: [`
    :host { position: relative; display: block; flex-shrink: 0; }
    .bm__button { display: flex; align-items: center; gap: .4em; width: 100%; height: 34px; padding: 0 .75em; border: 0; border-radius: 8px; background: none; color: #e8efff;
      font-family: inherit; font-size: var(--bar-text, .8rem); font-weight: 600; line-height: 1; white-space: nowrap; cursor: pointer; transition: background .15s, color .15s; }
    .bm__button:hover { background: rgba(255, 255, 255, .14); color: #fff; }
    .bm__button--on { background: rgba(8, 20, 60, .32); color: #fff; }
    .bm__button:focus-visible { outline: 2px solid #fff; outline-offset: -2px; }
    .bm__label { overflow: hidden; max-width: 15em; line-height: 1.4; text-overflow: ellipsis; }
    .bm__caret { font-size: .85em; opacity: .7; transition: transform .2s; }
    [aria-expanded='true'] > .bm__caret { transform: rotate(180deg); }
    .bm__panel { position: absolute; top: calc(100% + 9px); left: 0; z-index: var(--z-bar); width: max-content; min-width: 250px; max-width: min(380px, calc(100vw - 16px)); max-height: calc(100vh - 70px); padding: 6px;
      overflow-y: auto; scrollbar-width: thin; scrollbar-color: #475569 transparent; color: #e2e8f0; background: #14213d; border: 1px solid rgba(255, 255, 255, .14); border-radius: 12px;
      box-shadow: 0 16px 40px rgba(2, 8, 23, .45); transform-origin: top left; animation: bm-in .16s cubic-bezier(.2, .9, .3, 1.2); }
    .bm__panel--end { left: auto; right: 0; transform-origin: top right; }
    @keyframes bm-in { from { opacity: 0; transform: translateY(-6px) scale(.97); } }
    /* Same width as $narrow of the bar: each menu unfolds under its button. */
    @media (max-width: 900px) {
      :host(:not(.bar-user)) { width: 100%; }
      :host(:not(.bar-user)) .bm__button { height: 46px; font-size: .95rem; }
      :host(:not(.bar-user)) .bm__label { flex: 1; max-width: none; text-align: left; }
      :host(:not(.bar-user)) .bm__panel { position: static; width: auto; max-width: none; max-height: none; margin: 2px 0 8px; background: rgba(2, 8, 23, .3); box-shadow: none; }
    }
    @media (max-width: 460px) { :host(.bar-user) .bm__label { display: none; } }
    @media (prefers-reduced-motion: reduce) { .bm__panel { animation: none; } .bm__caret { transition: none; } }
  `],
  host: { '(document:pointerdown)': 'onOutside($event)', '(keydown)': 'onKey($event)' },
})
export class BarMenuComponent {
  @Input({ required: true, alias: 'name' })  set _name(v: string)  { this.name.set(v); }
  @Input({ required: true, alias: 'label' }) set _label(v: string) { this.label.set(v); }
  @Input({ alias: 'icon' })   set _icon(v: string)    { this.icon.set(v); }
  @Input({ alias: 'hint' })   set _hint(v: string)    { this.hint.set(v); }
  @Input({ alias: 'active' }) set _active(v: boolean) { this.active.set(v); }
  @Input({ alias: 'end' })    set _end(v: boolean)    { this.end.set(v); }
  readonly name   = signal('');
  readonly label  = signal('');
  readonly icon   = signal('');
  /** Longer name, for the mouse and for screen readers. */
  readonly hint   = signal('');
  /** Something it opens is on the screen. */
  readonly active = signal(false);
  /** Hangs from its right side. */
  readonly end    = signal(false);

  private readonly menus = inject(BarMenus);
  private readonly host  = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  /** Holds what is written on the button: somebody who speaks to the computer says that. */
  readonly spoken = computed(() => [this.label(), this.hint()].filter(Boolean).join(', '));
  readonly isOpen = computed(() => this.menus.open() === this.name());

  constructor() { inject(DestroyRef).onDestroy(() => { if (this.isOpen()) this.menus.close(); }); }

  toggle(): void { this.menus.open.set(this.isOpen() ? null : this.name()); }

  /** Another menu is open: the mouse goes from one to the next. Not in the panel of small screens, where they are one under another. */
  follow(e: PointerEvent): void {
    if (e.pointerType === 'mouse' && this.menus.open() && !this.menus.all()) this.menus.open.set(this.name());
  }

  onItem(e: Event): void {
    if ((e.target as Element).closest('[data-closes]')) this.menus.close();
  }

  onOutside(e: Event): void {
    if (this.isOpen() && !(e.target as Element).closest('.topbar')) this.menus.close();
    else if (this.isOpen() && !this.menus.all() && !this.host.contains(e.target as Node) && !(e.target as Element).closest('app-bar-menu')) this.menus.close();
  }

  onKey(e: KeyboardEvent): void {
    const button = this.host.querySelector<HTMLElement>('.bm__button')!, at = document.activeElement as HTMLElement;
    const typing = at instanceof HTMLInputElement && at.type !== 'checkbox';
    if (e.key === 'Escape' && this.isOpen()) { this.menus.open.set(null); button.focus(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') this.move(e.key === 'ArrowDown' ? 1 : -1, at);
    else if (!typing && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) this.beside(e.key === 'ArrowRight' ? 1 : -1);
    else return;
    e.preventDefault();
    e.stopPropagation();   // the map has its own arrows
  }

  private move(way: number, at: HTMLElement): void {
    this.menus.open.set(this.name());
    setTimeout(() => {   // once the panel is there
      const items = [...this.host.querySelectorAll<HTMLElement>(ITEMS)], now = items.indexOf(at);
      items[now < 0 ? (way > 0 ? 0 : items.length - 1) : (now + way + items.length) % items.length]?.focus();
    });
  }

  private beside(way: number): void {
    const all = [...document.querySelectorAll<HTMLElement>('.topbar .bm__button')].filter(b => b.offsetParent);
    const next = all[(all.indexOf(this.host.querySelector<HTMLElement>('.bm__button')!) + way + all.length) % all.length];
    const open = this.isOpen();
    next?.focus();
    if (open) next?.click();
  }
}
