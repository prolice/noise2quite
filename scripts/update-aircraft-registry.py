#!/usr/bin/env python3
"""Rebuilds resources/aircraft-registry.zip from the OpenSky aircraft database.

Download aircraft-database-complete-YYYY-MM.csv from https://opensky-network.org/datasets/metadata/ then:

    python3 scripts/update-aircraft-registry.py aircraft-database-complete-2025-08.csv

The archive has one entry per three first characters of the ICAO address, so the application only
reads the few aircraft it needs. Owners are left out, unless an airline code shows that the owner
is the airline: the others are often private persons.
"""
import collections
import fileinput
import pathlib
import sys
import zipfile

OUT = pathlib.Path(__file__).parent.parent / "backend/src/Noise2Quite.Api/resources/aircraft-registry.zip"
KEPT = ["registration", "manufacturerIcao", "manufacturerName", "model", "typecode",
        "operatorIcao", "operator", "country", "icaoAircraftClass"]
TYPE, CLASS = KEPT.index("typecode"), KEPT.index("icaoAircraftClass")


def split(line):
    """Fields of a line. Quoted ones may contain commas and lone quotes, which the csv module cannot read."""
    fields, start = [], 0
    while start <= len(line):
        quoted = line.startswith("'", start)
        end = line.find("'," if quoted else ",", start + quoted)
        end = len(line) if end < 0 else end + quoted
        value = line[start:end].strip().strip("'").strip().replace("\t", " ")
        fields.append("" if value in ("unknown", "unknow") else value)
        start = end + 1
    return fields


header, aircraft, skipped = None, {}, 0
for line in fileinput.input(sys.argv[1:], openhook=fileinput.hook_encoded("utf-8")):
    fields = split(line.lstrip("\ufeff").rstrip("\r\n"))
    if header is None:
        header = fields
        continue
    address = fields[0].lower()
    if len(fields) != len(header) or len(address) != 6 or address.strip("0123456789abcdef"):
        skipped += 1
        continue
    row = dict(zip(header, fields))
    if row["operatorIcao"] and not row["operator"]:
        row["operator"] = row["owner"]
    aircraft[address] = [row[name] for name in KEPT]

if len(aircraft) < 500_000:
    raise SystemExit(f"Only {len(aircraft)} aircraft: the source has changed, nothing written.")

# An aircraft without a class takes the usual class of its type.
classes = collections.defaultdict(collections.Counter)
for row in aircraft.values():
    if row[TYPE] and len(row[CLASS]) == 3:
        classes[row[TYPE]][row[CLASS]] += 1
for row in aircraft.values():
    if not row[CLASS] and row[TYPE] in classes:
        row[CLASS] = classes[row[TYPE]].most_common(1)[0][0]

groups = collections.defaultdict(list)
for address in sorted(aircraft):
    groups[address[:3]].append("\t".join([address[3:], *aircraft[address]]) + "\n")

with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    for prefix, lines in groups.items():
        # A fixed date, so that the same data gives the same file.
        entry = zipfile.ZipInfo(prefix)
        entry.compress_type = zipfile.ZIP_DEFLATED
        archive.writestr(entry, "".join(lines))
    # For the types learned elsewhere, which come without a class.
    entry = zipfile.ZipInfo("types")
    entry.compress_type = zipfile.ZIP_DEFLATED
    archive.writestr(entry, "".join(f"{t}\t{classes[t].most_common(1)[0][0]}\n" for t in sorted(classes)))
print(f"{len(aircraft)} aircraft, {skipped} lines skipped, {OUT.stat().st_size / 1e6:.1f} MB")
