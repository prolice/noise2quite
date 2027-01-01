import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, ownSettings } from '../../../core/models/station.models';
import { NoisePass } from '../../../core/models/geo-json.models';
import { comparePasses, listeningOf, nextId, sameListening, signed } from './station-figures';

const pass = (icao24: string, start: number, lmax_dB: number) =>
  ({ icao24, callsign: icao24, startUtc: '', loudestUtc: new Date((start + 20) * 1000).toISOString(), lmax_dB }) as unknown as NoisePass;

describe('figures of the stations', () => {
  it('says which passes other settings gain and lose', () => {
    const dots = comparePasses([pass('a', 100, 70), pass('b', 500, 60)], [pass('a', 90, 71), pass('c', 900, 55)]);
    expect(dots.map(d => d.state).sort()).toEqual(['both', 'gained', 'lost']);
  });

  it('suggests the next id and writes a change with its sign', () => {
    expect(nextId(['VNT101', 'VNT119', 'VNT102'])).toBe('VNT120');
    expect([signed(1.25), signed(-0.5), signed(0)]).toEqual(['+1.3', '−0.5', '±0.0']);
  });

  it('knows when nothing was changed, and names what was', () => {
    const s = { id: 'F1', name: '', lat: 50, lon: 4, enabled: true, groundM: null, influenceRadiusKm: 5, coneHalfAngleDeg: 80, settings: DEFAULT_SETTINGS, isTemporary: false };
    const now = listeningOf(s);
    expect(sameListening(now, listeningOf(s))).toBe(true);
    expect(sameListening(now, { ...now, settings: { ...now.settings, micHeightM: 10 } })).toBe(false);
    expect(ownSettings(null)).toBe('');   // what the server sends for a station like the others
    expect([ownSettings(), ownSettings({ ...DEFAULT_SETTINGS, correctionDb: 2 })]).toEqual(['', 'correction of +2 dB']);
  });
});
