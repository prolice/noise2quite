# OpenSky Aircraft Database

This directory holds the [OpenSky full aircraft database](https://opensky-network.org/datasets/metadata/)
split into ≤ 20 MB part files so every file stays under GitHub's 100 MB per-file limit.

## Directory contents

| File | Description |
|------|-------------|
| `part_001.csv` … `part_NNN.csv` | Split parts of the full database — **committed to Git** |
| `aircraft-database-complete-*.csv` | Original unsplit CSV — **excluded by `.gitignore`** (≥ 100 MB) |
| `*.zip` | Original ZIP archive — **excluded by `.gitignore`** |

The C# service (`AircraftCsvMetadataService`) loads **all `part_*.csv` files** it finds in this
directory at startup and hot-reloads them whenever any part changes.

---

## How to update the database

There are **two workflows** depending on where you are running:

---

### Workflow A — Production / Azure App Service (no Git commit needed)

The API exposes an upload endpoint that accepts the raw full CSV, splits it on-the-fly,
replaces the on-disk parts, and hot-reloads the in-memory dictionary.
**No restart. No shell script. Works on any OS.**

```bash
# 1. Download the new database from OpenSky
curl -o aircraft-database-complete-2025-09.csv \
     "https://opensky-network.org/datasets/metadata/aircraft-database-complete-2025-09.csv"

# 2. Upload it to the running API
curl -X POST https://<your-api>/api/aircraft/db/upload \
     -H "Authorization: Bearer <your-token>" \
     -F "file=@aircraft-database-complete-2025-09.csv"

# Response: {"recordsLoaded":615000,"partFiles":["part_001.csv",…],"replacedAtUtc":"…"}
```

The new parts are written directly to the App Service's file system
(`/home/site/wwwroot/Resources/OpenSkyAircraftCompleteDb/`).
They are **not** persisted across deployments unless you mount persistent storage —
in that case a new deployment will restore the Git-committed parts until you re-upload.

You can check the current database status at any time:

```bash
curl https://<your-api>/api/aircraft/db/status
# {"recordCount":615000,"partFiles":["part_001.csv",…],"maxPartMB":20.0}
```

---

### Workflow B — Developer machine (updates Git-committed parts)

Use this when a new version of the database should be **committed to the repository**
so that every fresh deployment starts with an up-to-date database.

#### On Windows (PowerShell)

```powershell
# From the repository root:
.\scripts\Split-AircraftDb.ps1 `
    -InputFile "C:\Downloads\aircraft-database-complete-2025-09.csv"
```

#### On Linux / macOS (Bash)

```bash
# From the repository root:
./scripts/split-aircraft-db.sh ~/Downloads/aircraft-database-complete-2025-09.csv
```

Both scripts:
1. Delete the existing `part_*.csv` files in this directory
2. Write new `part_001.csv` … `part_NNN.csv` files (≤ 20 MB each)
3. Print the next `git add` / `git commit` commands

```bash
git add backend/src/Noise2Quite.Api/Resources/OpenSkyAircraftCompleteDb/part_*.csv
git commit -m "data: update aircraft database 2025-09"
git push
```

> **Do not commit the original unsplit CSV** — it is excluded by `.gitignore`.

---

## Part size

Both the scripts and the C# service use **20 MB** as the maximum part size.
This value is defined in one place:

```csharp
// AircraftCsvMetadataService.cs
public const long MaxPartBytes = 20L * 1024 * 1024;
```

If you change it, re-run the appropriate split script to regenerate the parts.

