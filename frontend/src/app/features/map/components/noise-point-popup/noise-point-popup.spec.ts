import { beforeEach, describe, expect, it } from 'vitest';
import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { NoiseIndicators, PointProperties } from '../../../../core/models/geo-json.models';
import { NoiseChartComponent } from '../noise-chart/noise-chart.component';
import { NoiseDialComponent } from '../noise-dial/noise-dial.component';
import { NoisePointPopupComponent } from './noise-point-popup.component';

describe('NoisePointPopupComponent › Lden', () => {
  let popup: ComponentFixture<NoisePointPopupComponent>;
  let http:  HttpTestingController;
  const text = () => (popup.nativeElement as HTMLElement).textContent!.replace(/\s+/g, ' ');

  const found: NoiseIndicators = {
    pointId: 'P1', lden_dB: 62.4, zone: "C'", daysRecorded: 1.5, partial: true, durable: true,
    day: { leq_dB: 58.1, hoursRecorded: 18 }, evening: { leq_dB: 57, hoursRecorded: 6 }, night: { leq_dB: null, hoursRecorded: 12 },
    passCount: 31,
    passes: [{ icao24: '4ca123', callsign: null, startUtc: '2026-12-23T12:00:00Z', loudestUtc: '2026-12-23T12:00:40Z',
               lmax_dB: 71.3, sel_dB: 81, distance_m: 930, durationSeconds: 80 }],
  };

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http  = TestBed.inject(HttpTestingController);
    popup = TestBed.createComponent(NoisePointPopupComponent);
    popup.componentRef.setInput('point', { id: 'P1', name: 'Jumet', influenceRadiusKm: 5, coneHalfAngleDeg: 70 } as PointProperties);
    popup.detectChanges();
    popup.componentInstance.onYearTab();
  });

  const answer = (body: NoiseIndicators) => {
    http.expectOne(r => r.url.endsWith('/api/points/P1/indicators')).flush(body);
    popup.detectChanges();
  };

  it('says how much of the year stands behind the value', () => {
    answer(found);
    expect(text()).toContain('62.4Lden, dB(A) · partial 36 h recorded out of 365 days');
    expect(text()).toContain("In the range of zone C' of the Walloon noise exposure plan. For information only");
    expect(text()).toContain('Night, 23–7 h–12 h');
    expect(text()).toContain('31 aircraft above 45 dB(A) in 24 h');
    expect(text()).toContain('4CA12371.381.00.9');
    expect(text()).not.toContain('Kept in memory only');
  });

  it('names no zone without an Lden or at another airport, and warns when nothing is kept', () => {
    answer({ ...found, lden_dB: null, zone: null, durable: false });
    expect(text()).toContain('It needs some day, evening and night');
    expect(text()).not.toContain('exposure plan');
    expect(text()).toContain('Kept in memory only');
  });

  it('offers to try again after a failure', () => {
    http.expectOne(() => true).flush('', { status: 503, statusText: 'x' });
    popup.detectChanges();
    expect(text()).toContain('could not be loaded');
    popup.componentInstance.onYearTab();
    answer(found);
    expect(text()).toContain('62.4');
  });
});

describe('NoisePointPopupComponent › history of a replay', () => {
  it('shows the day second by second, its Lden, and an aircraft in the graph', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    // Vitest runs without the Angular compiler, which signal inputs need: the graph is left out.
    TestBed.overrideComponent(NoisePointPopupComponent, { remove: { imports: [NoiseChartComponent, NoiseDialComponent] }, add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] } });
    const http  = TestBed.inject(HttpTestingController);
    const popup = TestBed.createComponent(NoisePointPopupComponent);
    const text  = () => (popup.nativeElement as HTMLElement).textContent!.replace(/\s+/g, ' ');
    const from  = Date.parse('2026-12-21T23:00:00Z') / 1000;
    popup.componentRef.setInput('point', { id: 'P1', name: 'Jumet', influenceRadiusKm: 5, coneHalfAngleDeg: 70 } as PointProperties);
    popup.componentRef.setInput('past', { from, to: from + 86_400 });
    popup.componentRef.setInput('timezone', 'Europe/Brussels');
    popup.detectChanges();
    popup.componentInstance.onHistoryTab();

    const asked = http.expectOne(r => r.url.endsWith('/api/history/points/P1/noise'));
    expect(asked.request.params.get('to')).toBe(String(from + 86_400));
    const levels: NoiseIndicators = {
      pointId: 'P1', lden_dB: 58.2, zone: null, daysRecorded: 1, partial: true, durable: false, passCount: 1,
      day: { leq_dB: 55.5, hoursRecorded: 12 }, evening: { leq_dB: 54, hoursRecorded: 4 }, night: { leq_dB: null, hoursRecorded: 8 },
      passes: [{ icao24: '4ca123', callsign: 'RYR1', startUtc: '2026-12-22T11:00:00Z', loudestUtc: '2026-12-22T11:00:01Z', lmax_dB: 80.4, sel_dB: 84, distance_m: 930, durationSeconds: 3 }],
    };
    asked.flush({ pointId: 'P1', pointName: 'Jumet', fromUtc: from, toUtc: from + 86_400, runs: [{ first: 43_200, lp_dB: [70, 80.4, 71] }], gaps: [], levels });
    popup.detectChanges();

    expect(text()).toContain('Whole period.');
    expect(text()).toContain('LAmax80.4Events1N701');
    expect(text()).toContain('Lden58.2dB(A)');
    expect(text()).toContain('Day 7–19 h55.5Evening 19–23 h54.0Night 23–7 h–');
    popup.componentInstance.showPass(levels.passes[0]);
    popup.detectChanges();
    expect(text()).toContain('Part shown: 11:59:30 → 12:00:33');
  });
});
