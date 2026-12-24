import * as L from 'leaflet';
import { describe, it, expect } from 'vitest';
import { MapComponent } from './map.component';
import { InterpolatedAircraft, TrackSeries } from '../../services/aircraft-interpolation.service';

const NOW = 10_000_000, SHOWN = NOW - 60_000;   // the map is 60 s late

/** Flies east, one point every 4 s. */
function track(firstMs: number, lastMs: number): TrackSeries {
  const points = [];
  for (let t = firstMs; t <= lastMs; t += 4_000) points.push({ wallMs: t, lat: 50.5, lon: lonAt(t) });
  return { icao24: 'abc', points, tier: 'smoothInterpolated', quality: 'Good', fetchedAtMs: NOW,
           firstWallMs: firstMs, lastWallMs: lastMs, pointCount: points.length };
}
const lonAt = (ms: number) => 4.4 + (ms - SHOWN) / 1e6;

/** Draws the pointers for one aircraft, shown where its track puts it. */
function draw(series: TrackSeries, host: any = {}): any {
  Object.assign(host, {
    debugTargets: host.debugTargets ?? {}, debugLines: host.debugLines ?? {},
    debugFutureDots: host.debugFutureDots ?? {}, debugFutureLines: host.debugFutureLines ?? {},
    map: { addLayer: () => undefined }, scene: { nowMs: () => NOW },
    interpolation: {
      displayDelayMs: () => NOW - SHOWN,
      isDelayedMode: true, getBestTrackForDebug: () => series,
      getFuturePositions: () => [{ icao24: 'abc', lat: 50.5, lon: 4.3 }],   // the chain: elsewhere
    },
  });
  const shown = { icao24: 'abc', lat: 50.5, lon: lonAt(SHOWN), targetLat: 50.5, targetLon: lonAt(SHOWN), onGround: false };
  (MapComponent.prototype as any).applyDebugOverlay.call(host, [shown as InterpolatedAircraft]);
  return host;
}
const lon = (m: L.CircleMarker) => m.getLatLng().lng;

describe('debug pointers', () => {
  it('are ahead of the aircraft shown, which is 60 s late', () => {
    const host = draw(track(SHOWN - 40_000, NOW));
    expect(lon(host.debugFutureDots.abc)).toBeCloseTo(lonAt(SHOWN + 15_000), 6);
    expect(lon(host.debugTargets.abc)).toBeCloseTo(lonAt(SHOWN + 4_000), 6);
  });

  it('do not keep an old position when the track ends too soon', () => {
    const host = draw(track(SHOWN - 40_000, NOW));
    draw(track(SHOWN - 40_000, SHOWN + 8_000), host);
    expect(host.debugFutureDots.abc).toBeUndefined();
    expect(host.debugFutureLines.abc).toBeUndefined();
    expect(host.debugTargets.abc).toBeDefined();
  });
});
