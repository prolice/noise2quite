import { AfterViewInit, ChangeDetectionStrategy, Component, DestroyRef, ElementRef, ViewChild, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { CHAPTERS, Chapter } from '../../core/help/help-topics';
import { LANGUAGES, TextPipe, chooseLanguage, language, tr } from '../../core/i18n/i18n';
import { ThemeService } from '../../core/theme.service';
import { FlagComponent } from '../../shared/components/flag.component';
import { ConeLabComponent } from './cone-lab.component';
import { DayDialComponent } from './day-dial.component';
import { DocsText, searchDocs } from './docs-text';
import { FlyOver } from './fly-over';
import { SumComponent } from './sum.component';
import { REFERENCES, REF_GROUPS, RefGroup } from './references';
import { navaidSymbol } from '../map/aero/aero-symbols';
import { NavaidKind } from '../../core/models/aero.models';

/** The documentation: one page, whose address may name a chapter (/docs/lden). */
@Component({
  selector: 'app-docs',
  standalone: true,
  imports: [DecimalPipe, RouterLink, TextPipe, FlagComponent, SumComponent, ConeLabComponent, DayDialComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './docs.component.html',
  styleUrl: './docs.component.scss',
  host: { '(scroll)': 'onScroll()', '(window:resize)': 'fly?.resize()' },
})
export class DocsComponent implements AfterViewInit {
  private readonly route = inject(ActivatedRoute);
  private readonly host  = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly leaving = inject(DestroyRef);
  readonly theme     = inject(ThemeService);
  readonly docs      = this.route.snapshot.data['docs'] as DocsText;
  readonly chapters  = CHAPTERS;
  readonly refGroups = REF_GROUPS;
  readonly navaidKinds: NavaidKind[] = ['VOR', 'DME', 'VORDME', 'TACAN', 'VORTAC', 'NDB', 'LOC', 'MARKER'];
  private readonly safe = inject(DomSanitizer);
  /** Drawn by this site (aero-symbols.ts): no text from outside goes in. */
  private readonly signs = new Map<NavaidKind, SafeHtml>();
  sign(kind: NavaidKind): SafeHtml { let s = this.signs.get(kind); if (!s) this.signs.set(kind, s = this.safe.bypassSecurityTrustHtml(navaidSymbol(kind, 34))); return s; }
  refsOf(group: RefGroup) { return REFERENCES.filter(r => r.group === group); }
  readonly languages = LANGUAGES;
  readonly language  = language();
  readonly chooseLanguage = chooseLanguage;
  readonly method = 'https://github.com/prolice/noise2quite/blob/main/docs/review/ACOUSTIC_REVIEW.md';

  readonly reading = signal<Chapter | null>(null);
  readonly asked   = signal('');
  readonly found   = computed(() => searchDocs(this.docs, this.asked()));
  readonly flying  = signal(!matchMedia?.('(prefers-reduced-motion: reduce)').matches);

  @ViewChild('land') private land!: ElementRef<HTMLCanvasElement>;
  fly?: FlyOver;
  private seen = true;

  ngAfterViewInit(): void {
    document.title = `${this.docs.title} – Noise2Quite`;
    this.fly = new FlyOver(this.land.nativeElement);
    this.fly.resize();
    if (!this.flying()) this.fly.still();
    // Out of sight, it does not use the processor.
    const watch = new IntersectionObserver(([e]) => { this.seen = e.isIntersecting; this.run(); });
    watch.observe(this.land.nativeElement);
    this.leaving.onDestroy(() => { watch.disconnect(); this.fly?.pause(); document.title = tr('Noise2Quite – Noise Map'); });
    this.route.paramMap.pipe(takeUntilDestroyed(this.leaving)).subscribe(p => this.show(p.get('chapter')));
  }

  toggleFlight(): void { this.flying.update(on => !on); this.run(); }
  private run(): void { if (this.flying() && this.seen) this.fly?.play(); else this.fly?.pause(); }

  lead(e: PointerEvent): void {
    const box = this.land.nativeElement.getBoundingClientRect();
    this.fly?.lead({ x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height });
  }

  /** Also when the address already names it: the reader has scrolled away since. */
  show(chapter: string | null, smooth = false): void {
    this.asked.set('');
    const at = this.host.querySelector<HTMLElement>(`#docs-${CHAPTERS.find(c => c === chapter) ?? 'top'}`);
    at?.scrollIntoView({ behavior: smooth && this.flying() ? 'smooth' : 'instant', block: 'start' });
    at?.focus({ preventScroll: true });
    this.onScroll();
  }

  onScroll(): void {
    const line = this.host.getBoundingClientRect().top + this.host.clientHeight * .35;
    const passed = CHAPTERS.filter(c => (this.host.querySelector(`#docs-${c}`)?.getBoundingClientRect().top ?? Infinity) <= line);
    // The last one may be too short to reach the line.
    const end = this.host.scrollTop > 0 && this.host.scrollTop + this.host.clientHeight >= this.host.scrollHeight - 4;
    this.reading.set(end ? CHAPTERS.at(-1)! : passed.at(-1) ?? null);
  }
}
