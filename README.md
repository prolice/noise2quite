# Noise2Quite
V2.0

> A geo-enabled, full-stack web application for visualising noise measurement data on an interactive map.

---

## Repository structure

```
noise2quite/
├── .github/
│   └── workflows/
│       └── deploy.yml          # CI/CD: Angular → Azure SWA, .NET → App Service
├── backend/
│   ├── Dockerfile              # Multi-stage Docker build for App Service containers
│   ├── Noise2Quite.sln
│   └── src/
│       └── Noise2Quite.Api/    # .NET 10 Minimal API
│           ├── Endpoints/      # Route registration (feature-per-file)
│           ├── Models/         # GeoJSON + domain record types
│           ├── Services/       # Data access / business logic
│           ├── Program.cs
│           ├── appsettings.json
│           └── appsettings.Development.json
└── frontend/
    ├── public/
    │   └── staticwebapp.config.json   # Azure SWA routing + security headers
    └── src/
        ├── environments/
        │   ├── environment.ts               # dev  → http://localhost:5000
        │   └── environment.production.ts    # prod → your Azure API URL
        └── app/
            ├── core/
            │   ├── models/    # geo-json.models.ts  (shared TypeScript types)
            │   └── services/  # api.service.ts      (HTTP wrapper)
            ├── features/
            │   └── map/
            │       ├── components/map/   # MapComponent (Leaflet + OSM)
            │       ├── services/         # map-data.service.ts
            │       └── map.routes.ts     # lazy-loaded feature routes
            └── shared/
                └── components/           # future reusable UI components
```

---

## Prerequisites

| Tool | Version |
|------|---------|
| Node.js | 22+ |
| Angular CLI | 19+ (`npm i -g @angular/cli`) |
| .NET SDK | 8.0+ |
| Docker | optional, for container deployment |

---

## Local development

### 1 – Start the backend

```bash
cd backend
dotnet run --project src/Noise2Quite.Api
# API available at http://localhost:5000
# Swagger UI at  http://localhost:5000/swagger
```

### 2 – Start the frontend

```bash
cd frontend
npm install
ng serve
# App available at http://localhost:4200
```

---

## Architecture decisions

| Concern | Choice | Reason |
|---------|--------|--------|
| Frontend framework | Angular 19 standalone | Scalable, enterprise-grade |
| Map library | Leaflet | Lightweight, OSM-compatible |
| Map tiles | OpenStreetMap CDN | Free, no proxy needed |
| Backend | .NET 10 Minimal APIs | Clean, low-ceremony, fast |
| API style | GeoJSON (RFC 7946) | Standard geo interchange format |
| Routing strategy | Hash (`#/map`) | Works on Azure SWA without server config |
| Frontend deploy | Azure Static Web Apps | Free tier, CDN, CI/CD integration |
| Backend deploy | Azure App Service | Always-on, easy scaling |
| Auth (future) | Azure AD B2C / MSAL | Integrate via Angular guards + MSAL.js |

---

## Deployment

### Azure Static Web Apps (frontend)

1. Create an **Azure Static Web Apps** resource in the Azure portal.
2. Link it to this GitHub repository.
3. Set **App location** → `frontend`, **Output location** → `dist/frontend/browser`.
4. Add the `AZURE_STATIC_WEB_APPS_API_TOKEN` secret to GitHub Secrets.
5. Push to `main` – the GitHub Actions workflow deploys automatically.

### Azure App Service (backend)

1. Create an **Azure App Service** (Linux, .NET 10) or a container-based App Service.
2. Download the **Publish Profile** and add it to GitHub Secrets as `AZURE_WEBAPP_PUBLISH_PROFILE`.
3. Update `app-name` in `.github/workflows/deploy.yml`.
4. Update `apiBaseUrl` in `frontend/src/environments/environment.production.ts`.
5. Update `Cors:AllowedOrigins` in `backend/src/Noise2Quite.Api/appsettings.json`.

### Docker (optional)

```bash
cd backend
docker build -t noise2quite-api .
docker run -p 8080:8080 -e ASPNETCORE_ENVIRONMENT=Production noise2quite-api
```

---

## Extending the application

### Add a new API endpoint

1. Create `backend/src/Noise2Quite.Api/Endpoints/YourEndpoints.cs` with a `MapYourEndpoints()` extension method.
2. Call `app.MapYourEndpoints()` in `Program.cs`.
3. Add corresponding TypeScript models in `frontend/src/app/core/models/`.
4. Call the endpoint from `ApiService` or a new feature service.

### Add a new frontend feature

```bash
# Generate a lazy-loaded feature
ng generate component features/my-feature/components/my-feature --standalone
```

Create `features/my-feature/my-feature.routes.ts` and register it in `app.routes.ts`.

---

## Data sources

| Data | Source | Terms |
|------|--------|-------|
| Aircraft positions | [OpenSky Network](https://opensky-network.org); [adsb.lol](https://adsb.lol) when it does not answer | OpenSky: research and non-commercial use; adsb.lol: [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/), named on the map |
| Type, airline and registration | [OpenSky aircraft database](https://opensky-network.org/datasets/metadata/), completed with the [Mictronics aircraft database](https://github.com/Mictronics/aircraft-database) and, for the aircraft still missing, adsb.lol | Mictronics: [ODC-By 1.0](https://opendatacommons.org/licenses/by/1-0/), named on the map |
| Origin and destination | Usual route from the [Virtual Radar Server standing data](https://github.com/vradarserver/standing-data), kept only when the track agrees; otherwise OpenSky | CC0 1.0 |
| 3D map: photos | [VersaTiles](https://versatiles.org/sources/) | Credits on the map |
| 3D map: relief | [Mapterhorn](https://mapterhorn.com/attribution) | Credits on the map |
| 3D map: Boeing 737 and Airbus A320 families | [amvlab/aircraft-models](https://github.com/amvlab/aircraft-models), changed: see `frontend/public/aircraft/README.md` | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), credits on the map |
| 3D map: night lights | NASA GIBS, VIIRS Black Marble | Public domain |
| 3D map: buildings, roads | [OpenFreeMap](https://openfreemap.org), OpenStreetMap | ODbL |

adsb.lol accepts 500 requests a day (about 4 h at one every 30 s). A free key, in `AdsbLol:ApiKey`, raises it to 1,000. `python3 scripts/update-routes.py` refreshes the routes: airlines change them in March and October. `python3 scripts/update-aircraft-registry.py <OpenSky csv> <Mictronics indexedDB.zip>` rebuilds the aircraft registry: Mictronics publishes a new export every week.

---

## API reference

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/points` | GeoJSON FeatureCollection of all noise points |
| `GET` | `/api/points/{id}` | Single GeoJSON Feature by ID |
| `GET` | `/health` | Health check endpoint |
| `GET` | `/swagger` | Swagger UI (development only) |

