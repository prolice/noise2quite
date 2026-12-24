#!/usr/bin/env bash
# Waits until the API answers with the version just deployed, and fails when it does not.
# Usage: check-deployment.sh <address of the API> <commit> [seconds to wait, 300 by default]
set -u
api=${1:?address of the API}; commit=${2:?commit}; limit=${3:-300}
good=0; last=''
while (( SECONDS < limit )); do
  headers=$(curl -s -m 20 -D - -o /dev/null "$api/health" | tr -d '\r')
  health=$(awk 'NR==1 {print $2}' <<< "$headers")
  version=$(awk 'tolower($1)=="x-app-version:" {print $2}' <<< "$headers")
  points=$(curl -s -m 20 -o /dev/null -w '%{http_code}' "$api/api/points")
  now="health ${health:-none}, version ${version:-none}, stations $points"
  [[ $now != "$last" ]] && echo "${SECONDS}s  $now"
  last=$now
  if [[ $health == 200 && $version == "$commit" && $points == 200 ]]; then
    # Three times in a row: the old version may still answer while the new one starts.
    (( ++good >= 3 )) && { echo "The new version answers."; exit 0; }
  else
    good=0
  fi
  sleep "${CHECK_EVERY:-5}"
done
echo "::error::After ${limit}s the API does not answer with version $commit ($last)."
exit 1
