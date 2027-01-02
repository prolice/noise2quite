#!/usr/bin/env python3
"""Official noise zones of the airports, for the map: frontend/public/noise-zones/<icao>.json.

EBCI, EBLG: noise exposure plan (PEB) and long-term development plan (PDLT), Service public de Wallonie, CC BY 4.0.
EBBR: Lden contours of a past year (Flemish government), and the three zones of the Brussels order of 27 May 1999.
LFMN: noise exposure plan approved by the prefect on 8 February 2005, in the planning documents of the Métropole Nice Côte d'Azur.
The Walloon PEB is revised every three years, the French one seldom: run this again, check the dates printed, then commit the files.

    python3 scripts/update-noise-zones.py
"""
import json
import ssl
import urllib.parse
import urllib.request
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "frontend/public/noise-zones"
SPW = "https://geoservices.wallonie.be/arcgis/rest/services/INDUSTRIES_SERVICES/BRUIT_AEROPORTS/MapServer/{}/query?where=1%3D1&outFields=*&outSR=4326&geometryPrecision=6&f=geojson"
SPW_ISSUER = "http://secure.globalsign.com/cacert/gsgccr46ovtlsca2025.crt"
FLANDERS_YEAR = 2024
FLANDERS = f"https://www.mercator.vlaanderen.be/raadpleegdienstenmercatorpubliek/wfs?service=WFS&version=2.0.0&request=GetFeature&outputFormat=application/json&srsName=EPSG:4326&typeNames=hh:hh_geluid_vliegver_{FLANDERS_YEAR}"
BRUSSELS = "https://ows.environnement.brussels/noise?service=WFS&version=1.1.0&request=GetFeature&outputFormat=application/json&srsName=EPSG:4326&typeName=aircraft_noise_restriction_zones"

# Typeinf 27: noise exposure plan of an aerodrome. Lden of its zones: article 3 of the order.
# http://piece-jointe-carto.developpement-durable.gouv.fr/NAT003/PEB/PEB_LFMN_08_02_2005.pdf (list of the orders: dgac_peb_arrete_wfs, same service)
NICE = "https://data.geopf.fr/wfs/ows?" + urllib.parse.urlencode({
    "SERVICE": "WFS", "VERSION": "2.0.0", "REQUEST": "GetFeature", "OUTPUTFORMAT": "application/json", "SRSNAME": "EPSG:4326", "TYPENAMES": "wfs_du:info_surf",
    "CQL_FILTER": "typeinf='27' AND partition='DU_200030195'"})
NICE_APPROVED = "2005-02-08"
NICE_ZONES = {"A": (70, None), "B": (65, 70), "C": (56, 65), "D": (50, 56)}

CC_BY = "CC BY 4.0"
SOURCES = {
    "spw": {"name": "Service public de Wallonie (SPW)", "url": "https://geodata.wallonie.be/id/d7dbb069-f405-4dfb-940f-2ced611998e8", "licence": CC_BY},
    "vl": {"name": "Departement Omgeving, Vlaanderen", "url": "https://metadata.omgeving.vlaanderen.be/srv/dut/catalog.search#/metadata/d831a9e6-a36e-53c8-8da5-271041b37a7f", "licence": "Gratis open data licentie Vlaanderen"},
    "bxl": {"name": "Bruxelles Environnement", "url": "https://geobru-geonetwork.irisnet.be/geonetwork/srv/api/records/3689b63b-97f9-4a93-b603-3adf9412e694", "licence": "CC BY"},
    "nice": {"name": "Métropole Nice Côte d’Azur, Géoportail de l’urbanisme", "url": "https://www.geoportail-urbanisme.gouv.fr/", "licence": "Licence Ouverte"},
}
# Lden of each zone, article 1 bis of the law of 18 July 1973.
PLANS = {
    "peb": (1, {"A'": (70, None), "B'": (66, 70), "C'": (61, 66), "D'": (56, 61)}),
    "pdlt": (0, {"A": (70, None), "B": (65, 70), "C": (60, 65), "D": (55, 60)}),
}


def spw_context() -> ssl.SSLContext:
    """That server does not send the certificate of its issuer. It is added here, and is still checked up to a known root."""
    context = ssl.create_default_context()
    context.verify_flags &= ~getattr(ssl, "VERIFY_X509_PARTIAL_CHAIN", 0)
    with urllib.request.urlopen(SPW_ISSUER, timeout=60) as r:
        context.load_verify_locations(cadata=r.read())
    return context


def read(url: str, context: ssl.SSLContext | None = None) -> list[dict]:
    with urllib.request.urlopen(url, timeout=180, context=context) as r:
        return json.load(r)["features"]


def polygons(features: list[dict]) -> list:
    """[latitude, longitude], to the metre."""
    out = []
    for g in (f["geometry"] for f in features):
        for polygon in [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]:
            rings = []
            for ring in polygon:
                points = [[round(p[1], 5), round(p[0], 5)] for p in ring]
                points = [p for i, p in enumerate(points) if i == 0 or p != points[i - 1]]
                if len(points) >= 4:
                    rings.append(points)
                elif not rings:
                    break   # an outline smaller than a metre: nothing to draw, nor its holes
            if rings:
                out.append(rings)
    return out


def write(icao: str, sets: list[dict]) -> None:
    for s in sets:
        assert s["bands"] and all(b["polygons"] for b in s["bands"]), (icao, s["id"])
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / f"{icao.lower()}.json"
    path.write_text(json.dumps({"icao": icao, "sets": sets}, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(path.name, f"{path.stat().st_size // 1024} kB", [(s["id"], [(b["id"], b.get("published")) for b in s["bands"]]) for s in sets])


def main() -> None:
    context = spw_context()
    plans = {k: read(SPW.format(layer), context) for k, (layer, _) in PLANS.items()}
    for icao, name in (("EBCI", "Charleroi"), ("EBLG", "Liège")):
        sets = []
        for k, (_, zones) in PLANS.items():
            bands = []
            for zone, (low, high) in zones.items():
                found = [f for f in plans[k] if f["properties"]["NOM_AEROPORT"] == name and f["properties"]["ZONAGE"] == f"Zone {zone}"]
                day, month, year = found[0]["properties"]["NIVEAU_BRUIT"][-10:].split("-")
                bands.append({"id": zone, "min": low, "max": high, "published": f"{year}-{month}-{day}", "polygons": polygons(found)})
            sets.append({"id": k, "source": SOURCES["spw"], "bands": bands})
        write(icao, sets)

    contours = [f for f in read(FLANDERS) if f["properties"]["airport"] == "brussel"]
    levels = sorted({f["properties"]["noise_lvl"] for f in contours}, reverse=True)
    zones = read(BRUSSELS)
    write("EBBR", [
        {"id": "lden", "year": FLANDERS_YEAR, "source": SOURCES["vl"], "bands": [
            {"id": str(n), "min": n, "max": None if n == levels[0] else n + 5, "polygons": polygons([f for f in contours if f["properties"]["noise_lvl"] == n])} for n in levels]},
        {"id": "bxl", "source": SOURCES["bxl"], "bands": [
            {"id": str(n), "min": None, "max": None, "polygons": polygons([f for f in zones if f["properties"]["code_zone"] == n])} for n in (2, 1, 0)]},
    ])


    plan = [f for f in read(NICE) if "Nice" in f["properties"]["libelle"]]
    assert len(plan) == len(NICE_ZONES), "one shape for each zone of Nice"
    write("LFMN", [{"id": "pebfr", "approved": NICE_APPROVED, "source": SOURCES["nice"], "bands": [
        {"id": z, "min": low, "max": high, "polygons": polygons([f for f in plan if f["properties"]["txt"] == f"Zone {z}"])} for z, (low, high) in NICE_ZONES.items()]}])


if __name__ == "__main__":
    main()
