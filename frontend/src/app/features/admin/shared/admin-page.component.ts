import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { AdminBarComponent } from './admin-bar.component';

/** Frame of a page of the administration: its bar, then what is given inside. */
@Component({
  selector: 'app-admin-page',
  standalone: true,
  imports: [AdminBarComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="admin-page">
      <app-admin-bar [active]="active()" [scope]="scope()" />
      <main class="admin-content"><ng-content/></main>
    </div>`,
  styleUrl: '../_admin-shared.scss',
  styles: `.admin-content { max-width: 1440px; } :host-context([data-theme='dark']) .admin-page { background: #0b1424; }`,
})
export class AdminPageComponent {
  readonly active = input.required<string>();
  /** See AdminBarComponent. */
  readonly scope  = input<string>('page');
}
