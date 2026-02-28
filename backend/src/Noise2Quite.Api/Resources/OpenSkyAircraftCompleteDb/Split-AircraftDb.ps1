<#
.SYNOPSIS
    Splits a large OpenSky aircraft-database CSV into ≤20 MB part files.

.DESCRIPTION
    The OpenSky full aircraft database (aircraft-database-complete-YYYY-MM.csv)
    is typically ~100 MB, which exceeds GitHub's 100 MB per-file limit.
    This script splits the input CSV into part_001.csv, part_002.csv, … files
    of at most -MaxMB megabytes each (default 20 MB) in the SAME directory as the
    input file (or in -OutDir if specified).

    The C# service (AircraftCsvMetadataService) automatically loads all part_*.csv
    files it finds in Resources/OpenSkyAircraftCompleteDb/ at startup and hot-reloads
    them whenever any part is created, changed, or deleted.

    WORKFLOW FOR A NEW DATABASE VERSION:
      1. Download the new CSV from OpenSky:
            https://opensky-network.org/datasets/metadata/
      2. Place it anywhere accessible (it does NOT have to go into the project dir).
      3. Run this script:
            .\Split-AircraftDb.ps1 -InputFile "C:\Downloads\aircraft-database-complete-2025-09.csv"
      4. The script deletes the old part_*.csv files in the target directory and
         writes the new parts.  Commit only the new part files.
      5. The original full CSV is NOT committed (it is ≥100 MB).

.PARAMETER InputFile
    Path to the full aircraft-database CSV to split.
    Required unless -Help is specified.

.PARAMETER OutDir
    Directory where part files are written.
    Default: same directory as this script
    (i.e. Resources/OpenSkyAircraftCompleteDb/).

.PARAMETER MaxMB
    Maximum size of each part file in megabytes.
    Default: 20 (matches AircraftCsvMetadataService.MaxPartBytes).

.PARAMETER Force
    If set, skips the confirmation prompt before deleting old part files.

.EXAMPLE
    # Split a freshly downloaded CSV into the project resource directory
    .\Split-AircraftDb.ps1 -InputFile "C:\Downloads\aircraft-database-complete-2025-09.csv"

.EXAMPLE
    # Override the output directory
    .\Split-AircraftDb.ps1 -InputFile "C:\data\aircraft-db.csv" -OutDir "D:\parts" -MaxMB 15

.NOTES
    Author : Noise2Quite project
    Version: 1.0
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory = $true)]
    [string] $InputFile,

    [Parameter(Mandatory = $false)]
    [string] $OutDir = $PSScriptRoot,

    [Parameter(Mandatory = $false)]
    [int]    $MaxMB = 20,

    [switch] $Force
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# ── Validate inputs ────────────────────────────────────────────────────────────

if (-not (Test-Path $InputFile)) {
    Write-Error "Input file not found: $InputFile"
    exit 1
}

$maxBytes = $MaxMB * 1024 * 1024
$enc      = [System.Text.Encoding]::UTF8

# ── Remove old part files ─────────────────────────────────────────────────────

$oldParts = @(Get-ChildItem -Path $OutDir -Filter "part_*.csv" -File 2>$null)
if ($oldParts.Count -gt 0) {
    if (-not $Force) {
        $reply = Read-Host "Delete $($oldParts.Count) existing part file(s) in '$OutDir'? [Y/n]"
        if ($reply -notin '', 'y', 'Y') {
            Write-Host "Aborted." -ForegroundColor Yellow
            exit 0
        }
    }
    foreach ($p in $oldParts) {
        Remove-Item $p.FullName -Force
        Write-Verbose "Deleted old part: $($p.Name)"
    }
    Write-Host "Deleted $($oldParts.Count) old part file(s)." -ForegroundColor Yellow
}

# ── Split ─────────────────────────────────────────────────────────────────────

Write-Host "Splitting '$InputFile' → '$OutDir' (max $MaxMB MB per part) …" -ForegroundColor Cyan

$partIndex   = 1
$partBytes   = 0
$totalLines  = 0
$writer      = $null
$partsWritten = @()

try {
    $reader = [System.IO.StreamReader]::new($InputFile, $enc)

    while (-not $reader.EndOfStream) {
        $line      = $reader.ReadLine()
        $lineBytes = $enc.GetByteCount($line) + 1   # +1 for newline

        if ($null -eq $writer -or ($partBytes + $lineBytes) -gt $maxBytes) {
            if ($null -ne $writer) {
                $writer.Flush()
                $writer.Dispose()
                $writer = $null
            }

            $partName = "part_{0:D3}.csv" -f $partIndex
            $partPath = Join-Path $OutDir $partName
            $writer   = [System.IO.StreamWriter]::new($partPath, $false, $enc)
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
    if ($null -ne $writer) {
        $writer.Flush()
        $writer.Dispose()
    }
}

# ── Summary ───────────────────────────────────────────────────────────────────

Write-Host ""
Write-Host "Done." -ForegroundColor Green
Write-Host "  Input lines : $totalLines"
Write-Host "  Parts written: $($partsWritten.Count)"
foreach ($p in $partsWritten) {
    $sz = [math]::Round((Get-Item $p).Length / 1MB, 1)
    Write-Host ("  {0,-25} {1,7} MB" -f (Split-Path $p -Leaf), $sz) -ForegroundColor Cyan
}

Write-Host ""
Write-Host "Next steps:" -ForegroundColor Yellow
Write-Host "  git add $(Join-Path $OutDir 'part_*.csv')"
Write-Host "  git commit -m 'data: update aircraft database $(Get-Date -Format yyyy-MM)'"
Write-Host ""
Write-Host "The original full CSV ('$(Split-Path $InputFile -Leaf)') should NOT be committed."

