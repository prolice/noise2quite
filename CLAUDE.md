# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Development Commands

### Backend (.NET 10)
```bash
cd backend
dotnet run --project src/Noise2Quite.Api                                         # API on http://localhost:5000
dotnet build src/Noise2Quite.Api                                                  # Build API project
dotnet test src/Noise2Quite.Api.Tests                                             # Run all tests
dotnet test src/Noise2Quite.Api.Tests --filter "FullyQualifiedName~ClassName"     # Run specific test class
dotnet test src/Noise2Quite.Api.Tests --filter "FullyQualifiedName~ClassName.MethodName" # Single test

# EF Core migrations (run from backend/ with the API project as startup)
dotnet ef migrations add <MigrationName> --project src/Noise2Quite.Api
dotnet ef database update --project src/Noise2Quite.Api
```

HTTP scratch-file for manual endpoint testing: `backend/src/Noise2Quite.Api/Noise2Quite.Api.http`.

### Frontend (Angular 21)
```bash
cd frontend
npm start              # Dev server on http://localhost:4200 (proxies /api to :5000)
npm run build:prod     # Production build
ng test                # Unit tests (Vitest)
ng lint                # Lint
```

Run backend first, then frontend. The frontend dev proxy (`proxy.conf.json`) forwards `/api` requests to `localhost:5000`.

### Database
SQLite in development — DB file created automatically at `backend/src/Noise2Quite.Api/Data/noise2quite.db`. Migrations auto-apply on startup. Default admin, in Development only: `admin` / `Admin123!`; elsewhere the first super administrator comes from `InitialAdmin:Email` / `InitialAdmin:Password` and must change the password at first login.

## Architecture

**Noise2Quite** is an aircraft noise monitoring system that computes real-time noise levels at Virtual Noise Points (VNPs) near airports using live aircraft tracking data.

### Stack
- **Backend:** .NET 10 Minimal APIs, EF Core 10, ASP.NET Identity, SQLite (dev)
- **Frontend:** Angular 21 standalone components, Leaflet maps, MSAL Angular
- **Infra:** Azure Static Web Apps (frontend) + App Service (backend), Bicep IaC
- **CI/CD:** GitHub Actions (`.github/workflows/deploy.yml`)

### Backend Pipeline (background services)
The core data flow is a chain of background `HostedService`s registered in `Program.cs`:

1. **TrafficPollerService** (30 s) → `TrafficSourceService`: OpenSky, or adsb.lol when it does not answer or has no credits left → raw positions in `TrajectoryStoreService` (60 min window), then calls `LiveSnapshotService.Refresh()` once, also when the poll failed
2. **OutlierFilterService** → **PathSmootherService** (Gaussian average brought back to the time of the sample; turns kept as received; per flight) → cleaned trajectories
3. **TrajectoryInterpolationService** → Hermite curve through the samples (speed, track, vertical rate; Catmull-Rom when missing) at 4s steps → `Tier1InterpolatedCacheService`
4. **Tier2SmoothCacheService** → aircraft to show, each with its track from 90 s before the display time (now − 100 s) up to the last poll
5. **LiveNoiseService** → noise at every point for every second between the display time and now: positions from `NoiseTrafficSampler` (takeoff rolls included), levels from `VirtualNoiseComputerService` (`Lp_total = 10·log₁₀(Σ 10^(Lp_i/10))`). Seconds older than the display time are final and go once to `NoiseHistoryService` (24 h in memory, 10 s slots)
6. `GET /api/live?since=<version>` → tracks and noise timeline of the last refresh, the same for every visitor (204 when nothing is newer)

**One computation, on the server.** Browsers never send positions to compute noise and never trigger a computation: they read `/api/live` as soon as each poll is ready and slide along it. A second without traffic data has no level: that is not silence.

**One track for everything.** `TrajectoryStoreService.Level` is the single reference for the map and every noise figure: `SmoothedInterpolated` (default, authoritative) → `Interpolated` (filtered) → `Raw`. Read points through `AircraftTrajectory.Airborne(level)` / `WithGround(level, …)`, never straight from `SmoothedPoints` or `ValidPoints`. Startup value: `TrajectoryStore:Level`; at runtime `PUT /api/traffic/level` (AdminPanel), kept in memory only.

Acoustic propagation logic lives in `backend/src/Noise2Quite.Api/Acoustics/`. The source level comes from the tables of the EU directive when the type has them (`AnpAircraft`), else from its noise certificate (`AircraftAcousticCalibrator`).

### Aircraft Enrichment Pipeline
Each tracked aircraft is enriched from multiple sources, merged in `AircraftEnrichmentService`:
1. `NoiseDataService.ForAircraft` — certified noise levels from the ICAO designator, through the explicit table in `CertifiedTypes` (no name guessing)
2. `AircraftRegistryService` — type, airline and registration from the OpenSky database (`resources/aircraft-registry.zip`, one entry per address prefix, read on demand; rebuilt with `scripts/update-aircraft-registry.py`)
3. `PlanespottersService` — live photo fetch (external API)
4. `FlightRouteService` — origin and destination: usual route of the callsign (`RouteTableService`, `resources/routes.csv.gz`, refreshed with `scripts/update-routes.py`) only when `RouteCheck` finds that the track agrees; otherwise `OpenSkyFlightInfoService` (30 credits per flight)

### Authorization Model
Permission-based, not role-based. Defined in `AppDbContext.cs` seed data:
- **AccessLevels** in ascending order: `Guest → Member → Premium → PowerUser → Admin → SuperAdmin` — each grants a default permission set
- **Per-user overrides:** explicit grants and denies (deny wins)
- **Backend:** custom `PermissionAuthorizationHandler` checks claims; policies defined in `Program.cs`
- **Hierarchy:** every route of `AdminEndpoints` that changes something asks `AdminGuard` first — nobody acts on an account or level above their own, gives a permission they lack, or removes the last active super administrator — and calls `guard.Done(...)`, which writes the audit log (`Noise2Quite.Audit`)
- **Frontend:** `permissionGuard` on routes, `auth.interceptor.ts` attaches JWT
- **`AccountStatus`** enum controls lifecycle: `Pending → Active → Disabled → Locked`

### API Patterns
- Endpoints organized by feature in `backend/src/Noise2Quite.Api/Endpoints/` as extension methods (`MapAuthEndpoints`, `MapPointsEndpoints`, etc.)
- Spatial data returned as GeoJSON (`GeoJsonFeatureCollection<PointProperties>`)
- Auth flow: JWT access tokens (15 min) + refresh tokens (7 days), with optional OAuth (Google, Facebook, Twitter)
- Frontend `ApiService` (`frontend/src/app/core/services/api.service.ts`) mirrors all backend endpoints

### Frontend Structure
- **Features** (`frontend/src/app/features/`): `map/`, `auth/`, `admin/`, `account/` — lazy-loaded
- **Core** (`frontend/src/app/core/`): auth service + guards, API service, shared models
- Routes in `app.routes.ts`: `/map` (public), `/admin/*` (requires `Feature.ViewAdminPanel`), `/account` (requires login)

### Frontend Traffic Tier System
The map uses two tiers of aircraft position data:
- **Tier 1** (`Tier1InterpolatedCacheService`) — finely interpolated (4s Catmull-Rom) positions; used when fresh
- **Tier 2** (`Tier2SmoothCacheService`) — freeze-window smoothed snapshot; used when Tier 1 is stale or frozen
- `tier-decision-aggregator.ts` in `features/map/services/` explains per aircraft which tier is rendered (debug panel). `traffic-orchestration.service.ts` is the only reader of `/api/live` (paused while the page is hidden); `noise-tick.service.ts` picks the second shown from its noise timeline.

### Resources
Static data files in `backend/resources/` and `resources/` (copied to build output):
- `virtualNoisePoints/` — VNP definitions per airport (JSON, keyed by ICAO)
- `noise_raw.csv` — ICAO/FAA noise certification data, for the types without a noise table
- `backend/src/Noise2Quite.Api/Acoustics/Anp/*.csv` — thrust and noise tables of Directive (EU) 2015/996 for 62 types (embedded, see its README)
- `airports.dat` — OpenFlights airport database

## Configuration

Three `appsettings` files control the backend:
- `appsettings.json` — production defaults with placeholder secrets
- `appsettings.Development.json` — dev overrides (Debug logging, localhost CORS, dev JWT secret)
- `appsettings.OpenSky.json` — OpenSky API credentials (**excluded from git**; create locally for live traffic data)

Key settings that must be changed for production: `Jwt:SecretKey` (must be a long random string), `Cors:AllowedOrigins`, `AllowedHosts` (local names only by default), `ExternalAuth:FrontendBaseUrl` (target of the sign-in redirects), and external OAuth `ClientId`/`ClientSecret` entries (Google, Facebook, Twitter — only registered if `ClientId` is non-empty).

Password reset links are sent through any SMTP service (`Email` section: `Host`, `Username`, `Password`, `From`). Without `Email:Host` they are off: both reset routes answer 503. The token is never shown nor logged.

## Rate Limits

Per client address and per minute (`RateLimiting` section, defaults in `RateLimitSettings`): 600 overall, 120 on expensive routes (`RateLimits.Expensive`), 10 on login, 5 on registration and password reset. Behind a proxy, `ReverseProxy:TrustedNetworks` must name it, otherwise all visitors share one counter; `X-Forwarded-*` is ignored from anyone else.

## Authorization Policies

A route that declares nothing requires a login (fallback policy). A public route says `.AllowAnonymous()` on the route itself — never on a group that also holds protected routes, where it would win over their policy — and is listed in `RouteAccessTests`.

Policies defined in `Program.cs` map to `Feature` enum values seeded in `AppDbContext.cs`:

| Policy | Permission |
|--------|------------|
| `AuthenticatedUser` | Any valid JWT |
| `AdminPanel` | `Feature.ViewAdminPanel` |
| `ManageUsers` / `ManageRoles` / `ManagePermissions` | Corresponding manage features |
| `SwitchAirport`, `UploadOverlay`, `CreateVnp`, `EditVnp`, `DeleteVnp` | Feature-specific |
| `DebugMode` | `/api/debug/*`, `/api/noise/*`, `POST /api/points/noise/debug` |

## Endpoint Reference

Each file in `backend/src/Noise2Quite.Api/Endpoints/` registers routes as extension methods on `IEndpointRouteBuilder`:

- `AuthEndpoints` — login, register, token refresh, social OAuth callbacks
- `PointsEndpoints` — VNP GeoJSON, noise history, live SSE stream
- `AirportEndpoints` — airport list, switch active airport
- `TracksEndpoints` — live trajectory data for map display
- `AcousticEndpoints` — noise computations on demand, `DebugMode` only
- `OverlayEndpoints` — map image overlay upload (200 MB limit)
- `MetarEndpoints` — weather data proxy
- `AdminEndpoints` — user/role/permission management
- `DebugEndpoints` — diagnostics only; registered conditionally when `IsDevelopment()`

## Testing

### Backend (xUnit + FluentAssertions)
Tests in `backend/src/Noise2Quite.Api.Tests/`. Key test areas:
- Acoustic model validation, ground absorption, footprint profiles
- Trajectory smoothing, outlier filtering, interpolation
- Authorization policies and endpoint permission enforcement
- SQLite-specific regression tests (DateTime ordering)

### Frontend (Vitest)
Spec files colocated with components. Coverage includes auth enforcement, tier decision logic, traffic orchestration, admin panel.

## Known Gotchas

- **SQLite DateTime ordering:** SQLite stores `DateTimeOffset` as text; ordering by it requires special handling. See `SqliteDateTimeOffsetOrderingTests` for the regression test covering this.
- **In-memory state:** All trajectory caches and the 24h noise history ring buffer (`NoiseHistoryService`) are in-memory only — restarting the backend clears all live data. There is no persistence for real-time pipeline state.
- **Frontend hash routing:** The Angular app uses `withHashLocation()` required by Azure Static Web Apps (which can't rewrite all paths to `index.html`). This means URLs look like `/#/map` in production.
- **F1 App Service cold starts:** The free tier has no "Always On". The CI/CD workflow includes a keep-warm ping cron job; background services may have a delayed first run after a cold start.
- **`appsettings.OpenSky.json` missing:** Without this file, `TrafficPollerService` will log errors on every 15s poll but the app continues to run with no live traffic data.
