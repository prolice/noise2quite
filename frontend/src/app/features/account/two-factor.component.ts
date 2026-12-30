import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, Input, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import qrcode from 'qrcode-generator';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';
import { TokenResponse, TwoFactorEnabled, TwoFactorSetup, TwoFactorState } from '../../core/auth/auth.models';
import { AuthService } from '../../core/auth/auth.service';
import { TextPipe, tr } from '../../core/i18n/i18n';
import { refusalMessage } from '../../core/services/refusal-message';

/** The QR code as one SVG path, drawn here: the secret goes to no other service. */
export function qrPath(text: string): { size: number; path: string } {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const size = qr.getModuleCount();
  let path = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (qr.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
  return { size, path };
}

/** Turns the second step of the sign-in on and off. */
@Component({
  selector: 'app-two-factor',
  standalone: true,
  imports: [FormsModule, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 id="two-factor">{{ 'Second step of the sign-in' | t }}</h2>
    @if (state(); as s) {
      @if (codes().length) {
        <p class="good" role="status">{{ 'Keep these recovery codes away from your phone, for example on paper. Each one opens your account once if you lose the phone. They are shown only now.' | t }}</p>
        <ul class="codes">@for (c of codes(); track c) { <li>{{ c }}</li> }</ul>
        <div>
          <button type="button" (click)="copy()">{{ (copied() ? 'Copied' : 'Copy') | t }}</button>
          <button type="button" class="main" (click)="codes.set([])">{{ 'I have kept them' | t }}</button>
        </div>
      } @else if (s.enabled) {
        <p>{{ 'On: a code from your phone is asked at each sign-in. Recovery codes left: {0}.' | t:s.recoveryCodesLeft }}</p>
        @if (asking(); as what) {
          <form (ngSubmit)="confirm(what)">
            <label>{{ 'Code of the application on your phone, or a recovery code' | t }}
              <input type="text" name="code" [(ngModel)]="typed" required maxlength="20" autocomplete="one-time-code" autocapitalize="none" spellcheck="false" />
            </label>
            @if (what === 'disable') { <p>{{ 'An administrator loses access to the administration until it is on again.' | t }}</p> }
            <div>
              <button type="button" (click)="cancel()">{{ 'Cancel' | t }}</button>
              <button type="submit" [class]="what === 'disable' ? 'danger' : 'main'" [disabled]="busy() || !typed">{{ (what === 'disable' ? 'Turn off' : 'New recovery codes') | t }}</button>
            </div>
          </form>
        } @else {
          <div>
            <button type="button" (click)="asking.set('codes')">{{ 'New recovery codes' | t }}</button>
            <button type="button" class="danger" (click)="asking.set('disable')">{{ 'Turn off' | t }}</button>
          </div>
        }
      } @else if (setup(); as key) {
        <ol>
          <li>{{ 'Open an authenticator application on your phone, for example Google Authenticator or Microsoft Authenticator.' | t }}</li>
          <li>{{ 'Scan this image with it.' | t }}
            <svg [attr.viewBox]="'-4 -4 ' + (qr.size + 8) + ' ' + (qr.size + 8)" role="img" [attr.aria-label]="'QR code for the application' | t" shape-rendering="crispEdges">
              <rect x="-4" y="-4" [attr.width]="qr.size + 8" [attr.height]="qr.size + 8" fill="#fff"/><path [attr.d]="qr.path" fill="#000"/>
            </svg>
            <small>{{ 'Or type this key:' | t }} <code>{{ spaced(key.secret) }}</code></small></li>
          <li>{{ 'Type the code of 6 digits that it shows.' | t }}</li>
        </ol>
        <form (ngSubmit)="enable()">
          <label>{{ 'Code' | t }}
            <input type="text" name="code" [(ngModel)]="typed" required maxlength="7" inputmode="numeric" autocomplete="one-time-code" />
          </label>
          <div>
            <button type="button" (click)="cancel()">{{ 'Cancel' | t }}</button>
            <button type="submit" class="main" [disabled]="busy() || !typed">{{ 'Turn on' | t }}</button>
          </div>
        </form>
      } @else {
        <p>{{ 'With it, your password alone no longer opens your account: a code from your phone is asked too.' | t }}</p>
        @if (hasPassword && opening()) {
          <form (ngSubmit)="begin()">
            <label>{{ 'Current Password' | t }}
              <input type="password" name="password" [(ngModel)]="typed" required autocomplete="current-password" />
            </label>
            <div>
              <button type="button" (click)="cancel()">{{ 'Cancel' | t }}</button>
              <button type="submit" class="main" [disabled]="busy() || !typed">{{ 'Continue' | t }}</button>
            </div>
          </form>
        } @else {
          <button type="button" class="main" [disabled]="busy()" (click)="hasPassword ? opening.set(true) : begin()">{{ 'Turn on' | t }}</button>
        }
      }
    }
    @if (error()) { <p class="bad" role="alert">{{ error() }}</p> }
  `,
  styles: [`
    :host { display: block; }
    h2 { margin: 0 0 .6rem; color: #374151; font-size: .85rem; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; }
    p, li { margin: 0 0 .6rem; color: #374151; font-size: .82rem; }
    ol { padding-left: 1.2rem; }
    svg { display: block; width: 200px; height: 200px; margin: .5rem 0; border: 1px solid #e2e8f0; border-radius: 8px; }
    small { display: block; color: #6b7280; }
    code { color: #111827; font-size: .85rem; overflow-wrap: anywhere; }
    .codes { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: .3rem 1rem; margin: 0; padding: .6rem .8rem; border-radius: 8px; background: #f1f5f9; list-style: none;
      li { margin: 0; font-family: ui-monospace, monospace; } }
    .good { color: #15803d; }
    .bad { margin-top: .6rem; color: #dc2626; }
    label { display: flex; flex-direction: column; gap: .2rem; color: #374151; font-size: .78rem; font-weight: 600; }
    input { padding: .45rem .65rem; border: 1px solid #d1d5db; border-radius: 8px; font: inherit; }
    form p { margin-top: .6rem; }
    div { display: flex; gap: .5rem; margin-top: .6rem; }
    button { padding: .5rem 1rem; border: 0; border-radius: 8px; background: #f1f5f9; color: #374151; font-family: inherit; font-size: .82rem; font-weight: 600; cursor: pointer; }
    .main { background: #2563eb; color: #fff; }
    .danger { background: #fee2e2; color: #b91c1c; }
    button:disabled { opacity: .55; cursor: not-allowed; }
  `],
})
export class TwoFactorComponent implements OnInit {
  @Input({ required: true }) hasPassword = true;
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly url  = `${environment.apiBaseUrl}/api/user/two-factor`;

  readonly state   = signal<TwoFactorState | null>(null);
  readonly setup   = signal<TwoFactorSetup | null>(null);
  readonly codes   = signal<string[]>([]);
  readonly asking  = signal<'disable' | 'codes' | null>(null);
  readonly opening = signal(false);
  readonly busy    = signal(false);
  readonly copied  = signal(false);
  readonly error   = signal<string | null>(null);
  qr = { size: 0, path: '' };
  typed = '';

  ngOnInit(): void { this.load(); }

  private load(): void {
    this.http.get<TwoFactorState>(this.url).subscribe({
      next: s => this.state.set(s), error: () => this.error.set(tr('Could not load profile from API.')),
    });
  }

  begin(): void {
    this.send(this.http.post<TwoFactorSetup>(`${this.url}/setup`, { password: this.typed }), key => {
      this.qr = qrPath(key.uri);
      this.setup.set(key);
    });
  }

  enable(): void {
    this.send(this.http.post<TwoFactorEnabled>(`${this.url}/enable`, { code: this.typed }), on => {
      this.auth.replaceSession(on.tokens);   // the other sessions have ended
      this.show(on.recoveryCodes);
    });
  }

  confirm(what: 'disable' | 'codes'): void {
    if (what === 'codes') this.send(this.http.post<{ recoveryCodes: string[] }>(`${this.url}/codes`, { code: this.typed }), r => this.show(r.recoveryCodes));
    else this.send(this.http.post<TokenResponse>(`${this.url}/disable`, { code: this.typed }), tokens => {
      this.auth.replaceSession(tokens);
      this.cancel();
      this.load();
    });
  }

  cancel(): void {
    this.asking.set(null);
    this.opening.set(false);
    this.setup.set(null);
    this.error.set(null);
    this.typed = '';
  }

  async copy(): Promise<void> {
    try { await navigator.clipboard.writeText(this.codes().join('\n')); this.copied.set(true); } catch { /* they can be selected */ }
  }

  spaced(secret: string): string { return secret.replace(/(.{4})(?=.)/g, '$1 '); }

  private show(codes: string[]): void {
    this.cancel();
    this.copied.set(false);
    this.codes.set(codes);
    this.load();
  }

  private send<T>(request: Observable<T>, then: (answer: T) => void): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    request.subscribe({
      next: answer => { this.busy.set(false); this.typed = ''; then(answer); },
      error: err => { this.busy.set(false); this.typed = ''; this.error.set(refusalMessage(err, tr('This did not work. Try again later.'))); },
    });
  }
}
