import { readFileSync } from 'node:fs';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DE } from '../../../core/i18n/de';
import { FR } from '../../../core/i18n/fr';
import { NL } from '../../../core/i18n/nl';
import { DE_ADMIN } from '../i18n/de';
import { FR_ADMIN } from '../i18n/fr';
import { NL_ADMIN } from '../i18n/nl';
import { useLanguage } from '../../../core/i18n/i18n';
import { HistoryDay } from '../../../core/models/history.models';
import { LandReturn, RouteCheckFlight, RouteChecks } from '../../../core/models/route-check.models';
import { newSitePdf } from '../../../core/report/site-report';
import { ApiService } from '../../../core/services/api.service';
import { ReturnDay, bandsOf, count, datesBetween, groupsOf, lowOf, lowShare, returnsOf } from './land-return-figures';
import { ReturnReport, returnLimits, returnMethod, writeReturnReport } from './land-return-report-pdf';
import { LandReturnReportComponent } from './land-return-report.component';

const font = async (style: string) => { const b = readFileSync(`public/fonts/site-${style}.ttf`); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };
const zone = 'Europe/Paris', at = (utc: string) => Date.parse(utc) / 1000;
const back = (altitudeFt: number | null, utc: number, limitFt = 6000): LandReturn => ({ status: altitudeFt === null ? 'Unknown' : altitudeFt < limitFt - 100 ? 'Below' : 'Above', utc, lat: 43.6, lon: 7.1, altitudeFt, seaLevelFt: altitudeFt, limitFt, seaNm: 18.3 });
const flight = (callsign: string, utc: string, altitudeFt?: number | null, over: Partial<RouteCheckFlight> = {}): RouteCheckFlight => ({ id: callsign + utc, icao24: 'abc', callsign, aircraftType: 'A320', kind: 'Departure', startUtc: at(utc), reason: null,
  assignment: { route: 'ALFA 1A', same: [] }, landReturn: altitudeFt === undefined ? null : back(altitudeFt, at(utc) + 300), ...over }) as unknown as RouteCheckFlight;
const checks = (flights: RouteCheckFlight[], over: Partial<RouteChecks> = {}) => ({ airport: 'LFMN', timezone: zone, landReturnFt: 6000, light: 2, flights, stored: null, ...over }) as unknown as RouteChecks;
// In the air at midnight: in the answer of both days.
const midnight = flight('TST9', '2026-12-30T22:58Z', 4000);
const days = (): ReturnDay[] => [
  { date: '2026-12-30', recorded: 1, checks: checks([flight('TST1', '2026-12-30T08:00Z', 7000), flight('TST2', '2026-12-30T09:00Z', 5000), flight('TST3', '2026-12-30T09:30Z'), midnight]) },
  { date: '2026-12-31', recorded: 0.5, checks: checks([midnight, flight('ZZZ4', '2026-12-31T10:00Z', null), flight('ZZZ5', '2026-12-31T11:00Z', 5950), flight('ARR', '2026-12-31T11:00Z', undefined, { kind: 'Arrival' })]) },
  { date: '2027-01-01', recorded: 0, checks: null },
];
const report = (over: Partial<ReturnReport> = {}): ReturnReport => ({ airport: 'LFMN', timezone: zone, limitFt: 6000, from: '2026-12-30', to: '2027-01-01', days: days(), ...over });
const make = async (d: ReturnReport, map: Parameters<typeof writeReturnReport>[3] = null) => {
  const pdf = await newSitePdf(font), written: string[] = [], original = pdf.text.bind(pdf);
  pdf.text = ((t: string | string[], ...rest: never[]) => { written.push([t].flat().join(' ')); return original(t as string, ...(rest as unknown as [number, number])); }) as typeof pdf.text;
  await writeReturnReport(pdf, d, 1.8e9, map);
  return { pages: pdf.getNumberOfPages(), written: written.join(' ').replace(/\s+/g, ' ') };
};

describe('the returns over land of a period', () => {
  it('counts a flight in the air at midnight once, on the day it took off', () => {
    const list = returnsOf(days(), zone);
    expect(list.map(r => [r.flight.callsign, r.date, r.hour])).toEqual([['TST1', '2026-12-30', 9], ['TST2', '2026-12-30', 10], ['TST9', '2026-12-30', 0], ['ZZZ4', '2026-12-31', 11], ['ZZZ5', '2026-12-31', 12]]);
    expect(count(list)).toEqual({ above: 2, below: 2, unknown: 1 });
    expect(lowShare(count(list))).toBe(0.5);                         // the unknown one is not taken for a high one
    expect(lowShare({ above: 0, below: 0, unknown: 3 })).toBeNull();
    expect(lowOf(list).map(r => [r.number, r.flight.callsign])).toEqual([[1, 'TST2'], [2, 'TST9']]);
  });

  it('groups them, and adds up what is left without losing any', () => {
    const list = returnsOf(days(), zone);
    expect(groupsOf(list, r => r.flight.callsign!.slice(0, 3), 'rest').map(g => [g.name, g.below, g.above, g.unknown, g.lowestFt])).toEqual([['TST', 2, 1, 0, 4000], ['ZZZ', 0, 1, 1, 5950]]);
    const few = groupsOf(list, r => r.flight.callsign!, 'rest', 2);
    expect(few.map(g => g.name)).toEqual(['TST2', 'TST9', 'rest']);
    expect(few.reduce((sum, g) => sum + g.above + g.below + g.unknown, 0)).toBe(list.length);
    expect(bandsOf(list).map(b => [b.fromFt, b.below, b.above])).toEqual([[4000, 1, 0], [5000, 1, 1], [6000, 0, 0], [7000, 0, 1]]);
    expect(datesBetween('2026-12-30', '2027-01-01')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01']);
  });
});

describe('the PDF of the returns over land', () => {
  afterEach(() => useLanguage('en', {}));

  it('gives the figures, each low return, and the days it does not have', async () => {
    const { pages, written } = await make(report());
    for (const text of ['50.0 %', '4,000 ft: TST9', 'TST2', '2 of 3 days read', 'because nothing was recorded or the day could not be read: Fri 1 Jan', 'flights may be missing: Thu 31 Dec (50 %)', 'The map could not be drawn', '4 departures and arrivals of aircraft under 10 t'])
      expect(written).toContain(text);
    expect(written).toContain('2026-12-31 00:03:00 TST9');           // the date of the crossing itself
    expect((written.match(/A low return is a fact, not a fault/g) ?? []).length).toBe(pages);
  });

  it('is written for a period without any return, and for one day', async () => {
    const none = await make(report({ days: [{ date: '2026-12-30', recorded: 1, checks: checks([flight('TST3', '2026-12-30T09:30Z')]) }], from: '2026-12-30', to: '2026-12-30' }));
    expect(none.written).toContain('No departure came back over land');
    expect(none.written).not.toContain('At which altitude');
    const one = await make(report({ days: days().slice(0, 1), from: '2026-12-30', to: '2026-12-30' }));
    expect(one.written).not.toContain('Returns over land by day');
  });

  it('marks a rebuilt track', async () => {
    expect((await make(report({ days: [{ date: '2026-12-30', recorded: 1, checks: checks([flight('TST2', '2026-12-30T09:00Z', 5000, { reason: 'rebuilt' })]) }] }))).written).toContain('TST2 *');
  });

  it('is written in the language of the reader, with signs that its letters have', async () => {
    useLanguage('fr', { ...FR, ...FR_ADMIN });
    const { written } = await make(report());
    for (const text of ['Rapport des retours au-dessus des terres', 'UN RETOUR BAS EST UN FAIT', '50,0 %', 'Tous les retours trop bas']) expect(written).toContain(text);
    expect(written).not.toContain('Too low');
    const pdf = await newSitePdf(font);
    pdf.setFont('site', 'normal');
    const known = (pdf.getFont() as unknown as { metadata: { cmap: { unicode: { codeMap: Record<number, number> } } } }).metadata.cmap.unicode.codeMap;
    const english = [...readFileSync('src/app/features/admin/route-check/land-return-report-pdf.ts', 'utf8').matchAll(/tr\('((?:[^'\\]|\\.)*)'/g)].map(m => m[1]), all = { ...FR, ...FR_ADMIN }, nl = { ...NL, ...NL_ADMIN }, de = { ...DE, ...DE_ADMIN };
    expect(english.length).toBeGreaterThan(50);
    const texts = english.map(e => `${e}${all[e]}${nl[e]}${de[e]}`).join('') + returnMethod(6000).join('') + returnLimits().join('') + '–·…\u202f\u00a0';
    expect([...new Set(texts)].filter(c => c.codePointAt(0)! > 126 && !known[c.codePointAt(0)!])).toEqual([]);
  });
});

describe('the choice of the days', () => {
  const day = (date: string, toUtc = 1000): HistoryDay => ({ date, fromUtc: 0, toUtc, tracks: 5, recorded: 1, gaps: [], missing: 0 });
  const open = (getRouteChecks: ReturnType<typeof vi.fn>, days = [day('2026-12-29'), day('2026-12-31')]) => {
    TestBed.configureTestingModule({ providers: [{ provide: ApiService, useValue: { getRouteChecks } }] });
    const page = TestBed.runInInjectionContext(() => new LandReturnReportComponent());
    // These tests are built without the Angular compiler, which is what declares the inputs.
    return Object.assign(page, { days: signal(days), zone: signal(zone) });
  };

  it('leaves out the day that is not over', () => {
    expect(open(vi.fn(), [day('2026-12-31'), day('2027-01-01', 9e9)]).past().map(d => d.date)).toEqual(['2026-12-31']);
  });

  it('has a day computed again when it was kept with other rules', async () => {
    const ask = vi.fn((_f: number, _t: number, _p?: boolean, fresh?: boolean) => of(checks([], { landReturnFt: fresh ? null : 6000, stored: fresh ? null : { computedAtUtc: 1, current: false } })));
    const page = open(ask);
    await page.make();
    expect(ask.mock.calls.map(c => c[3] ?? false)).toEqual([false, true, false, true]);
    expect(page.note()?.text).toContain('turned off meanwhile');    // no report with a rule that is gone
    expect(page.busy()).toBe(false);
  });

  it('says so when no day can be read, after a second try', async () => {
    const silent = vi.spyOn(console, 'warn').mockImplementation(() => undefined), ask = vi.fn(() => throwError(() => new Error('cut'))), page = open(ask);
    await page.make();
    expect(ask).toHaveBeenCalledTimes(4);
    expect(page.note()).toEqual({ text: 'None of these days could be read. Try again in a moment.', bad: true });
    silent.mockRestore();
  });
});
