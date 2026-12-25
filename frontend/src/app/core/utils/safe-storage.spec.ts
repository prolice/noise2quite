import { afterEach, describe, expect, it, vi } from 'vitest';
import { storage } from './safe-storage';

describe('storage of the browser', () => {
  afterEach(() => vi.restoreAllMocks());

  it('keeps things for the visit when the browser refuses to store anything', () => {
    // All cookies blocked: reading localStorage throws, and the map used to stay blank.
    for (const m of ['getItem', 'setItem', 'removeItem'] as const)
      vi.spyOn(Storage.prototype, m).mockImplementation(() => { throw new DOMException('refused', 'SecurityError'); });
    expect(storage.getItem('n2q.test')).toBeNull();
    storage.setItem('n2q.test', 'on');
    expect(storage.getItem('n2q.test')).toBe('on');
    storage.removeItem('n2q.test');
    expect(storage.getItem('n2q.test')).toBeNull();
  });
});
