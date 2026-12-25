import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { CHAPTERS, HELP } from '../../core/help/help-topics';
import { HelpComponent } from '../../core/help/help.component';
import { ConeLabComponent } from './cone-lab.component';
import { DayDialComponent } from './day-dial.component';
import { searchDocs } from './docs-text';
import { ldenOf, levelAt, together } from './sound';
import { SumComponent } from './sum.component';
import { DOCS_DE } from './text-de';
import { DOCS_EN } from './text-en';
import { DOCS_FR } from './text-fr';
import { DOCS_NL } from './text-nl';

const numbers = (text: string) => (text.match(/\d+/g) ?? []).sort().join(' ');

describe('documentation', () => {
  it.each([['French', DOCS_FR], ['Dutch', DOCS_NL], ['German', DOCS_DE]])('says as much in %s as in English, with the same figures', (_, docs) => {
    expect(Object.keys(docs.chapters)).toEqual([...CHAPTERS]);
    for (const id of CHAPTERS) {
      const here = docs.chapters[id], there = DOCS_EN.chapters[id];
      expect(here.points.length, id).toBe(there.points.length);
      expect(!!here.note, id).toBe(!!there.note);
      expect(numbers(here.lead), id).toBe(numbers(there.lead));
      here.points.forEach((p, i) => expect(numbers(p.join(' ')), p[0]).toBe(numbers(there.points[i].join(' '))));
    }
  });

  it('finds a chapter whatever the accents, names first', () => {
    expect(searchDocs(DOCS_FR, 'DECIBELS')[0].title).toBe('Lire les décibels');
    expect(searchDocs(DOCS_EN, 'metar')[0]).toMatchObject({ chapter: 'words', title: 'METAR' });
    expect(searchDocs(DOCS_EN, ' ')).toEqual([]);
    expect(searchDocs(DOCS_EN, 'zeppelin')).toEqual([]);
  });

  it('uses the table of the server', () => {
    const rows = readFileSync('../backend/src/Noise2Quite.Api/Acoustics/Anp/anp_lamax.csv', 'utf8').split(/\r?\n/).map(r => r.split(','));
    const feet = [200, 400, 630, 1000, 2000, 4000, 6300, 10000, 16000, 25000];
    for (const [flight, phase, power] of [['departure', 'D', '19000'], ['arrival', 'A', '4000']] as const) {
      const row = rows.find(r => r[0] === 'CF567B' && r[1] === phase && r[2] === power)!;
      feet.forEach((f, i) => expect(levelAt(f * .3048, flight)).toBeCloseTo(+row[3 + i], 6));
    }
    expect(levelAt(500, 'departure')).toBeLessThan(levelAt(400, 'departure'));
  });

  it('adds up decibels, and weighs the evening and the night', () => {
    expect(together(60, 2)).toBeCloseTo(63.01, 2);
    expect(together(60, 10)).toBeCloseTo(70, 6);
    expect(ldenOf({ day: 0, evening: 0, night: 0 }, 85)).toBeNull();
    expect(ldenOf({ day: 0, evening: 0, night: 3 }, 85)).toBeCloseTo(ldenOf({ day: 30, evening: 0, night: 0 }, 85)!, 6);
    // Same as the definition: level of each period over its own hours, then 12, 4 and 8 h out of 24.
    const leq = (n: number, h: number) => 85 + 10 * Math.log10(n / h / 3600), e = (dB: number) => 10 ** (dB / 10);
    expect(ldenOf({ day: 60, evening: 14, night: 8 }, 85)).toBeCloseTo(10 * Math.log10((12 * e(leq(60, 12)) + 4 * e(leq(14, 4) + 5) + 8 * e(leq(8, 8) + 10)) / 24), 6);
  });

  it('counts an aircraft in the cone, and says why it does not outside', () => {
    const f = TestBed.createComponent(ConeLabComponent), lab = f.componentInstance;
    lab.docs = DOCS_EN;
    f.detectChanges();
    expect(lab.why()).toBeNull();
    lab.height.set(100); lab.side.set(2000);
    expect(lab.why()).toBe('angle');
    lab.height.set(2500); lab.side.set(5000);
    expect(lab.why()).toBe('far');
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('Not counted');
  });

  it('draws a mark for each flight, and the sum of several aircraft', () => {
    const day = TestBed.createComponent(DayDialComponent);
    day.componentInstance.docs = DOCS_EN;
    day.componentInstance.flights.set({ day: 5, evening: 2, night: 1 });
    day.detectChanges();
    expect(day.nativeElement.querySelectorAll('.mark').length).toBe(8);
    expect(day.nativeElement.textContent).toContain('as much as 10 flights');
    const sum = TestBed.createComponent(SumComponent);
    sum.componentInstance.docs = DOCS_EN;
    sum.detectChanges();
    expect(sum.nativeElement.textContent).toContain('2 aircraft: 3 dB more');
  });
});

it('gives each "?" its words and a link to its chapter, in another tab', () => {
  const f = TestBed.createComponent(HelpComponent);
  f.componentInstance._topic = 'lden';
  f.detectChanges();
  const [mark, link] = [f.nativeElement.querySelector('button'), f.nativeElement.querySelector('a')];
  expect(mark.getAttribute('aria-label')).toContain(HELP.lden.title);
  expect(mark.getAttribute('popovertarget')).toBe(f.nativeElement.querySelector('[popover]').id);
  expect(link.getAttribute('href')).toBe('#/docs/lden');
  expect(link.target).toBe('_blank');
});
