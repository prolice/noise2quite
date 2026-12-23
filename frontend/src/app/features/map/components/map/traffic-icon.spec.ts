import { describe, it, expect } from 'vitest';
import { TRAFFIC_KINDS, isAircraft, trafficSvg } from './traffic-icon';
import { TrafficKind } from '../../../../core/models/traffic.models';

const kinds = Object.keys(TRAFFIC_KINDS) as TrafficKind[];

describe('traffic pictures', () => {
  it('are different for every kind, and valid', () => {
    const all = kinds.map(k => trafficSvg(k, 90));
    expect(new Set(all).size).toBe(kinds.length);
    for (const svg of all) {
      const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
      expect(doc.querySelector('parsererror')).toBeNull();
    }
  });

  it('tell vehicles from aircraft', () => {
    expect(kinds.filter(k => !isAircraft(k))).toEqual(['FireVehicle', 'BirdControl', 'ServiceVehicle', 'Beacon']);
  });

  it('point towards the heading, except what has no front', () => {
    expect(trafficSvg('BirdControl', 299)).toContain('rotate(299deg)');
    expect(trafficSvg('Beacon', 299)).toContain('rotate(0deg)');
  });
});
