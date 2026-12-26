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
import { AIRPORTS, WelcomeAirport, drawn } from './airports';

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
  readonly airports = AIRPORTS.map(a => ({ ...a, map: drawn(a, 300, 11.5) }));
  readonly ways: { icon: IconId; query: Record<string, string> }[] = [{ icon: 'play', query: { mode: 'replay' } }, { icon: 'route', query: { mode: 'tracks' } }, { icon: 'peaks', query: { mode: 'tracks' } }];

  /** What the server has for the airport it follows; nothing while it sleeps. */
  readonly history = signal<HistoryDays | null>(null);
  readonly memberDays = computed(() => this.history()?.memberDays ?? 30);
  readonly facts = computed(() => [AIRPORTS[0].stations.length, 1, 0, this.memberDays()]);
  readonly flying = signal(!matchMedia?.('(prefers-reduced-motion: reduce)').matches);

  @ViewChild('land') private land!: ElementRef<HTMLCanvasElement>;
  @ViewChild('choice') private choice!: ElementRef<HTMLElement>;
  fly?: FlyOver;
  private seen = true;

  constructor() {
    this.api.getHistoryDays().subscribe({ next: h => this.history.set(h), error: () => { /* the page says less */ } });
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

  /** The last day with flights, for the airport the server follows. */
  lastDay(a: WelcomeAirport): { date: string; text: string } | null {
    const h = this.history(), day = h?.airport === a.icao ? h.days.find(d => d.tracks > 0) : null;
    if (!day) return null;
    const date = new Date(`${day.date}T12:00:00Z`).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
    return { date: day.date, text: this.home.lastDay.replace('{0}', date).replace('{1}', day.tracks.toLocaleString(locale())) };
  }
  say(text: string, ...values: (string | number)[]): string { return text.replace(/\{(\d)\}/g, (_, i) => { const v = values[+i]; return typeof v === 'number' ? fill('{0}', v) : v; }); }
}
