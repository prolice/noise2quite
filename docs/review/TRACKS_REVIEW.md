# Aircraft Tracks · Interpolation · Smoothing — Targeted Review

> **Goal:** identify everything that prevents *perfect map animation*, propose incremental fixes, then a full refactor.
> **Generated:** 2026-05-25
> **Files reviewed:** 14 (4 940 lines) across the trajectory + smoothing + interpolation pipeline.

---

## 1. What the pipeline actually does today

```
┌─────────────────────────────────────────────────────────────────────────┐
│ OpenSky ──15-30 s──▶ TrafficPollerService                                │
│                          │                                              │
│                          ▼                                              │
│           ┌──────────────────────────────────────┐                      │
│           │ TrajectoryStoreService.Ingest        │                      │
│           │  • append raw point (preliminary     │                      │
│           │    outlier check vs. last good)      │                      │
│           │  • re-evaluate outliers (full hist.) │                      │
│           │  • ValidPoints  = raw valid airborne │                      │
│           │  • SmoothedPts  = Gaussian + Chaikin │                      │
│           │  • Revision++                        │                      │
│           └──────────────────────────────────────┘                      │
│                          │                                              │
│                          ▼                                              │
│       Tier1InterpolatedCacheService.Refresh                             │
│        • Catmull-Rom every 4 s over [-180 s … now]                      │
│        • from SmoothedPoints → InterpolatedPoint[]                      │
│                          │                                              │
│                          ▼ (POST /window/smooth-cache, every 4 s)       │
│       Tier2SmoothCacheService.Compute                                   │
│        • for each ac: closest-≤Tdisplay (Tdisplay = now − 60 s)         │
│        • trail = last 90 s, max 30 pts                                  │
│        • next point + bearing(p0→p1)                                    │
│                          │                                              │
│                          ▼ (GET /window/view)                           │
└─────────────────────────────────────────────────────────────────────────┘
                           │
                           ▼ (4 s loop in TrafficOrchestrationService)
┌─────────────────────────────────────────────────────────────────────────┐
│                       FRONTEND                                          │
│  TrafficOrchestrationService                                            │
│     • POST window/smooth-cache → GET window/view                        │
│     • _buildTrackFromItem: trail + p0 → InterpolatedTrajectoryPoint[]   │
│     • pushBackendTrack() + pushSnapshot()                               │
│                                                                         │
│  AircraftInterpolationService (1427 lines)                              │
│     • backendTracks[icao] = points[]                                    │
│     • trackOffsets[icao]   = snapshotReceivedAt − lastTrackMs           │
│     • checkpointCache[icao] = 4 s checkpoints (DR + backend mixed)      │
│                                                                         │
│     getBestVisibleStates(nowMs):                                        │
│        renderNowMs     = nowMs                                          │
│        smoothEvalNowMs = nowMs − 60 000           ← Tier-3 eval delay   │
│        for each ac:                                                     │
│          Path A: lerp the aligned series at smoothEvalNowMs             │
│          Path B (fallback): lerp checkpoint chain at renderNowMs        │
│        + bidirectional-EMA heading smoothing                            │
│        + extrapolation cap = 8 s                                        │
│                                                                         │
│  TrackSyncService                                                       │
│     • 1.5 s conformity check (animation vs series, threshold 25 m)     │
│     • revision poll after every snapshot → reload track[]              │
│     • per-aircraft anti-spam cooldown 10 s                              │
│                                                                         │
│  FlightPositionCacheService                                             │
│     • 4 s radar-lap recording — yet another copy of points              │
└─────────────────────────────────────────────────────────────────────────┘
```

### Key cadences

| Layer | Cadence | Purpose |
|---|---|---|
| OpenSky poll | 15–30 s | Raw ADS-B |
| Tier 1 rebuild | After each poll | 4 s Catmull-Rom over 180 s window |
| Tier 2 compute | 4 s (FE-triggered POST) | Closest-≤Tdisplay snapshot |
| Animation tick | 60 fps (rAF, owned by map cmp) | Lerp between checkpoints |
| Conformity check | 1.5 s | Detect divergence and force-reload |
| Revision check | After every poll | Detect backend track rebuild |

---

## 2. Strengths (what is right)

1. **Tier model with explicit fallback chain** (Tier 3 → Tier 2 → Raw → omit) is clean and observable.
2. **Backend pre-smoothing decoupled from interpolation.** `PathSmootherService` runs once per ingest; the interpolator is stateless and idempotent.
3. **`Tier2SmoothCacheService` snapshot is immutable + volatile-swapped** — lock-free reads, atomically replaced. Solid concurrency design.
4. **`OutlierFilterService.ReEvaluateOutliers`** correctly handles "false-positive outlier flagged because we hadn't seen the next valid point yet" by re-walking the full history every ingest.
5. **Monotonic wall-clock alignment** (`perfEpochMs + performance.now()`) on the frontend is immune to NTP jumps — correct choice for animation.
6. **Heading from central-difference tangent** (`prev → next`, ±4 s) is the right approach (avoids the ADS-B-reported `trueTrack` jitter at low speeds).
7. **Visual continuity seed:** `_buildCheckpointsForAircraft` evaluates the existing chain at `nowMs` and uses that as CP[0] before incorporating the new anchor — prevents the "icon teleports on every snapshot" bug.
8. **The `pipelinesMismatch` instrumentation** is a thoughtful self-check: it caught real bugs (commit history shows it).

---

## 3. Animation-quality issues — ranked by impact on perception

### 🚨 A1 — Visual smoothness is C0 only (kinks every 4 s)

**Cause:** The frontend `getBestVisibleStates` linearly interpolates between 4 s checkpoints (or the aligned-series 4 s points). At a sharp turn the marker's velocity vector changes **instantly** at each 4 s tick — the eye sees a polygonal path, not a curve.

- `aircraft-interpolation.service.ts:778-780`: `lat: lerp(cp0.lat, cp1.lat, alpha)`, `lon: lerp(cp0.lon, cp1.lon, alpha)`.
- `aircraft-interpolation.service.ts:611`: `interpolateSeriesAt(series.points, smoothEvalNowMs)` — also linear.
- Heading is *separately* smoothed with bidirectional EMA, so heading is smoother than position — actually a worse artefact: the icon points one way but flies in a different direction.

**Impact:** This is the **single biggest cause** of "not-perfect" animation. At 60 fps × 4 s = 240 frames, the eye locks onto the discontinuity at every checkpoint.

**Fix:** evaluate a **C1/C2 spline** on the frontend over the 4 backend points bracketing `nowMs` (Catmull-Rom or cubic Hermite). Same algorithm the backend already uses to *generate* the 4 s grid; just push it to the rendering layer instead.

---

### 🚨 A2 — Two parallel position pipelines, mostly identical

`getBestVisibleStates` has:
- **Path A** (`:609-651`): direct sample of aligned `TrackSeries` at `smoothEvalNowMs`.
- **Path B** (`:654-792`): sample the `checkpointCache` (which was built from the same series).

Both arrive at the same input, take different roads, and the code checks they agree within 25 m (`pipelinesMismatch`). If they always agreed, one of them is redundant. The history shows they have disagreed.

**Why it hurts animation:** every aircraft pays the cost of computing both, and which path "wins" depends on tier-3-coverage of `smoothEvalNowMs` — when a Tier-3 aircraft briefly drops to Tier 2 (because the series end is < `smoothEvalNowMs`), the marker can snap because the two paths produce slightly different positions.

**Fix:** eliminate Path B. The checkpoint chain serves only DR fallback and forward look-ahead; collapse it into a tiny "extrapolation helper" instead of a parallel evaluation engine.

---

### 🚨 A3 — Three identical aircraft caches

| Cache | Owner | Source | Used for |
|---|---|---|---|
| `backendTracks` | `AircraftInterpolationService` | GET window/view | Path A / Path B builder |
| `checkpointCache` | `AircraftInterpolationService` | `backendTracks` + DR fill | Animation Path B |
| `aircraftTracks` | `FlightPositionCacheService` | `backendTracks` (via `getBestTrackForDebug`) | Lap recording + JSON download |

Same data, copied with slightly different shapes. Each copy is a place where they can drift.

**Impact on animation:** memory churn (3× ICAO map allocations every 4 s) and a maintenance multiplier — a fix in one cache forgets the other two.

---

### 🚨 A4 — The 60-second "smooth eval delay" is design-baked, not tunable

`SMOOTH_EVAL_DELAY_MS = 60_000` (`aircraft-interpolation.service.ts:245`).

The Tier-3 series ends at `Tdisplay = now − 60 s`, so `getBestVisibleStates` samples it at `smoothEvalNowMs = renderNowMs − 60 s`. The animation is therefore **showing 60-second-old positions** moving at 1× real-time. For a noise-monitoring app where a user at home hears the aircraft *now*, the gauge / map are 1 minute behind reality.

The 60 s is needed because Gaussian + Chaikin both require samples **on both sides** of the point being smoothed. Backend cannot smooth point `t` until samples at `t+30 s` arrive.

**Impact:** functional, not visual. But for an animation review: the lag is **a perceptual issue** — you see a plane overhead, look at the map, and see it still 60 s behind.

**Fix path:**
- One-sided smoother (causal EMA on lat/lon) → near-zero delay, slightly worse jitter rejection.
- Two-pass design: live "shadow" track (causal, 0 s delay) for real-time + delayed smoothed track for accuracy. Frontend interpolates between them with a fade.

---

### 🟠 A5 — Heading is interpolated linearly within a 4 s segment

`aircraft-interpolation.service.ts:780`: `heading: lerpHeading(cp0.heading, cp1.heading, alpha)`.

`lerpHeading` is correct (short-way wrap) but **linear**. During a 30°/s turn that's 120° in 4 s — the icon will appear to rotate uniformly across the segment but the underlying physical motion isn't uniform. Combined with smoothChainHeadings' bidirectional EMA, you get a "heading lag" effect: the icon rotates correctly between checkpoints but is slightly behind the direction it's actually heading mid-segment.

**Fix:** derive heading every animation frame from `bearing(pos(t−Δ) → pos(t+Δ))` *after* spline-evaluating position. This is what the *current* code already tries to do for the smoothed-series path (`:632-634`) — generalise it.

---

### 🟠 A6 — `Chaikin` is approximating, not interpolating

`PathSmootherService.ChaikinPass` with Q=0.25 / R=0.75 over 2 iterations produces a curve that **does not pass through the original ADS-B points**. Endpoints are pinned, but intermediate samples drift inside the convex hull.

For a noise model that computes 3-D distance from aircraft to receiver, this introduces a **systematic spatial bias** (worst-case ~50-100 m near sharp turns). The model's ±3 dB indicative target absorbs it, but it's noise (heh) on the signal.

**Trade-off:** interpolating splines (Catmull-Rom, monotonic cubic) preserve sample points but can overshoot at noisy samples. Approximating splines (Chaikin, B-spline) are smoother but lossy. With pre-outlier-filtered data, an **interpolating** scheme is the right pick.

**Fix:** drop Chaikin. Replace with **centripetal Catmull-Rom** on the valid points (parameter α=0.5) — it interpolates the points exactly *and* avoids the "loops at clusters" failure mode of uniform Catmull-Rom.

---

### 🟠 A7 — Gaussian kernel width is too narrow

`PathSmootherService` uses k=3, σ=1.0: weights `[0.274, 0.452, 0.274]`. At 30 s sampling that's a **±30 s window** — the smoother can barely tell GPS jitter from real motion. Increasing to k=5, σ=1.5 with weights `[0.061, 0.244, 0.39, 0.244, 0.061]` halves the residual jitter for the same signal preservation.

**Test it:** the diagnostic snapshot already reports `GapAvgSec/P50/P90` and `OutliersRejected` — same data lets you compute residual jitter vs raw before vs after.

---

### 🟠 A8 — The orchestration "fix the freeze" pattern is a workaround

`TrafficOrchestrationService._postThenGet` (`:228-237`) — after every GET, the code:
1. Reads `item.trail` (already a smoothed time-series from the backend).
2. Concatenates `item.trail + p0` into a new array.
3. Sorts + deduplicates by timestampUtc.
4. Calls `pushBackendTrack()` — which feeds the SAME interpolation service that wrote the trail in the first place.

The commit message even calls it "ROOT CAUSE FIX (aircraft-freeze)." This is the *symptom* of an API where the GET doesn't return what the animation needs, so the frontend rebuilds it.

**Fix:** make the GET response **directly consumable**. Return `WindowViewItem.points[]` (denser than trail, no need to append p0 — p0 is the last point). Drop the `_buildTrackFromItem` shim.

---

### 🟠 A9 — `TrackSyncService` is a 357-line consistency monitor compensating for non-determinism

It runs a 1.5 s timer that:
- Re-derives the live position via `getBestVisibleState`
- Re-derives the series position via `_interpolateSeriesAt`
- If they differ by > 25 m → flags divergence → triggers a force-reload after 10 s cooldown

If the animation pipeline had **one source of truth** evaluated per frame, this service would have zero work to do. Its existence is a smell.

**Fix path:** with one evaluator (A2 fix) + correct alignment (A11) the conformity check is no longer needed — delete the service.

---

### 🟡 A10 — Outlier threshold is distance-only, not speed-aware

`OutlierFilterService.IsOutlier`: `MaxPositionJumpKm = 50` regardless of time gap. After a 5-minute coverage gap a 50 km move is normal (167 m/s ≈ Mach 0.5); a 50 km move in 30 s is a teleport (1666 m/s = Mach 5).

**Fix:** convert to a speed test: `dist_km / (dt_s / 60) > MaxSpeedKmPerMin` (1666 m/s ≈ 100 km/min as ceiling). The current `MaxSpeedMs = 350` ceiling is also bypassed when `current.Velocity` is null — the position-jump test should pick up the slack but doesn't when gaps are long.

---

### 🟡 A11 — Wall-clock alignment uses `snapshotReceivedAt − lastTrackMs`

`aircraft-interpolation.service.ts:972`: `offset = snapshotReceivedAtMs - lastTrackMs`.

This assumes the snapshot's `serverNowUtc` and the client's `performance.now() + epochOffset` are perfectly synced. With network jitter (LAN: ±5 ms; mobile: ±200 ms; cold start: 1+ s), every snapshot the offset wobbles, and the animation jumps.

**Fix:** the `WindowViewResponse` already carries `serverNowUtc`. Compute `offset = clientNowMsAtRequestFire + rtt/2 - serverNowMs`. Or, even better: use **server-relative timestamps everywhere on the frontend** and only convert to client-clock for the final render position.

---

### 🟡 A12 — `OutlierFilterService.HaversineKm` & 4 other copies

Same Haversine helper duplicated in:
- `OutlierFilterService` (backend)
- `VirtualNoiseComputerService` (backend)
- `Tier2SmoothCacheService.ComputeBearing` (backend, sibling function)
- `flight-position-cache.service.ts` (frontend)
- `aircraft-interpolation.service.ts` (frontend, inlined twice)
- `smooth-track-sampler.ts` (frontend)
- `track-sync.service.ts` (frontend)

Not animation-critical but each copy is a maintenance liability.

---

### 🟡 A13 — Bug: `SmoothedTrafficSamplerService` reads `TrackDeg` as callsign

`SmoothedTrafficSamplerService.cs:280`:
```csharp
callsign = traj.Points.Count > 0
    ? traj.Points[^1].TrackDeg?.ToString()  // TrackDeg is heading, not callsign
    : null;
```

The variable is overwritten later by `_rawPresence.GetCallsign(icao24)` (`:327`) so the visible behaviour is OK, but this is dead-but-wrong code. Delete the `callsign` local.

---

### 🟡 A14 — `LOOKAHEAD_MS = 60_000` builds 16 checkpoints per aircraft per rebuild

Checkpoint chain extends 60 s into the future at 4 s steps = 16 checkpoints + present. For 100 aircraft × every snapshot, that's 1600 small object allocations per snapshot. With LOOKAHEAD_MS extended (or many aircraft), garbage-collector pauses become visible in the animation.

**Fix:** lookahead is only used for forward DR padding. A single "last good position + DR speed/heading" is enough — drop the chain and compute future positions on demand (already done in `getFuturePositions`).

---

### 🟢 A15 — 500 ms animation timer is a no-op

`traffic-orchestration.service.ts:327-336`:
```ts
this._animateSub = timer(ANIMATE_INTERVAL_MS, ANIMATE_INTERVAL_MS)
  .pipe(takeUntil(this._destroy$))
  .subscribe(() => {
    // ... no-op confirms the 500 ms clock is running.
  });
```

Cosmetic — the map's RAF actually drives animation. Delete.

---

## 4. Incremental improvements (quick wins, ≤ 1 week each)

These can ship without architectural change.

| # | Change | File | Effort | Animation Δ |
|---|---|---|---|---|
| I1 | **Replace linear lerp with centripetal Catmull-Rom** in `getBestVisibleStates` Path A. Requires 4 neighbouring points from the aligned series. | `aircraft-interpolation.service.ts:611` + `:1373-1390` | M | **Eliminates 4 s kinks** — biggest visible gain |
| I2 | **Per-frame heading derivation** from spline tangent — drop `smoothChainHeadings` bidirectional EMA. | `aircraft-interpolation.service.ts:632`,`:1358` | S | Heading no longer drifts behind position |
| I3 | **Drop Chaikin pass**, switch Gaussian to k=5/σ=1.5. | `PathSmootherService.cs:30-35` | S | Smoother + interpolating, no spatial bias |
| I4 | **Make smooth-eval delay dynamic**: `min(60_000, lastTrackAge + 5_000)`. | `aircraft-interpolation.service.ts:245` | S | Closes the lag for slow-moving sectors |
| I5 | **Speed-aware outlier** instead of fixed 50 km. | `OutlierFilterService.cs:62-71` | S | Fewer spurious rejects after coverage gaps |
| I6 | **Delete the 500 ms no-op subscription**. | `traffic-orchestration.service.ts:324-337` | S | -1 timer |
| I7 | **Drop the dual Path A / Path B**: always use the aligned series; chain is DR fallback only. | `aircraft-interpolation.service.ts:507-793` | M | -200 lines, -50% animation CPU |
| I8 | **Fix wall-clock alignment** to use `serverNowUtc` + RTT/2 instead of `snapshotReceivedAt − lastTrackMs`. | `aircraft-interpolation.service.ts:972` | S | Stops marker jitter on slow networks |
| I9 | **Fix `SmoothedTrafficSamplerService` callsign-from-TrackDeg bug**. | `SmoothedTrafficSamplerService.cs:280` | S | Code clarity |
| I10 | **Share Haversine in `core/geo`** (TS) and `Acoustics/Geo.cs` (C#). | 7 files | S | Less drift |

**Expected combined result:** the visible jolt every 4 s is gone, the 60 s lag becomes context-dependent (~5–30 s typical), and 50%+ of the frontend animation code can be retired. Animation perceptually moves from "smooth but kinky" to "broadcast-TV smooth."

---

## 5. Full refactor proposal

> **Thesis:** the current pipeline is **multi-stage approximation + multi-layer reconciliation**. For perfect animation, replace it with **a single per-aircraft spline as the source of truth**, evaluated everywhere from animation to noise.

### 5.1 Target architecture

```
                                       per-aircraft Spline(t)
                                       lat(t), lon(t), alt(t)
                                       continuous, C2

┌────────────────────────────────────────────────────────────────────┐
│                          BACKEND                                   │
│                                                                    │
│  TrafficPollerService ──┐                                          │
│  (15-30 s ADS-B)         │                                         │
│                          ▼                                         │
│  TrajectoryStoreService                                            │
│     • raw points + outlier flags                                   │
│     • SplineEngine.fit(icao24, points)                             │
│                          │                                         │
│                          ▼                                         │
│  SplineEngine: per-aircraft cubic-Hermite / monotonic-Akima        │
│     • coefficients (a,b,c,d) per segment                           │
│     • evaluate(t) → (lat, lon, alt, dlat/dt, dlon/dt)              │
│     • merge() on new samples (only last 1-2 segments rebuilt)      │
│     • two flavors:                                                 │
│         (a) live  — causal EMA, 0 s delay, slightly noisier        │
│         (b) cert  — two-sided smoothed, 30-60 s delay              │
│                                                                    │
│  HTTP API:                                                         │
│     GET /api/tracks/window?lag=30&lookahead=15                     │
│       → returns spline coefficients for visible window per ac      │
│       → ~2 KB per aircraft (10 segments × 4×4 doubles)             │
└────────────────────────────────────────────────────────────────────┘
                              │
                              ▼ (poll every 4-8 s)
┌────────────────────────────────────────────────────────────────────┐
│                          FRONTEND                                  │
│                                                                    │
│  TrackStore (single Map<icao, SplineSegments[]>)                   │
│     • atomically replaced per poll                                 │
│     • evaluate(t) → marker position, derivative → heading          │
│                                                                    │
│  Animation rAF loop                                                │
│     • for each visible ac: TrackStore.evaluate(serverTime)         │
│     • computes heading from tangent inline                         │
│                                                                    │
│  NoiseComputer (read-side)                                         │
│     • calls TrackStore.evaluate(noiseTime)                         │
│     • exact same positions as map                                  │
└────────────────────────────────────────────────────────────────────┘
```

### 5.2 Why a spline?

| Property | Current pipeline | Spline pipeline |
|---|---|---|
| Continuity | C0 (kinks at 4 s checkpoints) | **C2 (curvature continuous)** — perfect motion |
| Smoothing & interpolation | Three stages (Gaussian, Chaikin, Catmull-Rom) | One fit step |
| Visual lag | 60 s baked in | 0–30 s tunable; can serve both live + cert |
| FE caches | 3 | 1 |
| Sync services | TrackSync (357 LOC) | None — single source of truth |
| Memory | ~16 checkpoints × N ac + 4s grid × 180s × N ac | Coefficients only: ~10 segments × N ac |
| Bandwidth per ac | ~600 B (30 points × 20 B) | ~640 B (10 segments × 64 B) |
| Noise vs map sync | Approx via `/compute` POST + revision checks | Trivial — same `evaluate()` call |

### 5.3 What spline?

**Recommendation: Monotonic Cubic Hermite (Steffen / PCHIP variant) per coordinate**

| Choice | Pros | Cons |
|---|---|---|
| Uniform Catmull-Rom | Already in code | Overshoots at clusters, looks bad on noisy ADS-B |
| Centripetal Catmull-Rom (α=0.5) | No loops, easy to evaluate | Less smooth than Hermite at long gaps |
| **PCHIP / Steffen monotonic Hermite** | No overshoot, C1, very stable | Slightly less "round" than Catmull-Rom |
| Natural cubic spline | C2, smoothest | Global recompute on every new sample |
| B-spline (degree 3) | Local control, smooth | Approximating not interpolating (Chaikin's problem again) |

**Pick PCHIP** (Piecewise Cubic Hermite Interpolating Polynomial). It's:
- C1 (continuous tangent — no heading jumps),
- monotonic (no overshoot at noisy samples — replaces the entire Chaikin pass),
- locally rebuildable in O(1) per new sample (segments far in the past stay frozen),
- a known quantity in scientific computing (e.g. MATLAB `pchip`, scipy `PchipInterpolator`).

For heading: use the analytic derivative of the spline at evaluation time → no separate heading smoother needed.

### 5.4 Two-spline trick for "live + smooth"

Maintain two splines per aircraft:

1. **`live`** — causal one-sided EMA on raw valid points, lag ≈ 0. Used for **live map animation** (the user sees aircraft positions matching the sound they hear).
2. **`cert`** — bi-directional Gaussian/Hermite, lag ≈ 30 s. Used for **noise certification math** (the indicative dB(A) figure).

The map animates from `live` at near-zero lag; the displayed noise gauge reads from `cert`. The user-visible lag drops from 60 s to ~3 s (network) without sacrificing acoustic-model fidelity.

### 5.5 API surface change

**Today:**
- `POST /api/traffic/window/smooth-cache` (FE → BE: trigger compute)
- `GET /api/traffic/window/view` (returns `WindowViewItem[]` with `trail[]` + `selectedPointUtc` + `nextPointUtc`)
- `GET /api/tracks/{icao}/interpolated/smooth` (full track)
- `GET /api/traffic/revision` (poll-based invalidation)

**Tomorrow:**
- **`GET /api/tracks/window?fromUtc=&toUtc=&liveOnly=false`** — single endpoint returning `Spline[]` per aircraft within `fromUtc..toUtc`. Includes derivative coefficients. ETag-tagged with the trajectory revision so a 304 short-circuits unchanged aircraft.
- **`WS /api/tracks/stream`** (optional, phase 2) — server pushes incremental spline updates (new last segment only) over WebSocket. Eliminates polling entirely.

### 5.6 Removed services / lines saved

| Removed | LOC |
|---|---|
| `Tier1InterpolatedCacheService` | 154 |
| `Tier2SmoothCacheService` (kept as a wrapper over the spline) | ~300 of 403 |
| `TrajectoryInterpolationService` (Catmull-Rom 4 s grid) | 204 |
| `PathSmootherService` (replaced by spline fit) | 181 |
| `TrackSyncService` (no consistency mismatch possible) | 357 |
| `SmoothedTrafficSamplerService` (subsumed by spline evaluate) | 493 |
| Frontend `checkpointCache` + DR fill logic | ~250 |
| Frontend `_buildTrackFromItem` / `pushBackendTrack` shim | ~80 |
| Frontend wall-clock alignment offsets | ~30 |
| **Total** | **~2 050 LOC removed** |

Replaced by:

| New | Estimated LOC |
|---|---|
| `SplineEngine` (PCHIP fit + evaluate, BE) | ~300 |
| `SplineSegment` + serialisation models (BE) | ~80 |
| `/api/tracks/window` endpoint | ~80 |
| Frontend `TrackStore` (single spline cache + evaluator) | ~200 |
| Animation entry-point (replaces `getBestVisibleStates`) | ~120 |
| **Total** | **~780 LOC added** |

Net: **−1 270 LOC** while delivering smoother animation.

### 5.7 Migration plan (4 phases, can ship in any order)

#### Phase 0 — quick wins ship now (I1–I10 above)
2–5 working days. Ships ~80% of the visible animation improvement without touching the architecture.

#### Phase 1 — introduce SplineEngine alongside existing services
- Add `SplineEngine` and `/api/tracks/window` endpoint.
- Frontend keeps current pipeline; only the debug panel reads from the new endpoint and renders an overlay.
- Validate: same positions ± 1 m across 500 aircraft × 24 h dataset replay.
- **Ship behind a feature flag.**

#### Phase 2 — switch animation to SplineEngine
- New `TrackStore` + `useSplineAnimation` flag.
- Both pipelines run in parallel; `pipelinesMismatch` reused to verify within 10 m for 1 week of live traffic.
- After confidence: remove old code (Phase 3).

#### Phase 3 — delete legacy
- `Tier1*`, `Tier2*` (or thin it to the spline wrapper), `TrajectoryInterpolationService`, `PathSmootherService`, `TrackSyncService`, frontend `checkpointCache`.
- Move `SmoothedTrafficSamplerService` callers to `SplineEngine.Evaluate`.

#### Phase 4 — WebSocket streaming (optional)
- For high-traffic airports, replace 4 s POST/GET with WS push of new segments only.

### 5.8 Risk register

| Risk | Likelihood | Mitigation |
|---|---|---|
| PCHIP doesn't match user expectations for sharp turns | Medium | Tunable knot density; fall back to centripetal Catmull-Rom per-aircraft if turn rate > threshold |
| Spline coefficient serialisation is brittle | Low | Use simple `[ts, lat, lon, m_lat, m_lon]` knots; reconstruct PCHIP on FE — only knots transit the wire |
| Replay/integration tests need rebuilding | High | Generate replay fixtures from a 1-week prod trace; A/B animation snapshots |
| Noise compute output changes by > 1 dB | Low | The acoustic model already uses ±300 m equivalent; spline error is < 50 m for well-sampled tracks |
| F1 plan CPU cost of spline fit | Low | PCHIP is O(N) per aircraft; for 100 ac × 30 samples = 3 000 ops per poll. Negligible. |

---

## 6. Recommended sequence

1. **Ship I1 + I2 + I7 + I8** this sprint → biggest perceptual improvement for ~3 days of work.
2. **Ship I3 + I5 + I9 + I10** next sprint → quality + cleanup.
3. **Spike SplineEngine (PCHIP) on a feature branch**, validate against replayed data.
4. **Phase 1 → Phase 3 over 2 months** for the full architectural switch.
5. **Phase 4 (WebSocket) only if** F1/B1 cost shows polling is the bottleneck.

---

## 7. Out-of-scope / not touched

- 3-D animation (climb/descend visual) — frontend currently doesn't render altitude at all.
- Drone tracks (different physics model — sharp accels, hovering).
- Trail rendering smoothing (Leaflet polylines) — only marker animation reviewed here.
- The footprint-overlay rotation animation — uses the same heading source so will benefit indirectly.
