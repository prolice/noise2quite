import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { LANGUAGES, TextPipe, chooseLanguage, language } from '../../core/i18n/i18n';
import { ThemeService } from '../../core/theme.service';
import { FlagComponent } from '../../shared/components/flag.component';
import { DayDialComponent } from '../docs/day-dial.component';
import { GuideText, LABS, PAGES, PageId } from './guide-text';
import { AnnoyLabComponent, LeqLabComponent, PassLabComponent, ZonesLabComponent } from './labs-noise';
import { IconComponent } from './icon.component';
import { DistanceLabComponent, PipeLabComponent, PressureLabComponent, TrackLabComponent, WindLabComponent } from './labs-route';

/** The guide for everyone: five short pages, each with a drawing to play with. Its address names the page (/guide/sound). */
@Component({
  selector: 'app-guide',
  standalone: true,
  imports: [RouterLink, TextPipe, FlagComponent, IconComponent, DayDialComponent, PipeLabComponent, TrackLabComponent, DistanceLabComponent, WindLabComponent, PressureLabComponent,
    PassLabComponent, LeqLabComponent, AnnoyLabComponent, ZonesLabComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './guide.component.html',
  styleUrl: './guide.component.scss',
})
export class GuideComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly host  = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  readonly theme = inject(ThemeService);
  readonly guide = this.route.snapshot.data['guide'] as GuideText;
  readonly pages = PAGES;
  readonly languages = LANGUAGES;
  readonly language  = language();
  readonly chooseLanguage = chooseLanguage;

  readonly page = toSignal(this.route.paramMap.pipe(map(p => PAGES.find(id => id === p.get('page')) ?? PAGES[0])), { initialValue: PAGES[0] as PageId });
  readonly at   = computed(() => PAGES.indexOf(this.page()));
  readonly text = computed(() => this.guide.pages[this.page()]);
  readonly labs = computed(() => LABS[this.page()]);
  readonly previous = computed(() => PAGES[this.at() - 1] ?? null);
  readonly next     = computed(() => PAGES[this.at() + 1] ?? null);
  /** The Lden of the page of the indicators: the people annoyed and the zones move together. */
  readonly lden = signal(60);

  constructor() {
    effect(() => {
      document.title = `${this.text().title} – Noise2Quite`;
      this.host.scrollTo({ top: 0 });
      // On a phone the list of the pages is wider than the screen: the page read stays in sight.
      queueMicrotask(() => {
        const list = this.host.querySelector<HTMLElement>('.tabs ol'), here = list?.querySelector<HTMLElement>('[aria-current]');
        if (list && here) list.scrollLeft = here.offsetLeft - (list.clientWidth - here.offsetWidth) / 2;
      });
    });
  }
}
