# Noise2Quite — Technical Architecture & Roadmap

> **Document type:** Architecture overview / internal reference  
> **Audience:** Engineering, product, and contributors  
> **Status:** Living document — March 2026

---

## 1. Macro Infrastructure

### Overview

Noise2Quite is a resident-oriented web platform that ingests live ADS-B aircraft traffic, applies an indicative acoustic propagation model, and surfaces noise footprints and virtual noise station data to end-users via a browser map.

The platform is composed of six major building blocks:

| Block | Technology | Responsibility |
|---|---|---|
| **Angular SPA** | Angular, Leaflet-style map | UI, map rendering, footprint overlay, virtual noise points |
| **.NET 10 API** | ASP.NET Minimal API, C# | Business logic, acoustic engine, auth, proxying ADS-B |
| **Data Ingestion** | `BackgroundService` workers (in-process) | Poll OpenSky, fetch METAR weather, compute noise ticks |
| **Database** | SQLite (dev) → Azure SQL / PostgreSQL (prod target) | Users, tiers, saved VNPs, audit, configuration |
| **In-Memory Cache** | `ConcurrentDictionary` + circular buffers | Trajectory smoothing, footprint profiles, 24h noise history |
| **Identity & Auth** | ASP.NET Identity + JWT + Refresh Tokens + Entra External ID | Registration, login, social auth, tier enforcement |

> **Hosting assumption (current):** Azure App Service (Linux, F1 Free) for the API + Azure Static Web Apps (Free tier) for the Angular SPA. This is a zero-cost starting point with known trade-offs (see risks below).

---

### Data Path — End-to-End Mermaid Diagram

```mermaid
flowchart TD
    subgraph External["External Data Sources"]
        OSK["OpenSky Network\n(ADS-B states API)"]
        METAR["aviationweather.gov\n(METAR)"]
    end

    subgraph Backend[".NET 10 API (Azure App Service)"]
        direction TB
        POLL["TrafficPollerService\n(every ≥15 s)"]
        METARSVC["MetarService\n(every N min)"]
        TRAJ["Trajectory Pipeline\n(outlier filter → interpolation\n→ Gaussian+Chaikin smoothing)"]
        BUFFER["TrafficBufferService\n(live + delayed snapshots)"]
        FP["FootprintProfileService\n(altitude-bucketed profile cache)"]
        VNPC["VirtualNoiseComputerService\n(15s compute cycle)"]
        TICKER["NoiseTickerService\n(1 Hz live push)"]
        HIST["NoiseHistoryService\n(24h in-memory ring)"]
        AUTH["Auth / Identity\n(JWT + Refresh + Entra)"]
        DB[("SQLite / SQL DB\nUsers · Tiers · Saved VNPs")]
    end

    subgraph Frontend["Angular SPA (Azure Static Web Apps)"]
        MAP["Map View\n(live aircraft layer)"]
        POPUP["Aircraft Popup\n(Noise tab → footprint toggle)"]
        VNP["Virtual Noise Points\n(time-series + summaries)"]
        ACCOUNT["Account / Profile"]
    end

    OSK -- "HTTP poll (bbox)" --> POLL
    METAR -- "HTTP fetch" --> METARSVC
    POLL --> TRAJ
    TRAJ --> BUFFER
    METARSVC --> VNPC
    BUFFER --> VNPC
    VNPC --> HIST
    VNPC --> TICKER
    BUFFER --> FP
    FP -- "cached profile\n(polar radii)" --> POPUP
    TICKER -- "1 Hz /api/points/noise/live" --> VNP
    HIST -- "/api/points/{id}/history" --> VNP
    BUFFER -- "/api/traffic/smooth" --> MAP
    AUTH <--> DB
    MAP --> POPUP
    ACCOUNT <--> AUTH
```

---

### Network & API Flow

```
Browser  ──HTTPS──▶  Azure Static Web App  (Angular SPA)
                        │
                        │ REST / JSON (CORS)
                        ▼
                     Azure App Service  (.NET 10 API)
                        │                │
                        │                └── Azure SQL / SQLite (DB)
                        │
                    ┌───┴───┐
                    ▼       ▼
             OpenSky     aviationweather.gov
             (ADS-B)     (METAR)
```

The Angular app communicates exclusively with the .NET API. The API is the only component that holds OpenSky credentials and acts as an authenticated proxy — credentials never reach the browser.

---

### Known Limitation: OpenSky on Azure

> ⚠️ **OpenSky Network IP filtering.** OpenSky's anonymous and authenticated endpoints have historically been more permissive with residential IPs than with cloud datacenter IP ranges (Azure, AWS, GCP). Requests originating from an Azure App Service may be rate-limited or blocked more aggressively than from a home/office server. **Mitigation options:**
>
> - Use a dedicated OpenSky account with an explicitly whitelisted IP or VPN egress.
> - Self-host the API on a non-datacenter VPS (e.g., Hetzner, OVH) behind a reverse proxy.
> - Integrate a secondary ADS-B source (ADS-B Exchange open feed, own receiver) as a fallback.
> - Cache and replay recent traffic during temporary blocks to reduce visible impact.

---

## 2. What the Application Does

### 2.1 User Journeys

#### Journey 1 — Open the map, see live aircraft

The user opens the app and immediately sees a live map of aircraft in the area around the configured reference airport. Aircraft positions are updated at **~1 Hz** on the frontend, sourced from a smoothed trajectory pipeline (Gaussian + Chaikin interpolation on top of raw OpenSky states polled every 15 seconds). Each aircraft marker includes ICAO, callsign, type, altitude, and speed, enriched from multiple databases (planes.dat, Planespotters, Wikidata, CSV metadata).

#### Journey 2 — Select an aircraft → Noise Footprint overlay

Clicking an aircraft opens a popup with several tabs. The **Noise tab** lets the user toggle a ground noise footprint overlay. When activated:

1. The frontend calls `GET /api/traffic/{icao24}/footprint-profile` to retrieve a precomputed **polar footprint profile**.
2. The profile describes, at 2° azimuth resolution (180 samples per threshold), the ground distance at which the SPL crosses each of the four dB(A) thresholds: **40 / 50 / 60 / 70 dB(A)**.
3. The frontend renders four filled polygon bands (gradient + pronounced outer 40 dB boundary) and **translates/rotates** the overlay on every animation tick to follow the aircraft's position and heading.
4. No re-fetch is needed as long as the aircraft's altitude stays within **±1 000 ft** of the cached profile's altitude bucket (profiles are cached per 1 000 ft bucket). Only an altitude bucket change triggers a new compute.

**Acoustic physics summary:**
- Source sound power (Lw_dB) is looked up from an aircraft-type noise database or falls back to a conservative default (140 dB for a commercial jet).
- Propagation model: geometric spherical spreading + atmospheric absorption + ground-effect attenuation (exponential saturation) + meteorological (wind) correction ± 5 dB max.
- **Directivity:** rear-biased pattern — peak noise at ψ = 180° (aircraft tail); the forward arc is attenuated by up to ~20 dB relative to the rear lobe. This reflects the dominant jet exhaust noise source.
- Altitude cap: profiles computed up to **10 000 ft** AGL. Above this, footprints collapse to negligible ground impact.

#### Journey 3 — Create a Virtual Noise Station

A user pins a **Virtual Noise Point (VNP)** anywhere on the map (home, school, garden, etc.). Once placed:

- The backend computes the **energetic sum** of all aircraft within the VNP's influence zone (scaled by proximity to the airport; max ~5 km radius) every **15 seconds**, using the full acoustic propagation model with METAR wind correction.
- A **1 Hz live feed** (`GET /api/points/noise/live`) provides a near-real-time noise level in dB(A) displayed as a live gauge.
- A **24-hour in-memory history** (`GET /api/points/{id}/history`) powers a time-series chart, enabling the resident to observe noise patterns over the day.
- Multiple VNPs can be active simultaneously.
- Saved VNPs are stored per user account (database-persisted via `UserSavedVnp`).

#### 2.2 Compute Strategy — Summary

| Concern | Strategy |
|---|---|
| **Footprint profile** | Computed once per (aircraft-type × altitude-bucket × weather-key), cached in `ConcurrentDictionary`. Reused until altitude changes ≥ 1 000 ft. |
| **Front-end animation** | Profile stays fixed; frontend translates + rotates the polygon on every frame tick. Zero server calls during normal flight. |
| **VNP noise** | Energetic sum (10·log₁₀(Σ 10^(Lp_i/10))) of all in-range aircraft. Runs on a 15-second server-side cycle via `VirtualNoiseComputerService`. |
| **1 Hz live push** | `NoiseTickerService` re-emits the latest computed snapshot at 1 Hz. Frontend polls `/api/points/noise/live` for the live gauge. |
| **Wind correction** | METAR data fetched periodically from aviationweather.gov; applied as a ± 5 dB clamped correction in the propagation model. |
| **Memory** | 24h history held in-process (~130 MB estimated for 19 points at 1 Hz). No external time-series DB required at this scale. |

#### 2.3 Disclaimer

> **⚠️ Virtual noise stations are indicative only and are NOT official measurements.** They are not compliant with CNOSSOS-EU (Directive 2015/996) or any certified noise mapping methodology. Results are not derived from calibrated measurement instruments. Typical accuracy target is approximately **±3 dB(A)** under favourable conditions; actual deviation may be higher depending on aircraft type, terrain, atmospheric conditions, and other local factors. Do not use these estimates for regulatory, legal, or health-risk assessments.

---

## 3. Roadmap to July 2026 (Hypothetical Release)

### Assumptions
- Team: small (2–4 engineers).
- "March" = week of 2026-03-17 (current sprint already underway).
- Each month's goals are sequential but some work runs in parallel within the month.
- "Release candidate" = feature-complete, QA-passed, deployed to production staging with real user feedback.

---

### Roadmap Table

| Month | Theme | Goals & Deliverables | Key Risks |
|---|---|---|---|
| **March 2026** | Foundation hardening | • Migrate from SQLite to a production-grade DB (PostgreSQL or Azure SQL) with a proper EF Core migration strategy<br>• Replace loose JSON columns with typed relational columns (noise observations, VNP configs, access-level permissions)<br>• CI/CD pipeline solidification (GitHub Actions: build → test → publish → deploy)<br>• OpenSky connectivity audit on Azure (confirm or mitigate IP filtering) | SQLite → SQL migration data loss risk; OpenSky blocking without fallback |
| **April 2026** | User management + tiers | • Complete **Free vs Paid tier** enforcement via `AccessLevel` + `Permission` model already scaffolded<br>• **Free tier:** limited VNPs (e.g., 1–2), 24h history, standard footprint resolution<br>• **Paid tier (Premium):** unlimited VNPs, extended history (30/90 days), high-res footprint (1° azimuth step), weather-corrected Leq/Lmax stats, export<br>• User profile page: avatar, timezone, saved VNPs, tier badge<br>• Email verification + forgot-password flow end-to-end tested<br>• Stripe (or equivalent) payment integration stub | Payment integration scope creep; tier enforcement regressions if permission model is too loose |
| **May 2026** | Job system + data ingestion | • Extract `TrafficPollerService`, `MetarService`, and `NoiseTickerService` into a **structured job registry** with observability (start/stop, last-run, error count per job)<br>• Add secondary ADS-B data source adapter (ADS-B Exchange or own receiver) as OpenSky fallback<br>• Admin dashboard: job health table, live poll stats, VNP compute metrics<br>• Introduce structured logging (Serilog) + Application Insights / OpenTelemetry traces<br>• Persist noise history to DB (configurable retention, replaces in-memory ring for paid users) | Increased DB write throughput at 1 Hz × N VNPs; need write batching strategy |
| **June 2026** | Resident reporting + exports | • **Personalized noise reports**: 1-month, 2-month, custom date-range PDF/CSV exports per VNP<br>• Aggregated stats: Leq (equivalent continuous), Lmax, L10/L50/L90 percentiles, aircraft count, busiest hours chart<br>• Report scheduler: background job generates reports nightly (server-side) for paid users; on-demand for all<br>• Frontend report builder UI (date picker, metric selector, download button)<br>• Public shareable VNP report page (read-only, tokenized link) | Report generation CPU/memory spike for large date ranges; need async job + polling or webhook |
| **July 2026** | Stabilization & Release Candidate | • Performance audit: footprint profile cache hit rate, DB query plan review, frontend bundle size<br>• QA pass: unit tests ≥ 70% coverage on acoustic engine; integration tests on all auth flows and report generation<br>• Accessibility review (WCAG 2.1 AA) and mobile/responsive pass<br>• Security review: OWASP top-10 checklist, JWT rotation, rate limiting on auth endpoints<br>• Staging → Production promotion with canary rollout<br>• Final README / user-facing docs, in-app onboarding tour<br>• **Release Candidate tag** | Late defect discovery; cost surprises if F1 plan insufficient under real load |

---

### Key Risks & Mitigations

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| **OpenSky IP filtering on Azure** | High | High | Secondary ADS-B source (May sprint); self-hosted VPS egress option |
| **Acoustic model accuracy > ±3 dB(A)** | Medium | Medium | Clearly communicate indicative disclaimer; future calibration sprints with reference data |
| **SQLite → SQL migration** | Medium | High | Staged migration: keep SQLite in dev, add SQL provider in March, dual-write test before cutover |
| **In-memory noise history OOM at scale** | Low-Medium | Medium | DB-backed history (May sprint) with configurable retention; free tier stays in-memory |
| **Cost scaling (Azure App Service)** | Medium | Medium | F1 plan is free but sleeps — upgrade to B1 (~$13/mo) once user base grows; keep-warm cron already in place |
| **OpenSky quota exhaustion (15s poll)** | Medium | Medium | Jitter + backoff already implemented; secondary source fallback (May sprint) |
| **GDPR / data privacy** | Medium | High | VNP locations are sensitive (user home/school); ensure opt-in consent, encryption at rest, and clear data-deletion support (account closure flow) |

---

### Free vs Paid Feature Matrix

| Feature | Free (Guest / Member) | Paid (Premium / PowerUser) |
|---|---|---|
| Live aircraft map | ✅ | ✅ |
| Noise footprint overlay | ✅ (standard 2° res) | ✅ (high-res 1° + smoothed bands) |
| Virtual Noise Points | 1–2 (saved) | Unlimited |
| Live noise gauge | ✅ | ✅ |
| Noise history | 24h in-memory | 30 / 90 days DB-persisted |
| Leq / Lmax / percentile stats | ❌ | ✅ |
| Noise reports & exports (PDF/CSV) | ❌ | ✅ |
| Custom date-range reports | ❌ | ✅ |
| Shareable report links | ❌ | ✅ |
| Weather-corrected computation | Basic (METAR wind) | Advanced (humidity, pressure corrections) |
| Admin / debug endpoints | ❌ | Admin tier only |

---

> **Reminder:** This roadmap is a planning artifact, not a contract. Scope may shift based on OpenSky API stability, actual user feedback, and team velocity. The acoustic model improvements and CNOSSOS alignment (if ever pursued) would require a separate, multi-month research sprint and are explicitly out of scope for this release.

