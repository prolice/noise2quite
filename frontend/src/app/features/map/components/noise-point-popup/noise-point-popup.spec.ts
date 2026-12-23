import { beforeEach, describe, expect, it } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { NoiseIndicators, PointProperties } from '../../../../core/models/geo-json.models';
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
