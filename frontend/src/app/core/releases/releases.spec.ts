import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { AGENT_RELEASES } from '../../features/admin/nights/agent-releases';
import { stageOf } from './release.model';
import { SITE_RELEASES, SITE_VERSION } from './site-releases';
import { WhatsNew, WhatsNewComponent } from './whats-new.component';

const parts = (v: string) => v.split('-')[0].split('.').map(Number);

describe('The versions', () => {
  it('are those of the programs', () => {
    expect(JSON.parse(readFileSync('package.json', 'utf8')).version).toBe(SITE_VERSION);
    expect(/<Version>(.+)<\/Version>/.exec(readFileSync('../backend/src/Noise2Quite.TrackAgent/Noise2Quite.TrackAgent.csproj', 'utf8'))![1]).toBe(AGENT_RELEASES[0].version);
  });

  it('go down, one by one, with their stage', () => {
    for (const all of [SITE_RELEASES, AGENT_RELEASES]) {
      expect(new Set(all.map(r => r.version)).size).toBe(all.length);
      all.slice(1).forEach((r, i) => {
        const [a, b] = [parts(all[i].version), parts(r.version)], first = a.findIndex((n, k) => n !== b[k]);
        expect(a[first], r.version).toBeGreaterThan(b[first]);
        expect(all[i].date >= r.date).toBe(true);
      });
    }
    expect(stageOf('0.7.0-alpha')).toBe('alpha');
    expect(stageOf('1.0.0+abc')).toBe('');
  });
});

describe('What is new', () => {
  beforeEach(() => { localStorage.clear(); HTMLDialogElement.prototype.showModal ??= () => undefined; vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(() => undefined); });

  it('is told until it was opened once', () => {
    const news = TestBed.inject(WhatsNew);
    expect(news.unread()).toBe(true);
    news.show();
    expect([news.open(), news.unread()]).toEqual([true, false]);
    TestBed.resetTestingModule();
    expect(TestBed.inject(WhatsNew).unread()).toBe(false);
  });

  it('lists the versions, and marks the one in use', () => {
    const page = TestBed.createComponent(WhatsNewComponent);
    page.detectChanges();
    const text = page.nativeElement.textContent;
    expect(text).toContain('Alpha version');
    expect(page.nativeElement.querySelectorAll('ol > li').length).toBe(SITE_RELEASES.length);
    expect(page.nativeElement.querySelector('[data-running]').textContent).toContain(SITE_RELEASES[0].title);
  });
});
