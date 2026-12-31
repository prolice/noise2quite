import { fromServer } from './server-texts';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, catchError, debounceTime, of, switchMap, tap } from 'rxjs';
import { airportCode } from '../../../core/airport/airport-choice';
import { AuthService } from '../../../core/auth/auth.service';
import { AdminService } from '../../../core/services/admin.service';
import { FeatureSettings, SettingKnob } from '../../../core/models/setting.models';
import { tr } from '../../../core/i18n/i18n';

/** What a slider is called, and what moving it does. */
export interface KnobText { label: string; about: string; unit?: string; group: string; percent?: boolean }

export const same = (a: FeatureSettings | null, b: FeatureSettings | null): boolean => !!a && !!b && Object.keys(a).every(k => a[k] === b[k]);

/** Settings that are moved, tried on what really happened, then saved. Each page says what to ask and draws the answer. */
export abstract class SettingLab<R> {
  protected abstract readonly path: 'forecast' | 'which-aircraft';
  /** The question for the server; null while something is missing. */
  protected abstract question(draft: FeatureSettings): object | null;

  protected readonly admin   = inject(AdminService);
  protected readonly http    = inject(HttpClient);
  protected readonly leaving = inject(DestroyRef);
  readonly canSave  = inject(AuthService).hasPermission('Feature.ManagePublicVnp');
  /** The airport of the page: that of the trials. The settings themselves are those of the site. */
  readonly icao     = airportCode();

  readonly knobs    = signal<SettingKnob[]>([]);
  readonly used     = signal<FeatureSettings | null>(null);
  readonly defaults = signal<FeatureSettings | null>(null);
  readonly draft    = signal<FeatureSettings | null>(null);
  readonly result   = signal<R | null>(null);
  readonly busy     = signal(false);
  readonly saving   = signal(false);
  readonly note     = signal<{ bad: boolean; text: string } | null>(null);
  readonly changed  = computed(() => !!this.draft() && !same(this.draft(), this.used()));
  readonly usual    = computed(() => same(this.draft(), this.defaults()));
  private readonly asked = new Subject<void>();

  load(): void {
    this.asked.pipe(
      debounceTime(250),
      switchMap(() => {
        const draft = this.draft(), question = draft && this.question(draft);
        if (!question) return of(null);
        this.busy.set(true);
        return this.admin.tryFeature<R>(this.path, question).pipe(
          tap(() => this.note.update(n => n?.bad ? null : n)),
          catchError((e: HttpErrorResponse) => { this.note.set({ bad: true, text: reasonOf(e) }); return of(null); }));
      }), takeUntilDestroyed(this.leaving),
    ).subscribe(r => { this.busy.set(false); if (r) this.result.set(r); });
    this.admin.getFeatureSettings(this.path).pipe(takeUntilDestroyed(this.leaving)).subscribe({
      next: s => { this.knobs.set(s.knobs); this.used.set(s.used); this.defaults.set(s.defaults); this.draft.set({ ...s.used }); this.ask(); },
      error: (e: HttpErrorResponse) => this.note.set({ bad: true, text: reasonOf(e) }),
    });
  }

  /** Tries what is on the screen, once the slider rests. */
  ask(): void { this.asked.next(); }

  set(name: string, value: number): void {
    this.draft.update(d => d && { ...d, [name]: value });
    this.ask();
  }
  back(to: FeatureSettings | null): void { if (to) { this.draft.set({ ...to }); this.ask(); } }

  save(): void {
    const draft = this.draft();
    if (!draft) return;
    this.saving.set(true);
    this.admin.setFeatureSettings(this.path, draft).pipe(takeUntilDestroyed(this.leaving)).subscribe({
      next:  () => { this.saving.set(false); this.used.set({ ...draft }); this.note.set({ bad: false, text: tr('Saved. Everybody has these settings from now on.') }); this.ask(); },
      error: (e: HttpErrorResponse) => { this.saving.set(false); this.note.set({ bad: true, text: reasonOf(e) }); },
    });
  }
}

export const reasonOf = (e: HttpErrorResponse): string => fromServer(e.error?.detail ?? e.error?.error ?? (typeof e.error === 'string' ? e.error : undefined)) ?? (e.status === 429 ? tr('Too many trials in a short time. Wait a minute.') : tr('The server does not answer.'));
