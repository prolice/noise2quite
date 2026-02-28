#!/usr/bin/env bash
# =============================================================================
#  split-aircraft-db.sh
#  Splits a large OpenSky aircraft-database CSV into ≤MAX_MB part files.
#
#  WHEN TO USE THIS SCRIPT
#  ────────────────────────
#  Use this script on a DEVELOPER machine or in a CI job when you want to
#  update the Git-committed split parts after downloading a new database version.
#
#  On PRODUCTION (Azure App Service) you do NOT need this script.
#  Use the HTTP endpoint instead:
#
#    curl -X POST https://<your-api>/api/aircraft/db/upload \
#         -H "Authorization: Bearer <token>" \
#         -F "file=@aircraft-database-complete-2025-09.csv"
#
#  The C# service splits the upload on-the-fly, replaces the on-disk parts,
#  and hot-reloads the in-memory dictionary — no restart, no shell needed.
#
#  WORKFLOW (Git / dev)
#  ─────────────────────
#  1. Download the new CSV from https://opensky-network.org/datasets/metadata/
#  2. Run this script:
#       ./scripts/split-aircraft-db.sh /path/to/aircraft-database-complete-2025-09.csv
#  3. The script writes part_001.csv … part_NNN.csv into the target directory,
#     deleting the previous set of parts first.
#  4. Commit and push the new parts:
#       git add backend/src/Noise2Quite.Api/Resources/OpenSkyAircraftCompleteDb/part_*.csv
#       git commit -m "data: update aircraft database $(date +%Y-%m)"
#
#  USAGE
#  ──────
#  split-aircraft-db.sh <input-csv> [out-dir] [max-mb]
#
#  Arguments:
#    input-csv   Path to the full OpenSky aircraft-database CSV  (required)
#    out-dir     Directory for part files                         (default: script dir/../
#                backend/src/Noise2Quite.Api/Resources/OpenSkyAircraftCompleteDb)
#    max-mb      Maximum part size in megabytes                   (default: 20)
#
#  Examples:
#    ./scripts/split-aircraft-db.sh ~/Downloads/aircraft-database-complete-2025-09.csv
#    ./scripts/split-aircraft-db.sh ~/data/ac.csv /tmp/parts 15
# =============================================================================

set -euo pipefail

# ── Arguments ─────────────────────────────────────────────────────────────────

INPUT_FILE="${1:-}"
if [[ -z "$INPUT_FILE" ]]; then
  echo "Usage: $0 <input-csv> [out-dir] [max-mb]" >&2
  exit 1
fi
if [[ ! -f "$INPUT_FILE" ]]; then
  echo "Error: input file not found: $INPUT_FILE" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_OUT="$SCRIPT_DIR/../backend/src/Noise2Quite.Api/Resources/OpenSkyAircraftCompleteDb"

OUT_DIR="${2:-$DEFAULT_OUT}"
MAX_MB="${3:-20}"
MAX_BYTES=$(( MAX_MB * 1024 * 1024 ))

mkdir -p "$OUT_DIR"

# ── Delete old part files ──────────────────────────────────────────────────────

OLD_PARTS=("$OUT_DIR"/part_*.csv 2>/dev/null || true)
# Guard: bash expands to literal string if no match
if [[ ${#OLD_PARTS[@]} -gt 0 && -f "${OLD_PARTS[0]}" ]]; then
  echo "Deleting ${#OLD_PARTS[@]} existing part file(s) …"
  rm -f "$OUT_DIR"/part_*.csv
fi

# ── Split ─────────────────────────────────────────────────────────────────────

echo "Splitting '$INPUT_FILE' → '$OUT_DIR' (max ${MAX_MB} MB per part) …"

part_index=1
part_bytes=0
total_lines=0
current_part=""

open_part() {
  current_part="$(printf '%s/part_%03d.csv' "$OUT_DIR" "$part_index")"
  : > "$current_part"                     # truncate / create
  echo "  → $(basename "$current_part")"
  part_bytes=0
  (( part_index++ )) || true
}

open_part   # open first part before reading

while IFS= read -r line; do
  # +1 for the newline character
  line_bytes=$(( ${#line} + 1 ))

  if (( part_bytes + line_bytes > MAX_BYTES )); then
    open_part
  fi

  printf '%s\n' "$line" >> "$current_part"
  (( part_bytes  += line_bytes )) || true
  (( total_lines += 1         )) || true
done < "$INPUT_FILE"

# ── Summary ───────────────────────────────────────────────────────────────────

parts_written=("$OUT_DIR"/part_*.csv)

echo ""
echo "Done."
echo "  Input lines   : $total_lines"
echo "  Parts written : ${#parts_written[@]}"
for p in "${parts_written[@]}"; do
  size_mb=$(awk "BEGIN { printf \"%.1f\", $(wc -c < "$p") / 1048576 }")
  printf "  %-26s %6s MB\n" "$(basename "$p")" "$size_mb"
done

echo ""
echo "Next steps:"
echo "  git add '$OUT_DIR/part_*.csv'"
echo "  git commit -m 'data: update aircraft database $(date +%Y-%m)'"
echo ""
echo "The original CSV ('$(basename "$INPUT_FILE")') must NOT be committed (≥100 MB)."

