import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { AddressReport } from '../../../../core/models/history.models';
import { AirportService } from '../../../../core/services/airport.service';
import { ApiService } from '../../../../core/services/api.service';
import { NoiseZonesService } from '../../services/noise-zones';
import { AddressReportComponent, airportFor } from './address-report.component';

const AIRPORTS = [{ icao: 'EBCI', city: 'Charleroi', lat: 50.4592, lon: 4.4525 }, { icao: 'EBBR', city: 'Brussels', lat: 50.9014, lon: 4.4844 }];
const from = Date.parse('2026-12-29T23:00Z') / 1000;
const pass = (at: string, lmax_dB: number) => ({ icao24: 'abc', callsign: 'TST1', startUtc: at, loudestUtc: at, lmax_dB, sel_dB: lmax_dB + 10, distance_m: 900, durationSeconds: 20 });
const answer = {
  airport: 'EBCI', timezone: 'Europe/Brussels', date: '2026-12-30', coneHalfAngleDeg: 80, coneLengthKm: 5,
  overhead: { total: 21, night: 2, lowestM: 1307, minDeg: 48.5, maxHeightM: 2134 },
  noise: {
    pointId: 'address', pointName: 'address', fromUtc: from, toUtc: from + 86400, gaps: [],
    runs: [{ first: 7200, lp_dB: [50] }, { first: 43200, lp_dB: [60, 72.4, 60] }, { first: 75600, lp_dB: [55] }],
    levels: { passes: [pass('2026-12-30T01:00:00Z', 50), pass('2026-12-30T11:00:01Z', 72.4)] },
  },
} as unknown as AddressReport;

describe('the noise at an address', () => {
  async function show(reply: AddressReport | number, place = { lat: 50.61, lon: 4.542, title: 'Rue du Try 12', town: '1490 Court-Saint-Etienne' }) {
    const asked = vi.fn(() => typeof reply === 'number' ? throwError(() => new HttpErrorResponse({ status: reply })) : of(reply)), resized = vi.fn();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: ApiService, useValue: { getAddressReport: asked } }, { provide: AirportService, useValue: { choice: () => AIRPORTS } }, { provide: NoiseZonesService, useValue: { of: async () => null, open: () => false } }] });
    const fixture = TestBed.createComponent(AddressReportComponent);
    fixture.componentInstance.place = place;
    fixture.componentInstance.resized = resized;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    return { text: element.textContent!.replace(/\s+/g, ' ').trim(), buttons: element.querySelectorAll('button').length, asked };
  }

  it('asks the airport of the page when it is close enough, else the nearest one', () => {
    const between = { lat: 50.68, lon: 4.47 };   // 24.6 km from both
    expect([airportFor(between, AIRPORTS, 'EBCI'), airportFor(between, AIRPORTS, 'EBBR')]).toEqual(['EBCI', 'EBBR']);
    expect(airportFor({ lat: 50.61, lon: 4.542 }, AIRPORTS, 'EBBR')).toBe('EBCI');
    expect(airportFor({ lat: 51.2, lon: 3.2 }, AIRPORTS, 'EBBR')).toBeNull();
  });

  it('gives the figures of the day in decibels, and the report', async () => {
    const { text, buttons, asked } = await show(answer);
    expect(asked).toHaveBeenCalledWith(50.61, 4.542, 'EBCI');
    expect(text).toContain('Aircraft overhead21 2 at night');
    expect(text).toContain('Aircraft heard, 45 dB(A) or more2');
    expect(text).toContain('Of which 60 dB(A) or more1');
    expect(text).toContain('The loudest (LAmax)72.4 dB(A) at 12:00');
    expect(text).toMatch(/Level of the day \(Lden\)\d+\.\d dB\(A\)/);
    expect(text).toContain('Computed from the flights recorded around Charleroi (EBCI), not measured.');
    expect(text).not.toContain('% of that day');
    expect(buttons).toBe(1);
  });

  it('says why there is nothing, and proposes to try again only when it can help', async () => {
    const far = await show(answer, { lat: 51.2, lon: 3.2, title: 'Brugge', town: '' });
    expect(far.asked).not.toHaveBeenCalled();
    expect(far.text).toContain('more than 25 km');
    for (const [status, words, buttons] of [[404, 'No recent day', 0], [503, 'tomorrow', 0], [429, 'in an hour', 1], [500, 'could not be computed', 1]] as const) {
      const said = await show(status);
      expect(said.text).toContain(words);
      expect(said.buttons).toBe(buttons);
    }
  });
});
