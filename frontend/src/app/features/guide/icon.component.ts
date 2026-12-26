import { ChangeDetectionStrategy, Component, Input } from '@angular/core';

/** [path, filled]. Drawn here on a grid of 24: a phone or a computer without emoji shows them all the same. */
const ICONS = {
  plane:   ['M12 2c.8 0 1.4 1 1.4 2.4V9l7.6 4.6v1.9L13.4 13v5l2.4 1.8V21L12 20l-3.8 1v-1.2L10.6 18v-5L3 15.5v-1.9L10.6 9V4.4C10.6 3 11.2 2 12 2z', true],
  play:    ['M8 5l11 7-11 7z', true],
  pause:   ['M7 5h4v14H7zM13 5h4v14h-4z', true],
  route:   ['M4 18c4 0 3-12 8-12s4 12 8 12', false],
  peaks:   ['M3 19l6-10 4 6 2-3 6 7z', false],
  book:    ['M5 4h9a4 4 0 0 1 4 4v12H9a4 4 0 0 1-4-4zM5 16a4 4 0 0 1 4-4h9', false],
  plus:    ['M12 5v14M5 12h14', false],
  antenna: ['M12 13v8M8 21h8M12 13a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM7 6a7 7 0 0 0 0 10M17 6a7 7 0 0 1 0 10', false],
  sound:   ['M4 10v4h4l5 4V6L8 10zM16 9a4 4 0 0 1 0 6M18.500 6.500a8 8 0 0 1 0 11', false],
  pin:     ['M12 21s7-6.200 7-11a7 7 0 0 0-14 0c0 4.800 7 11 7 11zM12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', false],
  user:    ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0', false],
  map:     ['M9 4L3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14', false],
  headset: ['M4 14v-2a8 8 0 0 1 16 0v2M4 14h3v6H6a2 2 0 0 1-2-2zM20 14h-3v6h1a2 2 0 0 0 2-2z', false],
} as const;
export type IconId = keyof typeof ICONS;

@Component({
  selector: 'app-icon',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path [attr.d]="icon[0]" [class.solid]="icon[1]"/></svg>`,
  styles: `:host { display: inline-flex; width: 1em; height: 1em; } svg { width: 100%; height: 100%; } path { fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; } .solid { fill: currentColor; stroke: none; }`,
})
export class IconComponent {
  @Input({ required: true }) name!: IconId;
  get icon() { return ICONS[this.name]; }
}
