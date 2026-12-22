import { describe, it, expect } from 'vitest';
import { heldPositionAt } from './aircraft-interpolation.service';

describe('heldPositionAt', () => {
  const points = [
    { wallMs: 0,     lat: 50, lon: 4 },
    { wallMs: 4_000, lat: 51, lon: 5 },
  ];

  it('keeps a raw position until the next one', () => {
    expect(heldPositionAt(points, 3_999)).toEqual({ lat: 50, lon: 4 });
    expect(heldPositionAt(points, 4_000)).toEqual({ lat: 51, lon: 5 });
  });

  it('has nothing before the first position', () => {
    expect(heldPositionAt(points, -1)).toBeNull();
  });
});
