#!/usr/bin/env python3
"""Rebuilds resources/aircraft-registry.zip from the OpenSky and Mictronics aircraft databases.

Download aircraft-database-complete-YYYY-MM.csv from https://opensky-network.org/datasets/metadata/
and indexedDB.zip from https://github.com/Mictronics/aircraft-database then:

    python3 scripts/update-aircraft-registry.py aircraft-database-complete-2025-08.csv indexedDB.zip

OpenSky says more about each aircraft (model, airline, country) but its last export is of August
2025. Mictronics is updated every week and only gives the registration and the type: it adds the
aircraft OpenSky does not know, and replaces those whose address now belongs to another aircraft.
Its licence (ODC-By) asks to name it where the data are shown.

The archive has one entry per three first characters of the ICAO address, so the application only
reads the few aircraft it needs. Owners are left out, unless an airline code shows that the owner
is the airline: the others are often private persons.
"""
import bisect
import collections
import fileinput
import json
import pathlib
import sys
import zipfile

OUT = pathlib.Path(__file__).parent.parent / "backend/src/Noise2Quite.Api/resources/aircraft-registry.zip"
KEPT = ["registration", "manufacturerIcao", "manufacturerName", "model", "typecode",
        "operatorIcao", "operator", "country", "icaoAircraftClass"]
REGISTRATION, MANUFACTURER, MODEL = KEPT.index("registration"), KEPT.index("manufacturerName"), KEPT.index("model")
TYPE, COUNTRY, CLASS = KEPT.index("typecode"), KEPT.index("country"), KEPT.index("icaoAircraftClass")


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


def same(a, b):
    """28BLUE is 28 BLUE."""
    return [c for c in a.upper() if c.isalnum()] == [c for c in b.upper() if c.isalnum()]


def complete(aircraft, path):
    """Adds what Mictronics knows. Returns how many aircraft were added, replaced and completed."""
    with zipfile.ZipFile(path) as archive:
        theirs = json.loads(archive.read("aircrafts.json"))
        types = json.loads(archive.read("types.json"))
    # Countries own blocks of addresses: between two aircraft of Malta, an aircraft is of Malta.
    located = sorted(a for a, row in aircraft.items() if row[COUNTRY])
    added = replaced = completed = 0
    for address, (registration, typecode, *_) in theirs.items():
        address = address.lower()
        name, category, *_ = types.get(typecode, ["", ""])
        # Vehicles, towers, balloons and drones have a type of their own, without a name: OpenSky
        # says more about them ("Airport Fire Vehicle").
        if not name or len(address) != 6 or address.strip("0123456789abcdef"):
            continue
        category = category if len(category) == 3 and category[1] != "0" else ""
        row = aircraft.get(address)
        if row is None or (row[REGISTRATION] and not same(row[REGISTRATION], registration)):
            # Unknown, or the address was given to another aircraft: the airline is no longer true.
            new = [""] * len(KEPT)
            new[REGISTRATION], new[MODEL], new[TYPE], new[CLASS] = registration, name, typecode, category
            at = bisect.bisect(located, address)
            if row is not None:
                new[COUNTRY] = row[COUNTRY]
                if row[TYPE] == typecode:
                    new[MANUFACTURER], new[MODEL], new[CLASS] = row[MANUFACTURER], row[MODEL] or name, row[CLASS] or category
            elif 0 < at < len(located) and aircraft[located[at - 1]][COUNTRY] == aircraft[located[at]][COUNTRY]:
                new[COUNTRY] = aircraft[located[at]][COUNTRY]
            aircraft[address] = new
            added, replaced = added + (row is None), replaced + (row is not None)
        elif not row[REGISTRATION] or not row[TYPE]:
            # The same aircraft. With the same registration and another type, OpenSky is the more
            # precise: Mictronics calls every glider GLIM.
            row[REGISTRATION] = row[REGISTRATION] or registration
            if not row[TYPE]:
                row[TYPE], row[MODEL], row[CLASS] = typecode, row[MODEL] or name, row[CLASS] or category
            completed += 1
    return added, replaced, completed


exports = [a for a in sys.argv[1:] if a.lower().endswith(".zip")]
header, aircraft, skipped = None, {}, 0
for line in fileinput.input([a for a in sys.argv[1:] if a not in exports], openhook=fileinput.hook_encoded("utf-8")):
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

merged = [complete(aircraft, path) for path in exports]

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
for added, replaced, completed in merged:
    print(f"Mictronics: {added} aircraft added, {replaced} replaced, {completed} completed")
print(f"{len(aircraft)} aircraft, {skipped} lines skipped, {OUT.stat().st_size / 1e6:.1f} MB")
