import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { RouteAccessService } from '../../../../core/services/route-access.service';
import { RouteCheckFlight } from '../../../../core/models/route-check.models';
import { ApiService } from '../../../../core/services/api.service';
import { DetectedRouteComponent } from './detected-route.component';

const flight = (over: Partial<RouteCheckFlight> = {}): RouteCheckFlight => ({
  id: '1_abc', icao24: 'abc', callsign: 'TST12A', aircraftType: 'B738', kind: 'Departure', startUtc: 1000, endUtc: 1600, verdict: 'Followed', reason: null, route: 'ALFA 1A', runway: '27',
  benefitOfDoubt: false, assignment: { route: 'ALFA 1A', runway: '27', offsetNm: .04, confidence: .82, same: ['BRAVO 2B'], next: null, nextOffsetNm: null, trackNm: 24, positions: 130 },
  sampleCount: 200, firstHeightFt: 600, lastHeightFt: 12000, judged: 66, meanOffsetNm: .02, gapShare: 0, candidates: [], excursions: [], gaps: [], path: null, positions: null, track: null, ...over,
});

describe('DetectedRouteComponent', () => {
  function show(answer: RouteCheckFlight | 'refused', start: number | null = 1000, permitted = true) {
    const asked = vi.fn(() => answer === 'refused' ? throwError(() => ({ status: 403 })) : of(answer));
    TestBed.configureTestingModule({
      providers: [{ provide: ApiService, useValue: { getRouteCheckOfFlight: asked } }, { provide: RouteAccessService, useValue: { granted: () => permitted } }],
    });
    const fixture = TestBed.createComponent(DetectedRouteComponent);
    fixture.componentRef.setInput('icao24', 'abc');
    fixture.componentRef.setInput('start', start);
    fixture.detectChanges();
    return { text: (fixture.nativeElement as HTMLElement).textContent!.replace(/\s+/g, ' ').trim(), asked };
  }

  it('shows the route, how near the flight stayed, how sure that is, and the verdict', () => {
    const { text, asked } = show(flight());
    expect(asked).toHaveBeenCalledWith('abc', 1000, false);
    expect(text).toContain('ALFA 1A');
    expect(text).toContain('or BRAVO 2B');
    expect(text).toContain('Runway 27');
    expect(text).toContain('0.04 NM from its axis on average');
    expect(text).toContain('Confidence 82 % · high');
    expect(text).toContain('✓ Route followed');
    expect(text).toContain('the clearance given to the crew is not public');
  });

  it('says how far and how long a flight left its corridor', () => {
    const stay = { vertical: false, kept: true, fromUtc: 1, toUtc: 41, seconds: 40, fromNm: 2.8, toNm: 4, max: 2.1, over: .95, side: 1, heightFt: 4200, lat: 50, lon: 4 };
    expect(show(flight({ verdict: 'Deviated', excursions: [stay, { ...stay, kept: false, over: 9 }] })).text).toContain('▲ Deviation observed: up to 2.10 NM from the axis, for 40 s');
    TestBed.resetTestingModule();
    expect(show(flight({ verdict: 'Deviated', excursions: [{ ...stay, vertical: true, max: 280, over: 180 }] })).text).toContain('▲ Deviation observed in height: 280 ft, for 40 s');
  });

  it('says so when the flight flew none of the routes', () => {
    expect(show(flight({ verdict: 'NoRoute', reason: 'off-routes', assignment: null })).text).toBe('Detected route∅ Flew none of the published routes');
  });

  it('says at which altitude a departure came back over land, with or without a route', () => {
    const back = { status: 'Below' as const, utc: 1300, lat: 43.6, lon: 7.1, altitudeFt: 7240, seaLevelFt: 7300, limitFt: 10000, seaNm: 18.5 };
    expect(show(flight({ landReturn: back })).text).toContain('▲ Came back over land at 7,240 ft of pressure altitude (FL072) after 18.5 NM over the sea: under the least altitude of 10,000 ft. That was 7,300 ft above sea level.');
    TestBed.resetTestingModule();
    expect(show(flight({ verdict: 'NoRoute', reason: 'off-routes', assignment: null, landReturn: { ...back, status: 'Above', altitudeFt: 12000, seaLevelFt: 12000 } })).text).toContain('✓ Came back over land at 12,000 ft above sea level after');
    TestBed.resetTestingModule();
    expect(show(flight({ landReturn: { ...back, status: 'Unknown', altitudeFt: null } })).text).toContain('◌ Came back over land after 18.5 NM over the sea, at an altitude that is not known');
  });

  it('shows nothing on the live map, without the proof by charts, or when the server refuses', () => {
    const live = show(flight(), null);
    expect([live.text, live.asked.mock.calls.length]).toEqual(['', 0]);
    TestBed.resetTestingModule();
    const member = show(flight(), 1000, false);
    expect([member.text, member.asked.mock.calls.length]).toEqual(['', 0]);
    TestBed.resetTestingModule();
    expect(show('refused').text).toBe('');
  });
});
