#!/usr/bin/env python3
"""Rebuilds resources/routes.csv.gz: the usual route of each callsign ("RYR1055,EBCI-EPMO").

Source: https://github.com/vradarserver/standing-data (public domain, CC0 1.0), updated daily.
Airlines change their callsigns with the season: run this at least in March and October.

    python3 scripts/update-routes.py
"""
import csv
import gzip
import io
import pathlib
import tarfile
import urllib.request

URL = "https://codeload.github.com/vradarserver/standing-data/tar.gz/refs/heads/main"
OUT = pathlib.Path(__file__).parent.parent / "backend/src/Noise2Quite.Api/resources/routes.csv.gz"

with urllib.request.urlopen(URL, timeout=120) as answer:
    archive = tarfile.open(fileobj=io.BytesIO(answer.read()))

routes = {}
for member in archive:
    if "/routes/schema-01/" in member.name and member.name.endswith(".csv"):
        for row in csv.DictReader(io.TextIOWrapper(archive.extractfile(member), "utf-8-sig")):
            line = f"{row['Callsign']},{row['AirportCodes']}"
            if line.isascii() and "\n" not in line:
                routes[row["Callsign"]] = line

if len(routes) < 100_000:
    raise SystemExit(f"Only {len(routes)} routes: the source has changed, nothing written.")

# In byte order: the application searches the file by halves.
OUT.write_bytes(gzip.compress("".join(routes[c] + "\n" for c in sorted(routes)).encode(), 9, mtime=0))
print(f"{len(routes)} routes, {OUT.stat().st_size / 1e6:.1f} MB")
