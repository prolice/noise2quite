import { describe, it, expect } from 'vitest';
import { TRAFFIC_KINDS, buildTrafficIcon, isAircraft, trafficSvg } from './traffic-icon';
import { TrafficKind } from '../../../../core/models/traffic.models';

const kinds = Object.keys(TRAFFIC_KINDS) as TrafficKind[];

describe('traffic pictures', () => {
  it('are different for every kind, and valid', () => {
    const all = kinds.map(k => trafficSvg(k, 90, false, 44));   // same size: the drawing must differ
    expect(new Set(all).size).toBe(kinds.length - 1);           // unknown size: drawn as a narrow body
    for (const svg of all) {
      const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
      expect(doc.querySelector('parsererror')).toBeNull();
    }
  });

  it('grow with the aircraft', () => {
    const size = (k: TrafficKind) => TRAFFIC_KINDS[k].size;
    const jets: TrafficKind[] = ['QuadJet', 'WideBody', 'NarrowBody', 'RegionalJet', 'BusinessJet'];
    expect(jets.map(size)).toEqual([...jets.map(size)].sort((a, b) => b - a));
    expect(trafficSvg('QuadJet')).toContain(`width="${size('QuadJet')}"`);
    expect(buildTrafficIcon('QuadJet', 0, false).options.iconAnchor).toEqual([size('QuadJet') / 2, size('QuadJet') / 2]);
  });

  it('tell vehicles from aircraft', () => {
    expect(kinds.filter(k => !isAircraft(k))).toEqual(['FireVehicle', 'BirdControl', 'ServiceVehicle', 'Beacon']);
  });

  it('point towards the heading, except what has no front', () => {
    expect(trafficSvg('BirdControl', 299)).toContain('rotate(299deg)');
    expect(trafficSvg('Beacon', 299)).toContain('rotate(0deg)');
  });
});
