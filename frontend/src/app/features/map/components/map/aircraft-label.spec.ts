import { describe, expect, it } from 'vitest';
import { InterpolatedAircraft } from '../../services/aircraft-interpolation.service';
import { AircraftLabel, LabelSide, flightLevel, labelLines, placeLabels } from './aircraft-label';

const plane = (over: Partial<InterpolatedAircraft> = {}) =>
  ({ icao24: '44b861', callsign: 'RYR12AB ', baroAltitude: 3810, onGround: false, heading: 73.4, ...over }) as InterpolatedAircraft;

describe('label of an aircraft', () => {
  it('gives the name, the flight level and the heading on three figures', () => {
    expect(labelLines(plane())).toEqual(['RYR12AB', 'FL125 073°']);
  });

  it('writes the flight level as pilots do', () => {
    expect(flightLevel({ baroAltitude: 480, onGround: false })).toBe('FL016');
    expect(flightLevel({ baroAltitude: 11_278, onGround: false })).toBe('FL370');
    expect(flightLevel({ baroAltitude: 2795, pressureFt: 8772, onGround: false })).toBe('FL088');   // not the 9,170 ft above the sea
    expect(flightLevel({ baroAltitude: -30, onGround: false })).toBe('FL000');
    expect(flightLevel({ baroAltitude: null, onGround: false })).toBe('FL---');
    expect(flightLevel({ baroAltitude: 180, onGround: true })).toBe('GND');
  });

  it('never leaves an aircraft without a name, nor writes 360°', () => {
    expect(labelLines(plane({ callsign: null, heading: 359.7 }))).toEqual(['44B861', 'FL125 000°']);
    expect(labelLines(plane({ callsign: '  ' }))[0]).toBe('44B861');
  });

  it('turns around its aircraft when another label is there, and stays while it is free', () => {
    const at = (x: number, y: number, side: LabelSide = 'right') => ({ x, y, size: 40, label: { side } });
    const close = [at(100, 100), at(103, 105), at(98, 96), at(400, 400, 'below')];
    placeLabels(close);
    expect(close.map(a => a.label.side)).toEqual(['right', 'left', 'above', 'below']);
    const crowd = Array.from({ length: 9 }, () => at(100, 100));
    placeLabels(crowd);
    expect(new Set(crowd.map(a => a.label.side)).size).toBe(4);
  });

  it('comes back when a new picture empties the marker', () => {
    const marker = document.createElement('div'), label = new AircraftLabel();
    label.show(marker, plane());
    marker.innerHTML = '<svg></svg>';
    label.show(marker, plane({ heading: 80 }));
    expect(marker.querySelectorAll('.aircraft-label')).toHaveLength(1);
    expect(marker.textContent).toBe('RYR12ABFL125 080°');
  });
});
