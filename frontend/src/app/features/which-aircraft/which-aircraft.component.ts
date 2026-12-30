import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { EMPTY, Subscription, catchError, from, mergeMap } from 'rxjs';
import { LANGUAGES, TextPipe, chooseLanguage, language, tenth, tr } from '../../core/i18n/i18n';
import { ActiveAirportDto } from '../../core/models/airport.models';
import { HistoryDay, PassageKind, PlaceAircraft, PlaceAnswer, PlaceDay } from '../../core/models/history.models';
import { ApiService } from '../../core/services/api.service';
import { FlagComponent } from '../../shared/components/flag.component';
import { airportClock, airportTime, airportUtc, dayLabel, fullTime } from '../map/services/airport-time';
import { Address, findAddresses } from '../map/three-d/listening-place';
import { BANDS, countSky } from './sky-count';

/** "Which aircraft was that?": from an address and a time. Then how many fly over this address. From Premium. */
@Component({
  selector: 'app-which-aircraft',
  standalone: true,
  imports: [RouterLink, TextPipe, FlagComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './which-aircraft.component.html',
  styleUrl: './which-aircraft.component.scss',
})
export class WhichAircraftComponent {
  private readonly api     = inject(ApiService);
  private readonly leaving = inject(DestroyRef);
  readonly languages = LANGUAGES;
  readonly language  = language();
  readonly chooseLanguage = chooseLanguage;
  readonly dayLabel  = dayLabel;
  readonly spans     = [5, 10, 20, 30];
  readonly periods   = [7, 30];

  private readonly airport = signal<ActiveAirportDto | null>(null);
  private readonly days    = signal<HistoryDay[]>([]);
  private readonly zone    = computed(() => this.airport()?.timezone || 'Europe/Brussels');
  readonly dates   = computed(() => this.days().filter(d => d.recorded > 0).map(d => d.date).sort());
  readonly problem = signal<string | null>(null);

  // The place. It stays in this page: neither saved nor written in the address.
  readonly found     = signal<Address[]>([]);
  readonly searching = signal<string | null>(null);
  readonly place     = signal<Address | null>(null);

  // The time
  readonly date    = signal('');
  readonly time    = signal('');
  readonly minutes = signal(10);
  readonly asking  = signal(false);
  readonly answer  = signal<PlaceAnswer | null>(null);
  readonly ready   = computed(() => !!this.place() && !!this.date() && !!this.time() && !this.asking());

  // The sky
  readonly period = signal(0);
  readonly read   = signal<PlaceDay[]>([]);
  readonly failed = signal(0);
  /** Every day has answered, or failed. */
  readonly done   = computed(() => this.period() > 0 && this.read().length + this.failed() >= this.asked);
  readonly sky    = computed(() => countSky(this.read(), this.zone()));
  asked = 0;
  private question?: Subscription;
  private counting?: Subscription;

  constructor() {
    document.title = `${tr('Which aircraft was that?')} – Noise2Quite`;
    const failed = () => this.problem.set(tr('The server does not answer'));
    this.api.getActiveAirport().pipe(takeUntilDestroyed()).subscribe({ next: a => this.airport.set(a), error: failed });
    this.api.getHistoryDays().pipe(takeUntilDestroyed()).subscribe({
      next: h => { this.days.set(h.days); this.date.set(this.dates().at(-1) ?? ''); }, error: failed,
    });
  }

  async search(text: string): Promise<void> {
    const near = this.airport();
    if (!text.trim() || !near) return;
    this.searching.set(tr('Searching…'));
    this.found.set([]);
    try {
      const found = await findAddresses(text.trim(), near);
      this.found.set(found);
      this.searching.set(found.length ? null : tr('No address found near this airport.'));
    } catch { this.searching.set(tr('The search does not answer. Try again in a moment.')); }
  }

  choose(place: Address): void {
    this.question?.unsubscribe();
    this.counting?.unsubscribe();
    this.found.set([]);
    this.searching.set(null);
    this.asking.set(false);
    this.answer.set(null);
    this.period.set(0);
    this.place.set(place);
  }

  locate(): void {
    this.searching.set(tr('Searching…'));
    const refused = () => this.searching.set(tr('Your browser did not give your position. Type an address.'));
    if (!navigator.geolocation) { refused(); return; }
    navigator.geolocation.getCurrentPosition(
      // About 10 m, like an address.
      p => this.choose({ name: tr('My position'), town: '', lat: +p.coords.latitude.toFixed(4), lon: +p.coords.longitude.toFixed(4) }),
      refused, { enableHighAccuracy: true, timeout: 15_000 });
  }

  ask(): void {
    const place = this.place();
    if (!place || !this.ready()) return;
    this.asking.set(true);
    this.answer.set(null);
    this.problem.set(null);
    this.question = this.api.askWhichAircraft(place.lat, place.lon, airportUtc(this.date(), this.time(), this.zone()), this.minutes())
      .pipe(takeUntilDestroyed(this.leaving)).subscribe({
        next:  a => { this.asking.set(false); this.answer.set(a); },
        error: (e: HttpErrorResponse) => { this.asking.set(false); this.problem.set(this.reason(e)); },
      });
  }

  /** One day at a time, two together: the server stays free for the others. */
  count(period: number): void {
    const place = this.place();
    if (!place) return;
    this.counting?.unsubscribe();
    this.problem.set(null);
    this.read.set([]);
    this.failed.set(0);
    const dates = this.dates().slice(-period);
    this.asked = dates.length;
    this.period.set(period);
    this.counting = from(dates).pipe(
      mergeMap(date => this.api.askPlaceDay(place.lat, place.lon, date).pipe(
        catchError((e: HttpErrorResponse) => { this.failed.update(n => n + 1); this.problem.set(this.reason(e)); return EMPTY; })), 2),
      takeUntilDestroyed(this.leaving),
    ).subscribe(day => this.read.update(all => [...all, day]));
  }

  private reason(e: HttpErrorResponse): string {
    return e.status === 400 ? tr('This place is too far from the airport, or this time is not in the past.')
      : e.status === 403 ? tr('This day is too old, or your account does not give this right.')
      : e.status === 429 ? tr('Too many questions in a short time. Wait a minute.')
      : tr('The server does not answer');
  }

  // ── What is written ──────────────────────────────────────────────────────

  readonly name  = (a: PlaceAircraft) => a.callsign || a.registration || a.icao24.toUpperCase();
  readonly about = (a: PlaceAircraft) => [a.aircraftType, a.registration !== this.name(a) ? a.registration : null].filter(Boolean).join(' · ');
  readonly clock = (utc: number) => airportClock(utc, this.zone());
  readonly hour  = (utc: number) => airportTime(utc, this.zone());
  readonly far   = (m: number) => m < 1000 ? `${Math.round(m / 10) * 10} m` : `${tenth(m / 1000)} km`;
  readonly round = Math.round;
  readonly tenth = tenth;
  readonly hours = Array.from({ length: 24 }, (_, h) => h);
  readonly kind  = (k: PassageKind) => k === 'Arrival' ? tr('Arrival') : k === 'Departure' ? tr('Departure') : k === 'Local' ? tr('Local flight') : tr('Overflight');
  /** The replay starts at a whole minute: the one before, when the aircraft would already be there. */
  readonly replay = (utc: number) => ({ mode: 'replay', t: fullTime(utc - 20, this.zone()).slice(0, 16).replace(' ', 'T'), speed: 1 });
  readonly band   = (i: number) => i + 1 < BANDS.length ? tr('{0} to {1} m', BANDS[i], BANDS[i + 1]) : tr('above {0} m', BANDS[i]);
  /** Length of a bar, in percent of the longest. */
  readonly share  = (n: number, all: number[]) => 100 * n / Math.max(1, ...all);
  readonly partial = computed(() => this.sky().days.some(d => !d.whole));
  readonly counts = computed(() => this.sky().days.map(d => d.count));
}
