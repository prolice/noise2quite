import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, Injectable, ViewChild, inject, signal } from '@angular/core';
import { ReleaseListComponent } from './release-list.component';
import { stageOf } from './release.model';
import { SITE_RELEASES, SITE_VERSION } from './site-releases';
import { TextPipe } from '../i18n/i18n';
import { storage } from '../utils/safe-storage';

const KEY = 'n2q.seen-version';

/** The window "What's new", and whether this version was already read here. */
@Injectable({ providedIn: 'root' })
export class WhatsNew {
  readonly version = SITE_VERSION;
  readonly stage   = stageOf(SITE_VERSION);
  readonly open    = signal(false);
  readonly unread  = signal(storage.getItem(KEY) !== SITE_VERSION);

  show(): void {
    this.open.set(true);
    this.unread.set(false);
    try { localStorage.setItem(KEY, SITE_VERSION); } catch { /* told again next time */ }
  }
}

@Component({
  selector: 'app-whats-new',
  standalone: true,
  imports: [ReleaseListComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dialog #box aria-labelledby="whats-new" (close)="news.open.set(false)" (click)="$event.target === box && box.close()">
      <header><div><h2 id="whats-new">{{ 'What’s new' | t }}</h2><p>Noise2Quite {{ news.version }}</p></div>
        <button type="button" (click)="box.close()" [attr.aria-label]="'Close' | t">✕</button></header>
      <div class="body" tabindex="0" role="region" [attr.aria-label]="'Versions' | t">
        @if (news.stage) { <p class="stage"><b>{{ (news.stage === 'alpha' ? 'Alpha version' : 'Beta version') | t }}.</b> {{ 'The site is still being built: things change often, and some may not work yet. The noise levels are calculated, not measured.' | t }}</p> }
        <app-release-list [releases]="releases" [running]="news.version" />
        <p class="foot">{{ 'The versions before 0.7.0 were numbered afterwards.' | t }}</p>
      </div>
    </dialog>`,
  styles: `
    dialog { width: min(640px, calc(100vw - 24px)); max-height: min(760px, calc(100dvh - 40px)); margin: auto; padding: 0; border: 0; border-radius: 14px; overflow: hidden; background: #fff; color: #0f172a;
      box-shadow: 0 24px 70px rgba(0, 0, 0, .4); font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
    dialog[open] { display: flex; flex-direction: column; }
    dialog::backdrop { background: rgba(8, 15, 35, .55); }
    header { display: flex; align-items: center; justify-content: space-between; padding: .9rem 1.2rem; color: #fff; background: linear-gradient(135deg, #1e3a8a, #1d4ed8); }
    h2 { margin: 0; font-size: 1.15rem; } header p { margin: .1rem 0 0; color: #dbe7ff; font-size: .82rem; }
    header button { width: 36px; height: 36px; border: 0; border-radius: 9px; background: rgba(255, 255, 255, .15); color: #fff; font-size: 1rem; cursor: pointer; }
    header button:hover { background: rgba(255, 255, 255, .28); } header button:focus-visible { outline: 2px solid #fff; outline-offset: 1px; }
    .body { padding: 1.1rem 1.3rem; overflow-y: auto; }
    .stage { margin: 0 0 1.2rem; padding: .7rem .9rem; border-radius: 10px; background: #fff7e0; color: #5c3c00; font-size: .85rem; line-height: 1.5; }
    .foot { margin: .8rem 0 0; color: #526077; font-size: .78rem; }`,
})
export class WhatsNewComponent implements AfterViewInit {
  readonly news     = inject(WhatsNew);
  readonly releases = SITE_RELEASES;
  @ViewChild('box') private box!: ElementRef<HTMLDialogElement>;
  ngAfterViewInit(): void { this.box.nativeElement.showModal(); }
}
