import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { HistoryTrack } from '../../../../core/models/history.models';
import { airAt, stateAt } from '../../services/replay.service';
import { TrackHistoryService } from '../../services/track-history.service';
import { FlightVectorComponent, altitudeRows, speedRows } from './flight-vector.component';

const track = {
  icao24: '39bb20', callsign: 'AFR47ZF', startUtc: 1000, takeoffS: null, landingS: null,
  points: [[10, 43.60, 7.14, 8700, 9250, 270, 299, 1800, 2770], [20, 43.61, 7.12, 8800, 9350, 274, 299, 1800, 2800]],
  before: [[0, 43.59, 7.16, null, null, 260, 299, 1800, 2700]], after: [],
  air: [[10, 250, 284, 0.44], [14, 252, null, null], [20, 254, 288, 0.45]],
} as unknown as HistoryTrack;
const values = (rows: { name: string; value: string; also?: string }[]) => rows.map(r => [r.name, r.value, r.also]);

describe('altitudes and speeds of a past flight', () => {
  it('tells each altitude apart, at the same moment', () => {
    expect(values(altitudeRows(stateAt(track, 1015)!, 1027.25))).toEqual([
      ['Above sea level', '9,137 ft', '2,785 m'], ['Pressure altitude', '8,750 ft', 'FL088'], ['Altimeter on QNH', '9,132 ft', '1027 hPa'],
      ['Satellite (WGS84)', '9,300 ft', '2,835 m'], ['Vertical speed', '▲ 1,800 ft/min', '9.1 m/s'],
    ]);
  });

  it('reads each speed between the values around it', () => {
    expect(values(speedRows(stateAt(track, 1015)!))).toEqual([
      ['Ground speed', '272 kt', '504 km/h'], ['True airspeed', '286 kt', '530 km/h'], ['Indicated airspeed', '252 kt', '467 km/h'], ['Mach', '0.445', undefined],
    ]);
    expect(airAt(track, 200)).toBeNull();
    expect(airAt({ ...track, air: null }, 15)).toBeNull();
  });

  it('gives as sent nothing that is estimated', () => {
    const state = stateAt(track, 1005)!;
    expect([state.estimated, state.pressureFt, state.satelliteFt, state.air]).toEqual([true, null, null, null]);
    expect(altitudeRows(state, 1027).map(r => r.name)).toEqual(['Above sea level', 'Vertical speed']);
  });

  it('opens and closes each part, and says when the speeds in the air are not known', () => {
    TestBed.configureTestingModule({ providers: [{ provide: TrackHistoryService, useValue: { reportAt: () => ({ altim: 1027 }) } }] });
    const view = TestBed.createComponent(FlightVectorComponent), page = view.nativeElement as HTMLElement;
    view.componentRef.setInput('aircraft', stateAt({ ...track, air: null }, 1015)!);
    view.componentRef.setInput('utc', 1015);
    view.detectChanges();
    expect(page.textContent).toContain('Altimeter on QNH');
    expect(page.textContent).toContain('Mach are not known here');
    page.querySelector('button')!.click();
    view.detectChanges();
    expect(page.textContent).not.toContain('Altimeter on QNH');
    expect(page.textContent).toContain('FL088');
    expect(page.textContent).toContain('Ground speed');
  });
});
