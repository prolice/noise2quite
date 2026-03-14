import { describe, it, expect } from 'vitest';
import { UpdateProfileRequest } from './auth.models';

describe('UpdateProfileRequest - timezone support', () => {
  it('should include timeZone field', () => {
    const req: UpdateProfileRequest = { displayName: 'Test', timeZone: 'Europe/Brussels' };
    expect(req.timeZone).toBe('Europe/Brussels');
  });

  it('timeZone should be optional', () => {
    const req: UpdateProfileRequest = { displayName: 'Test' };
    expect(req.timeZone).toBeUndefined();
  });

  it('should support all profile fields including timeZone', () => {
    const req: UpdateProfileRequest = {
      firstName: 'John', lastName: 'Doe', displayName: 'John Doe',
      phone: '+1234567890', preferredLanguage: 'fr',
      timeZone: 'Europe/Paris', theme: 'dark',
    };
    expect(req).toHaveProperty('timeZone', 'Europe/Paris');
  });
});

describe('IANA timezone validity', () => {
  const VALID = ['UTC', 'Europe/Brussels', 'America/New_York', 'Asia/Tokyo', 'Australia/Sydney'];

  it('should accept valid IANA timezones', () => {
    for (const tz of VALID) {
      expect(() => new Intl.DateTimeFormat('en', { timeZone: tz })).not.toThrow();
    }
  });
});

