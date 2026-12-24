import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { DayLevel, PeriodNoise } from '../../../../core/models/geo-json.models';
import { NoisePeriodComponent } from './noise-period.component';

describe('NoisePeriodComponent', () => {
  const day = (date: string, lden_dB: number | null): DayLevel => ({ date, lden_dB, passCount: 40, recorded: 1 });
  const answer = (days: DayLevel[]): PeriodNoise => ({
    pointId: 'P1', daysAsked: 30, days,
    levels: { pointId: 'P1', lden_dB: 57.3, zone: null, daysRecorded: days.length, partial: true, durable: true, passCount: 160, passes: [],
      day: { leq_dB: 55, hoursRecorded: 48 }, evening: { leq_dB: 54, hoursRecorded: 16 }, night: { leq_dB: null, hoursRecorded: 32 } },
  });
  const open = (isPublic = true) => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const period = TestBed.createComponent(NoisePeriodComponent);
    period.componentRef.setInput('pointId', 'P1');
    period.componentRef.setInput('isPublic', isPublic);
    period.detectChanges();
    return { period, http: TestBed.inject(HttpTestingController), text: () => { period.detectChanges(); return (period.nativeElement as HTMLElement).textContent!.replace(/\s+/g, ' '); } };
  };

  it('shows the Lden, how many days stand behind it, and cuts the line at an unknown day', () => {
    const { period, http, text } = open();
    const asked = http.expectOne(r => r.url.endsWith('/api/history/points/P1/levels'));
    expect(asked.request.params.get('days')).toBe('30');
    asked.flush(answer([day('2026-12-18', 56), day('2026-12-19', 58), day('2026-12-21', 57), day('2026-12-22', null)]));

    expect(text()).toContain('57.3Lden, dB(A)4 days computed out of 30');
    expect(text()).toContain('Night, 23–7 h–32 h');
    expect(text()).toMatch(/Tue,? 22 Dec–40100 %/);
    expect(period.componentInstance.plot().path.match(/M/g)).toHaveLength(2);
    expect(period.componentInstance.plot().points).toHaveLength(3);

    period.componentInstance.load(7);
    http.expectOne(r => r.params.get('days') === '7').flush('', { status: 503, statusText: 'x' });
    expect(text()).toContain('could not be loaded');
  });

  it('says why a new station has nothing, and never asks for a private one', () => {
    const { http, text } = open();
    http.expectOne(() => true).flush(answer([]));
    expect(text()).toContain('No day is computed yet');
    TestBed.resetTestingModule();
    const own = open(false);
    own.http.expectNone(() => true);
    expect(own.text()).toContain('for the public stations only');
  });
});
