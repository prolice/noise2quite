import { Component, inject, OnInit, signal, ChangeDetectionStrategy } from '@angular/core';
import { Subscription } from 'rxjs';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { AdminService } from '../../../core/services/admin.service';
import {
  PaginatedResult,
  UserListItem,
  AccessLevelDto,
} from '../../../core/models/admin.models';

@Component({
  selector: 'app-admin-user-list',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  template: `
    <div class="admin-page">

      <!-- ── Topbar (matches main app header.topbar) ──────────────────── -->
      <nav class="admin-topbar" role="navigation" aria-label="Admin navigation">
        <a class="admin-topbar__brand" routerLink="/map" title="Noise2Quite — back to map">
          🎧 Noise2Quite
        </a>
        <span class="admin-topbar__sep"></span>
        <span class="admin-topbar__section">Admin</span>
        <div class="admin-topbar__nav">
          <a class="admin-topbar__nav-link admin-topbar__nav-link--active"
             routerLink="/admin">Users</a>
          <a class="admin-topbar__nav-link"
             routerLink="/admin/access-levels">Roles</a>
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

      <!-- ── Content ──────────────────────────────────────────────────── -->
      <div class="admin-content">
        <div class="admin-panel">
          <div class="admin-panel__header">
            <h1>User Management</h1>
            <div class="admin-panel__actions">
              <button class="admin-btn admin-btn--primary admin-btn--sm"
                      (click)="goToRoles()" title="Manage role permissions">
                🔑 Role Permissions
              </button>
            </div>
          </div>

          @if (maxPoints() !== null) {
            <form class="ul-limit" (ngSubmit)="saveMaxPoints()">
              <label for="max-points">Private noise points per user</label>
              <input id="max-points" name="maxPoints" type="number" min="0" max="50" step="1" required class="admin-input"
                     [ngModel]="maxPoints()" (ngModelChange)="maxPoints.set($event); maxPointsMsg.set('')"
                     [disabled]="!canSetMaxPoints" />
              @if (canSetMaxPoints) { <button type="submit" class="admin-btn admin-btn--primary admin-btn--sm">Save</button> }
              <span role="status">{{ maxPointsMsg() }}</span>
              <small>Lowering it removes no existing point.</small>
            </form>
          }

          <!-- Filters -->
          <div class="admin-panel__filters">
            <input type="text"
                   [(ngModel)]="search"
                   (ngModelChange)="onFilterChange()"
                   placeholder="Search users…"
                   class="admin-input"
                   aria-label="Search users" />
            <select [(ngModel)]="filterLevel" (ngModelChange)="onFilterChange()" class="admin-select"
                    aria-label="Filter by access level">
              <option [ngValue]="undefined">All Levels</option>
              @for (lvl of accessLevels(); track lvl.id) {
                <option [ngValue]="lvl.id">{{ lvl.name }}</option>
              }
            </select>
            <select [(ngModel)]="filterStatus" (ngModelChange)="onFilterChange()" class="admin-select"
                    aria-label="Filter by status">
              <option value="">All Statuses</option>
              <option value="Active">Active</option>
              <option value="Disabled">Disabled</option>
              <option value="Pending">Pending</option>
              <option value="Locked">Locked</option>
            </select>
          </div>

          @if (error()) {
            <div class="admin-error" role="alert">⚠ {{ error() }}</div>
          }

          <!-- Loading state -->
          @if (loading()) {
            <p class="admin-loading" aria-live="polite">Loading users…</p>
          } @else if ((result()?.totalCount ?? 0) === 0) {
            <p class="admin-empty">No users match the current filters.</p>
          } @else {
            <!-- Users table -->
            <div class="admin-table-wrap">
              <table class="admin-table" aria-label="Users list">
                <thead>
                  <tr>
                    <th>Username</th>
                    <th>Email</th>
                    <th>Display Name</th>
                    <th>Level</th>
                    <th>Status</th>
                    <th>Providers</th>
                    <th>Created</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  @for (user of result()?.items ?? []; track user.id) {
                    <tr>
                      <td>{{ user.username }}</td>
                      <td>{{ user.email }}</td>
                      <td>{{ user.displayName ?? '—' }}</td>
                      <td><span class="admin-badge">{{ user.accessLevel }}</span></td>
                      <td>
                        <span class="admin-status"
                              [class.admin-status--active]="user.accountStatus === 'Active'"
                              [class.admin-status--disabled]="user.accountStatus === 'Disabled'"
                              [class.admin-status--pending]="user.accountStatus === 'Pending'"
                              [class.admin-status--locked]="user.accountStatus === 'Locked'">
                          {{ user.accountStatus }}
                        </span>
                      </td>
                      <td>{{ user.providers.join(', ') }}</td>
                      <td>{{ user.createdAt | date:'dd MMM yyyy' }}</td>
                      <td>
                        <button class="admin-btn admin-btn--sm" (click)="viewUser(user.id)"
                                title="View user details">View</button>
                        <button class="admin-btn admin-btn--sm"
                                [class.admin-btn--danger]="user.accountStatus === 'Active'"
                                [class.admin-btn--success]="user.accountStatus !== 'Active'"
                                [disabled]="user.isSystemAccount && user.accountStatus === 'Active'"
                                (click)="toggleStatus(user)">
                          {{ user.accountStatus === 'Active' ? 'Disable' : 'Enable' }}
                        </button>
                        @if (!user.isSystemAccount) {
                          <button class="admin-btn admin-btn--sm admin-btn--danger"
                                  (click)="deleteUser(user)">Delete</button>
                        } @else {
                          <span class="admin-badge admin-badge--system"
                                title="System account — cannot be deleted">🔒</span>
                        }
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>

            <!-- Pagination -->
            @if (result()) {
              <div class="admin-pagination">
                <span>{{ result()!.totalCount }} user{{ result()!.totalCount === 1 ? '' : 's' }} total</span>
                <div class="admin-pagination__controls">
                  <button [disabled]="page <= 1" (click)="prevPage()">← Prev</button>
                  <span>Page {{ page }} / {{ totalPages() }}</span>
                  <button [disabled]="page >= totalPages()" (click)="nextPage()">Next →</button>
                </div>
              </div>
            }
          }
        </div>
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    @use '../admin-shared' as *;
    .ul-limit { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin-bottom: 0.9rem; font-size: 0.8rem; color: #374151; }
    .ul-limit input { width: 4.5rem; }
    .ul-limit small { color: #6b7280; }
  `],
})
export class AdminUserListComponent implements OnInit {
  private readonly admin  = inject(AdminService);
  private readonly router = inject(Router);

  result       = signal<PaginatedResult<UserListItem> | null>(null);
  accessLevels = signal<AccessLevelDto[]>([]);
  loading      = signal(true);
  error        = signal<string | null>(null);

  search = '';
  filterLevel: number | undefined;
  filterStatus = '';
  page = 1;
  pageSize = 25;

  totalPages = () => Math.max(1, Math.ceil((this.result()?.totalCount ?? 0) / this.pageSize));

  /** Null until it is known. */
  readonly maxPoints       = signal<number | null>(null);
  readonly maxPointsMsg    = signal('');
  readonly canSetMaxPoints = inject(AuthService).hasPermission('Feature.ManagePublicVnp');

  saveMaxPoints(): void {
    const max = this.maxPoints();
    if (max === null || !Number.isInteger(max) || max < 0 || max > 50) { this.maxPointsMsg.set('Give a number from 0 to 50.'); return; }
    this.admin.setPrivatePointsLimit(max).subscribe({
      next:  () => this.maxPointsMsg.set('Saved.'),
      error: err => this.maxPointsMsg.set(err?.error?.error ?? 'Not saved. Please try again.'),
    });
  }

  ngOnInit(): void {
    this.admin.getPrivatePointsLimit().subscribe({ next: l => this.maxPoints.set(l.maxPerUser), error: () => { /* not shown */ } });
    this.admin.getAccessLevels().subscribe(levels => this.accessLevels.set(levels));
    this.loadUsers();
  }

  onFilterChange(): void {
    this.page = 1;
    this.loadUsers();
  }

  /** One answer at a time: a slow one for an older search must not come after. */
  private asked?: Subscription;

  loadUsers(): void {
    this.loading.set(true);
    this.error.set(null);
    this.asked?.unsubscribe();
    this.asked = this.admin.getUsers({
      search:        this.search || undefined,
      accessLevelId: this.filterLevel,
      status:        this.filterStatus || undefined,
      page:          this.page,
      pageSize:      this.pageSize,
    }).subscribe({
      next: r => {
        this.result.set(r);
        this.loading.set(false);
      },
      error: err => {
        this.error.set(err?.error?.error ?? 'Failed to load users. Please try again.');
        this.loading.set(false);
      },
    });
  }

  prevPage(): void { this.page = Math.max(1, this.page - 1); this.loadUsers(); }
  nextPage(): void { this.page = Math.min(this.totalPages(), this.page + 1); this.loadUsers(); }

  viewUser(id: string): void {
    this.router.navigate(['/admin/users', id]);
  }

  toggleStatus(user: UserListItem): void {
    const newStatus = user.accountStatus === 'Active' ? 'Disabled' : 'Active';
    this.admin.setStatus(user.id, { status: newStatus }).subscribe({
      next:  () => this.loadUsers(),
      error: err => this.error.set(err?.error?.error ?? 'Failed to update status.'),
    });
  }

  deleteUser(user: UserListItem): void {
    if (user.isSystemAccount) return;
    if (!confirm(`Delete user "${user.username}"? This action cannot be undone.`)) return;
    this.admin.deleteUser(user.id).subscribe({
      next:  () => this.loadUsers(),
      error: err => this.error.set(err?.error?.error ?? 'Failed to delete user.'),
    });
  }

  goToRoles(): void {
    this.router.navigate(['/admin/access-levels']);
  }
}

