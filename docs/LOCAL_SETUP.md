# Local Development Setup

## Prerequisites

- [.NET 10 SDK](https://dotnet.microsoft.com/download/dotnet/10.0)
- [Node.js 20+](https://nodejs.org/) and npm
- [EF Core CLI tools](https://learn.microsoft.com/en-us/ef/core/cli/dotnet): `dotnet tool install --global dotnet-ef`

---

## 1. Clone the repository

```bash
git clone <repo-url>
cd noise2quite
```

---

## 2. Backend

### (Optional) Live traffic data

Without this file the app runs fine but shows no aircraft. Create `backend/src/Noise2Quite.Api/appsettings.OpenSky.json`:

```json
{
  "OpenSky": {
    "Username": "your-opensky-username",
    "Password": "your-opensky-password"
  }
}
```

### (Optional) Noise history that survives a restart

Without it, the last 24 hours of noise are kept in memory and a restart erases them. To keep them, start the Azure storage emulator in a folder of your choice, outside the repository:

```bash
npx -p azurite azurite-table --skipApiVersionCheck
```

Then run the API with `NoiseArchive__ConnectionString=UseDevelopmentStorage=true` in its environment. Nothing is created in Azure.

The test of Table Storage is skipped unless `N2Q_TEST_TABLES` holds a connection string.

### Run the API

```bash
cd backend
dotnet run --project src/Noise2Quite.Api
```

The API starts on **http://localhost:5000**. The SQLite database is created automatically at `src/Noise2Quite.Api/Data/noise2quite.db` and migrations are applied on startup.

Default admin credentials: `admin` / `Admin123!` (created in Development only; see `docs/DEPLOY.md` for production)

---

## 3. Frontend

Open a second terminal:

```bash
cd frontend
npm install
npm start
```

The dev server starts on **http://localhost:4200** and proxies all `/api` requests to `:5000`.

---

## 4. Verify it works

1. Open [http://localhost:4200](http://localhost:4200)
2. Log in with `admin` / `Admin123!`
3. The map should load at `/#/map`
4. If `appsettings.OpenSky.json` is configured, aircraft will appear within ~15 seconds (first poll)

---

## Running tests

```bash
# Backend (xUnit)
cd backend
dotnet test src/Noise2Quite.Api.Tests

# Frontend (Vitest)
cd frontend
ng test
```

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| API fails to start | Check the terminal for migration errors; delete `noise2quite.db` and restart to recreate |
| No aircraft on map | `appsettings.OpenSky.json` is missing or credentials are wrong — check backend logs |
| Frontend 404 on `/api` | Make sure the backend is running on `:5000` before starting the frontend |
| `dotnet ef` not found | Run `dotnet tool install --global dotnet-ef` |
