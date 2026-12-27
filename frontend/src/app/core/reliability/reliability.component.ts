import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, Injectable, ViewChild, inject, signal } from '@angular/core';
import { FlagComponent } from '../../shared/components/flag.component';
import { LANGUAGES, TextPipe, chooseLanguage, language } from '../i18n/i18n';

/** Raise the number when the text says something new: everybody then reads it again. */
const KEY = 'n2q.reliability-read', EDITION = '2';

/** The window about how far the noise levels can be trusted. */
@Injectable({ providedIn: 'root' })
export class Reliability {
  readonly open = signal(false);

  firstVisit(): void {
    let read: string | null = null;
    try { read = localStorage.getItem(KEY); } catch { /* told at each visit */ }
    if (read !== EDITION) this.open.set(true);
  }
  show(): void { this.open.set(true); }
  understood(): void {
    try { localStorage.setItem(KEY, EDITION); } catch { /* told again next time */ }
  }
}

/**
 * Every figure comes from docs/review/ACOUSTIC_REVIEW.md, Acoustics/Anp/README.md and LIMITS of the PDF report, and is
 * also in the reliability chapter of the documentation: change them together, and test again after a change of the model. Escape closes the window, but it comes back at the next visit.
 */
@Component({
  selector: 'app-reliability',
  standalone: true,
  imports: [FlagComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dialog #box aria-labelledby="rel-title" aria-describedby="rel-lead" (close)="notice.open.set(false)">
      <header>
        <h2 id="rel-title">{{ 'How reliable are the levels?' | t }}</h2>
        <div role="group" [attr.aria-label]="'Language' | t">
          @for (l of languages; track l.id) {
            <button type="button" [attr.lang]="l.id" [attr.aria-pressed]="l.id === current" [title]="l.name" (click)="choose(l.id)"><app-flag [language]="l.id"/> {{ l.id.toUpperCase() }}</button>
          }
        </div>
      </header>
      <div class="body" tabindex="0" role="region" aria-labelledby="rel-title">
        <p class="lead" id="rel-lead"><b>{{ 'The noise levels of this site are calculated. They are not measured.' | t }}</b>
          {{ 'There is no microphone: a model works out the noise of each aircraft from its position and its type.' | t }}</p>

        <h3>{{ 'How accurate are they?' | t }}</h3>
        <ul>
          <li><b>{{ 'First tests against class 1 measuring stations, in real conditions.' | t }}</b> {{ 'Out of 1,457 aircraft passes that stood out from the local noise, 79 % were calculated within 3 dB of the measurement.' | t }}</li>
          <li>{{ 'The highest level of a pass was calculated 0.2 dB too high on average: 1.0 dB too high for takeoffs, 1.6 dB too low for landings. The usual error on one pass is 2 dB.' | t }}</li>
          <li>{{ 'The total noise of a pass, on which the Lden depends, was calculated 1.2 dB too high on average.' | t }}</li>
          <li>{{ 'Elsewhere, against published measurements of the Boeing 737-800: 0.1 dB too low on average for 19 departures, 3.1 dB too high for the average arrival.' | t }}</li>
          <li>{{ 'It depends on the aircraft. 66 types have the noise tables of the European directive. 29 borrow those of a similar aircraft, with a typical error of 1 to 2 dB. Light propeller aircraft without a table use those of a common aircraft of their class. For the others, the level starts from the noise certificate and can be up to 5 dB too low.' | t }}</li>
          <li>{{ 'Do not read anything into a difference of 1 dB.' | t }}</li>
        </ul>

        <h3>{{ 'What is missing' | t }}</h3>
        <ul>
          <li>{{ 'Every noise that does not come from an aircraft in flight: roads, industry, neighbours, and at the airport reverse thrust, taxiing and engine tests.' | t }}</li>
          <li>{{ 'The effect of wind, and of buildings that hide or reflect the noise.' | t }}</li>
          <li>{{ 'Aircraft that do not send their position. Parts of some tracks are estimated.' | t }}</li>
          <li>{{ 'A point without a level is not a silent one: there may be no data.' | t }}</li>
        </ul>

        <p class="stop">{{ 'These are not official values. They replace neither a measurement nor the noise map of the authorities.' | t }}</p>
        <p><a href="#/docs/reliability" target="_blank" rel="noopener">{{ 'More about it in the documentation' | t }}</a></p>
      </div>
      <footer>
        <small>{{ 'You can read this again at any time: menu View, “How reliable are the levels?”.' | t }}</small>
        <button type="button" autofocus (click)="understood()">{{ 'I understand' | t }}</button>
      </footer>
    </dialog>`,
  styles: `
    dialog { width: min(660px, calc(100vw - 20px)); max-height: min(780px, calc(100dvh - 24px)); margin: auto; padding: 0; border: 0; border-radius: 14px; overflow: hidden; background: #fff; color: #0f172a;
      box-shadow: 0 24px 70px rgba(0, 0, 0, .4); font: .92rem/1.5 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
    dialog[open] { display: flex; flex-direction: column; }
    dialog::backdrop { background: rgba(8, 15, 35, .6); }
    header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem 1rem; padding: .9rem 1.2rem; color: #fff; background: linear-gradient(135deg, #1e3a8a, #1d4ed8); }
    h2 { margin: 0; font-size: 1.15rem; }
    header div { display: flex; gap: 4px; }
    header button { display: flex; align-items: center; gap: .35rem; padding: 0 .5rem; height: 30px; border: 1px solid rgba(255, 255, 255, .35); border-radius: 8px; background: none; color: #fff; font: 600 .78rem/1 inherit; font-family: inherit; cursor: pointer; }
    header button:hover { background: rgba(255, 255, 255, .18); }
    header button[aria-pressed='true'] { background: #fff; color: #1e3a8a; }
    button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
    .body { padding: 1rem 1.3rem; overflow-y: auto; }
    .body:focus-visible { outline: 2px solid #1d4ed8; outline-offset: -3px; }
    .lead { margin: 0; padding: .8rem 1rem; border-radius: 10px; background: #fff7e0; color: #4a3000; font-size: 1rem; }
    h3 { margin: 1.1rem 0 .3rem; font-size: .95rem; }
    ul { margin: 0; padding-left: 1.2rem; } li { margin: .3rem 0; }
    .body a { color: #1d4ed8; } p a { display: inline-block; margin-top: .5rem; } .stop { margin: 1.1rem 0 0; font-weight: 600; }
    footer { display: flex; align-items: center; justify-content: space-between; gap: 1rem; padding: .8rem 1.2rem; border-top: 1px solid #e2e8f0; }
    footer small { color: #526077; }
    footer button { flex-shrink: 0; min-height: 42px; padding: 0 1.3rem; border: 0; border-radius: 10px; background: #1d4ed8; color: #fff; font: inherit; font-weight: 700; cursor: pointer; }
    footer button:hover { background: #1e40af; } footer button:focus-visible { outline-color: #1d4ed8; }
    @media (max-width: 520px) { footer { flex-direction: column; align-items: stretch; gap: .6rem; } }`,
})
export class ReliabilityComponent implements AfterViewInit {
  readonly notice    = inject(Reliability);
  readonly languages = LANGUAGES;
  readonly current   = language();
  readonly choose    = chooseLanguage;
  @ViewChild('box') private box!: ElementRef<HTMLDialogElement>;

  ngAfterViewInit(): void { this.box.nativeElement.showModal(); }
  understood(): void { this.notice.understood(); this.box.nativeElement.close(); }
}
