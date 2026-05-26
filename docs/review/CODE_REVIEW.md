# Noise2Quite — Multi-Agent Code Review

> **Generated:** 2026-05-25
> **Reviewer:** Multi-agent code review (Claude Code, Opus 4.7)
> **Mode:** Sequential — 9 agents
> **Scope:** Broad sweep across backend (.NET 8 API), frontend (Angular 21), Bicep infra, and CI/CD
> **Codebase HEAD:** `eb7d292` (main)

## Active agents

1. Software Architect
2. C# / .NET Developer
3. Bug Hunter
4. QA / Tester
5. Security Expert
6. DevOps / Azure Engineer
7. Data Engineer
8. Designer (UX / API ergonomics)
9. Project Owner

## Files reviewed (selection — broad sweep, not exhaustive)

**Backend:** `Program.cs`, `AppDbContext.cs`, `TokenService.cs`, `PermissionService.cs`, `PermissionAuthorizationHandler.cs`, `AuthEndpoints.cs`, `AdminEndpoints.cs`, `PointsEndpoints.cs`, `VirtualNoiseComputerService.cs`, `NoiseHistoryService.cs`, `TrafficPollerService.cs`, `OpenSkyService.cs`, `AircraftNoiseModel.cs`, `OverlayUploadService.cs`, `appsettings*.json`
**Frontend:** `auth.service.ts`, `auth.interceptor.ts`, `permission.guard.ts`, `app.routes.ts`, `traffic-orchestration.service.ts`
**Infra/CI:** `infra/main.bicep`, `infra/parameters.json`, `.github/workflows/deploy.yml`, `backend/Dockerfile`, `.gitignore`

---

## 🚨 Critical findings (TL;DR)

| # | Finding | Severity | File / Location |
|---|---|---|---|
| C1 | **Real OpenSky credentials committed to git** in `appsettings.OpenSky.json` AND `infra/parameters.json` despite `.gitignore` entries (files already tracked before `.gitignore` was added). | 🔴 Critical | `backend/src/Noise2Quite.Api/appsettings.OpenSky.json`, `infra/parameters.json` |
| C2 | **Default JWT signing key is a placeholder string** in `appsettings.json`; if Azure App Service env vars don't override it, a public-known secret signs every production token. | 🔴 Critical | `backend/src/Noise2Quite.Api/appsettings.json:13` |
| C3 | **Refresh-token reuse is not detected** — once a token has been rotated, a second use just gets `Unauthorized` instead of revoking the entire refresh-token family (a known stolen-token indicator). | 🟠 High | `TokenService.cs:62-98` |
| C4 | **Username enumeration on login** — `userManager.AccessFailedAsync()` runs only when the password is wrong on a valid user; "user not found" returns the same `Unauthorized` *but* doesn't increment the failed-attempts counter → attackers can probe usernames without triggering lockout on real accounts. Combined with `Register()` returning distinct errors for "email exists" vs "username taken", enumeration is trivial. | 🟠 High | `AuthEndpoints.cs:46-53, 97-108` |
| C5 | **Frontend stores access + refresh tokens in `localStorage`** — fully readable by any XSS payload. Industry standard: refresh token in `HttpOnly; Secure; SameSite=Strict` cookie. | 🟠 High | `auth.service.ts:17-19, 147-149` |
| C6 | **JWT decode uses naked `atob()`** which does not handle URL-safe base64 (`-`/`_`); will throw silently and force a re-login when the JWT payload contains those characters (common). | 🟠 High | `auth.service.ts:225` |
| C7 | **No rate limiting** on `/api/auth/login`, `/api/auth/forgot-password`, `/api/auth/refresh`, `/api/auth/exchange-code`. | 🟠 High | `Program.cs` (none registered) |
| C8 | **Sync-over-async** anti-pattern (`GetAwaiter().GetResult()`) in 4 places inside `VirtualNoiseComputerService`. Under thread-pool starvation, deadlocks or stalls the 1 Hz NoiseTicker. | 🟡 Medium | `VirtualNoiseComputerService.cs:166,206,323,609` |
| C9 | **EF Core migrations auto-apply on startup** with `MigrateAsync()` — a bad migration kills the entire pod and prevents rollback in App Service F1. | 🟡 Medium | `Program.cs:402-405` |
| C10 | **`AdminEndpoints.ListUsers` materialises the entire user table** (`ToListAsync()`) before paginating in memory. SQLite gotcha workaround documented in code, but a 100k-user dataset will OOM the F1 plan. | 🟡 Medium | `AdminEndpoints.cs:84-99` |

> **First action:** Address C1 immediately — rotate the OpenSky credentials and rewrite git history (see action plan).

---

## Agent 1 — Software Architect

**Role:** Senior software architect. Analyses global design: separation of concerns, coupling, cohesion, SOLID, scalability.

**Findings:**

1. **Pipeline architecture is genuinely well-modeled.** The chain `TrafficPoller → Trajectory → Outlier → Smoother → Interpolation → Tier1Cache → Tier2Cache → VirtualNoiseComputer → NoiseHistory → NoiseTicker` is composable, each `HostedService`/`Singleton` has a single responsibility, and the cadence boundaries (15 s ingest / 4 s compute / 1 Hz publish) are documented. This is the strongest part of the codebase.

2. **`Program.cs` is doing too much (499 lines).** DI, options binding, auth setup, OAuth providers, Kestrel sizing, static-file routing, DB migration and admin seeding all live in one file. Recommend extracting to `Startup/AddAuth.cs`, `Startup/AddPipelineServices.cs`, `Startup/MapEndpoints.cs` — pattern already half-applied with `MapXEndpoints()` extensions.

3. **Singleton DI mixing with EF Core DbContext (`Scoped`).** `PermissionAuthorizationHandler` is `Singleton` but doesn't inject `AppDbContext` (it reads claims), so this is safe. However, `VirtualNoiseComputerService` is `Singleton` and resolves `NoiseHistoryService` (Singleton) — fine. The pattern is correct but fragile: adding a `Scoped` dependency to any noise-pipeline service would crash at runtime. Worth a `csharpier`/analyzer rule.

4. **Static utility coupling.** `AircraftNoiseModel`, `AircraftAcousticCalibrator`, `PhaseSelector` are all `static`. Convenient for stateless physics, but blocks unit testing with different parameter sets and makes future "v2 model selector" awkward. Consider an `IAcousticModel` interface so the calibrated/legacy modes can become DI-injected strategies.

5. **Frontend `TrafficOrchestrationService` is doing 4 things** (POST cache, GET view, push tracks, push snapshots) inside one tap. The `_postThenGet` method runs HTTP I/O, state syncing, debug logging, AND seeds the interpolation cache. Split into discrete steps with separate RxJS operators or a small state-machine for testability.

**Top concern:** Reliance on **in-process Singletons for all real-time state**. A single App Service instance is fine for F1 free; the moment you scale-out (B1+, 2 instances) every Singleton (`TrafficBufferService`, `TrajectoryStoreService`, `NoiseHistoryService`, `FootprintProfileService`, `OverlayUploadService`) diverges between instances. The system is *implicitly single-node* and that needs to be stated explicitly in `CLAUDE.md` and the architecture doc.

---

## Agent 2 — C# / .NET Developer

> **Reading previous agents' findings before proceeding.**

**Agreement / disagreement with previous:** Agree with Agent 1 on the Singleton/scale-out point. Adding to it: the in-memory state isn't only an architectural concern, it's also a correctness one — see finding 2 below.

**Findings:**

1. **Sync-over-async in `VirtualNoiseComputerService`.** Four `.GetAwaiter().GetResult()` shims at `:166, :206, :323, :609`. The class comment says they're "kept for callers that have not yet been migrated" — but the only remaining sync caller appears to be the deprecated `ComputeAndStore` path. Delete the shims; force callers to await. Sync-over-async on a thread-pool thread can stall the 1 Hz `NoiseTickerService` if the SemaphoreSlim in `OpenSkyService.TryGetTokenAsync` becomes contended.

2. **Refresh-token race condition.** `TokenService.RefreshAsync` (`:62-98`) does:
   1. Find old token by hash.
   2. Set `RevokedAt = UtcNow`.
   3. Call `CreateTokenPairAsync` which `Add`s the new `RefreshToken` and calls `SaveChangesAsync`.
   4. Re-query the new token by hash, set `stored.ReplacedByTokenId`.
   5. `SaveChangesAsync` again.
   No `IsolationLevel` / no `RowVersion` / no optimistic concurrency token on `RefreshToken`. Two concurrent calls with the same raw token can both pass step 1 (both see `IsActive=true`), both set `RevokedAt`, both create a new pair → the user ends up with two valid refresh-token chains. Add a `[ConcurrencyCheck]` or a unique partial index on `(TokenHash, RevokedAt IS NULL)`, and prefer a transactional `UPDATE … WHERE RevokedAt IS NULL` pattern.

3. **`Task.WhenAll` with `ContinueWith` swallows exceptions silently.** In `VirtualNoiseComputerService.ComputeAllAsync` (`:181-197`), every per-point task uses `.ContinueWith(t => t.IsFaulted ? ... : t.Result, TaskScheduler.Default)`. This is correct in that no exceptions escape, but `t.Result` on a faulted task throws `AggregateException` — and the surrounding code only catches `t.IsFaulted` to log. Worse, the `TaskScheduler.Default` continuation runs on the thread pool, so even an unhandled exception there will not be observed in dev. Replace with `Task.WhenAll(tasks)` + a single per-iteration `try`/`catch` per point.

4. **`OpenSkyService` mixes `Volatile.Read`, `Interlocked`, AND `volatile` field annotations** (`:32-46`). The intent (lock-free stats) is sound, but the mix is confusing. `_lastPollDetails` is `volatile` (a reference field — fine) but `_lastPollUtcTicks` uses `Interlocked.Read`. Either commit to `Volatile.Read/Write` for primitives or `Interlocked` consistently; mixing is a code-review trap.

5. **JsonStringEnumConverter registered twice** (`Program.cs:31` and `:75`). Harmless but indicates a copy-paste leftover. The second `ConfigureHttpJsonOptions` call silently re-applies converters to the same list.

**Top concern:** **Finding 2 (refresh-token race)** — it's a security bug, not just a correctness one. An attacker who steals a refresh token gets one free use before the legitimate user notices; with the race, even less. Combined with finding C3 (no family-revocation), this is a real auth weakness.

---

## Agent 3 — Bug Hunter

> **Reading previous agents' findings before proceeding.**

**Agreement / disagreement with previous:** I'll add concrete null/path-edge bugs.

**Findings:**

1. **`AuthEndpoints.cs:151` — password-reset token logged to plaintext.** `log.LogInformation("[Auth] Password reset token for {Email}: {Token}", ...)`. The comment says "in production, send via email" but the token is logged **at Information level** which Azure App Service Diagnostics persists. Any operator (or anyone with access to Log Analytics) can read it and reset any account. Either drop the log entirely or use `LogTrace`/`LogDebug` and gate on `IsDevelopment()`.

2. **`AuthEndpoints.cs:255` — index-out-of-range risk on OAuth signup.** `username = email?.Split('@')[0] ?? $"{provider}_{providerKey[..8]}"`. If `providerKey.Length < 8`, this throws. Twitter/X provider keys are usually long, but a malicious provider response with a short `providerKey` would crash the callback. Use `providerKey.Length >= 8 ? providerKey[..8] : providerKey`.

3. **`PermissionService.GetEffectivePermissionsAsync` — three round-trips to DB.** On every token issuance you query AccessLevelPermissions, UserPermissionGrants, UserPermissionDenies separately. Acceptable for a 5-user dev env, painful at scale. Use a single `Union`/`Except` query or load the user with all 3 collections in one round-trip.

4. **`PointsEndpoints.cs:171` — null aircraft list returns 200 OK with empty array.** `if (req?.Aircraft is not { Count: > 0 }) return Results.Ok(Array.Empty<...>());` — `req` itself being null is silently treated as a no-op rather than a 400. The original payload may have failed deserialisation; you'd never see it in logs.

5. **`OverlayUploadService.UploadAsync` — file path traversal mitigation is good, but the JSON cache leaks memory.** `_geoJsonCache` (`:75`) is an unbounded `Dictionary<string, string>` filled with raw JSON content (up to 5 MB each). With 100 uploads × 5 MB = 500 MB resident. No eviction policy. Free F1 plan has 1 GB RAM. Add LRU eviction or read from disk on-demand.

6. **`VirtualNoiseComputerService` — `BuildPointMetas` rebuilt on every call to `_pointMetas` getter.** The comment says "rebuilt from PointsDataService on every access" intentionally to pick up CRUD changes, but `_pointMetas` is referenced inside the per-aircraft inner loop *implicitly* through closure capture? — actually no, only at top of each Compute method. OK. But still cheap to cache for a single Compute call to avoid 2× rebuild in the same tick.

**Top concern:** **Finding 1 — password reset tokens in production logs.** Direct account-takeover vector through log access. Fix in a one-line change today.

---

## Agent 4 — QA / Tester

> **Reading previous agents' findings before proceeding.**

**Agreement / disagreement:** Agree on all. Tests exist for the auth/permission flows (`AuthorizationPolicyTests.cs`, `EndpointAuthorizationTests.cs`) which is good — but coverage of the refresh-token rotation, OAuth callback, and password-reset paths is unclear.

**Findings:**

1. **No integration test for refresh-token rotation race** (C3/Agent 2 finding 2). Add a `[Fact]` that hammers `/api/auth/refresh` 100× concurrently with the same token and asserts that exactly one new pair is issued. SQLite in-memory provider supports this.

2. **No test for the username enumeration via `Register()` (C4).** Add a `Theory` proving "email exists" and "username taken" both return *the same* `Conflict` response body to prevent regression.

3. **`SqliteDateTimeOffsetOrderingTests` already exists** — good. But there's no test for the new `IsSystemAccount` protection (`AdminEndpoints:210-211`); a SuperAdmin should not be able to delete *any* system account even by ID guessing. Add a regression test.

4. **No test that `appsettings.OpenSky.json` is excluded from publish output.** The `csproj` `Content Include="resources\**"` is broad; verify with a `dotnet publish` smoke test that no `.OpenSky.json` lands in `/app/publish/`.

5. **No test for the 1 Hz NoiseTicker under thread-pool pressure.** Combined with C8 (sync-over-async), a stress test that creates pressure on the thread pool and verifies the ticker still emits frames at ≥ 0.5 Hz would catch deadlock regressions.

**Top concern:** Test gaps around **auth flow rotation, lockout, and admin-protection** — these are the highest-impact regressions if introduced.

---

## Agent 5 — Security Expert

> **Reading previous agents' findings before proceeding.**

**Agreement / disagreement:** Strongly second C1, C2, C5, C6, C7, and Agent 3's finding 1. Adding more specific items:

**Findings:**

1. **C1 (Confirmed) — secrets committed.** `git ls-files` shows both `backend/src/Noise2Quite.Api/appsettings.OpenSky.json` and `infra/parameters.json` ARE tracked. The OpenSky `ClientSecret` and password are real values: `<REDACTED-OPENSKY-CLIENT-SECRET>`. Required actions:
   - Rotate the OpenSky credential **today**.
   - `git rm --cached` both files, commit, then BFG-Repo-Cleaner / `git filter-repo` to scrub history.
   - Recreate the GitHub repo if needed (PRs/forks may already have cloned the secrets).
   - Migrate to `dotnet user-secrets` locally and Azure Key Vault references in Bicep.

2. **C2 (Confirmed) — JWT placeholder secret.** `appsettings.json:13` contains `"CHANGE_ME_TO_A_LONG_RANDOM_SECRET_KEY_AT_LEAST_32_CHARS!!"` (52 chars, so length passes). Override via `JWT__SECRETKEY` env var in Bicep `appSettings` (currently missing — go add it). Also the dev secret `DevOnlySecretKeyForLocalDevelopment_MustBe32CharsLong!!` is the same on every dev environment; if any dev runs prod-like locally, tokens become forgeable. Use `dotnet user-secrets` for dev too.

3. **HTTPS redirect behind a TLS-terminating proxy** (`Program.cs:445` — `app.UseHttpsRedirection()`): combined with App Service's reverse proxy, this can either (a) cause redirect loops when `X-Forwarded-Proto` isn't trusted, or (b) be silently no-op'd because the request looks HTTPS to Kestrel. Add `services.Configure<ForwardedHeadersOptions>()` to trust `X-Forwarded-For` / `X-Forwarded-Proto` from the App Service load balancer.

4. **CORS + credentials.** `Program.cs:90` uses `.AllowCredentials()` but auth uses `Authorization: Bearer` from localStorage — credentials are never sent as cookies. Drop `AllowCredentials()` to reduce attack surface unless you plan to migrate to cookie-based auth (which would actually be safer — see C5).

5. **JWT validation `ClockSkew = 30s`** — good (default is 5 min, this is tighter). Verify `ValidateLifetime = true` ✓ (`Program.cs:141`).

6. **OAuth callback flow.** `AuthEndpoints.ExchangeCode` (`:311-332`) uses one-time codes — OK. But `IsUsed` is set *before* `SaveChangesAsync` runs; the same code could be exchanged twice if two requests hit the same instance simultaneously. Wrap in a serializable transaction or use a unique partial index `(Code) WHERE IsUsed = 0`.

7. **No CSP / security headers.** No `app.Use(...)` middleware sets `Content-Security-Policy`, `X-Frame-Options`, `Referrer-Policy`, or `Permissions-Policy`. `frontend/public/staticwebapp.config.json` was mentioned but not reviewed — verify SWA-side headers, and add equivalent backend headers for direct API consumers.

8. **`OverlayUploadService` MIME validation by extension only.** A `.json` file could be malicious GeoJSON triggering ReDoS in downstream renderers; `MaxJsonDepth = 64` is good, but no `MaxArrayLength` or coordinate-count cap. A 5 MB file of `[1,2]` pairs is ~250k coordinates — frontend Leaflet will choke. Add `if (validation.FeatureCount > MaxFeatures) reject;`.

9. **Static-file serving from upload dir** (`Program.cs:454-479`): only `/api/resources/images` is served (project-controlled). Overlay uploads route through `OverlayUploadService.GetGeoJsonAsync` and are returned as JSON — good, no direct static path.

**Top concern:** **C1 + C2 together** — the running production system likely uses defaults that anyone with the repo can forge tokens for and access the OpenSky paid tier under your account.

---

## Agent 6 — DevOps / Azure Engineer

> **Reading previous agents' findings before proceeding.**

**Agreement / disagreement:** Agree on C1, C2, C9. Adding deployment specifics:

**Findings:**

1. **`infra/main.bicep` hardcodes Azure region** via `resourceGroup().location` (fine), but the resource names (`noise2quite-plan`, `-api`, `-web`) are **not unique to environment**. There's no staging/dev/prod separation — one slip and a feature branch overwrites production. Add a `@param environment string` and suffix all names.

2. **No Application Insights / Log Analytics.** The Bicep declares no observability resource. Default ILogger writes to App Service "Log stream" only, which is ephemeral. Add:
   ```bicep
   resource appInsights 'Microsoft.Insights/components@2020-02-02' = {
     name: '${appName}-ai'
     ...
   }
   ```
   and wire `APPLICATIONINSIGHTS_CONNECTION_STRING` into `apiApp.siteConfig.appSettings`. With a Free tier on AI (5 GB/mo), this is still $0.

3. **No Key Vault.** Secrets are passed as `@secure()` params then stored as plain App Settings. App Settings ARE encrypted at rest, but they're visible to anyone with `Microsoft.Web/sites/config/read`. Migrate to Key Vault references: `@Microsoft.KeyVault(SecretUri=...)`.

4. **`alwaysOn: false`** on F1 is intentional and documented (F1 doesn't support it). But the keep-warm cron in `deploy.yml:24-27` is **disabled** ("POC pause"). Background services (`TrafficPoller`, `NoiseTicker`) won't run between requests. If the POC pause is over, re-enable; if not, document expected first-request latency (~30 s cold start + JIT).

5. **Dockerfile is solid** — multi-stage, non-root user, minimal final layer. One nit: no `HEALTHCHECK` instruction. Add `HEALTHCHECK CMD curl -f http://localhost:8080/health || exit 1` for container-based scenarios. The current healthCheckPath on App Service covers the SaaS deployment.

6. **CI does not run tests.** `deploy.yml` builds frontend + backend + deploys, but never runs `dotnet test` or `ng test`. A green merge does not mean tests pass. Add a `test` job that runs both before `deploy-*`. ~2 min added to pipeline.

7. **No deployment slot / staging swap.** `deploy-backend` pushes straight to production on every `main` push. For F1 plans, deployment slots aren't supported, but you can ship a `staging` App Service in a `S1` plan if you outgrow F1. At minimum, gate deploys on `workflow_dispatch` with environment approvals (you already have `environment: name: production` for frontend; same pattern for backend).

8. **`AZURE_WEBAPP_PUBLISH_PROFILE`** is a long-lived secret. Migrate to federated identity with `azure/login@v2` and OIDC — no secret rotation needed.

**Top concern:** **No tests in CI + auto-migrate on startup (C9)** = bad EF migration ships to prod, app fails to start, no rollback. Add tests to CI immediately and consider explicit migration command (`dotnet ef database update`) as a separate gated job.

---

## Agent 7 — Data Engineer

> **Reading previous agents' findings before proceeding.**

**Agreement / disagreement:** Adding pipeline-specific findings.

**Findings:**

1. **24h in-memory history is bounded** (`NoiseHistoryService` retention purge — good), but the memory estimate in the doc-comment (~130 MB for 19 VNPs × 86,400 obs × 80 bytes) assumes the ring buffer never overshoots. `Purge()` runs on every `Push`, but the **Purge cutoff uses the new frame's `CapturedAtUtc`**, not a wall clock — if a frame arrives with `CapturedAtUtc` in the future (clock skew, dead-reckoned tick), it would purge legitimate older data. Use `DateTime.UtcNow` for cutoff.

2. **Dual write paths into `NoiseHistory`** (`PushFrame` from 1 Hz ticker, `Push` from 15 s ADS-B + 1 Hz `/compute`) is documented carefully but **risks duplicates** if both the server ticker AND the client `/compute` POST fire within the same second. The deduplication logic is "newest wins" — but Lp graphs may show 2× density during the overlap. Worth a comment-line decision.

3. **`VirtualNoiseComputerService.ResolveAcousticParamsAsync` does I/O per aircraft per VNP per tick.** Even though `_metadata.Lookup` is presumably an in-memory hash lookup, the call signature is `async` and runs inside a per-aircraft loop. Document the fact that this MUST stay synchronous internally (no remote calls), or cache per-tick.

4. **`PhaseSelector` heuristics (Approach / Takeoff / Default)** are critical to Lw selection and therefore to total Lp accuracy — but the thresholds (`AltApproachMax_m`, `AltLowThreshold_m`) are constants without test coverage that I could find. Add a `Theory` over altitude × vertical-rate cases.

5. **`Lp_total = 10·log10(Σ 10^(Lp_i/10))`** is correctly implemented, but `Math.Pow(10.0, Lp/10.0)` for Lp ≥ 100 dB produces 10^10 ≈ 10 billion — close to but not at `double` precision limits. Real-world Lp values from this model rarely exceed ~85 dB so this is fine; flag as "be wary if Lw scales upward".

6. **`AircraftCsvMetadataService`** isn't reviewed but is referenced as a non-async hash lookup. If it's backed by a large CSV (the OpenSky split files in `OpenSkyAircraftCompleteDb/`), the load must happen once at startup; verify it's not file-IO on each lookup.

**Top concern:** **Finding 1 (Purge cutoff using frame timestamp)** is a subtle but real way the in-memory history can shrink unexpectedly under clock anomalies.

---

## Agent 8 — Designer (UX / API Ergonomics)

> **Reading previous agents' findings before proceeding.**

**Agreement / disagreement:** Mostly orthogonal observations on developer ergonomics.

**Findings:**

1. **`/api/points/admin/*` mixes admin and public routes under inconsistent groupings.** The public group is `/api/points` and admin lives at `/api/points/admin` — but the rest of the admin surface is at `/api/admin`. New devs will hunt for VNP CRUD under `/api/admin/points` and miss it. Either move all CRUD under `/api/admin/points/...` or add a redirect for discoverability.

2. **`PermissionRequirement` is constructed by string literal** (`new PermissionRequirement("Feature.ViewAdminPanel")`). Permission codes are duplicated in `AppDbContext.SeedData()` AND `Program.cs` policies. A single typo (`"Feature.AdminPanel"` vs `"Feature.ViewAdminPanel"`) is a silent permission lockout. Generate a `static class Permissions { public const string ViewAdminPanel = "Feature.ViewAdminPanel"; ... }` from the seed data and reference it everywhere.

3. **Endpoint naming is inconsistent.** `MapPost("noise/compute", ComputeFromVisible)` vs `MapPost("/", CreatePoint)` vs `MapPut("/{id}")` — pluralisation and verbs are mixed. `RequireAuthorization("AdminPanel")` is good; would benefit from the strongly-typed `Permissions.ViewAdminPanel` constant.

4. **`ApiService` in the frontend is referenced as "mirrors all backend endpoints" but couldn't be inspected here.** If hand-maintained, drift between FE and BE is inevitable. Generate the client from the Swagger spec already exposed at `/swagger/v1/swagger.json` via NSwag or OpenAPI Generator.

5. **`auth.service.ts` mixes signals + promises + RxJS.** The class uses `signal()` for state, `firstValueFrom` for one-shot HTTP, and rxjs implicitly through Angular's `HttpClient`. Pick one async style for HTTP per service. The current mix forces consumers to convert between forms repeatedly.

6. **`TrafficOrchestrationService._postThenGet()` is 110 lines** with nested operators, logging, and side-effects. Split into 3 stages (`postSmoothCache$`, `getView$`, `applyView()`) for readability.

**Top concern:** Permission code duplication between seed data, policies, and route data — a future "rename `ManageRoles` to `ManageAccessLevels`" refactor is 3 places to update with no compile-time linkage.

---

## Agent 9 — Project Owner

> **Reading previous agents' findings before proceeding.**

**Agreement / disagreement:** Translating to business/delivery risk.

**Findings:**

1. **The project is solid for a POC** and the architecture doc shows clear awareness of the trade-offs (F1 cost, OpenSky risk, in-memory limits). Roadmap targets July 2026 RC.

2. **Top delivery blockers** (must-fix before July RC):
   - **C1/C2 secrets** — public repo with paid OpenSky credentials is a stop-the-line item.
   - **SQLite → SQL** migration (already on roadmap for March 2026, but the date has slipped relative to current month May 2026).
   - **Tests-in-CI** — without this, ship velocity is fake velocity. Bugs land in `main`.
   - **App Insights/observability** — you cannot debug a paying user's "the noise level looks wrong" complaint with `Log stream` alone.

3. **Free vs Paid tier feature matrix** documented in `noise2quite-architecture.md` matches the seeded `AccessLevel` permissions. Good alignment between PM artefact and code.

4. **GDPR considerations** mentioned in the roadmap but not yet implemented: VNPs locate users' homes/schools — that is personal data. Need (a) consent flow at registration, (b) data-export endpoint, (c) account-deletion endpoint (the `DeleteUser` admin endpoint exists but no self-service version).

5. **Indicative-only disclaimer** is in the architecture doc but I didn't see it served in the UI footer / About page. Verify it's visible to end users to limit liability on the Acoustic accuracy disclaimer.

6. **No SLO / uptime promise** anywhere. F1 plan is "best-effort". For a paid tier, expect to upgrade to B1 (~$13/mo) at minimum + an SLO commitment to make Premium worth the price.

**Top concern:** **GDPR + audit logging gaps** combined with VNP location data is a meaningful legal risk for a Belgian-hosted product before public launch.

---

# Consolidated review

## Critical issues (production blockers)

1. **C1 — Committed credentials.** `appsettings.OpenSky.json` (real OpenSky `ClientSecret`) and `infra/parameters.json` (same value duplicated) are tracked in git. Rotate immediately; scrub git history; migrate to Key Vault + user-secrets.
2. **C2 — JWT placeholder secret in `appsettings.json`.** Make `Jwt:SecretKey` a required env var; fail-fast at startup if it equals the placeholder.
3. **Agent 3 finding 1 — Password-reset tokens logged at Information level** (`AuthEndpoints.cs:155`). Account takeover via log access.
4. **C9 — `Database.MigrateAsync()` on every startup.** Move to a one-shot migration job in CI/CD or admin command; auto-migrate is unsafe in production.
5. **No tests in CI.** A merge to `main` deploys to production with no gate.

## Important improvements (medium/long-term impact)

1. **C3/C4 — Auth hardening:** detect refresh-token reuse and revoke the whole family; rate-limit `/api/auth/*`; unify register errors to prevent enumeration; call `AccessFailedAsync` even when user not found (with timing-equivalence) to avoid timing-leak enumeration.
2. **C5/C6 — Frontend auth:** move refresh token to HttpOnly cookie; fix `atob` to handle URL-safe base64 (replace `-→+`, `_→/`, pad with `=`).
3. **C8 — Remove sync-over-async shims** in `VirtualNoiseComputerService` (4 locations).
4. **C10 — Server-side pagination** for `AdminEndpoints.ListUsers`. Even with SQLite's DateTimeOffset gotcha, you can `OrderBy(u => u.Id)` server-side and only load the visible page.
5. **Application Insights** in Bicep + structured logging (Serilog or `Microsoft.Extensions.Logging.ApplicationInsights`).
6. **Key Vault references** for all secrets in Bicep.
7. **Generate Permission constants** from `AppDbContext.SeedData()` so policies and seed data share a single source of truth.
8. **Refactor `Program.cs`** into focused extension methods (`AddIdentityAndAuth`, `AddPipelineServices`, `AddAuthorizationPolicies`).
9. **Test coverage**: refresh rotation race, register-error parity, system-account deletion protection, NoiseTicker stress.
10. **Rate limiter** (`AddRateLimiter`) on all `/api/auth/*` endpoints (fixed window: 5 req / minute per IP for login).
11. **Self-service account deletion + data export** for GDPR readiness.

## Minor suggestions (nice to have)

1. **Remove duplicate `ConfigureHttpJsonOptions` call** in `Program.cs:73-76`.
2. **Add `HEALTHCHECK` to Dockerfile.**
3. **Generate Angular client from Swagger** to eliminate FE/BE drift.
4. **Drop `AllowCredentials()`** in CORS — unused with Bearer auth.
5. **`OAUthCallback`: bounds-check `providerKey[..8]`.**
6. **`NoiseHistoryService.Purge`** — use `DateTime.UtcNow` for cutoff, not the inbound frame's timestamp.
7. **Add a `Permissions.cs` static class** mirroring the 18 seeded permissions.
8. **`OverlayUploadService._geoJsonCache`** — add LRU eviction or evict on memory pressure.

## Strengths

1. **Acoustic pipeline is clean and well-documented.** Single authoritative routine (`ComputeAircraftNoiseWithDetail`) is used by all paths including debug — exactly the right pattern for ensuring debug data matches production. Comments explain *why*, not just *what*.
2. **Cadence boundaries (15 s ingest, 4 s compute, 1 Hz publish) are intentional and documented.** The decision to NOT compute noise inside `TrafficPollerService` (with the inline 5-line explanation at line 82-87 of `TrafficPollerService.cs`) shows real engineering care.
3. **Permission model is well-designed** — grant/deny override pattern with deny-wins, level-based defaults, per-user overrides; matches enterprise IAM practice.
4. **Frontend hash-routing decision documented** with rationale (Azure SWA limitation). Plays well with constraints.
5. **Test infrastructure exists** (`AuthorizationPolicyTests`, `EndpointAuthorizationTests`, `SqliteDateTimeOffsetOrderingTests`, frontend `permission-enforcement.spec.ts`, `traffic-orchestration.spec.ts`) — solid foundation to build on.
6. **`TrafficPoller` honours OpenSky rate-limit headers** and gates outgoing requests; clean rate-limit propagation.
7. **`PathSmoother` + `OutlierFilter` + `TrajectoryInterpolation` decomposition is a textbook example of a multi-stage trajectory pipeline.**
8. **Docker image is non-root and multi-stage.**

---

## Prioritised action plan

| # | Priority | Action | Owner agent | Effort |
|---|---|---|---|---|
| 1 | 🚨 P0 — Today | Rotate the leaked OpenSky credential + Entra client (if real) | Security Expert | S |
| 2 | 🚨 P0 — Today | `git rm --cached` the secret files; `git filter-repo` history; force-push; rotate any remaining secrets | Security Expert | M |
| 3 | 🚨 P0 — Today | Remove `log.LogInformation` of password reset token in `AuthEndpoints.cs:155` | Bug Hunter | S |
| 4 | 🚨 P0 — This week | Fail-fast at startup if `Jwt:SecretKey` equals the placeholder; require env-var override; set `JWT__SECRETKEY` in Bicep `appSettings` | Security Expert | S |
| 5 | 🟠 P1 — This week | Add `dotnet test` + `ng test` jobs to `deploy.yml` before `deploy-*` jobs | DevOps | S |
| 6 | 🟠 P1 — This week | Add Application Insights to Bicep + wire `APPLICATIONINSIGHTS_CONNECTION_STRING` env var | DevOps | M |
| 7 | 🟠 P1 — This week | Add rate limiter (`AddRateLimiter` + fixed window) on `/api/auth/login`, `/refresh`, `/forgot-password`, `/exchange-code` | Security Expert | S |
| 8 | 🟠 P1 — This week | Fix JWT decode to handle URL-safe base64 (`auth.service.ts:225`) | Bug Hunter | S |
| 9 | 🟠 P1 — Two weeks | Remove 4× `GetAwaiter().GetResult()` shims in `VirtualNoiseComputerService`; force async all the way | C# Dev | M |
| 10 | 🟠 P1 — Two weeks | Implement refresh-token reuse detection + family revocation in `TokenService.RefreshAsync` | Security Expert | M |
| 11 | 🟠 P1 — Two weeks | Unify `Register()` errors and call `AccessFailedAsync` on "user not found" to close enumeration | Security Expert | S |
| 12 | 🟡 P2 — Sprint | Generate `Permissions.cs` constants from seed data; refactor policies to use them | Designer | M |
| 13 | 🟡 P2 — Sprint | Move `AdminEndpoints.ListUsers` to server-side pagination | C# Dev | M |
| 14 | 🟡 P2 — Sprint | Extract `Program.cs` into focused `Add*` / `Map*` extension methods | Architect | M |
| 15 | 🟡 P2 — Sprint | Migrate refresh token to HttpOnly cookie; access token stays in memory only | Security Expert | L |
| 16 | 🟡 P2 — Sprint | Move EF migrations out of startup into a CI/CD step | DevOps | M |
| 17 | 🟢 P3 — Next month | Add Key Vault to Bicep + migrate all secrets to KV references | DevOps | M |
| 18 | 🟢 P3 — Next month | Add tests for refresh-rotation race, register-error parity, system-account protection | QA | M |
| 19 | 🟢 P3 — Next month | Self-service account deletion + data-export endpoint for GDPR | Project Owner | L |
| 20 | 🟢 P3 — Next month | Generate Angular API client from Swagger to eliminate FE/BE drift | Designer | M |

**Effort scale:** S = < 1 hour · M = half day · L = > 1 day

---

## Out-of-scope for this review

These were not inspected because of broad-sweep scope. Worth a future deep-dive:

- `frontend/src/app/features/map/services/aircraft-interpolation.service.ts` and the surrounding rendering stack (tier decision aggregator, footprint layer)
- `Acoustics/AircraftAcousticCalibrator.cs` and `PhaseSelector` thresholds
- `Tier1InterpolatedCacheService` / `Tier2SmoothCacheService` correctness around airport switching
- Admin frontend (`features/admin/*`) — permission UX, error handling
- `frontend/public/staticwebapp.config.json` — SWA security headers, routing rules
- The full set of EF Core migrations under `Data/Migrations/`
- Localization / i18n strategy (none visible in this sweep)
