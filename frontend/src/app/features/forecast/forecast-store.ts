import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { tr } from '../../core/i18n/i18n';
import { ForecastDay, NoiseForecast } from '../../core/models/forecast.models';
import { ApiService } from '../../core/services/api.service';
import { storage } from '../../core/utils/safe-storage';

const STATION = 'n2q.forecast.station';
/** Time on each block when the day plays (ms). */
const STEP_MS = 1_700;
/** Read again when the window opens later than this. */
const FRESH_MS = 15 * 60_000;

/** The forecast, and the hour of it that is shown: the window and the map say the same thing. */
@Injectable({ providedIn: 'root' })
export class ForecastStore {
  private readonly api = inject(ApiService);

  /** The window on the map. */
  readonly open     = signal(false);
  readonly forecast = signal<NoiseForecast | null>(null);
  readonly problem  = signal<string | null>(null);
  readonly date     = signal<string | null>(null);
  readonly index    = signal(0);
  readonly playing  = signal(false);
  private readonly wanted = signal(storage.getItem(STATION));
  private readAt = 0;
  private timer?: ReturnType<typeof setInterval>;

  readonly station = computed(() => { const all = this.forecast()?.stations ?? []; return all.find(s => s.id === this.wanted()) ?? all[0] ?? null; });
  readonly day     = computed<ForecastDay | null>(() => { const f = this.forecast(); return f ? [...f.days, ...f.past].find(d => d.date === this.date()) ?? f.days[0] ?? null : null; });
  readonly isPast  = computed(() => !!this.forecast()?.past.some(d => d === this.day()));
  readonly cells   = computed(() => this.day()?.stations[this.station()?.id ?? ''] ?? []);
  readonly block   = computed(() => this.day()?.blocks[this.index()] ?? null);
  readonly cell    = computed(() => this.cells()[this.index()] ?? null);

  load(): void {
    if (Date.now() - this.readAt < FRESH_MS && this.forecast()) return;
    this.problem.set(null);
    this.api.getForecast().subscribe({
      next: f => {
        const first = !this.forecast();
        this.readAt = Date.now();
        this.forecast.set(f);
        this.go(first ? this.now(f) : this.index());
      },
      error: (e: HttpErrorResponse) => this.problem.set(e.status === 404 ? tr('There are not enough past days yet to make a forecast.') : tr('The server does not answer')),
    });
  }

  /** The block of this moment, at the airport. */
  private now(f: NoiseForecast): number {
    const hour = +new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: f.timezone }).format(new Date()) % 24;
    return Math.floor(hour / (f.days[0]?.blockHours || f.blockHours));
  }

  choose(id: string): void { this.wanted.set(id); storage.setItem(STATION, id); }

  show(date: string): void { this.stop(); this.date.set(date); this.go(this.index()); }

  go(index: number): void { this.index.set(Math.max(0, Math.min((this.day()?.blocks.length ?? 1) - 1, index))); }

  /** The hours one after the other, then those of tomorrow. */
  play(): void {
    if (this.playing()) { this.stop(); return; }
    if (this.isLast()) { if (!this.isPast()) this.date.set(null); this.index.set(0); }
    this.playing.set(true);
    this.timer = setInterval(() => this.next(), STEP_MS);
  }

  stop(): void { clearInterval(this.timer); this.playing.set(false); }

  private isLast(): boolean {
    const days = this.forecast()?.days ?? [], day = this.day();
    return this.index() >= (day?.blocks.length ?? 1) - 1 && (this.isPast() || day === days.at(-1));
  }

  private next(): void {
    if (this.isLast()) { this.stop(); return; }
    if (this.index() < this.day()!.blocks.length - 1) { this.index.update(i => i + 1); return; }
    this.date.set(this.forecast()!.days[1].date);
    this.index.set(0);
  }
}
