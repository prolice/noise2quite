import { fromServer } from '../shared/server-texts';
import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MAX_CHART_BYTES, MAX_CHARTS, RouteDocument, RouteDocumentsAsked, chartsProblem, fingerprint, looksLikePdf } from '../../../core/models/route-proof.models';
import { AdminService } from '../../../core/services/admin.service';
import { refusalMessage } from '../../../core/services/refusal-message';
import { ThemeService } from '../../../core/theme.service';
import { TextPipe, tr } from '../../../core/i18n/i18n';
import { airportCode } from '../../../core/airport/airport-choice';
import { AdminBarComponent } from '../shared/admin-bar.component';

type Row = RouteDocument & { file: string };
const same = (a: Row[], b: RouteDocument[]) => a.length === b.length && a.every((r, i) => (['id', 'title', 'url', 'sha256'] as const).every(k => r[k].trim() === b[i][k]));

/**
 * The official charts an account must hand in to see how the flights followed the published routes: where each
 * is downloaded, and the fingerprint of the file in force, computed here from the file itself.
 */
@Component({
  selector: 'app-admin-charts',
  standalone: true,
  imports: [AdminBarComponent, DatePipe, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './charts.component.html',
  styleUrls: ['../_admin-shared.scss', '../measures/measures.component.scss', './charts.component.scss'],
  host: { '[attr.data-look]': 'theme.theme()' },
})
export class AdminChartsComponent {
  private readonly api = inject(AdminService);
  readonly theme = inject(ThemeService);
  readonly max = MAX_CHARTS;

  readonly asked  = signal<RouteDocumentsAsked | null>(null);
  readonly rows   = signal<Row[]>([]);
  readonly page   = signal('');
  readonly error  = signal('');
  readonly answer = signal<{ bad: boolean; text: string } | null>(null);
  readonly busy   = signal(false);

  readonly problem = computed(() => chartsProblem(this.page(), this.rows()));
  readonly changed = computed(() => {
    const a = this.asked();
    return !!a && (!same(this.rows(), a.documents) || this.page().trim() !== (a.sourcePage ?? ''));
  });
  /** Charts whose fingerprint is no longer the one in force: the accounts that sent the former file lose their access. */
  readonly replaced = computed(() => {
    const before = this.asked()?.documents ?? [];
    return this.rows().filter(r => before.some(b => b.id === r.id.trim() && b.sha256 !== r.sha256.trim().toLowerCase())).map(r => r.id.trim());
  });

  constructor() { this.load(); }

  load(): void {
    this.error.set('');
    this.api.getRouteDocuments().subscribe({
      next: a => { this.asked.set(a); this.rows.set(a.documents.map(d => ({ ...d, file: '' }))); this.page.set(a.sourcePage ?? ''); },
      error: err => this.error.set(fromServer(refusalMessage(err, tr('The charts could not be read.')))),
    });
  }

  add(): void { this.rows.update(rows => [...rows, { id: '', title: '', url: '', sha256: '', file: '' }]); }
  remove(i: number): void { this.rows.update(rows => rows.filter((_, j) => j !== i)); }
  set(i: number, key: 'id' | 'title' | 'url', event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.rows.update(rows => rows.map((r, j) => j === i ? { ...r, [key]: value } : r));
  }

  /** The fingerprint is never typed: it is that of the file the administrator downloaded from the publisher. */
  async choose(i: number, event: Event): Promise<void> {
    const input = event.target as HTMLInputElement, file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.answer.set(null);
    if (file.size > MAX_CHART_BYTES) { this.answer.set({ bad: true, text: tr('{0} is larger than the {1} MB an account may send.', file.name, MAX_CHART_BYTES / 1e6) }); return; }
    const content = await file.arrayBuffer();
    if (!looksLikePdf(content)) { this.answer.set({ bad: true, text: tr('{0} is not a PDF file.', file.name) }); return; }
    const sha256 = await fingerprint(content);
    this.rows.update(rows => rows.map((r, j) => j === i ? { ...r, sha256, file: file.name } : r));
  }

  save(): void {
    if (this.busy() || this.problem()) return;
    const replaced = this.replaced();
    if (replaced.length && !confirm(`${airportCode()} · ` + tr('The file of {0} changes. The accounts that handed in the former one lose their access until they send the new file. Go on?', replaced.join(', ')))) return;
    this.busy.set(true);
    this.answer.set(null);
    const documents = this.rows().map(r => ({ id: r.id.trim(), title: r.title.trim(), url: r.url.trim(), sha256: r.sha256.trim().toLowerCase() }));
    this.api.setRouteDocuments(this.page().trim() || null, documents).subscribe({
      next: () => { this.busy.set(false); this.answer.set({ bad: false, text: tr('Saved. These are the charts asked for from now on.') }); this.load(); },
      error: err => { this.busy.set(false); this.answer.set({ bad: true, text: fromServer(refusalMessage(err, tr('The charts could not be saved.'))) }); },
    });
  }

  askNothing(): void {
    if (this.busy() || !confirm(`${airportCode()} · ` + tr('Ask for no chart any more? The check of the routes closes for every account that needed them.'))) return;
    this.busy.set(true);
    this.api.removeRouteDocuments().subscribe({
      next: () => { this.busy.set(false); this.answer.set({ bad: false, text: tr('No chart is asked for any more.') }); this.load(); },
      error: err => { this.busy.set(false); this.answer.set({ bad: true, text: fromServer(refusalMessage(err, tr('This could not be done.'))) }); },
    });
  }
}
