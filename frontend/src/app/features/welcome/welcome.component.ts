import { AfterViewInit, ChangeDetectionStrategy, Component, DestroyRef, ElementRef, ViewChild, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { LANGUAGES, TextPipe, chooseLanguage, language, locale } from '../../core/i18n/i18n';
import { HistoryDays } from '../../core/models/history.models';
import { ApiService } from '../../core/services/api.service';
import { ThemeService } from '../../core/theme.service';
import { FlagComponent } from '../../shared/components/flag.component';
import { FlyOver } from '../docs/fly-over';
import { fill } from '../docs/sum.component';
import { GuideText, PAGES } from '../guide/guide-text';
import { IconComponent, IconId } from '../guide/icon.component';
import { ActiveAirportDto } from '../../core/models/airport.models';
import { drawn } from './airports';

/** The first page a visitor sees: what the site does, the airport to look at, and where to learn more. */
@Component({
  selector: 'app-welcome',
  standalone: true,
  imports: [RouterLink, TextPipe, FlagComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './welcome.component.html',
  styleUrl: './welcome.component.scss',
  host: { '(window:resize)': 'fly?.resize()' },
})
export class WelcomeComponent implements AfterViewInit {
  private readonly leaving = inject(DestroyRef);
  private readonly api     = inject(ApiService);
  readonly auth  = inject(AuthService);
  readonly theme = inject(ThemeService);
  readonly guide = inject(ActivatedRoute).snapshot.data['guide'] as GuideText;
  readonly home  = this.guide.home;
  readonly pages = PAGES;
  readonly languages = LANGUAGES;
  readonly language  = language();
  readonly chooseLanguage = chooseLanguage;
  private readonly sheets = signal<ActiveAirportDto[] | null>(null);
  readonly airports = computed(() => this.sheets()?.map(a => ({ ...a, map: drawn(a, 300, 11.5) })) ?? null);
  /** The server did not answer: it may be asleep. */
  readonly failed   = signal(false);
  readonly ways: { icon: IconId; query: Record<string, string> }[] = [{ icon: 'play', query: { mode: 'replay' } }, { icon: 'route', query: { mode: 'tracks' } }, { icon: 'peaks', query: { mode: 'tracks' } }];

  /** The past days of each airport; nothing while the server sleeps. */
  readonly history = signal<Record<string, HistoryDays>>({});
  readonly memberDays = computed(() => Object.values(this.history())[0]?.memberDays ?? 30);
  readonly facts = computed(() => [this.sheets()?.reduce((n, a) => n + a.stations.length, 0) ?? '…', 1, 0, this.memberDays()]);
  readonly flying = signal(!matchMedia?.('(prefers-reduced-motion: reduce)').matches);

  @ViewChild('land') private land!: ElementRef<HTMLCanvasElement>;
  @ViewChild('choice') private choice!: ElementRef<HTMLElement>;
  fly?: FlyOver;
  private seen = true;

  constructor() {
    this.readAirports();
  }

  readAirports(): void {
    this.failed.set(false);
    this.api.getAirports().subscribe({ next: all => {
      this.sheets.set(all);
      for (const a of all) this.api.getHistoryDays(a.icao).subscribe({ next: h => this.history.update(known => ({ ...known, [a.icao]: h })), error: () => { /* the page says less */ } });
    }, error: () => this.failed.set(true) });
  }

  ngAfterViewInit(): void {
    document.title = 'Noise2Quite';
    this.fly = new FlyOver(this.land.nativeElement);
    this.fly.resize();
    if (!this.flying()) this.fly.still();
    // Out of sight, it does not use the processor.
    const watch = new IntersectionObserver(([e]) => { this.seen = e.isIntersecting; this.run(); });
    watch.observe(this.land.nativeElement);
    this.leaving.onDestroy(() => { watch.disconnect(); this.fly?.pause(); });
  }

  toggleFlight(): void { this.flying.update(on => !on); this.run(); }
  private run(): void { if (this.flying() && this.seen) this.fly?.play(); else this.fly?.pause(); }
  lead(e: PointerEvent): void {
    const box = this.land.nativeElement.getBoundingClientRect();
    this.fly?.lead({ x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height });
  }
  toAirports(): void { this.choice.nativeElement.scrollIntoView({ behavior: this.flying() ? 'smooth' : 'instant', block: 'start' }); this.choice.nativeElement.focus({ preventScroll: true }); }

  /** Another airport than the last one loads the page again (watchAddress). */
  mapOf(icao: string, mode?: string): string { return `#/map?airport=${icao}${mode ? `&mode=${mode}` : ''}`; }

  /** The last day with flights. The first hour of a day comes with the day before: that hour alone is not a day to look at. */
  lastDay(a: ActiveAirportDto): { date: string; text: string } | null {
    const day = this.history()[a.icao]?.days.find(d => d.tracks > 0 && d.recorded > 0.1);
    if (!day) return null;
    const date = new Date(`${day.date}T12:00:00Z`).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
    return { date: day.date, text: this.home.lastDay.replace('{0}', date).replace('{1}', day.tracks.toLocaleString(locale())) };
  }
  say(text: string, ...values: (string | number)[]): string { return text.replace(/\{(\d)\}/g, (_, i) => { const v = values[+i]; return typeof v === 'number' ? fill('{0}', v) : v; }); }
}
