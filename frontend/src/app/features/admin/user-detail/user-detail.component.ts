import { Component, inject, OnInit, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Observable } from 'rxjs';
import { AdminService } from '../../../core/services/admin.service';
import {
  AdminUserDetail,
  AccessLevelDto,
  PermissionDto,
  PermissionOverride,
} from '../../../core/models/admin.models';

@Component({
  selector: 'app-admin-user-detail',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  template: `
    <div class="admin-page">

      <!-- ── Topbar ──────────────────────────────────────────────────── -->
      <nav class="admin-topbar" role="navigation" aria-label="Admin navigation">
        <a class="admin-topbar__brand" routerLink="/map">🎧 Noise2Quite</a>
        <span class="admin-topbar__sep"></span>
        <span class="admin-topbar__section">Admin</span>
        <div class="admin-topbar__nav">
          <a class="admin-topbar__nav-link admin-topbar__nav-link--active"
             routerLink="/admin">Users</a>
          <a class="admin-topbar__nav-link" routerLink="/admin/access-levels">Roles</a>
          <a class="admin-topbar__nav-link" routerLink="/admin/nights">Night runs</a>
          <a class="admin-topbar__nav-link" routerLink="/admin/stations">Stations</a>
          <a class="admin-topbar__nav-link" routerLink="/admin/measures">Measures</a>
          <a class="admin-topbar__nav-link" routerLink="/admin/analysis">Noise analysis</a>
          <a class="admin-topbar__nav-link" routerLink="/admin/charts">Route charts</a>
          <a class="admin-topbar__nav-link" routerLink="/admin/route-check">Route check</a>
        </div>
        <span class="admin-topbar__spacer"></span>
        <a class="admin-topbar__back" routerLink="/map">← Map</a>
      </nav>

      <div class="admin-content">
        <div class="admin-panel">
          <div class="admin-panel__header">
            <h1>User Detail</h1>
            <button class="admin-btn admin-btn--back" (click)="goBack()">← Back to Users</button>
          </div>

          @if (loading()) {
            <p class="admin-loading" aria-live="polite">Loading user…</p>
          } @else if (user()) {
            <!-- Basic info -->
            <dl class="admin-dl">
              <dt>ID</dt>           <dd style="font-family:monospace;font-size:0.72rem">{{ user()!.id }}</dd>
              <dt>Username</dt>     <dd>{{ user()!.username }}</dd>
              <dt>Email</dt>        <dd>{{ user()!.email }}</dd>
              <dt>Display Name</dt> <dd>{{ user()!.displayName ?? '—' }}</dd>
              <dt>First Name</dt>   <dd>{{ user()!.firstName ?? '—' }}</dd>
              <dt>Last Name</dt>    <dd>{{ user()!.lastName ?? '—' }}</dd>
              <dt>Phone</dt>        <dd>{{ user()!.phone ?? '—' }}</dd>
              <dt>Status</dt>
              <dd>
                <span class="admin-status"
                      [class.admin-status--active]="user()!.accountStatus === 'Active'"
                      [class.admin-status--disabled]="user()!.accountStatus === 'Disabled'"
                      [class.admin-status--pending]="user()!.accountStatus === 'Pending'"
                      [class.admin-status--locked]="user()!.accountStatus === 'Locked'">
                  {{ user()!.accountStatus }}
                </span>
              </dd>
              <dt>Second step</dt>
              <dd>
                @if (user()!.twoFactorEnabled) {
                  On <button class="admin-btn admin-btn--sm" (click)="onResetTwoFactor()">Turn off (lost phone)</button>
                } @else { Off }
              </dd>
              <dt>System Account</dt>
              <dd>
                @if (user()!.isSystemAccount) {
                  <span class="admin-badge admin-badge--system">🔒 Protected</span>
                } @else { — }
              </dd>
              <dt>Created</dt>    <dd>{{ user()!.createdAt | date:'medium' }}</dd>
              <dt>Last Login</dt> <dd>{{ user()!.lastLoginAt ? (user()!.lastLoginAt | date:'medium') : '—' }}</dd>
            </dl>

            <!-- Linked providers -->
            @if (user()!.externalProviders.length) {
              <div class="admin-section">
                <h2>Linked Login Providers</h2>
                <div style="display:flex;flex-wrap:wrap;gap:0.4rem">
                  @for (p of user()!.externalProviders; track p.providerKey) {
                    <span class="admin-badge">{{ p.provider }}</span>
                  }
                </div>
              </div>
            }

            @if (actionError()) {
              <div class="admin-error" role="alert">⚠ {{ actionError() }}</div>
            }

            <!-- Access level -->
            <div class="admin-section">
              <h2>Access Level</h2>
              <div style="display:flex;gap:0.65rem;align-items:center;flex-wrap:wrap">
                <select [(ngModel)]="selectedLevelId" class="admin-select" aria-label="Select access level">
                  @for (lvl of accessLevels(); track lvl.id) {
                    <option [ngValue]="lvl.id">{{ lvl.name }}</option>
                  }
                </select>
                <button class="admin-btn admin-btn--primary admin-btn--sm"
                        (click)="onChangeLevel()">Save</button>
              </div>
            </div>

            <!-- Account status -->
            <div class="admin-section">
              <h2>Account Status</h2>
              <div style="display:flex;gap:0.5rem;flex-wrap:wrap">
                <button class="admin-btn admin-btn--success admin-btn--sm"
                        [disabled]="user()!.accountStatus === 'Active'"
                        (click)="setStatus('Active')">✓ Activate</button>
                <button class="admin-btn admin-btn--danger admin-btn--sm"
                        [disabled]="user()!.isSystemAccount"
                        (click)="setStatus('Disabled')">✕ Disable</button>
                <button class="admin-btn admin-btn--sm"
                        [disabled]="user()!.isSystemAccount"
                        (click)="setStatus('Locked')">🔒 Lock</button>
              </div>
            </div>

            <!-- Password reset -->
            <div class="admin-section">
              <h2>Password Reset</h2>
              @if (resetSent()) {
                <p style="font-size:0.78rem;color:#16a34a;margin:0 0 0.5rem">
                  Link sent to {{ user()!.email }}. It works for one hour.
                </p>
              }
              <button class="admin-btn admin-btn--sm" (click)="onResetPassword()">Send Reset Link</button>
            </div>

            <!-- Effective permissions -->
            <div class="admin-section">
              <h2>Effective Permissions ({{ user()!.effectivePermissions.length }})</h2>
              <div style="display:flex;flex-wrap:wrap;gap:0.4rem">
                @for (p of user()!.effectivePermissions; track p) {
                  <span class="admin-badge">{{ p }}</span>
                }
              </div>
            </div>

            <!-- Permission overrides -->
            <div class="admin-section">
              <h2>Permission Overrides</h2>
              <table class="admin-perm-table">
                <thead>
                  <tr>
                    <th>Permission</th>
                    <th>Override</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  @for (perm of allPermissions(); track perm.id) {
                    <tr>
                      <td>
                        <span style="font-weight:600">{{ perm.code }}</span>
                        <br><small style="color:#9ca3af;font-size:0.7rem">{{ perm.category }}</small>
                      </td>
                      <td>
                        @if (getOverride(perm.id); as o) {
                          <span class="admin-status"
                                [class.admin-status--active]="o.type === 'Grant'"
                                [class.admin-status--disabled]="o.type === 'Deny'">{{ o.type }}</span>
                        } @else {
                          <span style="color:#9ca3af;font-size:0.72rem">Inherited</span>
                        }
                      </td>
                      <td style="display:flex;gap:0.3rem">
                        <button class="admin-btn admin-btn--sm admin-btn--success"
                                (click)="setOverride(perm.id, 'Grant')">Grant</button>
                        <button class="admin-btn admin-btn--sm admin-btn--danger"
                                (click)="setOverride(perm.id, 'Deny')">Deny</button>
                        @if (getOverride(perm.id)) {
                          <button class="admin-btn admin-btn--sm"
                                  (click)="removeOverride(perm.id)">Clear</button>
                        }
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>

            <!-- Delete user (danger zone) -->
            <div class="admin-section">
              <h2>Danger Zone</h2>
              @if (deleteError()) {
                <div class="admin-error" role="alert">⚠ {{ deleteError() }}</div>
              }
              @if (user()!.isSystemAccount) {
                <p style="font-size:0.78rem;color:#9ca3af">
                  🔒 This is a protected system account and cannot be deleted.
                </p>
              } @else {
                <button class="admin-btn admin-btn--danger"
                        (click)="onDeleteUser()">🗑 Delete User</button>
              }
            </div>
          }
        </div>
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    @use '../admin-shared' as *;
  `],
})
export class AdminUserDetailComponent implements OnInit {
  private readonly admin  = inject(AdminService);
  private readonly route  = inject(ActivatedRoute);
  private readonly router = inject(Router);

  user           = signal<AdminUserDetail | null>(null);
  accessLevels   = signal<AccessLevelDto[]>([]);
  allPermissions = signal<PermissionDto[]>([]);
  overrides      = signal<PermissionOverride[]>([]);
  loading        = signal(true);
  resetSent      = signal(false);
  deleteError    = signal<string | null>(null);
  actionError    = signal<string | null>(null);
  selectedLevelId = 2;

  private userId = '';

  ngOnInit(): void {
    this.userId = this.route.snapshot.params['id'];
    this.admin.getAccessLevels().subscribe(l => this.accessLevels.set(l));
    this.admin.getPermissions().subscribe(p => this.allPermissions.set(p));
    this.loadUser();
  }

  loadUser(): void {
    this.loading.set(true);
    this.admin.getUser(this.userId).subscribe({
      next: u => {
        this.user.set(u);
        this.selectedLevelId = u.accessLevelId;
        this.overrides.set(u.permissionOverrides);
        this.loading.set(false);
      },
      error: err => { this.loading.set(false); this.showRefusal(err); },
    });
  }

  getOverride(permId: number): PermissionOverride | undefined {
    return this.overrides().find(o => o.permissionId === permId);
  }

  onChangeLevel(): void {
    this.run(this.admin.setAccessLevel(this.userId, { accessLevelId: this.selectedLevelId }));
  }

  setStatus(status: string): void {
    this.run(this.admin.setStatus(this.userId, { status }));
  }

  setOverride(permId: number, type: 'Grant' | 'Deny'): void {
    this.run(this.admin.setPermissionOverride(this.userId, { permissionId: permId, type }));
  }

  removeOverride(permId: number): void {
    this.run(this.admin.removePermissionOverride(this.userId, permId));
  }

  /** Reloads the user afterwards, or says why the server refused. */
  private run(change: Observable<unknown>): void {
    this.actionError.set(null);
    change.subscribe({
      next:  () => this.loadUser(),
      error: err => this.showRefusal(err),
    });
  }

  private showRefusal(err: { error?: { error?: string } }): void {
    this.actionError.set(err?.error?.error ?? 'The change was not made. Please try again.');
  }

  onResetPassword(): void {
    this.resetSent.set(false);
    this.admin.triggerPasswordReset(this.userId).subscribe({
      next:  () => { this.actionError.set(null); this.resetSent.set(true); },
      error: err => this.showRefusal(err),
    });
  }

  onResetTwoFactor(): void {
    const u = this.user();
    if (!u || !confirm(`Turn off the second step of "${u.username}"? Their password alone will open the account. Make sure that it is really them who ask.`)) return;
    this.admin.resetTwoFactor(this.userId).subscribe({
      next:  () => { this.actionError.set(null); this.user.set({ ...u, twoFactorEnabled: false }); },
      error: err => this.showRefusal(err),
    });
  }

  onDeleteUser(): void {
    const u = this.user();
    if (!u || u.isSystemAccount) return;
    if (!confirm(`Permanently delete user "${u.username}"? This cannot be undone.`)) return;
    this.deleteError.set(null);
    this.admin.deleteUser(this.userId).subscribe({
      next:  () => this.router.navigate(['/admin']),
      error: (err) => this.deleteError.set(err?.error?.error ?? 'Failed to delete user.'),
    });
  }

  goBack(): void {
    this.router.navigate(['/admin']);
  }
}

