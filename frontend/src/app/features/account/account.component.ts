import { Component, inject, OnInit, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { ThemeService, readTheme } from '../../core/theme.service';
import { AuthService } from '../../core/auth/auth.service';
import { MIN_PASSWORD_LENGTH, UserProfile, ChangePasswordRequest, TokenResponse, UpdateProfileRequest } from '../../core/auth/auth.models';
import { HasPermissionDirective } from '../../shared/directives/has-permission.directive';
import { environment } from '../../../environments/environment';
import { refusalMessage } from '../../core/services/refusal-message';
import { DeleteAccountComponent } from './delete-account.component';
import { TwoFactorComponent } from './two-factor.component';
import { RouteProofComponent } from './route-proof.component';
import { ACCESS_LEVEL_WORDS, LANGUAGES, TextPipe, chooseLanguage, language, readLanguage, tr } from '../../core/i18n/i18n';

@Component({
  selector: 'app-account',
  standalone: true,
  imports: [CommonModule, FormsModule, HasPermissionDirective, RouteProofComponent, DeleteAccountComponent, TwoFactorComponent, RouterLink, TextPipe],
  template: `
    <div class="account-page">
      <div class="account-card">

        <div class="account-card__header">
          <span class="account-card__avatar">
            @if (profile()?.avatarUrl) {
              <img [src]="profile()!.avatarUrl!" alt="Avatar" class="account-card__avatar-img" />
            } @else {
              👤
            }
          </span>
          <div>
            <h1 class="account-card__title">{{ 'My Account' | t }}</h1>
            <p class="account-card__sub">{{ profile() ? levelName(profile()!.accessLevel) : ('Loading…' | t) }}</p>
          </div>
        </div>

        @if (auth.currentUser()?.mustChangePassword) {
          <p class="account-card__notice" role="alert">
            {{ 'This password was chosen for you. Change it below to get your permissions.' | t }}
          </p>
        } @else if (auth.currentUser()?.mustEnableTwoFactor) {
          <p class="account-card__notice" role="alert">
            {{ 'Turn on the second step of the sign-in, below, to open the administration.' | t }}
          </p>
        }

        <!-- Profile info -->
        @if (loadingProfile()) {
          <p class="account-card__loading">{{ 'Loading…' | t }}</p>
        } @else if (profile()) {
          <dl class="account-card__dl">
            <dt>{{ 'Username' | t }}</dt>    <dd>{{ profile()!.username }}</dd>
            <dt>{{ 'Email' | t }}</dt>       <dd>{{ profile()!.email }}</dd>
            <dt>{{ 'Display Name' | t }}</dt><dd>{{ profile()!.displayName ?? '—' }}</dd>
            <dt>{{ 'First Name' | t }}</dt>  <dd>{{ profile()!.firstName ?? '—' }}</dd>
            <dt>{{ 'Last Name' | t }}</dt>   <dd>{{ profile()!.lastName ?? '—' }}</dd>
            <dt>{{ 'Phone' | t }}</dt>       <dd>{{ profile()!.phone ?? '—' }}</dd>
            <dt>{{ 'Language' | t }}</dt>    <dd>{{ languageName(profile()!.preferredLanguage) }}</dd>
            <dt>{{ 'Time Zone' | t }}</dt>   <dd>{{ profile()!.timeZone ?? '—' }}</dd>
            <dt>{{ 'Theme' | t }}</dt>       <dd>{{ profile()!.theme ?? '—' }}</dd>
            <dt>{{ 'Member Since' | t }}</dt><dd>{{ profile()!.createdAt | date:'medium' }}</dd>
            <dt>{{ 'Last Login' | t }}</dt>  <dd>{{ profile()!.lastLoginAt ? (profile()!.lastLoginAt | date:'medium') : '—' }}</dd>
          </dl>

          <!-- External providers -->
          @if (profile()!.externalProviders.length) {
            <h2 class="account-card__section">{{ 'Linked Accounts' | t }}</h2>
            <ul class="account-card__providers">
              @for (p of profile()!.externalProviders; track p.providerKey) {
                <li>{{ p.provider }}</li>
              }
            </ul>
          }

          <hr class="account-card__divider"/>

          <!-- Edit profile -->
          @if (editMode()) {
            <h2 class="account-card__section">{{ 'Edit Profile' | t }}</h2>
            @if (profileError()) { <p class="account-card__error" role="alert">⚠ {{ profileError() }}</p> }
            <form (ngSubmit)="onSaveProfile()" class="account-card__edit-form">
              <label>{{ 'Display Name' | t }}
                <input [(ngModel)]="editProfile.displayName" name="displayName" />
              </label>
              <label>{{ 'First Name' | t }}
                <input [(ngModel)]="editProfile.firstName" name="firstName" />
              </label>
              <label>{{ 'Last Name' | t }}
                <input [(ngModel)]="editProfile.lastName" name="lastName" />
              </label>
              <label>{{ 'Phone' | t }}
                <input [(ngModel)]="editProfile.phone" name="phone" />
              </label>
              <label>{{ 'Language' | t }}
                <select [(ngModel)]="editProfile.preferredLanguage" name="preferredLanguage">
                  @for (l of languages; track l.id) { <option [value]="l.id">{{ l.name }}</option> }
                </select>
              </label>
              <label>{{ 'Time Zone' | t }}
                <select [(ngModel)]="editProfile.timeZone" name="timeZone">
                  <option value="">{{ 'Browser default' | t }}</option>
                  <optgroup label="UTC">
                    <option value="UTC">UTC</option>
                  </optgroup>
                  <optgroup [label]="'Europe' | t">
                    <option value="Europe/London">Europe/London (GMT/BST)</option>
                    <option value="Europe/Paris">Europe/Paris (CET/CEST)</option>
                    <option value="Europe/Brussels">Europe/Brussels (CET/CEST)</option>
                    <option value="Europe/Berlin">Europe/Berlin (CET/CEST)</option>
                    <option value="Europe/Amsterdam">Europe/Amsterdam (CET/CEST)</option>
                    <option value="Europe/Zurich">Europe/Zurich (CET/CEST)</option>
                    <option value="Europe/Madrid">Europe/Madrid (CET/CEST)</option>
                    <option value="Europe/Rome">Europe/Rome (CET/CEST)</option>
                    <option value="Europe/Warsaw">Europe/Warsaw (CET/CEST)</option>
                    <option value="Europe/Athens">Europe/Athens (EET/EEST)</option>
                    <option value="Europe/Helsinki">Europe/Helsinki (EET/EEST)</option>
                    <option value="Europe/Moscow">Europe/Moscow (MSK)</option>
                  </optgroup>
                  <optgroup [label]="'Americas' | t">
                    <option value="America/New_York">America/New_York (ET)</option>
                    <option value="America/Chicago">America/Chicago (CT)</option>
                    <option value="America/Denver">America/Denver (MT)</option>
                    <option value="America/Los_Angeles">America/Los_Angeles (PT)</option>
                    <option value="America/Toronto">America/Toronto (ET)</option>
                    <option value="America/Vancouver">America/Vancouver (PT)</option>
                    <option value="America/Sao_Paulo">America/Sao_Paulo (BRT)</option>
                    <option value="America/Mexico_City">America/Mexico_City (CST)</option>
                  </optgroup>
                  <optgroup [label]="'Asia / Pacific' | t">
                    <option value="Asia/Dubai">Asia/Dubai (GST)</option>
                    <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
                    <option value="Asia/Bangkok">Asia/Bangkok (ICT)</option>
                    <option value="Asia/Singapore">Asia/Singapore (SGT)</option>
                    <option value="Asia/Shanghai">Asia/Shanghai (CST)</option>
                    <option value="Asia/Tokyo">Asia/Tokyo (JST)</option>
                    <option value="Asia/Seoul">Asia/Seoul (KST)</option>
                    <option value="Australia/Sydney">Australia/Sydney (AEST/AEDT)</option>
                    <option value="Pacific/Auckland">Pacific/Auckland (NZST/NZDT)</option>
                  </optgroup>
                  <optgroup [label]="'Africa' | t">
                    <option value="Africa/Johannesburg">Africa/Johannesburg (SAST)</option>
                    <option value="Africa/Cairo">Africa/Cairo (EET)</option>
                    <option value="Africa/Lagos">Africa/Lagos (WAT)</option>
                  </optgroup>
                </select>
              </label>
              <label>{{ 'Theme' | t }}
                <select [(ngModel)]="editProfile.theme" name="theme"><option value="light">{{ 'Light' | t }}</option><option value="dark">{{ 'Dark' | t }}</option></select>
                <small>{{ 'For the window of a noise station.' | t }}</small>
              </label>
              <div class="account-card__edit-actions">
                <button type="submit" class="account-card__btn account-card__btn--save">{{ 'Save' | t }}</button>
                <button type="button" class="account-card__btn account-card__btn--cancel" (click)="editMode.set(false)">{{ 'Cancel' | t }}</button>
              </div>
            </form>
          } @else {
            <button class="account-card__btn account-card__btn--edit" (click)="startEdit()">{{ 'Edit Profile' | t }}</button>
          }

          <hr class="account-card__divider"/>

          <!-- Charts handed in to open the check of the routes flown: draws nothing for the accounts that may not open it -->
          <app-route-proof />

          <!-- Change password -->
          <h2 class="account-card__section">{{ 'Change Password' | t }}</h2>
          @if (pwMsg()) {
            <p class="account-card__{{ pwDone() ? 'success' : 'error' }}">{{ pwMsg() }}</p>
          }
          <form (ngSubmit)="onChangePassword()" class="account-card__edit-form">
            <label>{{ 'Current Password' | t }}
              <input [type]="showPasswords() ? 'text' : 'password'" [(ngModel)]="currentPassword" name="currentPassword" required autocomplete="current-password" />
            </label>
            <label>{{ 'New Password' | t }}
              <input [type]="showPasswords() ? 'text' : 'password'" [(ngModel)]="newPassword" name="newPassword" required minlength="12" autocomplete="new-password" [placeholder]="'Min. 12 characters' | t" />
            </label>
            <label>{{ 'Confirm New Password' | t }}
              <input [type]="showPasswords() ? 'text' : 'password'" [(ngModel)]="confirmPassword" name="confirmPassword" required autocomplete="new-password" />
            </label>
            <label class="account-card__check">
              <input type="checkbox" name="showPasswords" [ngModel]="showPasswords()" (ngModelChange)="showPasswords.set($event)" />
              {{ 'Show passwords' | t }}
            </label>
            <button type="submit" class="account-card__btn account-card__btn--save" [disabled]="saving()">{{ 'Change Password' | t }}</button>
          </form>

          <hr class="account-card__divider"/>
          <app-two-factor [hasPassword]="profile()!.hasPassword" />

          <hr class="account-card__divider"/>
          <app-delete-account [hasPassword]="profile()!.hasPassword" />
        } @else if (profileError()) {
          <p class="account-card__error">⚠ {{ profileError() }}</p>
        }

        <div class="account-card__actions">
          <button class="account-card__btn account-card__btn--back" (click)="goToMap()">← {{ 'Back to Map' | t }}</button>
          <button *appHasPermission="'Feature.ViewAdminPanel'"
                  class="account-card__btn account-card__btn--admin"
                  (click)="goToAdmin()">🔧 {{ 'Admin Panel' | t }}</button>
          <button class="account-card__btn account-card__btn--logout" (click)="auth.logout()">{{ 'Sign out' | t }}</button>
        </div>
        <p class="account-card__privacy"><a routerLink="/privacy">{{ 'Privacy' | t }}</a></p>
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    .account-page {
      height: 100vh;
      height: 100dvh;
      overflow-y: auto;
      background: #f1f5f9;
      display: flex;
      align-items: flex-start;
      justify-content: center;
      padding: 2rem 1.5rem;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    }
    .account-card {
      background: #fff;
      border-radius: 14px;
      box-shadow: 0 4px 24px rgba(0,0,0,0.10);
      padding: 2rem;
      width: 100%;
      max-width: 520px;

      &__header { display: flex; align-items: center; gap: 1rem; margin-bottom: 1.25rem; }
      &__avatar { font-size: 2.5rem; width: 56px; height: 56px; border-radius: 50%;
                   background: #eff6ff; border: 2px solid #bfdbfe; display: flex;
                   align-items: center; justify-content: center; overflow: hidden; }
      &__avatar-img { width: 100%; height: 100%; object-fit: cover; }
      &__title { font-size: 1.2rem; font-weight: 700; color: #111827; margin: 0; }
      &__sub   { font-size: 0.78rem; color: #6b7280; margin: 0.15rem 0 0; }

      &__section { font-size: 0.85rem; font-weight: 600; color: #374151; margin: 0 0 0.6rem;
                    text-transform: uppercase; letter-spacing: 0.04em; }
      &__dl { display: grid; grid-template-columns: auto 1fr; gap: 0.3rem 1rem; margin: 0 0 1rem;
              dt { font-size: 0.75rem; font-weight: 600; color: #6b7280; white-space: nowrap; }
              dd { font-size: 0.82rem; color: #111827; margin: 0; word-break: break-all; } }
      &__divider { border: none; border-top: 1px solid #f1f5f9; margin: 1rem 0; }
      &__notice  { font-size: 0.82rem; color: #92400e; background: #fef3c7; border-radius: 8px;
                   padding: 0.6rem 0.8rem; margin: 0 0 1rem; }
      &__privacy { margin: 1rem 0 0; text-align: center; font-size: 0.78rem; a { color: #2563eb; } }
      &__loading { font-size: 0.8rem; color: #6b7280; }
      &__error   { font-size: 0.8rem; color: #dc2626; }
      &__success { font-size: 0.8rem; color: #15803d; }
      &__providers { list-style: none; padding: 0; display: flex; gap: 0.5rem;
                     li { background: #eff6ff; border-radius: 6px; padding: 0.3rem 0.6rem;
                          font-size: 0.75rem; color: #2563eb; font-weight: 600; } }
      &__edit-form { display: flex; flex-direction: column; gap: 0.6rem;
                     label { display: flex; flex-direction: column; gap: 0.2rem;
                             font-size: 0.78rem; font-weight: 600; color: #374151; }
                     input, select { padding: 0.45rem 0.65rem; border: 1px solid #d1d5db;
                             border-radius: 8px; font-size: 0.82rem; font-family: inherit; }
                     select { background: #fff; cursor: pointer; }
                     .account-card__check { flex-direction: row; align-items: center; gap: 0.45rem; font-weight: 400; cursor: pointer; } }
      &__edit-actions { display: flex; gap: 0.5rem; }
      &__actions { display: flex; gap: 0.75rem; margin-top: 1.5rem; justify-content: flex-end; flex-wrap: wrap; }
      &__btn { border: none; border-radius: 8px; padding: 0.5rem 1rem; font-size: 0.82rem;
               font-weight: 600; cursor: pointer; transition: background 0.15s;
               &--back   { background: #f1f5f9; color: #374151; &:hover { background: #e2e8f0; } }
               &--edit   { background: #eff6ff; color: #2563eb; &:hover { background: #dbeafe; } }
               &--save   { background: #2563eb; color: #fff; &:hover { background: #1d4ed8; } }
               &--cancel { background: #f1f5f9; color: #374151; &:hover { background: #e2e8f0; } }
               &--admin  { background: #fef3c7; color: #92400e; &:hover { background: #fde68a; } }
               &--logout { background: #fee2e2; color: #b91c1c; &:hover { background: #fecaca; } } }
    }
  `],
})
export class AccountComponent implements OnInit {
  readonly auth          = inject(AuthService);
  private  readonly theme = inject(ThemeService);
  private  readonly http = inject(HttpClient);
  private  readonly router = inject(Router);

  readonly loadingProfile = signal(true);
  readonly profile        = signal<UserProfile | null>(null);
  readonly profileError   = signal<string | null>(null);
  readonly editMode       = signal(false);
  readonly pwMsg          = signal<string | null>(null);
  readonly pwDone         = signal(false);
  /** A request is on its way: a second click does nothing. */
  readonly saving         = signal(false);
  readonly levelName      = (name: string) => tr(ACCESS_LEVEL_WORDS[name] ?? name);   // one line: see i18n.spec
  readonly languages      = LANGUAGES;

  editProfile: UpdateProfileRequest = {};
  currentPassword = '';
  newPassword = '';
  confirmPassword = '';
  readonly showPasswords  = signal(false);

  ngOnInit(): void {
    this.http.get<UserProfile>(`${environment.apiBaseUrl}/api/user/profile`)
      .subscribe({
        next:  p  => { this.profile.set(p); this.loadingProfile.set(false); },
        error: () => {
          this.profileError.set(tr('Could not load profile from API.'));
          this.loadingProfile.set(false);
        },
      });
  }

  startEdit(): void {
    const p = this.profile();
    this.editProfile = {
      displayName:       p?.displayName ?? undefined,
      firstName:         p?.firstName ?? undefined,
      lastName:          p?.lastName ?? undefined,
      phone:             p?.phone ?? undefined,
      preferredLanguage: language(),   // the one of this browser: the flag menu may have changed it since the profile was saved
      timeZone:          p?.timeZone ?? undefined,
      theme:             readTheme(p?.theme) ?? this.theme.theme(),
    };
    this.profileError.set(null);
    this.editMode.set(true);
  }

  onSaveProfile(): void {
    if (this.saving()) return;
    this.saving.set(true);
    this.profileError.set(null);
    this.http.put(`${environment.apiBaseUrl}/api/user/profile`, this.editProfile)
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.editMode.set(false);
          this.theme.choose(readTheme(this.editProfile.theme) ?? 'light');
          const chosen = readLanguage(this.editProfile.preferredLanguage);
          if (chosen && chosen !== language()) { chooseLanguage(chosen); return; }   // the page starts again
          this.ngOnInit(); // Reload profile
        },
        error: err => { this.saving.set(false); this.profileError.set(refusalMessage(err, tr('Failed to update profile.'))); },
      });
  }

  onChangePassword(): void {
    this.pwMsg.set(null);
    this.pwDone.set(false);
    if (!this.currentPassword || !this.newPassword) {
      this.pwMsg.set(tr('Fill in the current and the new password.'));
      return;
    }
    // Browsers fill the new password with the saved one, unseen behind the dots.
    if (this.newPassword === this.currentPassword) {
      this.pwMsg.set(tr('The new password is the same as the current one. Your browser may have filled it in: tick "Show passwords" to check.'));
      return;
    }
    if (this.newPassword !== this.confirmPassword) {
      this.pwMsg.set(tr('The two new passwords are not the same.'));
      return;
    }
    if (this.newPassword.length < MIN_PASSWORD_LENGTH) {
      this.pwMsg.set(tr('Password must be at least 12 characters.'));
      return;
    }
    if (this.saving()) return;
    this.saving.set(true);
    const body: ChangePasswordRequest = {
      currentPassword: this.currentPassword,
      newPassword: this.newPassword,
    };
    this.http.put<TokenResponse>(`${environment.apiBaseUrl}/api/user/password`, body)
      .subscribe({
        next: (tokens) => {
          this.saving.set(false);
          // The old session is over everywhere; the new one also brings the permissions withheld until now.
          this.auth.replaceSession(tokens);
          this.pwDone.set(true);
          this.pwMsg.set(tr('Password changed successfully.'));
          this.currentPassword = '';
          this.newPassword = '';
          this.confirmPassword = '';
          this.showPasswords.set(false);
        },
        error: (err) => {
          this.saving.set(false);
          this.pwMsg.set(refusalMessage(err, tr('Failed to change password.')));
        },
      });
  }

  /** The field was free text before it was a list. */
  languageName(value: string | null | undefined): string { return LANGUAGES.find(l => l.id === readLanguage(value))?.name ?? '—'; }

  goToMap(): void { this.router.navigate(['/map']); }
  goToAdmin(): void { this.router.navigate(['/admin']); }
}

