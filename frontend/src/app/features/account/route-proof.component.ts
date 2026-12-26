import { RouteAccessService } from '../../core/services/route-access.service';
import { DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { TextPipe, tr } from '../../core/i18n/i18n';
import { MAX_CHART_BYTES, RouteProofState, looksLikePdf } from '../../core/models/route-proof.models';

/**
 * The published routes of the airport cannot be handed out by this site. An account opens the check of the
 * routes flown by giving the official charts it downloaded itself: the server recognises each file by its
 * content and keeps a receipt only. Shown to the accounts that may open it; nothing for the others.
 */
@Component({
  selector: 'app-route-proof',
  standalone: true,
  imports: [DatePipe, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (state(); as s) {
      @if (s.permitted) {
        <section class="proof" aria-labelledby="proof-title">
          <h2 class="proof__title" id="proof-title">{{ 'Routes flown' | t }} · {{ s.airport }}</h2>

          @if (s.exempt) {
            <p class="proof__state proof__state--open"><span aria-hidden="true">✓</span> {{ 'Access open' | t }}</p>
            <p class="proof__text">{{ 'Your access level already receives the published routes: you have nothing to hand in.' | t }}</p>
          } @else if (!s.open) {
            <p class="proof__text">{{ 'How the flights follow the published routes is not open at this airport yet.' | t }}</p>
          } @else {
            <p class="proof__state" [class.proof__state--open]="s.granted" role="status">
              <span aria-hidden="true">{{ s.granted ? '✓' : '○' }}</span>
              {{ s.granted ? ('Access open' | t) : ('Access closed: {0} of {1} charts received' | t: received() : s.documents.length) }}
            </p>
            <p class="proof__text">
              {{ 'This site may not hand out the published routes of the airport. To see how the flights followed them, show that you fetched the official charts yourself: download each one from its publisher, then give the files here, unchanged.' | t }}
            </p>

            <ol class="proof__charts">
              @for (d of s.documents; track d.id) {
                <li class="proof__chart" [class.proof__chart--done]="d.receivedUtc">
                  <span class="proof__sign" aria-hidden="true">{{ d.receivedUtc ? '✓' : '○' }}</span>
                  <span class="proof__name">
                    {{ d.title }}
                    <small>{{ d.receivedUtc ? ('Received on {0}' | t: (d.receivedUtc | date:'mediumDate')) : ('To hand in' | t) }}</small>
                  </span>
                  <a class="proof__link" [href]="d.url" target="_blank" rel="noopener noreferrer" [attr.aria-label]="('Download' | t) + ' — ' + d.title">
                    {{ 'Download' | t }} <span aria-hidden="true">↗</span>
                  </a>
                </li>
              }
            </ol>
            @if (s.sourcePage) {
              <p class="proof__text proof__text--small">
                {{ 'A link no longer answers?' | t }}
                <a [href]="s.sourcePage" target="_blank" rel="noopener noreferrer">{{ 'Page of the airport at the publisher' | t }} <span aria-hidden="true">↗</span></a>
              </p>
            }

            <label class="proof__drop" [class.proof__drop--over]="over()" [class.proof__drop--busy]="busy()"
                   (dragover)="$event.preventDefault(); over.set(true)" (dragleave)="over.set(false)" (drop)="dropped($event)">
              <input type="file" accept="application/pdf,.pdf" multiple [disabled]="busy()" (change)="chosen($event)" />
              <strong>{{ busy() ? ('Checking…' | t) : ('Choose the downloaded files' | t) }}</strong>
              <span>{{ 'or drop them here. Several at once, in any order.' | t }}</span>
            </label>

            @for (line of report(); track $index) {
              <p class="proof__line" [class.proof__line--bad]="!line.ok" [attr.role]="line.ok ? 'status' : 'alert'">
                <span aria-hidden="true">{{ line.ok ? '✓' : '⚠' }}</span> <b>{{ line.file }}</b> — {{ line.text }}
              </p>
            }

            <p class="proof__text proof__text--small">
              {{ 'The files are compared with the charts in force and are not kept: only a receipt is (which chart, when). When a chart changes, its new version is asked for again.' | t }}
              @if (received()) {
                <button type="button" class="proof__forget" [disabled]="busy()" (click)="forget()">{{ 'Erase my receipts' | t }}</button>
              }
            </p>
          }
        </section>
        <hr class="proof__divider"/>
      }
    }
  `,
  styles: [`
    .proof {
      &__title { font-size: 0.85rem; font-weight: 600; color: #374151; margin: 0 0 0.6rem; text-transform: uppercase; letter-spacing: 0.04em; }
      &__state { display: inline-flex; gap: 0.4rem; align-items: center; margin: 0 0 0.6rem; padding: 0.25rem 0.65rem; border-radius: 999px;
                 font-size: 0.78rem; font-weight: 600; color: #92400e; background: #fef3c7;
                 &--open { color: #166534; background: #dcfce7; } }
      &__text  { font-size: 0.8rem; line-height: 1.5; color: #374151; margin: 0 0 0.75rem;
                 &--small { font-size: 0.74rem; color: #6b7280; }
                 a { color: #1d4ed8; } }
      &__charts { list-style: none; margin: 0 0 0.6rem; padding: 0; display: grid; gap: 0.4rem; }
      &__chart { display: flex; align-items: center; gap: 0.6rem; padding: 0.55rem 0.7rem; border: 1px solid #e5e7eb; border-radius: 10px;
                 &--done { border-color: #86efac; background: #f0fdf4; .proof__sign { color: #15803d; } } }
      &__sign  { font-size: 1rem; color: #9ca3af; width: 1.1rem; text-align: center; }
      &__name  { flex: 1; min-width: 0; font-size: 0.82rem; font-weight: 600; color: #111827;
                 small { display: block; font-size: 0.72rem; font-weight: 400; color: #6b7280; } }
      &__link  { flex: none; padding: 0.35rem 0.7rem; border-radius: 8px; background: #eff6ff; color: #1d4ed8; font-size: 0.78rem; font-weight: 600;
                 text-decoration: none; &:hover { background: #dbeafe; } }
      &__drop  { display: flex; flex-direction: column; align-items: center; gap: 0.15rem; padding: 1rem; margin: 0 0 0.6rem; text-align: center;
                 border: 2px dashed #cbd5e1; border-radius: 12px; cursor: pointer; transition: border-color 0.15s, background 0.15s;
                 font-size: 0.76rem; color: #6b7280;
                 strong { font-size: 0.84rem; color: #1d4ed8; }
                 input  { position: absolute; width: 1px; height: 1px; opacity: 0; }
                 &:hover, &--over, &:focus-within { border-color: #2563eb; background: #eff6ff; }
                 &--busy { cursor: progress; opacity: 0.7; } }
      &__line  { font-size: 0.78rem; color: #166534; margin: 0 0 0.4rem; overflow-wrap: anywhere; > span { margin-right: 0.25rem; }
                 &--bad { color: #b91c1c; } }
      &__forget { border: none; background: none; padding: 0; margin-left: 0.3rem; color: #b91c1c; font: inherit; text-decoration: underline; cursor: pointer; }
      &__divider { border: none; border-top: 1px solid #f1f5f9; margin: 1rem 0; }
    }
    @media (prefers-reduced-motion: reduce) { .proof__drop { transition: none; } }
  `],
})
export class RouteProofComponent {
  private readonly http = inject(HttpClient);
  private readonly access = inject(RouteAccessService);
  private readonly path = `${environment.apiBaseUrl}/api/user/route-proof`;

  readonly state  = signal<RouteProofState | null>(null);
  readonly busy   = signal(false);
  readonly over   = signal(false);
  /** One line per file of the last sending. */
  readonly report = signal<{ file: string; ok: boolean; text: string }[]>([]);
  readonly received = computed(() => this.state()?.documents.filter(d => d.receivedUtc).length ?? 0);

  constructor() {
    // Without an answer the card stays away: the rest of the page does not depend on it.
    this.http.get<RouteProofState>(this.path).subscribe({ next: s => this.state.set(s), error: () => undefined });
  }

  chosen(event: Event): void {
    const input = event.target as HTMLInputElement;
    void this.send([...(input.files ?? [])]);
    input.value = '';   // the same file can be chosen again after a refusal
  }

  dropped(event: DragEvent): void {
    event.preventDefault();
    this.over.set(false);
    void this.send([...(event.dataTransfer?.files ?? [])]);
  }

  private async send(files: File[]): Promise<void> {
    if (this.busy() || !files.length) return;
    this.busy.set(true);
    this.report.set([]);
    for (const file of files.slice(0, 12)) {
      const line = await this.sendOne(file);
      this.report.update(lines => [...lines, { file: file.name, ...line }]);
    }
    this.busy.set(false);
  }

  private async sendOne(file: File): Promise<{ ok: boolean; text: string }> {
    if (file.size > MAX_CHART_BYTES) return { ok: false, text: tr('This file is too large to be one of the charts.') };
    const content = await file.arrayBuffer();
    if (!looksLikePdf(content)) return { ok: false, text: tr('This is not a PDF file.') };
    try {
      const answer = await firstValueFrom(this.http.post<{ document: string; state: RouteProofState }>(
        this.path, content, { params: { name: file.name }, headers: { 'Content-Type': 'application/pdf' } }));
      this.state.set(answer.state);
      this.access.refresh();
      const title = answer.state.documents.find(d => d.id === answer.document)?.title ?? answer.document;
      return { ok: true, text: tr('Recognised: {0}', title) };
    } catch (error) {
      const status = (error as { status?: number }).status;
      return { ok: false, text: status === 400
        ? tr('This is not one of the charts in force. Give the file exactly as downloaded: printed, saved again or annotated, it is no longer the same.')
        : status === 429 ? tr('Too many files at once. Try again in a minute.')
        : tr('The file could not be checked. Try again later.') };
    }
  }

  forget(): void {
    if (this.busy() || !confirm(tr('Erase your receipts? Your access closes until you hand in the charts again.'))) return;
    this.busy.set(true);
    this.http.delete<void>(this.path).subscribe({
      next: () => this.http.get<RouteProofState>(this.path).subscribe({ next: s => { this.state.set(s); this.access.refresh(); this.report.set([]); this.busy.set(false); }, error: () => this.busy.set(false) }),
      error: () => this.busy.set(false),
    });
  }
}
