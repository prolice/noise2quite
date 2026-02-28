<#
.SYNOPSIS
    Splits a large OpenSky aircraft-database CSV into ≤MAX_MB part files.

.DESCRIPTION
    WHEN TO USE THIS SCRIPT
    ────────────────────────
    Use this script on a Windows DEVELOPER machine when you want to update the
    Git-committed split parts after downloading a new database version.

    On PRODUCTION (Azure App Service — Linux) you do NOT need this script.
    Use the HTTP upload endpoint instead:

        curl -X POST https://<your-api>/api/aircraft/db/upload `
             -H "Authorization: Bearer <token>" `
             -F "file=@aircraft-database-complete-2025-09.csv"

    The C# service (AircraftCsvMetadataService.ReplaceWithNewCsvAsync) splits
    the upload on-the-fly, replaces the on-disk part files, and hot-reloads the
    in-memory dictionary — no restart, no shell script needed.

    WORKFLOW (Git / dev)
    ─────────────────────
    1. Download the new CSV from:
           https://opensky-network.org/datasets/metadata/
    2. Run this script:
           .\scripts\Split-AircraftDb.ps1 -InputFile "C:\Downloads\aircraft-database-complete-2025-09.csv"
    3. The script writes part_001.csv … part_NNN.csv into the default resource
       directory, deleting the previous set of parts first.
    4. Commit and push the new parts:
           git add backend/src/Noise2Quite.Api/Resources/OpenSkyAircraftCompleteDb/part_*.csv
           git commit -m "data: update aircraft database $(Get-Date -Format yyyy-MM)"

.PARAMETER InputFile
    Path to the full OpenSky aircraft-database CSV to split (required).

.PARAMETER OutDir
    Directory where part files are written.
    Default: <repo-root>/backend/src/Noise2Quite.Api/Resources/OpenSkyAircraftCompleteDb

.PARAMETER MaxMB
    Maximum size of each part file in megabytes.
    Default: 20 (must match AircraftCsvMetadataService.MaxPartBytes).

.PARAMETER Force
    Skip the confirmation prompt before deleting old part files.

.EXAMPLE
    # Typical use — split into the project resource dir
    .\scripts\Split-AircraftDb.ps1 -InputFile "C:\Downloads\aircraft-database-complete-2025-09.csv"

.EXAMPLE
    # Override output directory and part size
    .\scripts\Split-AircraftDb.ps1 -InputFile "C:\data\ac.csv" -OutDir "D:\parts" -MaxMB 15

.NOTES
    Linux / macOS equivalent: scripts/split-aircraft-db.sh
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory = $true)]
    [string] $InputFile,

    [Parameter(Mandatory = $false)]
    [string] $OutDir,     # default resolved below

    [Parameter(Mandatory = $false)]
    [int]    $MaxMB = 20,

    [switch] $Force
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# ── Resolve default output directory ──────────────────────────────────────────

if (-not $OutDir) {
    $repoRoot = Split-Path $PSScriptRoot -Parent
    $OutDir   = Join-Path $repoRoot `
        "backend\src\Noise2Quite.Api\Resources\OpenSkyAircraftCompleteDb"
}

# ── Validate inputs ────────────────────────────────────────────────────────────

if (-not (Test-Path $InputFile)) {
    Write-Error "Input file not found: $InputFile"
    exit 1
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$maxBytes = $MaxMB * 1024 * 1024
$enc      = [System.Text.Encoding]::UTF8

# ── Remove old part files ─────────────────────────────────────────────────────

$oldParts = @(Get-ChildItem -Path $OutDir -Filter "part_*.csv" -File -ErrorAction SilentlyContinue)
if ($oldParts.Count -gt 0) {
    if (-not $Force) {
        $reply = Read-Host "Delete $($oldParts.Count) existing part file(s) in '$OutDir'? [Y/n]"
        if ($reply -notin '', 'y', 'Y') {
            Write-Host "Aborted." -ForegroundColor Yellow
            exit 0
        }
    }
    $oldParts | ForEach-Object { Remove-Item $_.FullName -Force }
    Write-Host "Deleted $($oldParts.Count) old part file(s)." -ForegroundColor Yellow
}

# ── Split ─────────────────────────────────────────────────────────────────────

Write-Host "Splitting '$InputFile'" -ForegroundColor Cyan
Write-Host "        → '$OutDir'  (max ${MaxMB} MB per part)" -ForegroundColor Cyan

$partIndex    = 1
$partBytes    = 0
$totalLines   = 0
$partsWritten = @()
$writer       = $null

try {
    $reader = [System.IO.StreamReader]::new($InputFile, $enc)

    while (-not $reader.EndOfStream) {
        $line      = $reader.ReadLine()
        $lineBytes = $enc.GetByteCount($line) + 1   # +1 for newline

        if ($null -eq $writer -or ($partBytes + $lineBytes) -gt $maxBytes) {
            if ($null -ne $writer) { $writer.Flush(); $writer.Dispose(); $writer = $null }

            $partName  = "part_{0:D3}.csv" -f $partIndex
            $partPath  = Join-Path $OutDir $partName
            $writer    = [System.IO.StreamWriter]::new($partPath, $false, $enc)
            $partsWritten += $partPath
            $partBytes = 0
            $partIndex++
            Write-Host "  → $partName" -ForegroundColor Gray
        }

        $writer.WriteLine($line)
        $partBytes += $lineBytes
        $totalLines++
    }
}
finally {
    if ($null -ne $reader) { $reader.Dispose() }
    if ($null -ne $writer) { $writer.Flush(); $writer.Dispose() }
}

# ── Summary ───────────────────────────────────────────────────────────────────

Write-Host ""
Write-Host "Done." -ForegroundColor Green
Write-Host "  Input lines   : $totalLines"
Write-Host "  Parts written : $($partsWritten.Count)"
foreach ($p in $partsWritten) {
    $sz = [math]::Round((Get-Item $p).Length / 1MB, 1)
    Write-Host ("  {0,-26} {1,6} MB" -f (Split-Path $p -Leaf), $sz) -ForegroundColor Cyan
}

Write-Host ""
Write-Host "Next steps:" -ForegroundColor Yellow
Write-Host "  git add '$OutDir\part_*.csv'"
Write-Host "  git commit -m 'data: update aircraft database $(Get-Date -Format yyyy-MM)'"
Write-Host ""
Write-Host "The original CSV ('$(Split-Path $InputFile -Leaf)') must NOT be committed (>=100 MB)."

