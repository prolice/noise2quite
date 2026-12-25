import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { Release, stageOf } from './release.model';

/** Versions and what changed in each, the latest first. Its colours come from the page: --ink, --soft, --line, --raised. */
@Component({
  selector: 'app-release-list',
  standalone: true,
  imports: [DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ol>
      @for (r of releases; track r.version) {
        <li [attr.data-running]="r.version === running || null">
          <header><b>{{ r.version.split('-')[0] }}</b>@if (stageOf(r.version); as stage) { <em>{{ stage }}</em> }
            <strong>{{ r.title }}</strong>@if (r.version === running) { <em class="on">{{ runningSays }}</em> }
            <time [attr.datetime]="r.date">{{ r.date | date:'d MMMM y' }}</time></header>
          <ul>@for (c of r.changes; track c.text) { <li><span [attr.data-kind]="c.kind">{{ names[c.kind] }}</span>{{ c.text }}</li> }</ul>
        </li>
      }
    </ol>`,
  styles: `
    ol, ul { margin: 0; padding: 0; list-style: none; }
    ol > li { position: relative; padding: 0 0 1.3rem 1.4rem; border-left: 2px solid var(--line, #e2e8f0); }
    ol > li:last-child { padding-bottom: .2rem; }
    ol > li::before { content: ''; position: absolute; left: -7px; top: .3rem; width: 12px; height: 12px; border-radius: 50%; background: var(--soft, #526077); box-shadow: 0 0 0 4px var(--card, #fff); }
    ol > li[data-running]::before { background: #2563eb; }
    header { display: flex; flex-wrap: wrap; align-items: baseline; gap: .2rem .55rem; color: var(--ink, #0f172a); }
    b { font-size: 1.05rem; font-variant-numeric: tabular-nums; }
    strong { font-size: .95rem; }
    em { padding: .05rem .45rem; border-radius: 6px; background: var(--warn-bg, #fff7e0); color: var(--warn, #8a5a00); font-size: .72rem; font-style: normal; font-weight: 700; }
    em.on { background: #1d4ed8; color: #fff; }
    time { margin-left: auto; color: var(--soft, #526077); font-size: .78rem; }
    ul li { display: grid; grid-template-columns: 4.2rem 1fr; gap: .5rem; padding: .3rem 0; color: var(--ink, #0f172a); font-size: .86rem; line-height: 1.45; }
    ul span { align-self: start; padding: .05rem .4rem; border-radius: 6px; background: var(--raised, #f1f5f9); color: var(--soft, #526077); font-size: .72rem; font-weight: 700; line-height: 1.6; text-align: center; }
    ul span[data-kind='new'] { background: #1d4ed8; color: #fff; }`,
})
export class ReleaseListComponent {
  @Input({ required: true }) releases: readonly Release[] = [];
  /** The version in use, marked in the list. */
  @Input() running: string | null = null;
  @Input() runningSays = 'This version';
  readonly stageOf = stageOf;
  readonly names = { new: 'New', better: 'Better', fixed: 'Fixed' };
}
