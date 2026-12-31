import { fromServer, levelName } from '../shared/server-texts';
import { Component, inject, OnInit, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { AdminService } from '../../../core/services/admin.service';
import { AccessLevelDto, PermissionDto } from '../../../core/models/admin.models';
import { TextPipe, tr } from '../../../core/i18n/i18n';

/**
 * Access Level Permission Management
 *
 * Allows admins to view and toggle which permissions each access level (role) has.
 * Changes are applied incrementally via POST/DELETE per-permission endpoints.
 *
 * Route: /admin/access-levels  (requires Feature.ViewAdminPanel + Feature.ManageRoles)
 */
@Component({
  selector: 'app-admin-access-levels',
  standalone: true,
  imports: [CommonModule, RouterLink, TextPipe],
  template: `
    <div class="admin-page">

      <!-- ── Topbar (matches main app header.topbar) ──────────────────── -->
      <nav class="admin-topbar" role="navigation" [attr.aria-label]="'Admin navigation' | t">
        <a class="admin-topbar__brand" routerLink="/map" [title]="'Noise2Quite — back to map' | t">
          🎧 Noise2Quite
        </a>
        <span class="admin-topbar__sep"></span>
        <span class="admin-topbar__section">{{ 'Admin' | t }}</span>
        <div class="admin-topbar__nav">
          <a class="admin-topbar__nav-link" routerLink="/admin">{{ 'Users' | t }}</a>
          <a class="admin-topbar__nav-link admin-topbar__nav-link--active"
             routerLink="/admin/access-levels">{{ 'Roles' | t }}</a>
          <a class="admin-topbar__nav-link" routerLink="/admin/airports">{{ 'Airports' | t }}</a>
          <a class="admin-topbar__nav-link" routerLink="/admin/nights">{{ 'Night runs' | t }}</a>
          <a class="admin-topbar__nav-link" routerLink="/admin/stations">{{ 'Stations' | t }}</a>
          <a class="admin-topbar__nav-link" routerLink="/admin/measures">{{ 'Measures' | t }}</a>
          <a class="admin-topbar__nav-link" routerLink="/admin/analysis">{{ 'Noise analysis' | t }}</a>
          <a class="admin-topbar__nav-link" routerLink="/admin/charts">{{ 'Route charts' | t }}</a>
          <a class="admin-topbar__nav-link" routerLink="/admin/route-check">{{ 'Route check' | t }}</a>
          <a class="admin-topbar__nav-link" routerLink="/admin/forecast">{{ 'Forecast' | t }}</a>
          <a class="admin-topbar__nav-link" routerLink="/admin/which-aircraft">{{ 'Which aircraft' | t }}</a>
        </div>
        <span class="admin-topbar__spacer"></span>
        <a class="admin-topbar__back" routerLink="/map">← {{ 'Map' | t }}</a>
      </nav>

      <div class="admin-content">
        <div class="admin-panel">
          <div class="admin-panel__header">
            <h1>{{ 'Role Permissions' | t }}</h1>
            <button class="admin-btn admin-btn--back" (click)="goBack()">← {{ 'Back to Users' | t }}</button>
          </div>

        <p class="admin-desc">
          {{ 'Assign or revoke permissions for each access level (role). Changes take effect on the user\\'s next token refresh.' | t }}
        </p>

        @if (loading()) {
          <p class="admin-loading">{{ 'Loading…' | t }}</p>
        } @else {
          <!-- Permission grid: rows = permissions, columns = levels -->
          <div class="al-wrap">
            <table class="al-table">
              <thead>
                <tr>
                  <th class="al-th-perm">{{ 'Permission' | t }}</th>
                  @for (level of levels(); track level.id) {
                    <th class="al-th-level" [title]="said(level.description) ?? levelName(level.name)">
                      <span class="al-level-name">{{ levelName(level.name) }}</span>
                      <span class="al-level-badge" [class.al-level-badge--default]="level.isDefault">
                        @if (level.isDefault) { {{ 'default' | t }} }
                      </span>
                    </th>
                  }
                </tr>
              </thead>
              <tbody>
                @for (group of permissionGroups(); track group.category) {
                  <!-- Category header row -->
                  <tr class="al-category-row">
                    <td [attr.colspan]="levels().length + 1" class="al-category-cell">
                      {{ said(group.category) }}
                    </td>
                  </tr>
                  <!-- Permission rows -->
                  @for (perm of group.permissions; track perm.id) {
                    <tr>
                      <td class="al-td-perm">
                        <span class="al-perm-name">{{ said(perm.displayName) }}</span>
                        <span class="al-perm-code">{{ perm.code }}</span>
                      </td>
                      @for (level of levels(); track level.id) {
                        <td class="al-td-check">
                          <label class="al-toggle"
                                 [title]="hasPermission(level.id, perm.id) ? ('Remove from {0}' | t:levelName(level.name)) : ('Add to {0}' | t:levelName(level.name))">
                            <input type="checkbox"
                                   [checked]="hasPermission(level.id, perm.id)"
                                   [disabled]="saving()"
                                   (change)="onToggle(level.id, perm.id, $any($event.target).checked)" />
                            <span class="al-toggle__mark"
                                  [class.al-toggle__mark--on]="hasPermission(level.id, perm.id)">
                              {{ hasPermission(level.id, perm.id) ? '✓' : '' }}
                            </span>
                          </label>
                        </td>
                      }
                    </tr>
                  }
                }
              </tbody>
            </table>
          </div>

          @if (saveError()) {
            <p class="admin-error">⚠ {{ saveError() }}</p>
          }
        }
        </div><!-- /.admin-panel -->
      </div><!-- /.admin-content -->
    </div><!-- /.admin-page -->
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [`
    @use '../admin-shared' as *;

    .admin-desc {
      font-size: 0.8rem;
      color: #6b7280;
      margin: 0 0 1.25rem;
    }

    .al-wrap {
      overflow-x: auto;
    }

    .al-table {
      border-collapse: collapse;
      width: 100%;
      min-width: 600px;
      font-size: 0.78rem;

      th, td { border: 1px solid #e5e7eb; padding: 0.4rem 0.6rem; }
    }

    .al-th-perm {
      text-align: left;
      min-width: 200px;
      background: #f9fafb;
      font-weight: 600;
      color: #374151;
    }

    .al-th-level {
      text-align: center;
      background: #f9fafb;
      min-width: 90px;
      font-weight: 600;
      color: #374151;
    }

    .al-level-name {
      display: block;
      font-size: 0.78rem;
    }

    .al-level-badge {
      display: block;
      font-size: 0.6rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: transparent;
      &--default { color: #2563eb; }
    }

    .al-category-row td {
      background: #eff6ff;
      font-size: 0.68rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.07em;
      color: #1e40af;
      padding: 0.35rem 0.6rem;
    }

    .al-td-perm {
      vertical-align: middle;
    }
    .al-perm-name {
      display: block;
      font-weight: 600;
      color: #111827;
    }
    .al-perm-code {
      display: block;
      font-size: 0.67rem;
      color: #9ca3af;
      font-family: ui-monospace, monospace;
    }

    .al-td-check {
      text-align: center;
      vertical-align: middle;
    }

    .al-toggle {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;

      input { display: none; }
    }

    .al-toggle__mark {
      width: 24px;
      height: 24px;
      border: 2px solid #d1d5db;
      border-radius: 6px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 0.82rem;
      font-weight: 700;
      color: transparent;
      transition: background 0.15s, border-color 0.15s;

      &--on {
        background: #2563eb;
        border-color: #2563eb;
        color: #fff;
      }
    }

    .al-toggle:hover .al-toggle__mark:not(.al-toggle__mark--on) {
      border-color: #93c5fd;
      background: #eff6ff;
    }

    .admin-error {
      font-size: 0.8rem;
      color: #dc2626;
      margin-top: 0.75rem;
    }
  `],
})
export class AdminAccessLevelsComponent implements OnInit {
  private readonly admin  = inject(AdminService);
  private readonly router = inject(Router);

  levels      = signal<AccessLevelDto[]>([]);
  allPerms    = signal<PermissionDto[]>([]);
  loading     = signal(true);
  saving      = signal(false);
  saveError   = signal<string | null>(null);

  /**
   * Per-level set of granted permissionIds for fast O(1) lookup.
   * Map<levelId, Set<permissionId>>
   */
  private permMap = new Map<number, Set<number>>();

  readonly said = fromServer;
  readonly levelName = levelName;
  /** Permissions grouped by category for table rendering. */
  permissionGroups = signal<{ category: string; permissions: PermissionDto[] }[]>([]);

  ngOnInit(): void {
    let levelsLoaded = false;
    let permsLoaded  = false;

    this.admin.getAccessLevels().subscribe(levels => {
      this.levels.set(levels);
      this.permMap.clear();
      for (const level of levels) {
        this.permMap.set(level.id, new Set(level.permissions.map(p => p.id)));
      }
      levelsLoaded = true;
      if (permsLoaded) this.loading.set(false);
    });

    this.admin.getPermissions().subscribe(perms => {
      this.allPerms.set(perms);
      // Group by category
      const groups = new Map<string, PermissionDto[]>();
      for (const p of perms) {
        if (!groups.has(p.category)) groups.set(p.category, []);
        groups.get(p.category)!.push(p);
      }
      this.permissionGroups.set(
        [...groups.entries()].map(([cat, ps]) => ({ category: cat, permissions: ps }))
      );
      permsLoaded = true;
      if (levelsLoaded) this.loading.set(false);
    });
  }

  hasPermission(levelId: number, permId: number): boolean {
    return this.permMap.get(levelId)?.has(permId) ?? false;
  }

  onToggle(levelId: number, permId: number, checked: boolean): void {
    this.saveError.set(null);
    this.saving.set(true);

    const obs = checked
      ? this.admin.addAccessLevelPermission(levelId, permId)
      : this.admin.removeAccessLevelPermission(levelId, permId);

    obs.subscribe({
      next: () => {
        // Update local map immediately for snappy UI
        const set = this.permMap.get(levelId) ?? new Set<number>();
        if (checked) set.add(permId); else set.delete(permId);
        this.permMap.set(levelId, set);
        // Trigger signal re-read by re-setting levels (no-op data-wise but refreshes template)
        this.saving.set(false);
      },
      error: (err) => {
        this.saveError.set(fromServer(err?.error?.error) ?? tr('Failed to update permission. Please retry.'));
        this.saving.set(false);
      },
    });
  }

  goBack(): void {
    this.router.navigate(['/admin']);
  }
}

