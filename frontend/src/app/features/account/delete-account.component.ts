import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, Input, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { environment } from '../../../environments/environment';
import { AuthService } from '../../core/auth/auth.service';
import { TextPipe, tr } from '../../core/i18n/i18n';
import { refusalMessage } from '../../core/services/refusal-message';

/** Erases the account for good, once its password, or its address when it has none, is typed. */
@Component({
  selector: 'app-delete-account',
  standalone: true,
  imports: [FormsModule, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 id="delete">{{ 'Delete my account' | t }}</h2>
    @if (open()) {
      <p>{{ 'Your profile, your settings, your points and your linked sign-ins are erased at once. There is no way back.' | t }}</p>
      <form (ngSubmit)="remove()">
        <label>{{ (hasPassword ? 'Type your password to confirm' : 'Type the email address of the account to confirm') | t }}
          <input [type]="hasPassword ? 'password' : 'email'" name="confirmation" [(ngModel)]="confirmation" required
                 [attr.autocomplete]="hasPassword ? 'current-password' : 'off'" />
        </label>
        @if (error()) { <p class="bad" role="alert">{{ error() }}</p> }
        <div>
          <button type="button" (click)="close()">{{ 'Cancel' | t }}</button>
          <button type="submit" class="danger" [disabled]="busy() || !confirmation">{{ 'Delete for good' | t }}</button>
        </div>
      </form>
    } @else {
      <button type="button" class="danger" (click)="open.set(true)">{{ 'Delete my account' | t }}</button>
    }
  `,
  styles: [`
    :host { display: block; }
    h2 { margin: 0 0 .6rem; color: #374151; font-size: .85rem; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; }
    p { margin: 0 0 .6rem; color: #374151; font-size: .82rem; }
    .bad { margin-top: .6rem; color: #dc2626; }
    label { display: flex; flex-direction: column; gap: .2rem; color: #374151; font-size: .78rem; font-weight: 600; }
    input { padding: .45rem .65rem; border: 1px solid #d1d5db; border-radius: 8px; font: inherit; }
    div { display: flex; gap: .5rem; margin-top: .6rem; }
    button { padding: .5rem 1rem; border: 0; border-radius: 8px; background: #f1f5f9; color: #374151; font-family: inherit; font-size: .82rem; font-weight: 600; cursor: pointer; }
    .danger { background: #fee2e2; color: #b91c1c; }
    .danger:hover:enabled { background: #fecaca; }
    button:disabled { opacity: .55; cursor: not-allowed; }
  `],
})
export class DeleteAccountComponent {
  @Input({ required: true }) hasPassword = true;
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  readonly open  = signal(false);
  readonly busy  = signal(false);
  readonly error = signal<string | null>(null);
  confirmation = '';

  close(): void {
    this.open.set(false);
    this.error.set(null);
    this.confirmation = '';
  }

  remove(): void {
    if (this.busy() || !this.confirmation) return;
    this.busy.set(true);
    this.error.set(null);
    this.http.post(`${environment.apiBaseUrl}/api/user/delete`, { confirmation: this.confirmation }).subscribe({
      next: () => void this.auth.accountDeleted(),
      error: err => { this.busy.set(false); this.error.set(refusalMessage(err, tr('The account could not be deleted. Try again later.'))); },
    });
  }
}
