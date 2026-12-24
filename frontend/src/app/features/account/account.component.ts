import { Component, inject, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { ThemeService, readTheme } from '../../core/theme.service';
import { AuthService } from '../../core/auth/auth.service';
import { UserProfile, ChangePasswordRequest, TokenResponse, UpdateProfileRequest } from '../../core/auth/auth.models';
import { HasPermissionDirective } from '../../shared/directives/has-permission.directive';
import { environment } from '../../../environments/environment';
import { refusalMessage } from '../../core/services/refusal-message';

@Component({
  selector: 'app-account',
  standalone: true,
  imports: [CommonModule, FormsModule, HasPermissionDirective],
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
            <h1 class="account-card__title">My Account</h1>
            <p class="account-card__sub">{{ profile()?.accessLevel ?? 'Loading…' }}</p>
          </div>
        </div>

        @if (auth.currentUser()?.mustChangePassword) {
          <p class="account-card__notice" role="alert">
            This password was chosen for you. Change it below to get your permissions.
          </p>
        }

        <!-- Profile info -->
        @if (loadingProfile()) {
          <p class="account-card__loading">Loading…</p>
        } @else if (profile()) {
          <dl class="account-card__dl">
            <dt>Username</dt>    <dd>{{ profile()!.username }}</dd>
            <dt>Email</dt>       <dd>{{ profile()!.email }}</dd>
            <dt>Display Name</dt><dd>{{ profile()!.displayName ?? '—' }}</dd>
            <dt>First Name</dt>  <dd>{{ profile()!.firstName ?? '—' }}</dd>
            <dt>Last Name</dt>   <dd>{{ profile()!.lastName ?? '—' }}</dd>
            <dt>Phone</dt>       <dd>{{ profile()!.phone ?? '—' }}</dd>
            <dt>Language</dt>    <dd>{{ profile()!.preferredLanguage ?? '—' }}</dd>
            <dt>Time Zone</dt>   <dd>{{ profile()!.timeZone ?? '—' }}</dd>
            <dt>Theme</dt>       <dd>{{ profile()!.theme ?? '—' }}</dd>
            <dt>Member Since</dt><dd>{{ profile()!.createdAt | date:'medium' }}</dd>
            <dt>Last Login</dt>  <dd>{{ profile()!.lastLoginAt ? (profile()!.lastLoginAt | date:'medium') : '—' }}</dd>
          </dl>

          <!-- External providers -->
          @if (profile()!.externalProviders.length) {
            <h2 class="account-card__section">Linked Accounts</h2>
            <ul class="account-card__providers">
              @for (p of profile()!.externalProviders; track p.providerKey) {
                <li>{{ p.provider }}</li>
              }
            </ul>
          }

          <hr class="account-card__divider"/>

          <!-- Edit profile -->
          @if (editMode()) {
            <h2 class="account-card__section">Edit Profile</h2>
            <form (ngSubmit)="onSaveProfile()" class="account-card__edit-form">
              <label>Display Name
                <input [(ngModel)]="editProfile.displayName" name="displayName" />
              </label>
              <label>First Name
                <input [(ngModel)]="editProfile.firstName" name="firstName" />
              </label>
              <label>Last Name
                <input [(ngModel)]="editProfile.lastName" name="lastName" />
              </label>
              <label>Phone
                <input [(ngModel)]="editProfile.phone" name="phone" />
              </label>
              <label>Language
                <input [(ngModel)]="editProfile.preferredLanguage" name="preferredLanguage" placeholder="en" />
              </label>
              <label>Time Zone
                <select [(ngModel)]="editProfile.timeZone" name="timeZone">
                  <option value="">Browser default</option>
                  <optgroup label="UTC">
                    <option value="UTC">UTC</option>
                  </optgroup>
                  <optgroup label="Europe">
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
                  <optgroup label="Americas">
                    <option value="America/New_York">America/New_York (ET)</option>
                    <option value="America/Chicago">America/Chicago (CT)</option>
                    <option value="America/Denver">America/Denver (MT)</option>
                    <option value="America/Los_Angeles">America/Los_Angeles (PT)</option>
                    <option value="America/Toronto">America/Toronto (ET)</option>
                    <option value="America/Vancouver">America/Vancouver (PT)</option>
                    <option value="America/Sao_Paulo">America/Sao_Paulo (BRT)</option>
                    <option value="America/Mexico_City">America/Mexico_City (CST)</option>
                  </optgroup>
                  <optgroup label="Asia / Pacific">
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
                  <optgroup label="Africa">
                    <option value="Africa/Johannesburg">Africa/Johannesburg (SAST)</option>
                    <option value="Africa/Cairo">Africa/Cairo (EET)</option>
                    <option value="Africa/Lagos">Africa/Lagos (WAT)</option>
                  </optgroup>
                </select>
              </label>
              <label>Theme
                <select [(ngModel)]="editProfile.theme" name="theme"><option value="light">Light</option><option value="dark">Dark</option></select>
                <small>For the window of a noise station.</small>
              </label>
              <div class="account-card__edit-actions">
                <button type="submit" class="account-card__btn account-card__btn--save">Save</button>
                <button type="button" class="account-card__btn account-card__btn--cancel" (click)="editMode.set(false)">Cancel</button>
              </div>
            </form>
          } @else {
            <button class="account-card__btn account-card__btn--edit" (click)="startEdit()">Edit Profile</button>
          }

          <hr class="account-card__divider"/>

          <!-- Change password -->
          <h2 class="account-card__section">Change Password</h2>
          @if (pwMsg()) {
            <p class="account-card__{{ pwMsg()!.startsWith('Error') ? 'error' : 'success' }}">{{ pwMsg() }}</p>
          }
          <form (ngSubmit)="onChangePassword()" class="account-card__edit-form">
            <label>Current Password
              <input [type]="showPasswords() ? 'text' : 'password'" [(ngModel)]="currentPassword" name="currentPassword" required autocomplete="current-password" />
            </label>
            <label>New Password
              <input [type]="showPasswords() ? 'text' : 'password'" [(ngModel)]="newPassword" name="newPassword" required minlength="8" autocomplete="new-password" />
            </label>
            <label>Confirm New Password
              <input [type]="showPasswords() ? 'text' : 'password'" [(ngModel)]="confirmPassword" name="confirmPassword" required autocomplete="new-password" />
            </label>
            <label class="account-card__check">
              <input type="checkbox" name="showPasswords" [ngModel]="showPasswords()" (ngModelChange)="showPasswords.set($event)" />
              Show passwords
            </label>
            <button type="submit" class="account-card__btn account-card__btn--save">Change Password</button>
          </form>
        } @else if (profileError()) {
          <p class="account-card__error">⚠ {{ profileError() }}</p>
        }

        <div class="account-card__actions">
          <button class="account-card__btn account-card__btn--back" (click)="goToMap()">← Back to Map</button>
          <button *appHasPermission="'Feature.ViewAdminPanel'"
                  class="account-card__btn account-card__btn--admin"
                  (click)="goToAdmin()">🔧 Admin Panel</button>
          <button class="account-card__btn account-card__btn--logout" (click)="auth.logout()">Sign out</button>
        </div>
      </div>
    </div>
  `,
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
      &__loading { font-size: 0.8rem; color: #6b7280; }
      &__error   { font-size: 0.8rem; color: #dc2626; }
      &__success { font-size: 0.8rem; color: #16a34a; }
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
               &--logout { background: #fee2e2; color: #dc2626; &:hover { background: #fecaca; } } }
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
          this.profileError.set('Could not load profile from API.');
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
      preferredLanguage: p?.preferredLanguage ?? undefined,
      timeZone:          p?.timeZone ?? undefined,
      theme:             readTheme(p?.theme) ?? this.theme.theme(),
    };
    this.editMode.set(true);
  }

  onSaveProfile(): void {
    this.http.put(`${environment.apiBaseUrl}/api/user/profile`, this.editProfile)
      .subscribe({
        next: () => {
          this.editMode.set(false);
          this.theme.choose(readTheme(this.editProfile.theme) ?? 'light');
          this.ngOnInit(); // Reload profile
        },
        error: err => this.profileError.set(refusalMessage(err, 'Failed to update profile.')),
      });
  }

  onChangePassword(): void {
    this.pwMsg.set(null);
    if (!this.currentPassword || !this.newPassword) {
      this.pwMsg.set('Error: Fill in the current and the new password.');
      return;
    }
    // Browsers fill the new password with the saved one, unseen behind the dots.
    if (this.newPassword === this.currentPassword) {
      this.pwMsg.set('Error: The new password is the same as the current one. Your browser may have filled it in: tick "Show passwords" to check.');
      return;
    }
    if (this.newPassword !== this.confirmPassword) {
      this.pwMsg.set('Error: The two new passwords are not the same.');
      return;
    }
    const body: ChangePasswordRequest = {
      currentPassword: this.currentPassword,
      newPassword: this.newPassword,
    };
    this.http.put<TokenResponse>(`${environment.apiBaseUrl}/api/user/password`, body)
      .subscribe({
        next: (tokens) => {
          // The old session is over everywhere; the new one also brings the permissions withheld until now.
          this.auth.replaceSession(tokens);
          this.pwMsg.set('Password changed successfully.');
          this.currentPassword = '';
          this.newPassword = '';
          this.confirmPassword = '';
          this.showPasswords.set(false);
        },
        error: (err) => {
          this.pwMsg.set('Error: ' + refusalMessage(err, 'Failed to change password.'));
        },
      });
  }

  goToMap(): void { this.router.navigate(['/map']); }
  goToAdmin(): void { this.router.navigate(['/admin']); }
}

