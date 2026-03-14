import { describe, it, expect } from 'vitest';
import { environment } from '../../../environments/environment';

/**
 * Address search feature flag tests.
 *
 * These validate that the enableAddressSearch flag exists and is correctly
 * typed. The actual geocoder control integration is validated by observing
 * that the import('leaflet-control-geocoder') call succeeds or fails based
 * on the flag in the MapComponent (integration scope).
 */
describe('Address Search Feature Flag', () => {

  it('should have enableAddressSearch defined in environment', () => {
    expect(environment).toHaveProperty('enableAddressSearch');
    expect(typeof environment.enableAddressSearch).toBe('boolean');
  });

  it('should be enabled by default in development', () => {
    expect(environment.enableAddressSearch).toBe(true);
  });

  it('should load leaflet-control-geocoder module when enabled', async () => {
    if (!environment.enableAddressSearch) return;
    const mod = await import('leaflet-control-geocoder');
    expect(mod).toBeTruthy();
    expect(mod.Geocoder).toBeTruthy();
    expect(mod.geocoders).toBeTruthy();
    expect(mod.geocoders.Nominatim).toBeTruthy();
  });
});

