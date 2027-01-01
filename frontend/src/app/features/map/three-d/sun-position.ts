const RAD = Math.PI / 180;

/** Where the sun is, within half a degree: enough for its light. Degrees, the azimuth from the north. */
export function sunAt(utc: number, lat: number, lon: number): { altitude: number; azimuth: number } {
  const days = utc / 86400 - 10957.5;   // since noon on 1 January 2000
  const anomaly = (357.529 + 0.98560028 * days) * RAD, mean = 280.459 + 0.98564736 * days;
  const along = (mean + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * RAD, tilt = 23.439 * RAD;
  const right = Math.atan2(Math.cos(tilt) * Math.sin(along), Math.cos(along)), decline = Math.asin(Math.sin(tilt) * Math.sin(along));
  const hour  = (280.46062 + 360.98564737 * days + lon) * RAD - right, north = lat * RAD;
  const altitude = Math.asin(Math.sin(north) * Math.sin(decline) + Math.cos(north) * Math.cos(decline) * Math.cos(hour));
  const azimuth  = Math.atan2(-Math.sin(hour), Math.tan(decline) * Math.cos(north) - Math.sin(north) * Math.cos(hour));
  return { altitude: altitude / RAD, azimuth: (azimuth / RAD + 360) % 360 };
}

/** Steps between two lights: at each one, the whole landscape is painted again. */
const STEPS = 8;

/** From 0 (day) to 1 (dusk) and 2 (night). */
export function darkness(altitude: number): number {
  const d = altitude >= 8 ? 0 : altitude >= -1 ? (8 - altitude) / 9 : altitude >= -3 ? 1 : altitude >= -11 ? 1 + (-3 - altitude) / 8 : 2;
  return Math.round(d * STEPS) / STEPS;
}
