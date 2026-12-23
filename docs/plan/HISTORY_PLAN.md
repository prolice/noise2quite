# Noise2Quite — Track History Persistence Plan

> **Goal:** persist all aircraft/flight/track data, expose a UI time-slider to replay up to the last 30 days (configurable), and auto-purge expired flight tracks without losing aircraft metadata.
> **Generated:** 2026-05-25
> **Last audit:** 2026-05-26
> **Reviewed decisions (locked in by user):**
> - **Storage:** SQLite + aggressive partitioning for now; migrate to Postgres/TimescaleDB later
> - **Flight segmentation:** gap > 10 min OR on-ground transition
> - **What to persist:** raw + smoothed points; interpolation rebuilt on read
> - **Permissions:** view = Member+, configure = SuperAdmin

> **Update 2026-12-23:** the noise history is stored, in Azure Table Storage and not in SQLite (`TableNoiseArchive`, issue #80):
> tables `NoiseHours` (one row per station and hour) and `NoisePasses` (one row per aircraft heard). Nothing is purged yet.
> The plan below, about trajectories, is not implemented; it assumes a smoothing that no longer exists.

---

## Implementation Status (audited 2026-05-26)

**Overall: 0 of 6 phases started.** The entire history/persistence feature is greenfield.

### Foundation already in place (no work needed)
- EF Core + SQLite migration system (latest migration: `AddNewFeaturePermissions`, 2026-03-14)
- Permission/auth infrastructure — IDs 1–18 seeded; history needs IDs 19–22
- Live trajectory pipeline (`TrajectoryStoreService`, smoothing, Catmull-Rom) — replay will share the interpolation engine
- `AircraftEnrichmentService` already computes the metadata that needs to be persisted

### Phase checklist

| Phase | Scope | Status |
|---|---|---|
| **Phase 0** | Seed permissions 19–22 (`ViewHistory`, `ViewHistoryFull`, `ManageHistory`, `ExportHistory`) | ⬜ Not started |
| **Phase 1** | Entities (`Aircraft`, `Flight`, `TrackPoint` + enums), EF migration `AddTrackHistory`, `FlightSegmenterService`, `FlightPersistenceService`, `FlightRetentionService`, wire into `TrajectoryStoreService.Ingest`, `/api/history/stats` smoke endpoint | ⬜ Not started |
| **Phase 2** | All `/api/history/*` read endpoints, `HistoryReplayService`, unit + integration tests | ⬜ Not started |
| **Phase 3** | `HistoryStateService`, `HistoryApiService`, `HistoryReplayAnimationService`, `<n2q-time-slider>` component, map mode-switch, polyline rendering, permission gating | ⬜ Not started |
| **Phase 4** | Admin "History" tab, `GET/PUT /api/admin/history/config`, `POST /api/admin/history/purge-now`, App Insights metrics | ⬜ Not started |
| **Phase 5** | Stress tests, weekly partition migration, KML/CSV export, shareable replay URLs | ⬜ Not started |

### Critical path to unblock Phase 1
1. Define the 5 entities + enums in `Data/Entities/`
2. Run `dotnet ef migrations add AddTrackHistory`
3. Seed permissions 19–22 in `AppDbContext.SeedData()` (can be done in a separate migration)
4. Wire `FlightSegmenterService` into `TrajectoryStoreService.Ingest()`

---

## 1. Goals & non-goals

### Goals

1. **Persist** every observed aircraft, every flight, every raw + smoothed track point in a queryable store.
2. **UI time-slider** at the bottom of the map that lets a Member+ user replay any window within the last `RetentionDays` days (default 30).
3. **Background purge** that deletes individual *flight tracks* older than `RetentionDays` while keeping the underlying `Aircraft` row alive — same aircraft seen again next week reuses its existing metadata.
4. **Zero impact on live animation latency** — persistence happens off the hot path of the existing pipeline.
5. **All retention/segmentation thresholds tunable** at runtime via the admin panel (no redeploy).

### Non-goals

- Multi-region clustering or hot-standby DBs (single-instance App Service for now).
- Long-term archive / cold storage (retention is a hard cutoff — old data is dropped, not moved).
- Aircraft identity matching beyond ICAO24 (no MLAT / multi-source de-dup).
- Per-flight ML analytics (could be a follow-up using the persisted data).

---

## 2. Core domain model

The critical distinction the user called out: **aircraft outlive flights**. A 737 with ICAO24 `4ca7b1` may fly past Charleroi 30 times in a year — old flights expire, but the aircraft record (registration, model, operator, photo) stays and is re-attached to new flights for free.

### 2.1 Entities

```
┌──────────────────────────┐    1   *   ┌─────────────────────────┐    1   *   ┌──────────────────────────┐
│  Aircraft                │◀───────────│  Flight                 │◀───────────│  TrackPoint              │
│  (kept indefinitely)     │            │  (purged > retention)   │            │  (cascade-deleted)       │
├──────────────────────────┤            ├─────────────────────────┤            ├──────────────────────────┤
│ Icao24       (PK)        │            │ Id              (PK)    │            │ FlightId       (PK,FK)   │
│ Registration             │            │ AircraftIcao24  (FK)    │            │ TimestampUtc   (PK)      │
│ ManufacturerCode         │            │ Callsign                │            │ Kind           (PK,enum) │
│ ManufacturerName         │            │ FirstSeenUtc            │            │   = Raw | Smoothed       │
│ Model                    │            │ LastSeenUtc             │            │ Lat                      │
│ Typecode                 │            │ FirstLat / FirstLon     │            │ Lon                      │
│ OperatorIcao             │            │ LastLat  / LastLon      │            │ AltM           (nullable)│
│ OperatorName             │            │ MinAltM / MaxAltM       │            │ SpeedMs        (nullable)│
│ Country                  │            │ DistanceKm              │            │ TrackDeg       (nullable)│
│ FirstObservedUtc         │            │ DurationSec             │            │ OnGround                 │
│ LastObservedUtc          │            │ PointCountRaw           │            │ IsOutlier                │
│ TotalFlightCount         │            │ PointCountSmoothed      │            │                          │
│ AvatarPhotoUrl  (cache)  │            │ AirportIcao             │            │                          │
└──────────────────────────┘            │ EndedReason   (enum)    │            └──────────────────────────┘
                                        │ CreatedAtUtc            │
                                        └─────────────────────────┘
```

#### `Aircraft`
- One row per `Icao24` — the indelible identity.
- Fields are populated/enriched from the existing `AircraftRegistryService`, `PlanespottersService`. **No new enrichment logic** — we just persist what is already computed in-memory.
- `FirstObservedUtc` / `LastObservedUtc` updated by the persistence service on every flight closure.
- `TotalFlightCount` is a denormalised counter for fast "frequent flyer" queries.

#### `Flight`
- Represents one continuous airborne session of one aircraft.
- Created when the segmenter detects a session start (see §3.1).
- Closed (`LastSeenUtc` set, ended-reason recorded) when the segmenter detects session end.
- Carries denormalised metadata so the slider summary card never needs to join `TrackPoint`.
- `EndedReason` enum: `LandedDetected`, `Gap_OutOfBbox`, `Gap_FeedDropped`, `Active`, `PurgedAtServerShutdown`.

#### `TrackPoint`
- Composite PK `(FlightId, TimestampUtc, Kind)` allows raw and smoothed to coexist for the same instant.
- `Kind = Raw` stored at OpenSky cadence (~30 s).
- `Kind = Smoothed` stored at the smoother's natural cadence (Chaikin doubles count per iteration → ~7.5 s effective spacing after 2 iterations).
- `IsOutlier` is preserved on `Raw` rows for re-analysis; `Smoothed` rows are always non-outliers by construction.

### 2.2 Why not store interpolated points

Interpolated (4 s Catmull-Rom grid) points can be reconstructed deterministically from smoothed points at read time via `TrajectoryInterpolationService.Interpolate(smoothedPoints, fromUtc, toUtc, 4s)`. Reconstruction is O(n) and runs in microseconds for a typical flight (~500 smoothed points). Storing them would inflate the table 4× with zero new information.

### 2.3 Sizing estimate

Assumptions: 100 simultaneous airborne aircraft × ~1.5 flights/day each = 150 flights/day.
Each flight averages 20 min airborne in the bbox → 40 raw points + 80 smoothed points = 120 points/flight.

| Item | Daily | Monthly (30 d) |
|---|---|---|
| Aircraft rows | +1–2 new | +50 new |
| Flight rows | +150 | +4 500 |
| TrackPoint rows | +18 000 | +540 000 |
| Disk (avg 80 B/row inc. indexes) | ~1.5 MB | **~45 MB** |

Pessimistic case (Frankfurt-class airport, ~1 000 ac/day): ~300 MB/month. **SQLite handles this easily.**

---

## 3. Backend changes

### 3.1 Flight segmentation rules (locked: gap > 10 min OR on-ground)

Implemented in a new `FlightSegmenterService` invoked from `TrajectoryStoreService.Ingest` *after* outlier re-evaluation:

```
For each aircraft in the ingest batch:
  let openFlight = currentOpenFlightFor(icao24)            // null when none
  let last       = openFlight?.LastSeenUtc
  let curr       = capturedAtUtc
  let gap        = curr - (last ?? curr)

  case 1: aircraft.OnGround && openFlight is not null
            → close openFlight with EndedReason = LandedDetected

  case 2: aircraft.OnGround && openFlight is null
            → no-op (we never open a flight while on-ground)

  case 3: !aircraft.OnGround && openFlight is null
            → open a new Flight (FirstSeen = curr, FirstLat/Lon = ac pos)

  case 4: !aircraft.OnGround && openFlight is not null && gap > 10 min
            → close openFlight with EndedReason = Gap_FeedDropped
            → open a new Flight

  case 5: !aircraft.OnGround && openFlight is not null && gap ≤ 10 min
            → continue the existing flight (no new row)
```

Edge cases:
- **First-ever observation of an aircraft:** insert `Aircraft` row first (or `INSERT OR IGNORE`), then open flight.
- **Service restart:** all `Active` flights are reopened (the in-memory `currentOpenFlightFor` map is rehydrated from `WHERE EndedReason = 'Active'`). If gap-since-last-point > 10 min on restart, they are closed retroactively.
- **Airport switch:** all open flights for the *previous* airport are closed with `EndedReason = Gap_OutOfBbox`.

Configurable parameters (all in `appsettings.json` under `FlightSegmenter`):

```json
"FlightSegmenter": {
  "MaxAirborneGapMinutes":      10,
  "RetentionDays":              30,
  "PurgeIntervalHours":         6,
  "OpenFlightHydrateOnStartup": true
}
```

### 3.2 New services

#### `FlightPersistenceService` (Scoped, EF Core)

Single class responsible for writing to the DB. Called from:
- `FlightSegmenterService.OpenFlight()` → INSERT `Flight`
- `FlightSegmenterService.CloseFlight()` → UPDATE `Flight` (set LastSeen, denormalised metrics)
- `TrajectoryStoreService.Ingest()` (end of each tick) → batch INSERT `TrackPoint` for new raw + smoothed points

Batching: writes are queued in-memory and flushed every 5 s or 500 points (whichever comes first), on a dedicated worker thread, to avoid taxing the ingest path. `INSERT INTO TrackPoint VALUES (...), (...), ...` with `MAX_PARAMS / 4` per batch (SQLite cap 999 params).

#### `FlightSegmenterService` (Singleton)

In-memory state: `Dictionary<string, OpenFlightState>` where `OpenFlightState` is `(FlightId, LastSeenUtc, LastSmoothedHash)`.
Persists transitions through `FlightPersistenceService`.
On startup, hydrates from DB:
```sql
SELECT * FROM Flight WHERE EndedReason = 'Active';
```

#### `FlightRetentionService` (HostedService, BackgroundService)

Runs every `PurgeIntervalHours` (default 6 h):

```sql
DELETE FROM TrackPoint
  WHERE FlightId IN (
    SELECT Id FROM Flight WHERE LastSeenUtc < datetime('now', '-30 days')
  );

DELETE FROM Flight
  WHERE LastSeenUtc < datetime('now', '-30 days');
```

`Aircraft` rows are **not** touched here — they outlive their flights. Optional secondary purge (default disabled): aircraft with **zero remaining flights** *AND* `LastObservedUtc < now - 2*RetentionDays` can be deleted to bound the Aircraft table on long-running deployments. Behind a config flag.

Cascading delete is configured at the EF Core level (`OnDelete(DeleteBehavior.Cascade)` on `Flight → TrackPoint`).

#### `HistoryReplayService` (Scoped)

Read-side service exposed to the new endpoints. Implements:
- `GetFlightsInWindowAsync(t1, t2, bbox?)` — paged
- `GetFlightTrackAsync(flightId, kind = Smoothed)` — full track for one flight
- `GetSnapshotAtAsync(timestampUtc)` — all aircraft positions at one instant, derived by interpolating each active flight's smoothed track to that timestamp (re-uses existing `TrajectoryInterpolationService`)
- `GetFlightSummariesAsync(t1, t2)` — denormalised fields only, for the slider tooltip

### 3.3 EF Core migration & data model

New entities in `Data/Entities/`:
- `Aircraft.cs`
- `Flight.cs`
- `TrackPoint.cs`
- `FlightEndedReason.cs` (enum)
- `TrackPointKind.cs` (enum)

Migration command:
```bash
dotnet ef migrations add AddTrackHistory --project src/Noise2Quite.Api
```

Indexes:
- `Aircraft.LastObservedUtc DESC` — fast "recently seen" queries
- `Flight (AircraftIcao24, LastSeenUtc DESC)` — fast per-aircraft history
- `Flight LastSeenUtc DESC` — fast time-window queries
- `Flight AirportIcao` — multi-airport filter
- `TrackPoint (FlightId, TimestampUtc)` — natural PK already covers this
- Covering index on `Flight (LastSeenUtc, AircraftIcao24, AirportIcao) INCLUDE (Callsign, FirstLat, FirstLon, LastLat, LastLon)` — slider tooltips return without joining `TrackPoint`

### 3.4 SQLite partitioning strategy (since we picked option A)

SQLite handles ~10 GB before pragma tuning becomes mandatory. To stay safe up to multiple months × heavy-traffic airports:

1. **WAL mode** + `PRAGMA synchronous = NORMAL` (already on by default with EF Core SQLite).
2. **One main DB for live state** (`noise2quite.db`) — Users, AccessLevels, VirtualNoisePoints, current `Aircraft`/active `Flight`.
3. **Weekly attached partition files** for `TrackPoint`:
   - `noise2quite-tracks-2026W21.db`
   - `noise2quite-tracks-2026W22.db`
   - …
   - `ATTACH DATABASE 'noise2quite-tracks-2026W22.db' AS w22` at startup
   - `TrackPoint` table replicated in each (same schema, different week range)
   - A `WeeklyPartitionRouter` decides which partition to write to based on `TimestampUtc`
4. **Retention = drop the file.** Purging a whole week is a `File.Delete` — instant, no `DELETE` scan.
5. Reads use `UNION ALL` across attached partitions filtered by date — SQLite query planner pushes the filter into each partition.

This is more complex than a single table but **avoids the SQLite `DELETE … WHERE …` slow-purge problem** at scale.

**Simpler alternative for phase 1:** single `TrackPoint` table, schedule `VACUUM` weekly. Acceptable up to ~5 GB. Promote to partitioned scheme when daily insert rate exceeds 1 M points.

### 3.5 New endpoints

All under `/api/history`, all `RequireAuthorization("ViewHistory")` (new policy mapping `Feature.ViewHistory`):

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/history/flights?from=&to=&airport=&page=&pageSize=` | Paged list of flight summaries in window |
| `GET` | `/api/history/flights/{id}` | One flight: metadata + raw + smoothed tracks |
| `GET` | `/api/history/flights/{id}/track?kind=smoothed&fromUtc=&toUtc=` | Sub-range of track for one flight |
| `GET` | `/api/history/snapshot?at=2026-05-15T14:23:00Z` | All-aircraft positions at one instant (for slider scrubbing) |
| `GET` | `/api/history/aircraft/{icao24}/flights?page=&pageSize=` | Flight history for one aircraft |
| `GET` | `/api/history/stats` | Counts, retention, oldest/newest flight, DB size on disk |
| `GET` | `/api/admin/history/config` | Current segmenter + retention config (admin) |
| `PUT` | `/api/admin/history/config` | Update config (`RequireAuthorization("ManageHistory")`) |
| `POST` | `/api/admin/history/purge-now` | Trigger retention sweep immediately (SuperAdmin only) |

Response shapes are simple JSON; can be auto-generated for the FE later.

### 3.6 Integration with existing services

Touchpoints, in order of the existing flow:

1. **`TrafficPollerService` (no change)** — keeps polling OpenSky.
2. **`TrajectoryStoreService.Ingest()`** — at end of phase 2 (after outlier re-eval + smoothing), call:
   ```csharp
   await _segmenter.HandleIngestAsync(touchedKeys, capturedAtUtc, _tracks);
   await _persistence.EnqueueAsync(newRawPoints, newSmoothedPoints);
   ```
3. **`AirportSwitchService`** — call `_segmenter.CloseAllOpenFlightsAsync(reason: Gap_OutOfBbox)` before clearing trajectory store.
4. **`Program.cs` graceful shutdown** — register `IHostApplicationLifetime.ApplicationStopping` handler that calls `_segmenter.CloseAllOpenFlightsAsync(reason: PurgedAtServerShutdown)` so flights aren't left stuck `Active` after a crash. (Flight hydrate on startup also reconciles.)

No changes needed to `Tier1InterpolatedCacheService`, `Tier2SmoothCacheService`, or the noise computer. The history feature is **read-side parallel** to the live pipeline — they share data but not code.

---

## 4. Frontend changes

### 4.1 UI: the time slider

A new `<n2q-time-slider>` component pinned to the bottom of the map view (full-width).

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ ⏮ ⏪ ▶ ⏩ ⏭   |◀━━━━━━━━━━━━━━━━━━━━━━━━━━━━●━━━━━━━━━━━━━━━━━━━━━━▶|   1× 5× 30×    │
│                  2026-04-25            2026-05-15 14:23      2026-05-25  speed     │
│                  ←——————————— last 30 days ——————————→                   live ◉   │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

States:
- **Live mode** (default): existing animation runs, slider is hidden/collapsed or shows "Live" indicator.
- **Replay mode**: clicking the slider or "Replay" button enters this state. Live pipeline pauses; map shows historical aircraft from the persisted store.
  - Playback at 1× / 5× / 30× / 100× speed.
  - Scrubbing moves the "current time" cursor; map redraws.
  - Aircraft markers animate from the smoothed history points using the **same interpolation engine** as live (with reconstructed 4 s grid).
  - A polyline shows each visible flight's full track within the visible window.
  - Clicking a flight shows its metadata card (callsign, aircraft, duration, etc.).

### 4.2 New frontend services

#### `HistoryStateService` (`features/map/services/`)

```ts
@Injectable({ providedIn: 'root' })
export class HistoryStateService {
  readonly mode      = signal<'live' | 'replay'>('live');
  readonly cursorUtc = signal<Date | null>(null);   // null in live mode
  readonly windowMs  = signal<number>(60 * 60 * 1000);  // visible window around cursor
  readonly playback  = signal<'paused' | 'playing'>('paused');
  readonly speed     = signal<1 | 5 | 30 | 100>(1);
  readonly minDate   = signal<Date | null>(null);   // from /api/history/stats
  readonly maxDate   = signal<Date | null>(null);

  enterReplay(at: Date): void;
  exitReplay(): void;
  scrubTo(at: Date): void;
  setSpeed(x: 1|5|30|100): void;
  togglePlayback(): void;
}
```

#### `HistoryApiService`

Thin wrapper over the new `/api/history/*` endpoints, with caching:
- Flight summaries cached for the visible window (LRU, max 200 windows).
- Per-flight tracks cached for 10 min after last access.
- Snapshot results cached at 1 Hz resolution (matches scrub granularity).

#### `HistoryReplayAnimationService`

Mirrors `AircraftInterpolationService` but reads from `HistoryApiService` instead of live snapshots. Key trick: same `TrackSeries` shape, same `getBestVisibleStates(nowMs)` signature — the map component doesn't need to know which mode it's in. A single feature flag (`mode === 'replay'`) switches the source.

> This is the **single biggest reason to ship the spline refactor from `TRACKS_REVIEW.md` first**: live + replay share one evaluator. Without it we duplicate the 1 400-line interpolation service for history. Plan accordingly (see §7).

### 4.3 Map integration

`MapComponent` already subscribes to `TrafficOrchestrationService.aircraft$`. Replace with:

```ts
readonly visibleAircraft$ = combineLatest([
  this.historyState.mode,
  this.live.aircraft$,
  this.replay.aircraft$,
]).pipe(
  map(([mode, live, replay]) => mode === 'replay' ? replay : live)
);
```

Polyline rendering for replay: use Leaflet `L.polyline` per visible flight, coloured by aircraft tier or fade-by-age. Recycle existing `aircraft-noise.service.ts` for the noise gauge — it can run on the replayed positions transparently.

### 4.4 Permissions enforcement

- **Member+** sees the slider with `RetentionDays` set in the JWT payload.
- **Premium+** gets the full configured retention.
- **Free Member** gets a clipped slider (configurable `FreeMemberHistoryDays`, default 7) — soft tier gating.

Frontend: `permissionGuard` on `/replay` route + `*ngIf="auth.hasPermission('Feature.ViewHistory')"` on the slider button.

---

## 5. New permissions to seed

Update `AppDbContext.SeedData()`:

```csharp
new Permission { Id = 19, Code = "Feature.ViewHistory",      DisplayName = "View Flight History",    Category = "History" },
new Permission { Id = 20, Code = "Feature.ViewHistoryFull",  DisplayName = "Full Retention Window",  Category = "History" },
new Permission { Id = 21, Code = "Feature.ManageHistory",    DisplayName = "Manage History Config",  Category = "History" },
new Permission { Id = 22, Code = "Feature.ExportHistory",    DisplayName = "Export History CSV/KML", Category = "History" },
```

AccessLevel mapping:
- **Guest:** none
- **Member:** `ViewHistory` (clipped to `FreeMemberHistoryDays`)
- **Premium:** `ViewHistory` + `ViewHistoryFull` + `ExportHistory`
- **PowerUser:** same as Premium
- **Admin / SuperAdmin:** all four, plus `ManageHistory`

Add policies in `Program.cs`:
```csharp
.AddPolicy("ViewHistory",    p => p.RequireAuthenticatedUser()
                                    .AddRequirements(new PermissionRequirement("Feature.ViewHistory")))
.AddPolicy("ManageHistory",  p => p.RequireAuthenticatedUser()
                                    .AddRequirements(new PermissionRequirement("Feature.ManageHistory")))
.AddPolicy("ExportHistory",  p => p.RequireAuthenticatedUser()
                                    .AddRequirements(new PermissionRequirement("Feature.ExportHistory")))
```

---

## 6. Configuration (single source of truth)

Persisted in `AppDbContext` as a small `AppConfig` table (key/value) **OR** in `appsettings.json` overridable via env var. **Recommendation:** persist in DB so admin panel can edit at runtime.

```sql
CREATE TABLE AppConfig (
  Key                  VARCHAR(128) PRIMARY KEY,
  Value                TEXT,
  UpdatedAtUtc         DATETIME,
  UpdatedBy            VARCHAR(64)
);
```

Initial seed values:

| Key | Default | Min | Max | Description |
|---|---|---|---|---|
| `History.RetentionDays` | 30 | 1 | 365 | How long to keep flight tracks |
| `History.FreeMemberDays` | 7 | 1 | 30 | Clipped window for Member tier |
| `History.MaxReplaySpeedX` | 100 | 1 | 1000 | Cap on UI playback speed |
| `Segmenter.MaxAirborneGapMin` | 10 | 1 | 120 | Gap to close a flight |
| `Persistence.BatchFlushSec` | 5 | 1 | 60 | TrackPoint batch flush |
| `Persistence.BatchFlushSize` | 500 | 50 | 5000 | Max rows per insert batch |
| `Retention.PurgeIntervalHours` | 6 | 1 | 168 | Cadence of purge job |
| `Retention.PurgeAircraftOrphans` | false | — | — | Also delete aircraft with no flights |

Admin UI exposes these in a new "History" tab under `/admin`, guarded by `Feature.ManageHistory`.

---

## 7. Phased delivery

**Recommended sequencing.** Each phase delivers value independently; no phase blocks live animation.

### Phase 0 — Pre-work (1 day)
- Decide partitioning strategy (start with single table; promote to weekly attached DB at the 5 GB mark).
- Add new permissions to seed data + migration.
- Run the quick wins from `TRACKS_REVIEW.md` (I1, I2, I8) so live animation is smoother *before* replay ships — replay will share that smoother engine.

### Phase 1 — Persistence & retention (1 sprint)
- New entities + EF migration.
- `FlightSegmenterService`, `FlightPersistenceService`, `FlightRetentionService`.
- Wire into `TrajectoryStoreService.Ingest`.
- `/api/history/stats` endpoint (read-only smoke test).
- Backfill admin UI: list flights, show one flight's track on a debug page (no slider yet).
- **Exit criteria:** 1 week of real traffic persisted, retention purge runs cleanly, DB stays under 100 MB.

### Phase 2 — History API (½ sprint)
- All `/api/history/*` read endpoints.
- `HistoryReplayService`.
- Unit + integration tests using SQLite in-memory.
- Postman / `.http` test collection.
- **Exit criteria:** all replay endpoints respond < 200 ms for a 1-hour window on a 2-month dataset.

### Phase 3 — Time-slider UI & replay mode (1.5 sprints)
- `HistoryStateService`, `HistoryApiService`, `HistoryReplayAnimationService`.
- `<n2q-time-slider>` component with scrub + playback controls.
- Map mode-switch logic.
- Polyline rendering for replay flights.
- Permission gating + free-tier clipping.
- **Exit criteria:** internal QA can replay any window in the last 30 days; live mode unaffected.

### Phase 4 — Admin config & telemetry (½ sprint)
- Admin "History" tab.
- `GET/PUT /api/admin/history/config` + `POST /purge-now`.
- Application Insights metrics: ingest rate, batch flush latency, purge duration, DB size.
- **Exit criteria:** SuperAdmin can change retention without redeploy; metrics visible in Azure Portal.

### Phase 5 — Hardening (½ sprint)
- Stress test: replay 6 windows simultaneously × 10 users.
- Weekly partition migration script (if data growth dictates).
- KML / CSV export endpoints (`Feature.ExportHistory`).
- Public shareable replay URL (tokenized, time-limited).

**Total estimate: ~5 sprints (10 weeks) for a 2-engineer team.**

---

## 8. Performance & scaling guardrails

| Threshold | Action |
|---|---|
| DB file > 5 GB | Switch to weekly attached partitions (§3.4). |
| Insert latency p95 > 50 ms | Increase batch size; consider WAL checkpointing. |
| Purge duration > 5 min | Promote to partition-drop strategy. |
| Query latency p95 > 500 ms for 1-hour window | Add covering indexes; precompute hourly summaries. |
| App Service CPU sustained > 70% | Pre-aggregate "flights per hour per airport" into a summary table. |
| User count > 50 concurrent replays | Add a `ResponseCacheAttribute` with 60 s TTL on `/api/history/snapshot`. |

These thresholds get a Grafana / App Insights alert each.

---

## 9. Storage migration path (when SQLite outgrows)

When daily ingest > 1 M points OR file > 10 GB, switch to PostgreSQL + TimescaleDB:

1. Add `Npgsql.EntityFrameworkCore.PostgreSQL` provider alongside SQLite (DI selects via config).
2. Create matching schema on Postgres + `SELECT create_hypertable('TrackPoint', 'TimestampUtc')`.
3. Configure compression policy: `ALTER TABLE TrackPoint SET (timescaledb.compress); SELECT add_compression_policy('TrackPoint', INTERVAL '7 days')` — 10× compression on data > 1 week old.
4. Dual-write for 1 week; verify counts match.
5. Cutover read path; tear down SQLite partitions.

No application code changes required other than the connection string — EF Core handles dialect differences.

---

## 10. Risk register

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Ingest write contention pauses live animation | Medium | High | Persistence runs on a dedicated worker thread + bounded queue; if queue saturates, drop oldest raw points (smoothed always wins). |
| Flight segmenter mis-identifies a single flight as N flights at coverage gaps | High | Medium | Tunable `MaxAirborneGapMin`. Manual flight-merge endpoint in admin (Phase 5). |
| Retention purge runs during peak traffic and stalls inserts | Low | High | Purge runs at 03:00 local airport TZ by default (configurable cron). Use `DELETE … LIMIT 10000` loop with `WAL_CHECKPOINT(TRUNCATE)` between iterations. |
| User scrubs across 30-day boundary and triggers heavy queries | Medium | Medium | API uses paged responses + max-window cap (`maxWindowDays = 7` in a single call); slider chunks larger windows automatically. |
| Persistence service crashes mid-batch → data loss | Medium | Low | EF Core SaveChanges is transactional; partial batch is rolled back. WAL recovery on restart handles power loss. |
| GDPR: VNP-shaped queries can identify users from track patterns | Low | High | History endpoints never accept user-supplied lat/lon coordinates; only ICAO airport + time window. Don't add geo-radius queries until legal review. |
| In-memory `OpenFlightState` map grows unbounded if hydrate logic breaks | Low | Medium | Bounded `Dictionary<>`. On reaching `MaxOpenFlights` (default 5 000) trigger an alarm and force-close the oldest by `LastSeenUtc`. |
| Free-tier "clipped" history can be bypassed by hand-crafted API calls | High | Low | Enforce `FreeMemberDays` server-side in `HistoryReplayService`, not just on the slider. JWT carries the tier; query reject if window > allowed. |

---

## 11. Open questions

1. **Should we persist `Tier1InterpolatedCacheService` snapshots** (the 4 s grid) for hot replay of recent (< 6 h) windows? It would speed up the most-common replay range but doubles ingest write rate. Default: **no**, reconstruct on read.
2. **Multi-airport replay** — when an admin switches airports, the current design closes all open flights for the old airport. Should we keep them open and use the airport-bbox as a filter at read time? Decision: **close on switch** for simplicity; revisit if multi-airport viewing becomes a feature.
3. **VNP-noise replay** — should the noise gauge replay alongside the flight tracks? Logical: yes, the user wants to know "what was the dB at my house at 14:23?". Phase 3 stretch goal: have the noise computer drive its output from `HistoryReplayService` when mode === 'replay'.
4. **Public shareable replay** — security review needed (tokenized URLs, signed JWT, rate-limited). Phase 5.
5. **CSV/KML export size cap** — at 540 k points × 30 days, full-export of one airport for one month is ~20 MB CSV. Acceptable; gate behind `Feature.ExportHistory`.
6. **Should the Aircraft table also be tier-purged?** Default no. If left untouched, after 5 years at 50 new aircraft/month you have ~3 000 rows — negligible. The optional `Retention.PurgeAircraftOrphans` flag handles edge cases.

---

## 12. Acceptance criteria

- A user logs in as Member, opens the map, clicks "Replay", scrubs to 2026-05-10 14:00 UTC → sees the same aircraft positions that were live on that day, animated smoothly.
- Closing the browser and reopening 2 days later still shows the replay window.
- An admin sets `History.RetentionDays = 7` → within `Retention.PurgeIntervalHours` all flights older than 7 days are deleted; `Aircraft` rows for those flights remain if the aircraft was seen in the last 7 days.
- An aircraft that flew on 2026-04-15, 2026-05-01, and 2026-05-25:
  - Has **one** `Aircraft` row throughout.
  - After 30-day retention runs on 2026-05-25, the 2026-04-15 flight is purged; the 2026-05-01 and 2026-05-25 flights remain.
- Live animation latency unchanged (no regression in existing `pipelinesMismatch` rate or `tickStats.fallbackUsedCount`).
- DB file growth ≤ 50 MB/month under typical load.

---

## 13. Companion document references

- `TRACKS_REVIEW.md` — explains why shipping the spline refactor *before* history persistence makes replay drop in for ~0 extra cost. If skipped, expect another ~600 LOC of replay-specific animation code.
- `CODE_REVIEW.md` — flags the JWT placeholder, secret-in-git, no-tests-in-CI issues that should be resolved before adding more surface area to the API.
- `CLAUDE.md` — keep updated as the persistence services land (new background services, new endpoint module, new permissions).
