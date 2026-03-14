import { Component, inject, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AdminService } from '../../../core/services/admin.service';
import {
  PaginatedResult,
  UserListItem,
  AccessLevelDto,
} from '../../../core/models/admin.models';

@Component({
  selector: 'app-admin-user-list',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <div class="admin-page">
      <div class="admin-panel">
        <div class="admin-panel__header">
          <h1>User Management</h1>
          <div style="display: flex; gap: 0.5rem;">
            <button class="admin-btn admin-btn--primary admin-btn--sm"
                    (click)="goToRoles()" title="Manage role permissions">
              🔑 Role Permissions
            </button>
            <button class="admin-btn admin-btn--back" (click)="goBack()">← Back to Account</button>
          </div>
        </div>

        <!-- Filters -->
        <div class="admin-panel__filters">
          <input type="text"
                 [(ngModel)]="search"
                 (ngModelChange)="loadUsers()"
                 placeholder="Search users…"
                 class="admin-input" />
          <select [(ngModel)]="filterLevel" (ngModelChange)="loadUsers()" class="admin-select">
            <option [ngValue]="undefined">All Levels</option>
            @for (lvl of accessLevels(); track lvl.id) {
              <option [ngValue]="lvl.id">{{ lvl.name }}</option>
            }
          </select>
          <select [(ngModel)]="filterStatus" (ngModelChange)="loadUsers()" class="admin-select">
            <option value="">All Statuses</option>
            <option value="Active">Active</option>
            <option value="Disabled">Disabled</option>
            <option value="Pending">Pending</option>
            <option value="Locked">Locked</option>
          </select>
        </div>

        <!-- Users table -->
        @if (loading()) {
          <p class="admin-loading">Loading…</p>
        } @else {
          <div class="admin-table-wrap">
            <table class="admin-table">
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
                      <span class="admin-status" [class.admin-status--active]="user.accountStatus === 'Active'"
                            [class.admin-status--disabled]="user.accountStatus === 'Disabled'">
                        {{ user.accountStatus }}
                      </span>
                    </td>
                    <td>{{ user.providers.join(', ') }}</td>
                    <td>{{ user.createdAt | date:'short' }}</td>
                    <td>
                      <button class="admin-btn admin-btn--sm" (click)="viewUser(user.id)">View</button>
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
                        <span class="admin-badge admin-badge--system" title="System account — cannot be deleted">🔒</span>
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
              <span>{{ result()!.totalCount }} users total</span>
              <div class="admin-pagination__controls">
                <button [disabled]="page <= 1" (click)="page = page - 1; loadUsers()">← Prev</button>
                <span>Page {{ page }}</span>
                <button [disabled]="page * pageSize >= result()!.totalCount" (click)="page = page + 1; loadUsers()">Next →</button>
              </div>
            </div>
          }
        }
      </div>
    </div>
  `,
  styles: [`
    @use '../admin-shared' as *;
  `],
})
export class AdminUserListComponent implements OnInit {
  private readonly admin  = inject(AdminService);
  private readonly router = inject(Router);

  result       = signal<PaginatedResult<UserListItem> | null>(null);
  accessLevels = signal<AccessLevelDto[]>([]);
  loading      = signal(true);

  search = '';
  filterLevel: number | undefined;
  filterStatus = '';
  page = 1;
  pageSize = 25;

  ngOnInit(): void {
    this.admin.getAccessLevels().subscribe(levels => this.accessLevels.set(levels));
    this.loadUsers();
  }

  loadUsers(): void {
    this.loading.set(true);
    this.admin.getUsers({
      search:        this.search || undefined,
      accessLevelId: this.filterLevel,
      status:        this.filterStatus || undefined,
      page:          this.page,
      pageSize:      this.pageSize,
    }).subscribe(r => {
      this.result.set(r);
      this.loading.set(false);
    });
  }

  viewUser(id: string): void {
    this.router.navigate(['/admin/users', id]);
  }

  toggleStatus(user: UserListItem): void {
    const newStatus = user.accountStatus === 'Active' ? 'Disabled' : 'Active';
    this.admin.setStatus(user.id, { status: newStatus }).subscribe(() => this.loadUsers());
  }

  deleteUser(user: UserListItem): void {
    if (user.isSystemAccount) return;
    if (!confirm(`Delete user "${user.username}"? This action cannot be undone.`)) return;
    this.admin.deleteUser(user.id).subscribe({
      next:  () => this.loadUsers(),
      error: (err) => alert(err?.error?.error ?? 'Failed to delete user.'),
    });
  }

  goBack(): void {
    this.router.navigate(['/account']);
  }

  goToRoles(): void {
    this.router.navigate(['/admin/access-levels']);
  }
}

