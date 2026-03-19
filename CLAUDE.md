# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Development Commands

### Backend (.NET 8)
```bash
cd backend
dotnet run --project src/Noise2Quite.Api          # API on http://localhost:5000
dotnet build                                       # Build solution
dotnet test                                        # Run all tests
dotnet test --filter "FullyQualifiedName~ClassName" # Run specific test class
dotnet test --filter "FullyQualifiedName~ClassName.MethodName" # Single test
```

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
- **Backend:** .NET 8 Minimal APIs, EF Core 8, ASP.NET Identity, SQLite (dev)
- **Frontend:** Angular 21 standalone components, Leaflet maps, MSAL Angular
- **Infra:** Azure Static Web Apps (frontend) + App Service (backend), Bicep IaC
- **CI/CD:** GitHub Actions (`.github/workflows/deploy.yml`)

### Backend Pipeline (background services)
The core data flow is a chain of background `HostedService`s registered in `Program.cs`:

1. **TrafficPollerService** (15s) → polls OpenSky API → raw positions in `TrajectoryStoreService`
2. **OutlierFilterService** → **PathSmootherService** (Gaussian + Chaikin) → cleaned trajectories
3. **TrajectoryInterpolationService** → Catmull-Rom interpolation at 4s steps → `Tier1InterpolatedCacheService`
4. **Tier2SmoothCacheService** → freeze-window smoothing for stable display
5. **VirtualNoiseComputerService** (15s) → per-VNP energetic sum: `Lp_total = 10·log₁₀(Σ 10^(Lp_i/10))` → `NoiseHistoryService` (24h in-memory ring buffer)
6. **NoiseTickerService** (1 Hz) → pushes latest snapshot to `/api/points/noise/live`

Acoustic propagation logic lives in `backend/src/Noise2Quite.Api/Acoustics/`.

### Authorization Model
Permission-based, not role-based. Defined in `AppDbContext.cs` seed data:
- **AccessLevels** (Guest → SuperAdmin) grant default permission sets
- **Per-user overrides:** explicit grants and denies (deny wins)
- **Backend:** custom `PermissionAuthorizationHandler` checks claims; policies defined in `Program.cs`
- **Frontend:** `permissionGuard` on routes, `auth.interceptor.ts` attaches JWT

### API Patterns
- Endpoints organized by feature in `backend/src/Noise2Quite.Api/Endpoints/` as extension methods (`MapAuthEndpoints`, `MapPointsEndpoints`, etc.)
- Spatial data returned as GeoJSON (`GeoJsonFeatureCollection<PointProperties>`)
- Auth flow: JWT access tokens (15 min) + refresh tokens (7 days), with optional OAuth (Google, Facebook, Twitter)
- Frontend `ApiService` (`frontend/src/app/core/services/api.service.ts`) mirrors all backend endpoints

### Frontend Structure
- **Features** (`frontend/src/app/features/`): `map/`, `auth/`, `admin/`, `account/` — lazy-loaded
- **Core** (`frontend/src/app/core/`): auth service + guards, API service, shared models
- Routes in `app.routes.ts`: `/map` (public), `/admin/*` (requires `Feature.ViewAdminPanel`), `/account` (requires login)

### Resources
Static data files in `backend/resources/` and `resources/` (copied to build output):
- `virtualNoisePoints/` — VNP definitions per airport (JSON, keyed by ICAO)
- `noise_raw.csv` — ICAO/FAA noise certification data
- `airports.dat` — OpenFlights airport database
- `planes.dat` — aircraft type dictionary

## Testing

### Backend (xUnit + FluentAssertions)
Tests in `backend/src/Noise2Quite.Api.Tests/`. Key test areas:
- Acoustic model validation, ground absorption, footprint profiles
- Trajectory smoothing, outlier filtering, interpolation
- Authorization policies and endpoint permission enforcement
- SQLite-specific regression tests (DateTime ordering)

### Frontend (Vitest)
Spec files colocated with components. Coverage includes auth enforcement, tier decision logic, traffic orchestration, admin panel.
