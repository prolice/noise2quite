import { ChangeDetectionStrategy, Component, ElementRef, Input, ViewChild } from '@angular/core';
import { TextPipe } from '../i18n/i18n';
import { HELP, HelpId, HelpTopic } from './help-topics';

let last = 0;
const EDGE = 10;

/**
 * A discreet "?" in the header of a window. It opens a few words above everything (popover: no window can cut it),
 * with a link to the documentation in another tab, so that the map stays as it is.
 */
@Component({
  selector: 'app-help',
  standalone: true,
  imports: [TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!bubbles) { <a class="mark" [href]="'#/docs/' + topic.chapter" target="_blank" rel="noopener" [attr.aria-label]="('Help' | t) + ': ' + topic.title" [title]="topic.title">?</a> }
    <button #mark type="button" class="mark" [hidden]="!bubbles" [attr.popovertarget]="id" [attr.aria-label]="('Help' | t) + ': ' + topic.title" [title]="'Help' | t">?</button>
    <div #bubble popover [hidden]="!bubbles" [id]="id" class="bubble" role="group" [attr.aria-label]="topic.title" (toggle)="place($event)">
      <b>{{ topic.title }}</b>
      <p>{{ topic.text }}</p>
      <a [href]="'#/docs/' + topic.chapter" target="_blank" rel="noopener" (click)="bubble.hidePopover()">{{ 'Learn more' | t }} <span aria-hidden="true">→</span></a>
    </div>`,
  styles: `
    :host { display: inline-flex; flex: none; margin: 0 -2px; }
    .mark[hidden], .bubble[hidden] { display: none; } a.mark { text-decoration: none; }
    .mark { display: grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 50%; background: radial-gradient(circle, transparent 8.2px, currentColor 8.8px 9.4px, transparent 10px); color: inherit; font: 700 .7rem/1 inherit; font-family: inherit; opacity: .85; cursor: help; transition: opacity .15s, transform .15s; }
    .mark:hover, .mark:has(+ :popover-open) { opacity: 1; transform: scale(1.1); }
    .mark:focus-visible { opacity: 1; outline: 2px solid currentColor; outline-offset: 2px; }
    .bubble { position: fixed; inset: auto; width: min(290px, calc(100vw - 20px)); margin: 0; padding: .85rem 1rem; border: 1px solid rgba(147, 197, 253, .35); border-radius: 12px; background: #14213d; color: #e2e8f0;
      font: 400 .84rem/1.5 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; letter-spacing: normal; text-align: left; text-transform: none; white-space: normal; cursor: default; box-shadow: 0 16px 40px rgba(2, 8, 23, .45); }
    .bubble:popover-open { animation: up .18s cubic-bezier(.2, .9, .3, 1.2); }
    b { color: #fff; } p { margin: .25rem 0 .6rem; }
    a { display: inline-block; padding: .2rem 0; color: #93c5fd; font-weight: 600; } a:hover { color: #fff; }
    a:focus-visible { outline: 2px solid #93c5fd; outline-offset: 2px; border-radius: 3px; }
    a span { display: inline-block; transition: transform .15s; } a:hover span { transform: translateX(3px); }
    @keyframes up { from { opacity: 0; transform: translateY(5px) scale(.97); } }
    @media (prefers-reduced-motion: reduce) { .bubble:popover-open { animation: none; } .mark, a span { transition: none; } }`,
  // The map and the windows underneath must not take the clicks: they would move, zoom or select.
  host: { '(keydown.escape)': 'onEscape($event)', '(click)': '$event.stopPropagation()', '(dblclick)': '$event.stopPropagation()', '(mousedown)': '$event.stopPropagation()', '(wheel)': '$event.stopPropagation()' },
})
export class HelpComponent {
  topic: HelpTopic = HELP.legend;
  @Input({ required: true, alias: 'topic' }) set _topic(id: HelpId) { this.topic = HELP[id]; }
  readonly id = `help-${++last}`;
  @ViewChild('mark')   private mark!: ElementRef<HTMLElement>;
  @ViewChild('bubble') private bubble!: ElementRef<HTMLElement>;

  /** Older browsers (Safari before 17, Firefox before 125) have no popover: there the mark is the link itself. */
  readonly bubbles = 'popover' in HTMLElement.prototype;

  /** Escape closes the words only, not the window they are in: the focus is still on the mark. */
  onEscape(e: Event): void {
    if (this.bubbles && this.bubble.nativeElement.matches(':popover-open')) e.stopPropagation();
  }

  /** Under the button, or above it when there is no room; always inside the page. */
  place(e: Event): void {
    if ((e as ToggleEvent).newState !== 'open') return;
    const at = this.mark.nativeElement.getBoundingClientRect(), box = this.bubble.nativeElement, { offsetWidth: w, offsetHeight: h } = box;
    const under = at.bottom + 8, fits = under + h <= innerHeight - EDGE;
    box.style.left = `${Math.max(EDGE, Math.min(innerWidth - w - EDGE, at.left + at.width / 2 - w / 2))}px`;
    box.style.top  = `${fits ? under : Math.max(EDGE, at.top - h - 8)}px`;
  }
}
