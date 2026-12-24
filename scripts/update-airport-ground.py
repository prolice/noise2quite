#!/usr/bin/env python3
"""Rebuilds resources/ground/<ICAO>.json: runways, taxiways and stands of an airport.

Source: OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright).

    python3 scripts/update-airport-ground.py EBCI 50.445,4.42,50.485,4.50 [answer-of-overpass.json]
"""
import json
import math
import pathlib
import sys
import urllib.parse
import urllib.request

icao, box = sys.argv[1].upper(), sys.argv[2]
OUT = pathlib.Path(__file__).parent.parent / f"backend/src/Noise2Quite.Api/resources/ground/{icao}.json"
QUERY = f"""[out:json][timeout:40];(way["aeroway"~"^(runway|taxiway|taxilane|terminal)$"]({box});
node["aeroway"="parking_position"]({box}););out body;>;out skel qt;"""
TERMINAL_M = 700      # a stand this close to a terminal is for airliners
STAND_M    = 150      # a stand further than this from a taxiway is left out

if len(sys.argv) > 3:
    answer = json.loads(pathlib.Path(sys.argv[3]).read_text())
else:
    request = urllib.request.Request("https://overpass-api.de/api/interpreter",
        urllib.parse.urlencode({"data": QUERY}).encode(), {"User-Agent": "airport-ground-map-script/1.0"})
    with urllib.request.urlopen(request, timeout=60) as reply:
        answer = json.load(reply)

# An element can come twice: with its tags, and as a corner of a way.
points, ways, stands = {}, {}, {}
for e in answer["elements"]:
    if e["type"] == "node":
        points[e["id"]] = (e["lat"], e["lon"])
        if e.get("tags", {}).get("aeroway") == "parking_position" and "ref" in e["tags"]:
            stands[e["id"]] = e["tags"]["ref"]
    elif e.get("tags"):
        ways[e["id"]] = (e["tags"].get("aeroway"), e["tags"].get("ref"), e["nodes"])

lat0 = next(iter(points.values()))[0]
def xy(p): return p[1] * 111_195 * math.cos(math.radians(lat0)), p[0] * 111_195
def metres(a, b): return math.dist(xy(a), xy(b))

nodes, index, edges, runways = [], {}, [], []
def node(key, place):
    if key not in index:
        index[key] = len(nodes)
        nodes.append([round(place[0], 6), round(place[1], 6)])
    return index[key]

for kind, ref, corners in ways.values():
    if kind == "terminal":
        continue
    if kind == "runway":
        runways.append({"name": ref, "from": list(points[corners[0]]), "to": list(points[corners[-1]])})
    for a, b in zip(corners, corners[1:]):
        edges.append([node(a, points[a]), node(b, points[b]), int(kind == "runway")])

terminals = [points[n] for kind, _, corners in ways.values() if kind == "terminal" for n in corners]
parking = []
for key, ref in sorted(stands.items(), key=lambda s: s[1]):
    here, best = xy(points[key]), None
    for i, (a, b, runway) in enumerate(edges):      # the closest place of a taxiway
        if runway:
            continue
        p, q = xy(nodes[a]), xy(nodes[b])
        d = (q[0] - p[0], q[1] - p[1])
        length = d[0] ** 2 + d[1] ** 2
        t = min(1, max(0, ((here[0] - p[0]) * d[0] + (here[1] - p[1]) * d[1]) / length)) if length else 0
        away = math.dist(here, (p[0] + t * d[0], p[1] + t * d[1]))
        if best is None or away < best[0]:
            best = (away, i, t)
    away, i, t = best
    if away > STAND_M:
        continue
    a, b, _ = edges[i]
    join = a if t < 0.02 else b if t > 0.98 else node(f"join{key}", [nodes[a][k] + t * (nodes[b][k] - nodes[a][k]) for k in (0, 1)])
    if join not in (a, b):
        edges[i] = [a, join, 0]
        edges.append([join, b, 0])
    stand = node(f"stand{key}", points[key])
    edges.append([join, stand, 0])
    parking.append({"name": ref, "node": stand, "terminal": min(metres(points[key], t) for t in terminals) < TERMINAL_M})

if not runways or not parking:
    sys.exit("No runway or no stand: the file is not changed.")
OUT.parent.mkdir(exist_ok=True)
OUT.write_text(json.dumps({"source": "OpenStreetMap contributors, ODbL 1.0", "runways": runways, "nodes": nodes, "edges": edges, "stands": parking},
                          separators=(",", ":")) + "\n")
print(f"{OUT}: {len(runways)} runway(s), {len(nodes)} nodes, {len(edges)} edges, {len(parking)} stands ({sum(s['terminal'] for s in parking)} at a terminal)")
print("Others:", [s["name"] for s in parking if not s["terminal"]])
