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

Versions of the NuGet packages: `backend/Directory.Packages.props`, never in a `.csproj`. After a change, run `dotnet restore noise2quite.sln` from the root and commit the `packages.lock.json` files with it: GitHub restores with `--locked-mode` and fails when they differ.

HTTP scratch-file for manual endpoint testing: `backend/src/Noise2Quite.Api/Noise2Quite.Api.http`.

### Frontend (Angular 21)
```bash
cd frontend
npm start              # Dev server on http://localhost:4200 (proxies /api to :5000)
npm run build:prod     # Production build
ng test                # Unit tests (Vitest)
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

**Settings of the stations.** Cone (80° by default) and `StationSettings` (microphone height, soft ground, correction, what counts as a pass) are changed in `/admin/stations` through `StationEndpoints`, for public and private stations. `POST /api/admin/stations/trial` computes a past day with other settings and saves nothing. The zone of a station (beside the runway, on the axis, far; `station-zone.ts`) is worked out from the runways unless an administrator chooses it; it changes no level and is not part of the name of a series, it only suggests settings, which are tried then saved like the others. The settings are part of the name of a noise series: past days are computed again after a change. The night agent must run a version that knows them.

**One computation, on the server.** Browsers never send positions to compute noise and never trigger a computation: they read `/api/live` as soon as each poll is ready and slide along it. A second without traffic data has no level: that is not silence.

**One track for everything.** `TrajectoryStoreService.Level` is the single reference for the map and every noise figure: `SmoothedInterpolated` (default, authoritative) → `Interpolated` (filtered) → `Raw`. Read points through `AircraftTrajectory.Airborne(level)` / `WithGround(level, …)`, never straight from `SmoothedPoints` or `ValidPoints`. Startup value: `TrajectoryStore:Level`; at runtime `PUT /api/traffic/level` (AdminPanel), kept in memory only.

Acoustic propagation logic lives in `backend/src/Noise2Quite.Api/Acoustics/`. The source level comes from the tables of the EU directive when the type has them (`AnpAircraft`), else from its noise certificate (`AircraftAcousticCalibrator`), else, for a light propeller aircraft, from the tables of a common one of its class (`AnpAircraft.ForLight`, `anp_classes.csv`).

### Airports
The code is the same for every airport; what differs is data. `AirportSheet` (position, time zone, elevation, runways, open or not) comes from `resources/airports/<ICAO>.json`, replaced by the one saved online (`AppSettings`, `airport:<ICAO>`). Stations, ground map, routes and measures are kept under the code of the airport. What is null is not known: hide what depends on it (`AirportKnows`, `airport.active().knows`), never invent it.

A request says its airport with `?airport=EBLG` (`AirportOfRequest`; none: `Airports.Default`, EBCI; not on the site: 404; not open: administrators only). `Airports.Current` is that of the running request, so two visitors never disturb each other. A background service must loop over `airports.Open` with `using (airports.Use(airport))`, otherwise it works for the default one only. **A cache or a key in memory needs the code of the airport.** Live traffic follows the default airport only.

In the browser the airport of a page never changes (`core/airport/airport-choice.ts`): another one loads the page again, so that nothing of the first stays. The interceptor adds it to every request. Pages about an airport have `resolve: { airport: airportReady }`, so `AirportService.active()` is right from the start.

**Adding an airport** (`/admin/airports`, `AirportSheetEndpoints`, `features/admin/airports/`): sheet filled in from the world list, runways and stands read in OpenStreetMap by the server (`AirportSurvey`, same rules as `scripts/update-airport-ground.py`; kept in `AppSettings`, `airport-ground:<ICAO>`, before the shipped file), stations placed on the map (`/api/points/admin?airport=`), optional elements, then what visitors will find and the opening. Every request of that page names the airport edited, not that of the page. An airport without a file in `public/aero` shows the runways of its sheet (`aero-of-sheet.ts`). A new thing that belongs to an airport gets a step or a line there (`shownOf` in `airport-draft.ts`).

**An administrator always sees which airport they work on.** Every page of `/admin` has the bar `AdminBarComponent` (alone or through `AdminPageComponent`); its `scope` says what the page is about: `page` (default, the airport of the page, changed there), `site` (the same for all airports: accounts, roles) or the code of the airport being changed. A question before something is deleted names the airport.

### Track History
`Noise2Quite.TrackAgent` (Azure Functions, 00:15, 04:30 and 10:30 UTC) saves the past of `KeptDays` (this month and the whole month before, and the UTC day before them) near each airport recorded at night (`AirportSheet.Nightly`, chosen in `/admin/airports`) in Cosmos DB. It asks the site which ones (`GET /api/airports/recorded`, public: `RecordedAirports`), with their ground map and stations, and reads the archive of a day once for all of them; an airport that fails does not stop the others. There is one journal, under the default airport; each step and request names its airport. `TrackRecorder` streams the daily archive of adsb.lol (3.5 GB, never stored): the heatmap, at its end or some days at its start, tells which aircraft came near, then only their traces are opened. That source has one repository per year, and puts 31 December in that of the next year, up to two weeks late (`ReadsbArchive.FindAsync`). Downloads can be cut without any error: `ReadsbArchive` compares sizes and resumes. A day is refused when more than a quarter of its aircraft have no trace; below that, `SnapshotTraces` rebuilds them, and the flights that an existing trace lacks, from the positions of the heatmap (10 to 30 s apart; `rebuilt`, "Estimated track" in the popup), and only those with too few positions are kept as `missing` and shown (map, and the "Tracks" row of the night console). A day whose `rebuilt` is null was saved before this existed: "Read flights again" repairs it. A day is complete only when its `day` document exists with the current `CosmosTrackStore.Version`; raise it to have every day read again. Try one day without Azure: `dotnet run --project src/Noise2Quite.TrackAgent -- record 2026-12-22 <folder>`. Code shared with the API: `Noise2Quite.Tracks`. Infrastructure: `infra/tracks.bicep`.

The API reads them with `TrackHistoryService` (`TrackHistory` section: `CosmosEndpoint`, or `Folder` for days saved by `record`; neither: 503). Days are saved in UTC and asked in airport time, so flights cut at midnight UTC are joined. An hour without snapshots is a gap, not an empty sky. `HistoryEndpoints` checks how far back a person can go: `GuestDays` (1, yesterday; one more until yesterday is saved, during the night) or to the first day of last month (`KeptDays.First`, with an account; `memberDays` in the answers is that in days, 28 to 61). On a developer's computer the database is read with the account of `az login`, which needs the Cosmos DB data reader role.

**The day that has just ended** (`QuickTraces`, `SkyWatcher`, `Looks`; only with `Tracks:AdsbLolKey`). The archive of a day comes out at about 03:30 UTC; the API of adsb.lol gives the trace of one aircraft over its last 24 hours, but not which aircraft came. So the function `LookAtTheSky` asks every 5 minutes who flies there (documents `looks|<day>`, three days; every 10 minutes it would miss some), and the run of 00:15 reads the trace of each one. The day is saved only when it is complete: no hole of more than 20 minutes between two looks, a flight for the aircraft seen near, the weather of the evening. The API refuses more than a few requests in a row: the reading waits as long as it says, about 45 minutes in all (90 at most), in the order the aircraft came, since the first ones are forgotten first. The whole trace gets its last minutes only 20 to 30 minutes after a flight: near midnight the recent trace completes it. Otherwise the archive is read at 04:30 as before, and the journal says why. Such a day has the source `api.adsb.lol` and stays as it is; "Read flights again" always reads the archive. A free key allows 1 000 requests a day from midnight UTC, enough for one circle of 250 NM (about 850 in winter): the first airport and those around it. `Tracks:AdsbLolDaily` says when a key allows more. Try it: `dotnet run --project src/Noise2Quite.TrackAgent -- look <folder>`. Never read the map of adsb.lol, only its API.

**Speeds in the air** (`FlightTrack.Air`, `TrackPoints.WriteAir`, `air` in `/api/history/tracks`): indicated and true airspeed and Mach, kept since agent 0.13 beside the points, only shown (`flight-vector.component.ts`, Position tab), never used by the noise. Null for the days saved before: `CosmosTrackStore.Version` was not raised for them. In the browser `baroAltitude` is the altitude above the sea; the one of the flight levels is `pressureFt`, known for past flights only.

**How long the past is kept.** One rule, `KeptDays` (`Noise2Quite.Tracks`), for the agent and the site: the present calendar month and the one before. Never write a number of days instead. Each document carries its end (`ttl`, `KeptDays.Until`); each night `KeepAsync` gives it to those saved with a shorter one, in the four days before they would go. What is counted over 30 days (density, forecast) stays so.

**Noise of the past days.** After the tracks, the agent computes with `NoiseRecorder` the noise of each past day (airport time) at every public station, with the code of the API (`AddPastNoise`, `PastNoiseService.ComputeStationAsync`): it references the API project. The stations come from the site too (`Tracks:SiteApi`), since those changed online are only in the database of the API. `CosmosNoiseStore` keeps, in the container of the tracks, the hours of each day (400 days) and every second of it (as long as the tracks), under the name of the series (`NoiseSeries`): a station that moves, or a new `ModelVersion`, starts another one, computed again for the days kept. The API reads them for whole days (`SavedAsync`; otherwise it computes) and for `/api/history/points/{id}/levels`, the Lden tab of Replay. Private points are never saved. Without Azure: `dotnet run --project src/Noise2Quite.TrackAgent -- noise <folder>`, then `TrackHistory:NoiseFolder`.

**One night at a station** (`GET /api/history/points/{id}/night`, `NoiseEvents`, tab Night of a station). From 23:00 to 07:00, so over two saved days; the night that has just ended is never there, since the past is saved by UTC day. For a public station only what the agent saved is read, nothing is computed; a private point has its last night only, computed here. A visitor has the hour before their first day for it, here only. A time without data ends a calm, and a calm is "without aircraft", never silence. Next steps: `docs/plan/NIGHT_PLAN.md`.

**Flight density** (`GET /api/history/density?days=1|7|30`, for everybody; `FlightDensity.cs`). `FlightDensityDailyService` counts each past day once from what the agent saved (`DensityDays`, 30 days, 5 days at each look): how many flights passed within 500 m of each square of 400 m of the Mercator projection, under 10 000 ft, the whole day and the night (23:00 to 07:00). Days with less than 90 % of traffic data are left out. It tells no flight apart, so it does not follow `GuestDays`. Another rule or size: raise `DensityGrid.Version`, the days are counted again. In the browser `density-layer.ts` makes the picture (same scale for day and night) and `density-window` shows it; the dark map under it is only lent (`BasemapService.lend`), never saved.

**Official noise zones** (View > On the map, for everybody, and in the window of an address). `noise-zones.ts` draws `frontend/public/noise-zones/<icao>.json`, made by `scripts/update-noise-zones.py`: noise exposure plan (PEB, revised every three years: run the script again) and long-term plan (PDLT) of Charleroi and Liège; for Brussels, which has no such plan, the Lden contours of a past year and the three zones of the order of 1999, never called a PEB; for Nice, the French PEB of 2005 (`pebfr`), which has other levels, limits what is built and gives no help: none of the Walloon texts apply to it. An airport with a new file goes in `NOISE_ZONE_AIRPORTS`. In a set no zone covers another one. The zone of an address is found in the browser. The source and its licence stay named on the map. They are the zones of the authorities: nothing of our own levels goes in them.

**"Which aircraft was that?"** (`/which-aircraft`, `POST /api/history/place/aircraft` and `/day`, `Feature.IdentifyAircraft`, from Premium). `Approach.Of` gives where a flight was the nearest to a place, `PastNoiseService.PlacePassesAsync` the pass of each flight there. The place is an address where somebody lives: it goes in the body, never in the address of a request (logs), and is saved nowhere. The count of a day is geometry only, without noise (processor time of the F1 tier); the browser adds the days up (`sky-count.ts`).

**Report of an address** (`POST /api/history/place/report`, `AddressReportService`, `address-report.component.ts`), for everybody, without an account. The window of an address found by the search gives the last day saved whole (guests: yesterday): aircraft overhead (`PlaceSettings`), and the noise of a station placed there (`PastNoiseService.PlaceDayAsync`), only in dB(A), never as a mark of our own. The browser makes the PDF with what it already has (`make-report.ts`, the report of a station with `overhead`). Airport: that of the page within 25 km, else the nearest one open; further, some aircraft heard are not recorded. The place is in the body, rounded to 10 m, kept a few hours in memory only. It costs processor time: 20 addresses per client and hour (`RateLimiting:AddressReport`), and 15 minutes of computation per UTC day for all (`AddressReport:MinutesPerDay`, then 503). `EachSecond` leaves out the aircraft out of reach of the places asked: the result must stay the same.

**An aircraft seen from an address** (`AddressAircraftComponent`, in the window of an address). The aircraft is the one selected or pinned (`MapSceneService.selected` / `pinned`), or the flight chosen in Tracks, at its closest. Distance, height and angle are worked out in the browser (`sightOf`, `distance.ts`), above the ground that the server gives; the level comes from `POST /api/history/place/flight` (`PastNoiseService.FlightAtAsync`): one question per flight, every second of this flight alone, the place in the body. Nothing of it in Live, where only the distance on the ground is shown. `SkyDomeComponent` draws the pass on the sky of the address (`sky-pass.ts`: the track of the map seen from there; the dome gives directions, not distances), in the light of that hour, on one canvas; the curve below is a slider that moves the replay, or the moment shown in Tracks. The popup of an address is added beside the one of the map (`addTo`, not `openOn`), so that both stay. The ruler (`ruler.ts`, `ruler-window`) takes the clicks before Leaflet does.

**Noise forecast** (`/forecast`, `GET /api/forecast`, `Feature.ViewNoiseForecast`, from Premium; `Forecast/`). `ForecastDailyService`, on the site, reads each past day once from what the agent saved (`DayTraffic`: movements by runway direction, wind, passes by station; table `ForecastDays`, 400 days) and every quarter of an hour makes the forecast of today and tomorrow. `RunwayChoice` learns the runway direction from the wind of the METARs, `Taf` gives the wind expected (aviationweather.gov, 24 to 30 h ahead), `Forecaster` puts the usual traffic on it. The forecast of a day is frozen when that day begins, and shown later beside what was heard: never rewrite it. Blocks of three hours, because hour by hour it was right only one time in two. The wind hardly changes how many aircraft a station hears, but whether they take off or land. Without live traffic: it does not need `Live:Enabled`.

**Settings of these two functions.** `ForecastSettings` and `PlaceSettings` implement `IKnobs` (limits and step of each number) and are kept in `AppSettings` by `SettingStore`. `/admin/forecast` and `/admin/which-aircraft` (`features/admin/shared/setting-lab.ts`) try a change on past days before it is saved: `FeatureSettingEndpoints`, read with `AdminPanel`, saved with `ManagePublicVnp`. `ForecastTrial` makes the past forecasts again from the database only; those told before their day are never rewritten, those made afterwards are when the settings change. A trial of "which aircraft" is made at a public station only, never at an address. A new number needs its text in `FORECAST_KNOBS` or `PLACE_KNOBS`. On the map both are windows of the menu Explore (`forecast-window`, `which-aircraft-window`); the pages show the same component.

**Console of the night runs** (`/admin/nights`, `/api/admin/nights`). `NightRunner` is one run of the agent: flights, noise, then `NoiseLinks` (which types, airlines and hours make the noise, one document per day). `RunLog` writes its journal every few seconds in the container of the tracks (`CosmosRunStore`, 90 days); a run silent for 5 minutes was cut. An administrator chooses days and stations in the matrix (`Choice`: columns × rows, null for all; `RunRequest.PointIds` and `Days`, the latter only when the days do not follow one another) and asks for a run by a document in the container `requests`, the only one that the site may write in; it wakes up the function `RunRequests`. One run at a time; seen with `AdminPanel`, asked with `ManagePublicVnp`. The containers `requests` and `leases` must exist before the agent is published: deploy `infra/tracks.bicep`, then the agent, then the right of `infra/main.bicep`. Without Azure: the API with `TrackHistory:NoiseFolder`, and `dotnet run --project src/Noise2Quite.TrackAgent -- watch <folder>`, which never writes in the database. A day without its flights says why (`NightLack`, read in the last journals): ⏳ not published yet by adsb.lol, ⚠ failed or not read on our side. Completeness of the weather: `PastWeather.HalfHours` gives one sign per half hour of each day (EBCI sends a METAR every 30 minutes); it is apart from the completion of the noise. The same page makes the PDF report of all the stations (`features/admin/report/`): `AirportReportService` gives one day at a time from what is saved, the browser adds them up and writes it with the pages, formulas and references of the report of one station (`features/map/report/`).

**Past flights** (`/api/history`). `PastTrafficService` adds to each arrival and departure what the receivers do not hear, from and to a stand (`FlightEndEstimator`, on the map of `resources/ground/<ICAO>.json`, rebuilt with `scripts/update-airport-ground.py`; the stand and exit are assumed). The noise uses the positions as received plus these ends. Smoothing is only for the eyes: `smooth-track.ts` in the browser, switched by `TrackHistoryService.smooth` in Replay and Tracks. Never send a smoothed position to a noise computation.

### Aircraft Enrichment Pipeline
Each tracked aircraft is enriched from multiple sources, merged in `AircraftEnrichmentService`:
1. `NoiseDataService.ForAircraft` — certified noise levels from the ICAO designator, through the explicit table in `CertifiedTypes` (no name guessing)
2. `AircraftRegistryService` — type, airline and registration from the OpenSky database, completed with the newer Mictronics one (`resources/aircraft-registry.zip`, one entry per address prefix, read on demand; rebuilt with `scripts/update-aircraft-registry.py`); the types `AircraftTypeFinder` gets from adsb.lol for the aircraft still missing are kept in the `LearnedAircraft` table for six months (`LearnedAircraftStore`)
3. `PlanespottersService` — live photo fetch (external API)
4. `FlightRouteService` — origin and destination: usual route of the callsign (`RouteTableService`, `resources/routes.csv.gz`, refreshed with `scripts/update-routes.py`) only when `RouteCheck` finds that the track agrees; otherwise `OpenSkyFlightInfoService` (30 credits per flight)

### Authorization Model
Permission-based, not role-based. Defined in `AppDbContext.cs` seed data:
- **AccessLevels** in ascending order: `Guest → Member → Premium → PowerUser → Admin → SuperAdmin` — each grants a default permission set
- **Per-user overrides:** explicit grants and denies (deny wins)
- **Backend:** custom `PermissionAuthorizationHandler` checks claims; policies defined in `Program.cs`
- **Hierarchy:** every route of `AdminEndpoints` that changes something asks `AdminGuard` first — nobody acts on an account or level above their own, gives a permission they lack, or removes the last active super administrator — and calls `guard.Done(...)`, which writes the audit log (`Noise2Quite.Audit`, where sign-ins and their refusals are too). The accounts are read with `ManageUsers`, not with the admin panel alone
- **Frontend:** `permissionGuard` on routes, `auth.interceptor.ts` attaches JWT
- **Routes flown:** the published routes may not be handed out. `Feature.CheckAirportRoutes` (from Premium) opens nothing alone: `RouteProofService.GrantedAsync` also asks that the account handed in the official charts listed by an administrator (`/admin/charts`), each recognised by its SHA-256; only a receipt is kept (`RouteProof`), never the file. Accounts with `Feature.ViewAirportProcedures` hand in nothing. The fingerprints and addresses live in AppSettings (`route-documents:<ICAO>`), not in the repository
- **Check of the routes flown** (`Corridors/`): `RouteConformance.Check` gives each published route a corridor (`CorridorSettings`, section `RouteCorridors`) and follows a flight inside the nearest one — departures from the runway end up to 5 000 ft, landings backwards from the threshold over the last 6 NM. Verdicts: followed, deviated (a fact, never a fault), not assessable, no route. A flight is compared only with the routes of the runway it left or landed on (`RunwayUsed`), since those of a parallel runway look alike. Aircraft under 10 t are not compared (`AircraftWeight`: weight of the certificate, else lists of types, else the size; an unknown aircraft is compared), only counted (`light`; null in a day kept before this rule). Each flight is first given a route (`RouteAssignment`: the one whose corridor holds the largest share of its miles, over the first 30 NM of a departure or the last 6 NM of a landing, the nearest axis deciding between equals; with a confidence and the routes that look the same that far). Every mile flown counts, also behind the runway or past the end of a route. Under `AssignMinShare` (30 %) it is compared with none. Nothing is stored: `GET /api/history/route-check` computes a period from the archive, for the accounts `RouteProofService` lets in. Those accounts proved that they hold the official charts: `GET /api/history/route-check/corridors` gives them the corridor of each departure route and approach (layers "Departure corridors" and "Approach corridors"; volumes in the 3D view, `CorridorVolumes`); named points and arrival routes stay with `Feature.ViewAirportProcedures`. **Daily route check** (`RouteCheckDailyService`, on the site because the routes are loaded here only): every 15 minutes it judges the past days whose flights are saved and keeps them in `RouteCheckDays` (`RouteCheckArchive`, 400 days). A period made of whole kept days, and a flight without its positions, are read from there (`fresh=true` computes again); each stay outside a corridor carries where the flight went through its limit (`Crossing`: entry, exit), drawn in the tracks of a day (`deviation-points.ts`); a later change of routes or of `CorridorSettings` does not rewrite a kept day (its fingerprint differs: "older rules") until an administrator asks, in Night runs → Routes (`/api/admin/nights/route-check`). On the site `RouteAccessService.granted` says whether the account has the proof: the corridors, the block in the aircraft window and the filters by route and verdict of the tracks of a day (`TrackHistoryService`) all depend on it. Shown in the admin tab "Route check" and, for a past flight, in the aircraft window (`DetectedRouteComponent`)
- **Return over land** (`Corridors/LandReturn.cs`; off unless chosen in `/admin/airports`, step Optional: `LandReturnRules` reads `AppSettings`, `land-return:<ICAO>`, before the shipped `resources/land-return/<ICAO>.json`, Nice only): a departure that flew 2 NM or more over the sea must be at `minFt` (6 000 ft, as the AIP of France asks in AD 2.21) or higher where it comes back over the mainland. The altitude compared is the pressure altitude (flight level), the one above the sea only without it. It is apart from the verdict on the route, and given also for flights without a route and rebuilt tracks; not for aircraft under 10 t. Without a rule, or turned off, nothing is computed or shown. The rule is part of the fingerprint of the kept days of that airport only. Nothing in the code names an airport: `Coast` makes the land of any other one from the coastline of OpenStreetMap, 50 km around it. In Tracks each return is a point on the coast (`land-return.ts`, `TrackHistoryService.returns`). `LandReturnReportComponent`, in the route check page, makes the PDF of a period: it reads one day at a time, and again with `fresh=true` a day kept with other rules, which may not know this one; a day that could not be read is named, never counted as a day without low returns. `returnMethod` in `land-return-report-pdf.ts` describes `LandReturn.cs`: **change it with it**
- **Passwords and guessing:** `PasswordRules` asks for 12 characters and refuses those easy to guess (checked when chosen, never at sign-in). `SignInThrottle` counts the failures per account and address (5 in 15 minutes), at sign-in and at the change of password: an account is never locked for its owner. Its limit for all unknown addresses together is 50
- **Rights withdrawn:** `SessionCheck` refuses an access token that carries a permission its account no longer has; the browser then renews it. Whatever changes the rights of an account or level calls `SessionCheck.Forget`
- **`AccountStatus`** enum controls lifecycle: `Pending → Active → Disabled → Locked`

### API Patterns
- Endpoints organized by feature in `backend/src/Noise2Quite.Api/Endpoints/` as extension methods (`MapAuthEndpoints`, `MapPointsEndpoints`, etc.)
- Spatial data returned as GeoJSON (`GeoJsonFeatureCollection<PointProperties>`)
- Auth flow: JWT access tokens (15 min) + refresh tokens, for a session that ends 12 hours after the sign-in whatever its use (`Jwt:SessionHours`; the privacy page says it too), with optional OAuth (Google, Facebook, Twitter)
- Second step (`TwoFactor`, `/api/user/two-factor`): code of an application (TOTP) or recovery code, after the password and after an external login. `login` and `exchange-code` then give a ticket of 5 minutes instead of tokens, for `POST /api/auth/two-factor`. An account with `ViewAdminPanel` and no second step gets none of `PermissionCodes.Administration` (`TwoFactor:RequiredForAdministrators`, off in Development); `PermissionService.GetHeldPermissionsAsync` gives what it was given, `GetEffectivePermissionsAsync` what it can use
- Deletion of an account, by its owner (`POST /api/user/delete`, password or address asked) or by an administrator: `AccountRemoval`. The privacy page (`features/privacy/`, four languages) says what is kept, where and how long: **change it with the code**
- Google, Facebook, X: `GET /api/auth/providers` says which are configured, the site shows only their buttons (`social-buttons.component.ts`, logos not to be changed). The browser keeps a secret and sends its digest (`challenge`); the code that comes back works only with that secret. No address, no account
- Sessions: whatever changes a password, or an account status, saves a new security stamp, then calls `TokenService.RevokeAllAsync` / `SessionCheck.Forget`: access tokens carry its mark and are refused at once. Refresh tokens rotate; the browser tabs share one (`auth.service.ts`). They stay in `localStorage`: site and API are on different domains, where a cookie would be a third-party one, blocked by some browsers
- Frontend `ApiService` (`frontend/src/app/core/services/api.service.ts`) mirrors all backend endpoints

### Frontend Structure
- **Features** (`frontend/src/app/features/`): `map/`, `auth/`, `admin/`, `account/` — lazy-loaded
- **Core** (`frontend/src/app/core/`): auth service + guards, API service, shared models
- Routes in `app.routes.ts`: `/` (public welcome page with the choice of the airport, `features/welcome/`), `/guide/:page` (public guide in five pages with interactive drawings, `features/guide/`; its texts and those of the welcome page are in `guide/text-<language>.ts`, loaded apart from the map), `/docs/:chapter` (public reference documentation), `/map` (public), `/admin/*` (requires `Feature.ViewAdminPanel`; `/admin/analysis` puts the measured level of a meter and the computed level of its virtual station `VNT<number>` on one time axis, from `GET /api/admin/measures/stations/{n}/hours/{h}` and `GET /api/history/points/{id}/noise`, whose passes start and end where the aircraft enters and leaves the listening cone), `/account` (requires login)

### 3D map (`features/map/three-d/`)
Same aircraft, moment and levels as the flat map: both read `MapSceneService`. MapLibre draws the landscape, Three.js (`scene-3d.ts`) what moves, in one WebGL picture. Loaded with `@defer` on the first click. Addresses of the pictures: `basemap-3d.ts`, each also in `connect-src` of `staticwebapp.config.json`. The MapLibre worker is copied from the package (`angular.json`), as the policy allows no blob script. No noise is computed there. Light: real position of the sun (`sun.ts`); clouds, fog and rain: recorded METAR (`weather-3d.ts`). In Tracks mode it shows the whole day (`whole-day.ts`). 737 and A320 families: models of `public/aircraft` (`airliners.ts`), others: `aircraft-model.ts`. Colours of the airline from the callsign, no logo (`liveries.ts`).

### Frontend Traffic Tier System
The map uses two tiers of aircraft position data:
- **Tier 1** (`Tier1InterpolatedCacheService`) — finely interpolated (4s Catmull-Rom) positions; used when fresh
- **Tier 2** (`Tier2SmoothCacheService`) — freeze-window smoothed snapshot; used when Tier 1 is stale or frozen
- `tier-decision-aggregator.ts` in `features/map/services/` explains per aircraft which tier is rendered (debug panel). `traffic-orchestration.service.ts` is the only reader of `/api/live` (paused while the page is hidden); `noise-tick.service.ts` picks the second shown from its noise timeline.

### Tracks Mode
`#/map?mode=tracks&day=2026-12-22` shows every flight of a past period instead of the live traffic, which is stopped meanwhile (`MapComponent.mode`). `TrackHistoryService` holds the period, the filters and the selected flight; `TrackBundleLayer` draws the lines on one canvas and finds the flights under the mouse; `TrackBundleComponent` is the panel, the list and the popups. `AircraftPopupComponent` with a `passage` hides what depends on a position. 

### Replay Mode
`#/map?mode=replay&t=2026-12-22T12:34&speed=1` plays the same recorded flights again. `ReplayService` holds the time shown (play, speed, jumps) and places each aircraft on its recorded points (`stateAt`); the animation loop of `MapComponent` uses these states instead of those of `AircraftInterpolationService`, so the live pipeline is not involved. `ReplayBarComponent` is the bar and its slider; `PeriodPickerComponent` is shared with the tracks. Altitudes (`seaLevelM`) are corrected by `AltitudeService.OfPast` with the weather of that time.

`PastTrafficService` prepares the recorded flights for the map and for the noise, so both use the same positions. Arrivals are lost about 180 m above the runway: it adds the missing part down to the ground (`before` / `after` in `/api/history/tracks`, "Estimated" in the popup). The takeoff roll is unknown and not added. `PastNoiseService` runs these positions through `VirtualNoiseComputerService.Compute` with the weather of that time (`PastWeather`, from the saved METARs) and the stations of today. `ReplayNoiseService` loads the result 10 minutes at a time, in advance according to the speed, and hands it to `NoiseTickService`. `GET /api/history/flight/noise` gives the stations that one flight made react (Noise tab of the popup), with the same pass detection as the stations. In Tracks the stations stay plain dots.

For both modes, the route comes from `/api/history/route`, checked with the recorded track, never from OpenSky. Days and hours are those of the airport (`airport-time.ts`), not of the browser.

### Order of what is drawn
One list for the layers inside the map, `PANES` in `features/map/services/map-panes.ts` (make a pane with `paneOf`, never with a number of its own), and one for what is over the map, the `--z-…` variables in `styles.scss`. Surfaces are behind lines, lines behind signs, and text is in front. `map-panes.spec.ts` refuses a number written elsewhere.

### Floating windows
Every window over the map can be moved: `appDraggable=".its-header"` on its element (`features/map/services/draggable.ts`). Map popups get it on `popupopen`. Past days show their own METAR, decoded by `PastWeather.Observe`, at the time of the replay or at `TrackHistoryService.weatherAt` for the tracks.

`shieldWindows(map)` (`window-shield.ts`) keeps the mouse actions made in a window over the map (wheel, drag, click, double click) away from the map: a new window placed in the map container needs nothing more.

### Languages
The English text is the key (`tr`, pipe `t`, `core/i18n/i18n.ts`); French, Dutch and German are in `core/i18n/{fr,nl,de}.ts` for the site and `features/admin/i18n/{fr,nl,de}.ts` for the administration, loaded with its pages only (`loadAdminTexts`). A sentence of the server or of the agent shown to an administrator (refusal, name of a permission, line of a journal) goes in `SERVER_TEXTS` (`features/admin/shared/server-texts.ts`) and is shown through `fromServer`. Figures are written with `figure`, `tenth` or the pipe `number`, dates with `locale()`, never `toFixed` alone. `i18n.spec.ts` fails for a missing or unused text, and for a word of an admin page that does not go through `t`. The release notes of the site stay in English.

### Noise points: public and private
- The public points come from `resources/virtualNoisePoints/`; what is changed or added online is in the database (`NoisePoints`), over the file, because a deployment replaces the file.
- A point added online is private: `OwnerId`, never sent to anybody. `PointsDataService.GetAllRaw()` holds everybody's points and is for the computation only. **An answer uses `VisibleTo(user.Id())` / `Find(id, user.Id())`**, and a private point of somebody else is a 404, also for an administrator.
- Without `Feature.KeepVnp` (free accounts) it is temporary: deleted at sign-out (`/api/auth/revoke`), or one hour after the last token refresh.
- At most 2 per person by default, changed in the admin panel (`AppSettings`, `PUT /api/admin/private-points`).

### Past flights and noise report
- `track-selection.service.ts` (`features/map/services/`) holds what isolates flights in Tracks: criteria, zones drawn with `zone-draw.ts`, flights kept by hand. `TrackHistoryService.shown` applies it.
- `features/map/report/` makes the PDF of a station in the browser (`jspdf`, loaded on demand). `EQUATIONS` and the text of `noise-report-pdf.ts` describe the server's model: **change them with it**.

### Versions and release notes
Every change that users or administrators notice gets a line in the release notes, with a new version (`x.y.z-alpha` for now):
- **Site:** `frontend/src/app/core/releases/site-releases.ts` and `package.json` (+ lock). Shown to everybody: "alpha" button in the top bar, or View > What's new.
- **Night agent:** `frontend/src/app/features/admin/nights/agent-releases.ts` and `<Version>` in `Noise2Quite.TrackAgent.csproj`. Shown in Admin > Night runs > Agent, with the version that really runs: each run writes it in its journal (`NightRun.Agent`).

`releases.spec.ts` fails when they differ. GitHub deploys the site and the API, not the agent.

### Resources
Static data files in `backend/resources/` and `resources/` (copied to build output):
- `virtualNoisePoints/` — VNP definitions per airport (JSON, keyed by ICAO). Numbers: `VNT0xx` Brussels, `VNT1xx` Charleroi, `VNT2xx` Liège. Those of Charleroi and Liège stand less than 100 m from the official meter with the same last two digits (`stationAt`). A new number or place starts another noise series; to rename one, move its row in `NoisePoints` too (migration `VirtualNoiseTerminals`)
- `noise_raw.csv` — ICAO/FAA noise certification data, for the types without a noise table
- `backend/src/Noise2Quite.Api/Acoustics/Anp/*.csv` — thrust and noise tables of Directive (EU) 2015/996 for 66 types and two generic light aircraft (embedded, see its README)
- `airports.dat` — OpenFlights airport database

## Configuration

Three `appsettings` files control the backend:
- `appsettings.json` — production defaults with placeholder secrets
- `appsettings.Development.json` — dev overrides (Debug logging, localhost CORS, dev JWT secret)
- `appsettings.OpenSky.json` — OpenSky API credentials (**excluded from git**; create locally for live traffic data)

Key settings that must be changed for production: `Jwt:SecretKey` (must be a long random string), `Cors:AllowedOrigins`, `AllowedHosts` (local names only by default), `ExternalAuth:FrontendBaseUrl` (target of the sign-in redirects), and external OAuth `ClientId`/`ClientSecret` entries (Google, Facebook, Twitter — only registered if `ClientId` is non-empty).

**Live mode** is off in production and on in development. Two settings go together: `Live:Enabled` (`appsettings.json`; false = `TrafficPollerService` does not start, no OpenSky credit is spent) and `live` in `frontend/src/environments/` (false = no Live button, the map opens on the replay).

Password reset links are sent through any SMTP service (`Email` section: `Host`, `Username`, `Password`, `From`). Without `Email:Host` they are off: both reset routes answer 503. The token is never shown nor logged.

## Rate Limits

Per client address and per minute (`RateLimiting` section, defaults in `RateLimitSettings`): 600 overall, 120 on expensive routes (`RateLimits.Expensive`), 10 on login and change of password, 20 per hour for the report of an address, 5 on registration and password reset. Behind a proxy, `ReverseProxy:TrustedNetworks` must name it, otherwise all visitors share one counter; `X-Forwarded-*` is ignored from anyone else.

## Authorization Policies

A route that declares nothing requires a login (fallback policy). A public route says `.AllowAnonymous()` on the route itself — never on a group that also holds protected routes, where it would win over their policy — and is listed in `RouteAccessTests`.

Policies defined in `Program.cs` map to `Feature` enum values seeded in `AppDbContext.cs`:

| Policy | Permission |
|--------|------------|
| `AuthenticatedUser` | Any valid JWT |
| `AdminPanel` | `Feature.ViewAdminPanel` |
| `ManageUsers` / `ManageRoles` / `ManagePermissions` | Corresponding manage features |
| `UploadOverlay` | Feature-specific |
| `SwitchAirport` | "Manage Airports": add, change, open and delete the airports of the site |
| `CreateVnp`, `EditVnp`, `DeleteVnp` | Feature-specific, for the person's own points only |
| `Feature.KeepVnp` (no policy) | Points stay after the session |
| `ManagePublicVnp` | Points that everybody sees, and the number of private points per person |
| `DebugMode` | `/api/debug/*`, `/api/noise/*`, `POST /api/points/noise/debug` |

**Airport layers.** Runways, radio beacons and airspace are a public file of the site (`frontend/public/aero/<icao>.json`). A route published for two parallel runways has `runway: "04L/R"` (`runwaysOf`, `serves`). Named points, SID, STAR and approaches come from the national AIP, whose publisher restricts their redistribution: they are **never committed**. An administrator loads them (Admin → Airports, step Optional: `PUT /api/airports/{icao}/procedures`, kept in `AppSettings`; refused when its departures start elsewhere), and `GET` sends them only to accounts with `Feature.ViewAirportProcedures` (PowerUser and above), checked in the database at each request.

**Measured levels.** The levels of the real sound level meters of the airport are the reference of the validation (`MeasureStore`, table `MeasureHours`: one row per meter and hour, 3 600 values). The server never listens to the feed of the operator: collectors outside it do, and push lines `station,unixSeconds,dB,code` to `POST /api/measures/{icao}` with the header `X-Collector-Key`. An administrator makes that key in Admin → Measures; only its hash is kept. A second already known is left as it is, so collectors may overlap. Measures are kept during campaigns only: an administrator gives the stop time in the same tab (`PUT /api/admin/measures/campaign`, local time of the airport), may change it while the campaign runs, and starts another one later; until a first stop time is given everything is kept. Collectors ask `GET /api/measures/{icao}/campaign` with the key and stop listening when none runs. Nothing of it goes to visitors: `/api/admin/measures/*` is `AdminPanel`. The collectors and the address of the feed are not in this repository.

## Endpoint Reference

Each file in `backend/src/Noise2Quite.Api/Endpoints/` registers routes as extension methods on `IEndpointRouteBuilder`:

- `AuthEndpoints` — login, register, token refresh, social OAuth callbacks
- `PointsEndpoints` — VNP GeoJSON, noise history, add/change/delete points
- `AirportEndpoints` — airports of the site, the one of the request, search in the world list, loaded routes
- `AirportSheetEndpoints` — the assistant that adds an airport (`/api/admin/airports`)
- `TracksEndpoints` — live trajectory data for map display
- `AcousticEndpoints` — noise computations on demand, `DebugMode` only
- `OverlayEndpoints` — map image overlay upload (200 MB limit)
- `RouteProofEndpoints` — charts an account hands in (`/api/user/route-proof`) and those asked for (`/api/admin/route-documents`)
- `MetarEndpoints` — weather data proxy
- `AdminEndpoints` — user/role/permission management
- `ForecastEndpoints` — how busy each public station should be, from Premium
- `PlaceEndpoints` — the aircraft seen and heard from an address, from Premium
- `HistoryEndpoints` — past days, their tracks and the route of one past flight, limited by account
- `NightEndpoints` — console of the night runs, and requests to the agent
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

- **Nothing is written next to the program:** online, the API runs from a read-only package (`WEBSITE_RUN_FROM_PACKAGE`). Accounts and uploads are in `/home/data`; `AccountsBackupService` copies the database every day to a private container (`docs/DEPLOY.md`, "Restore a copy"). `/health` gives the deployed commit in `X-App-Version`, and `scripts/check-deployment.sh` fails the deployment when the new one does not answer.
- **Content security policy:** `frontend/public/staticwebapp.config.json` lists every outside address the site may reach (`connect-src`). A new base map or service must be added there, or the browser blocks it online while it works with `ng serve`, which does not send the policy. No script or `onerror="…"` in the pages. `security-policy.spec.ts` checks this.
- **SQLite DateTime ordering:** SQLite stores `DateTimeOffset` as text; ordering by it requires special handling. See `SqliteDateTimeOffsetOrderingTests` for the regression test covering this.
- **In-memory state:** All trajectory caches and the 24h noise history ring buffer (`NoiseHistoryService`) are in-memory only — restarting the backend clears all live data. There is no persistence for real-time pipeline state.
- **Frontend hash routing:** The Angular app uses `withHashLocation()` required by Azure Static Web Apps (which can't rewrite all paths to `index.html`). This means URLs look like `/#/map` in production.
- **F1 App Service cold starts:** The free tier has no "Always On". The CI/CD workflow includes a keep-warm ping cron job; background services may have a delayed first run after a cold start.
- **`appsettings.OpenSky.json` missing:** Without this file, `TrafficPollerService` will log errors on every 15s poll but the app continues to run with no live traffic data.
