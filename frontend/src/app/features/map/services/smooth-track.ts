import { HistoryPoint, HistoryTrack } from '../../../core/models/history.models';

/** Usual error of a position (m) and of an altitude (m). */
const POSITION_M = 30, ALTITUDE_M = 15;
/** How far the speed and track (m/s), or the vertical rate (m/s), can be wrong. */
const SPEED_MPS = 3, CLIMB_MPS = 2;
/** Beyond this, nothing tells how the aircraft went from one point to the next. */
const MAX_GAP_S = 60;
/** Longer than this without news, the speed and track may be old: they are sent apart from the positions. */
const FRESH_S = 8;
/** No aircraft changes its speed or direction faster (m/s²): one of the two values is old. */
const MAX_TURN_MPS2 = 8;
/** What an aircraft can do unseen when it repeats the same speed and track for long (m/s). */
const REPEATED_MPS = 15;
const M_PER_DEG = 111_195, KT = 0.514444, FT_MIN = 0.00508;

/**
 * The line that best agrees with both the positions and the movement that the aircraft sent
 * (speed, track, vertical rate). Turns are kept, because the track tells them; what jumps from one
 * position to the next while the aircraft flies straight goes away.
 *
 * Only for the eyes: the server computes the noise from the positions as received.
 */
export function smoothTrack(track: HistoryTrack): HistoryTrack {
  const p = track.points;
  if (p.length < 3) return track;
  const lat0 = p[0][1], perLon = M_PER_DEG * Math.cos(lat0 * Math.PI / 180);
  const speed = (i: number, of: (angle: number) => number) =>
    p[i][5] === null || p[i][6] === null ? null : p[i][5]! * KT * of(p[i][6]! * Math.PI / 180);
  const seconds = p.map(q => q[0]);
  // The estimated ends start at the first and last positions: those stay in place.
  const fixed: [boolean, boolean] = [track.before.length > 0, track.after.length > 0];

  const [east, north] = [Math.sin, Math.cos].map(of => p.map((_, i) => speed(i, of)));
  const doubt = p.slice(1).map((_, i) => {
    const span = Math.max(seconds[i + 1] - seconds[i], 0.1);
    const change = Math.hypot((east[i + 1] ?? 0) - (east[i] ?? 0), (north[i + 1] ?? 0) - (north[i] ?? 0));
    if (span <= FRESH_S && change / span <= MAX_TURN_MPS2) return 0;
    return change === 0 ? REPEATED_MPS : 0.3 * change;
  });

  const x = fit(p.map(q => (q[2] - p[0][2]) * perLon), east, seconds, POSITION_M, SPEED_MPS, fixed, doubt);
  const y = fit(p.map(q => (q[1] - lat0) * M_PER_DEG), north, seconds, POSITION_M, SPEED_MPS, fixed, doubt);
  const z = p.every(q => q[8] !== null)
    ? fit(p.map(q => q[8]!), p.map(q => q[7] === null ? null : q[7]! * FT_MIN), seconds, ALTITUDE_M, CLIMB_MPS, fixed) : null;

  return {
    ...track,
    points: p.map((q, i) => [q[0], lat0 + y[i] / M_PER_DEG, p[0][2] + x[i] / perLon, q[3], q[4], q[5], q[6], q[7], z ? z[i] : q[8]] as HistoryPoint),
  };
}

/**
 * Least squares on one axis: stay near each value, and move from one to the next as the rates say.
 * `doubt` is how wrong the rates can also be between two values.
 */
function fit(values: number[], rates: (number | null)[], seconds: number[], error: number, rateError: number, fixed: [boolean, boolean], doubt: number[] = []): number[] {
  const n = values.length, near = 1 / error ** 2;
  const diagonal = Array<number>(n).fill(near), beside = Array<number>(n).fill(0);
  if (fixed[0]) diagonal[0] = near * 1e6;
  if (fixed[1]) diagonal[n - 1] = near * 1e6;
  const right = values.map((v, i) => v * diagonal[i]);

  for (let i = 0; i + 1 < n; i++) {
    const span = Math.max(seconds[i + 1] - seconds[i], 0.1);
    if (span > MAX_GAP_S) continue;
    const [a, b] = [rates[i], rates[i + 1]];
    const step   = a === null || b === null ? values[i + 1] - values[i] : (a + b) / 2 * span;
    const weight = 1 / (rateError ** 2 * span * Math.max(1, span / 8) + ((doubt[i] ?? 0) * span) ** 2);
    diagonal[i] += weight;
    diagonal[i + 1] += weight;
    beside[i] = -weight;
    right[i] -= weight * step;
    right[i + 1] += weight * step;
  }
  for (let i = 1; i < n; i++) {
    const m = beside[i - 1] / diagonal[i - 1];
    diagonal[i] -= m * beside[i - 1];
    right[i] -= m * right[i - 1];
  }
  const result = Array<number>(n);
  for (let i = n - 1; i >= 0; i--) result[i] = (right[i] - (i + 1 < n ? beside[i] * result[i + 1] : 0)) / diagonal[i];
  return result;
}
