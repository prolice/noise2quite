import { beforeEach, describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { NightNoise, NoisePass, StationNights } from '../../../../core/models/geo-json.models';
import { ReplayService } from '../../services/replay.service';
import { TrackHistoryService } from '../../services/track-history.service';
import { NoiseNightComponent } from './noise-night.component';

const FROM = Date.parse('2026-12-30T22:00:00Z') / 1000;   // 23:00 in Brussels
const pass = (afterS: number, lmax_dB: number, callsign: string): NoisePass => ({
  icao24: '4ca123', callsign, startUtc: new Date((FROM + afterS) * 1000).toISOString(), loudestUtc: new Date((FROM + afterS + 20) * 1000).toISOString(),
  lmax_dB, sel_dB: lmax_dB + 9, distance_m: 930, durationSeconds: 40 });
const night = (more: Partial<NightNoise> = {}): NightNoise => ({
  pointId: 'P1', evening: '2026-12-30', fromUtc: FROM, toUtc: FROM + 8 * 3600, recorded: 1, leq_dB: 41.2,
  above: [{ level_dB: 60, passes: 2, minutes: 1.5 }, { level_dB: 65, passes: 1, minutes: 0.4 }, { level_dB: 70, passes: 1, minutes: 0.1 }],
  passes: [pass(600, 52, 'LOW1'), pass(1200, 61.5, 'MID1'), pass(25_000, 71.4, 'TOP1')], calm: { fromUtc: FROM + 1240, toUtc: FROM + 25_000 }, quietHours: 5, gaps: [], ...more });

describe('NoiseNightComponent', () => {
  let http: HttpTestingController;
  beforeEach(() => { TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] }); http = TestBed.inject(HttpTestingController); });

  const open = (answer: StationNights, inputs: Record<string, unknown> = {}) => {
    const tab = TestBed.createComponent(NoiseNightComponent), page = tab.nativeElement as HTMLElement;
    for (const [name, value] of Object.entries({ pointId: 'P1', timezone: 'Europe/Brussels', ...inputs })) tab.componentRef.setInput(name, value);
    tab.detectChanges();
    const asked = http.expectOne(r => r.url.endsWith('/api/history/points/P1/night'));
    expect(asked.request.params.has('date')).toBe(false);
    asked.flush(answer);
    tab.detectChanges();
    return { tab, page, text: () => { tab.detectChanges(); return page.textContent!.replace(/\s+/g, ' '); } };
  };

  it('says the night in two sentences, with both dates and the hours of the airport', () => {
    const { text, page } = open({ nights: ['2026-12-30'], night: night() });
    expect(text()).toMatch(/Last complete nightWed 30 Dec → Thu 31 Dec/);
    expect(text()).toContain('Aircraft passes above 45 dB(A): 3. The loudest: 71.4 dB(A) at 05:57.');
    expect(text()).toContain('Longest time without aircraft: 6 h 36, from 23:20 to 05:56.');
    expect([...page.querySelectorAll('.nig__axis')].map(t => t.textContent)).toEqual(['23:00', '01:00', '03:00', '05:00', '07:00']);
    expect(page.querySelector('.nig__head button[disabled]')).toBeNull();
  });

  it('lists the passes from 60 dB(A), and the others when asked', () => {
    const { tab, text } = open({ nights: ['2026-12-30'], night: night() });
    expect(text()).toContain('2 of 3 passes');
    expect(text()).not.toContain('LOW1');
    tab.componentInstance.from.set(45);
    expect(text()).toContain('LOW1');
  });

  it('goes from night to night, and warns when one is not complete', () => {
    const { tab, page, text } = open({ nights: ['2026-12-30', '2026-12-29'], night: night() });
    const [before, after] = page.querySelectorAll<HTMLButtonElement>('.nig__head > button');
    expect([before.disabled, after.disabled]).toEqual([false, true]);
    before.click();
    http.expectOne(r => r.params.get('date') === '2026-12-29').flush({ nights: ['2026-12-30', '2026-12-29'],
      night: night({ evening: '2026-12-29', recorded: 0.875, passes: [], calm: null, gaps: [{ fromUtc: FROM, toUtc: FROM + 3600 }] }) });
    expect(text()).toContain('Traffic data for 87 % of this night only');
    expect(text()).toContain('No aircraft above 45 dB(A).');
    expect(text()).not.toContain('Last complete night');
    expect(tab.componentInstance.after()).toBe('2026-12-30');
  });

  it('shows a pass in the replay only when the replay has this moment', () => {
    TestBed.inject(TrackHistoryService).range.set({ from: FROM + 3600, to: FROM + 90_000 });
    const { page } = open({ nights: ['2026-12-30'], night: night() }, { inReplay: true });
    const shown = page.querySelectorAll<HTMLButtonElement>('.nig__go');
    expect(shown).toHaveLength(1);
    shown[0].click();
    expect(TestBed.inject(ReplayService).shown()).toBe(FROM + 25_000);
  });

  it('does not say zero for a level that the station does not count, nor for a night that is not there', () => {
    const { page } = open({ nights: ['2026-12-30'], night: night({ above: [{ level_dB: 60, passes: null, minutes: 1.5 }] }) }, { passLevel: 65 });
    expect(page.querySelector('.nig__table')!.textContent).toContain('60 dB(A)–1.5');
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    expect(open({ nights: [], night: null }).text()).toContain('No complete night to show yet');
  });
});
