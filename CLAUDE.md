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
SQLite in development — DB file created automatically at `backend/src/Noise2Quite.Api/Data/noise2quite.db`. Migrations auto-apply on startup. Default admin: `admin` / `Admin123!`.

## Architecture

**Noise2Quite** is an aircraft noise monitoring system that computes real-time noise levels at Virtual Noise Points (VNPs) near airports using live aircraft tracking data.

### Stack
- **Backend:** .NET 10 Minimal APIs, EF Core 10, ASP.NET Identity, SQLite (dev)
- **Frontend:** Angular 21 standalone components, Leaflet maps, MSAL Angular
- **Infra:** Azure Static Web Apps (frontend) + App Service (backend), Bicep IaC
- **CI/CD:** GitHub Actions (`.github/workflows/deploy.yml`)

### Backend Pipeline (background services)
The core data flow is a chain of background `HostedService`s registered in `Program.cs`:

1. **TrafficPollerService** (15s) → polls OpenSky API → raw positions in `TrajectoryStoreService`
2. **OutlierFilterService** → **PathSmootherService** (Gaussian, per flight) → cleaned trajectories
3. **TrajectoryInterpolationService** → Hermite curve through the samples (speed, track, vertical rate; Catmull-Rom when missing) at 4s steps → `Tier1InterpolatedCacheService`
4. **Tier2SmoothCacheService** → freeze-window smoothing for stable display
5. **VirtualNoiseComputerService** (15s) → per-VNP energetic sum: `Lp_total = 10·log₁₀(Σ 10^(Lp_i/10))` → `NoiseHistoryService` (24h in-memory ring buffer)
6. **NoiseTickerService** (1 Hz) → computes noise at the display time from positions interpolated by `NoiseTrafficSampler` (takeoff rolls included) → `/api/points/noise/live`

**One track for everything.** `TrajectoryStoreService.Level` is the single reference for the map and every noise figure: `SmoothedInterpolated` (default, authoritative) → `Interpolated` (filtered) → `Raw`. Read points through `AircraftTrajectory.Airborne(level)` / `WithGround(level, …)`, never straight from `SmoothedPoints` or `ValidPoints`. Startup value: `TrajectoryStore:Level`; at runtime `PUT /api/traffic/level` (AdminPanel), kept in memory only.

Acoustic propagation logic lives in `backend/src/Noise2Quite.Api/Acoustics/`.

### Aircraft Enrichment Pipeline
Each tracked aircraft is enriched from multiple sources, merged in `AircraftEnrichmentService`:
1. `NoiseDataService.ForAircraft` — certified noise levels from the ICAO designator, through the explicit table in `CertifiedTypes` (no name guessing)
2. `AircraftCsvMetadataService` — registration data from the split OpenSky CSV DB (`resources/OpenSkyAircraftCompleteDb/`)
3. `PlanespottersService` — live photo fetch (external API)
4. `WikidataAircraftService` — type metadata (manufacturer, ICAO type) from Wikidata
5. `OpenSkyMetadataService` / `OpenSkyFlightInfoService` — route/operator from OpenSky REST metadata

### Authorization Model
Permission-based, not role-based. Defined in `AppDbContext.cs` seed data:
- **AccessLevels** in ascending order: `Guest → Member → Premium → PowerUser → Admin → SuperAdmin` — each grants a default permission set
- **Per-user overrides:** explicit grants and denies (deny wins)
- **Backend:** custom `PermissionAuthorizationHandler` checks claims; policies defined in `Program.cs`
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
- `tier-decision-aggregator.ts` in `features/map/services/` decides per-aircraft which tier to render. `traffic-orchestration.service.ts` coordinates polling and cache refresh.

### Resources
Static data files in `backend/resources/` and `resources/` (copied to build output):
- `virtualNoisePoints/` — VNP definitions per airport (JSON, keyed by ICAO)
- `noise_raw.csv` — ICAO/FAA noise certification data
- `airports.dat` — OpenFlights airport database

## Configuration

Three `appsettings` files control the backend:
- `appsettings.json` — production defaults with placeholder secrets
- `appsettings.Development.json` — dev overrides (Debug logging, localhost CORS, dev JWT secret)
- `appsettings.OpenSky.json` — OpenSky API credentials (**excluded from git**; create locally for live traffic data)

Key settings that must be changed for production: `Jwt:SecretKey` (must be a long random string), `Cors:AllowedOrigins`, and external OAuth `ClientId`/`ClientSecret` entries (Google, Facebook, Twitter — only registered if `ClientId` is non-empty).

## Authorization Policies

Policies defined in `Program.cs` map to `Feature` enum values seeded in `AppDbContext.cs`:

| Policy | Permission |
|--------|------------|
| `AuthenticatedUser` | Any valid JWT |
| `AdminPanel` | `Feature.ViewAdminPanel` |
| `ManageUsers` / `ManageRoles` / `ManagePermissions` | Corresponding manage features |
| `SwitchAirport`, `UploadOverlay`, `CreateVnp`, `EditVnp`, `DeleteVnp` | Feature-specific |
| `DebugMode` | Dev diagnostics only |

## Endpoint Reference

Each file in `backend/src/Noise2Quite.Api/Endpoints/` registers routes as extension methods on `IEndpointRouteBuilder`:

- `AuthEndpoints` — login, register, token refresh, social OAuth callbacks
- `PointsEndpoints` — VNP GeoJSON, noise history, live SSE stream
- `AirportEndpoints` — airport list, switch active airport
- `TracksEndpoints` / `FlightCacheEndpoints` — live trajectory data for map display
- `AcousticEndpoints` — aircraft noise profile lookups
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
