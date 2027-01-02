/**
 * Every text, standard and data source this site relies on. Titles stay in the language of the text: they are what a
 * reader will search for. What each one says for this site is in the texts of the documentation (refs), per language.
 */
export const REF_GROUPS = ['eu', 'wallonia', 'standards', 'data'] as const;
export type RefGroup = typeof REF_GROUPS[number];

export interface Reference { id: string; group: RefGroup; title: string; number: string; url: string }

const eu = (path: string) => `https://eur-lex.europa.eu/eli/${path}/oj`;
const wallex = (path: string) => `https://wallex.wallonie.be/eli/${path}`;

export const REFERENCES = [
  { id: 'end',      group: 'eu', number: 'Directive 2002/49/EC',                         url: eu('dir/2002/49'),       title: 'Assessment and management of environmental noise' },
  { id: 'cnossos',  group: 'eu', number: 'Commission Directive (EU) 2015/996',           url: eu('dir/2015/996'),      title: 'Common noise assessment methods (CNOSSOS-EU)' },
  { id: 'd2021',    group: 'eu', number: 'Commission Delegated Directive (EU) 2021/1226', url: eu('dir_del/2021/1226'), title: 'Adaptation of the common noise assessment methods' },
  { id: 'd2020',    group: 'eu', number: 'Commission Directive (EU) 2020/367',           url: eu('dir/2020/367'),      title: 'Assessment methods for harmful effects of environmental noise' },
  { id: 'r598',     group: 'eu', number: 'Regulation (EU) No 598/2014',                  url: eu('reg/2014/598'),      title: 'Noise-related operating restrictions at Union airports within a Balanced Approach' },
  { id: 'pbn',      group: 'eu', number: 'Implementing Regulation (EU) 2018/1048',       url: eu('reg_impl/2018/1048'), title: 'Airspace usage requirements and operating procedures concerning performance-based navigation' },
  { id: 'ais',      group: 'eu', number: 'Implementing Regulation (EU) 2017/373, Part-AIS', url: eu('reg_impl/2017/373'), title: 'Common requirements for providers of air navigation services, among them aeronautical information' },
  { id: 'db',       group: 'eu', number: 'Directive 96/9/EC',                            url: eu('dir/1996/9'),        title: 'Legal protection of databases' },

  { id: 'loi1973',    group: 'wallonia', number: 'Loi du 18 juillet 1973, art. 1er bis',  url: wallex('loi-decret/1973/07/18/1973071810'), title: 'Loi relative à la lutte contre le bruit' },
  { id: 'decret1994', group: 'wallonia', number: 'Décret du 23 juin 1994',                url: wallex('loi-decret/1994/06/23/1994027390'), title: 'Création et exploitation des aéroports et aérodromes relevant de la Région wallonne' },
  { id: 'acnaw',      group: 'wallonia', number: 'Décret du 8 juin 2001',                 url: wallex('loi-decret/2001/06/08/2001027333'), title: 'Autorité indépendante chargée du contrôle des nuisances sonores aéroportuaires (ACNAW)' },
  { id: 'sonometres', group: 'wallonia', number: 'Arrêté ministériel du 29 mars 2019',    url: wallex('arrete/2019/03/29/2019202623'),     title: 'Localisation des sonomètres sur les aéroports wallons' },
  { id: 'agw2004',    group: 'wallonia', number: 'Arrêté du Gouvernement wallon du 13 mai 2004', url: wallex('arrete/2004/05/13/2004202283'), title: 'Évaluation et gestion du bruit dans l’environnement' },
  { id: 'diapason',   group: 'wallonia', number: 'SOWAER',                                url: 'https://www.sowaer.be/diapason/',          title: 'DIAPASON : sonomètres fixes et trajectoires autour de Liège et de Charleroi' },

  { id: 'doc29',    group: 'standards', number: 'ECAC Doc 29, 5th edition (2026)',  url: 'https://www.ecac-ceac.org/documents/ecac-documents-and-international-agreements', title: 'Standard Method of Computing Noise Contours around Civil Airports' },
  { id: 'annex16',  group: 'standards', number: 'ICAO Annex 16, Volume I',          url: 'https://store.icao.int', title: 'Environmental Protection: Aircraft Noise' },
  { id: 'iso9613',  group: 'standards', number: 'ISO 9613-1:1993',                  url: 'https://www.iso.org/standard/17426.html', title: 'Attenuation of sound during propagation outdoors: absorption of sound by the atmosphere' },
  { id: 'annex15',  group: 'standards', number: 'ICAO Annex 15',                    url: 'https://store.icao.int', title: 'Aeronautical Information Services' },
  { id: 'annex4',   group: 'standards', number: 'ICAO Annex 4 and Doc 8697',        url: 'https://store.icao.int', title: 'Aeronautical Charts' },
  { id: 'doc8168',  group: 'standards', number: 'ICAO Doc 8168 (PANS-OPS)',         url: 'https://store.icao.int', title: 'Aircraft Operations: flight procedures and their construction' },
  { id: 'doc9829',  group: 'standards', number: 'ICAO Doc 9829',                    url: 'https://store.icao.int', title: 'Guidance on the Balanced Approach to Aircraft Noise Management' },

  { id: 'aip',          group: 'data', number: 'skeyes',                 url: 'https://ops.skeyes.be/',                          title: 'AIP Belgium and Luxembourg' },
  { id: 'aip-fr',       group: 'data', number: 'SIA',                    url: 'https://www.sia.aviation-civile.gouv.fr/',        title: 'AIP France' },
  { id: 'zones-spw',    group: 'data', number: 'SPW, CC BY 4.0',         url: 'https://geodata.wallonie.be/id/d7dbb069-f405-4dfb-940f-2ced611998e8', title: 'Bruit des aéroports wallons (Charleroi et Liège)' },
  { id: 'zones-vl',     group: 'data', number: 'Departement Omgeving',   url: 'https://metadata.omgeving.vlaanderen.be/srv/dut/catalog.search#/metadata/d831a9e6-a36e-53c8-8da5-271041b37a7f', title: 'Geluidsbelastingkaart vliegverkeer, internationale luchthavens' },
  { id: 'zones-bxl',    group: 'data', number: 'Bruxelles Environnement, CC BY', url: 'https://geobru-geonetwork.irisnet.be/geonetwork/srv/api/records/3689b63b-97f9-4a93-b603-3adf9412e694', title: 'Zones de limitation du bruit des avions' },
  { id: 'zones-fr',     group: 'data', number: 'Géoportail de l’urbanisme, Licence Ouverte', url: 'https://www.geoportail-urbanisme.gouv.fr/', title: 'Plan d’exposition au bruit de l’aérodrome Nice Côte d’Azur' },
  { id: 'anp',          group: 'data', number: 'EASA',                   url: 'https://www.easa.europa.eu/en/domains/environment/policy-support-and-research/aircraft-noise-and-performance-anp-data', title: 'Aircraft Noise and Performance (ANP) data' },
  { id: 'certificates', group: 'data', number: 'EASA',                   url: 'https://www.easa.europa.eu/en/domains/environment/easa-certification-noise-levels', title: 'Certification noise levels' },
  { id: 'adsblol',      group: 'data', number: 'ODbL 1.0',               url: 'https://www.adsb.lol/docs/open-data/free-adsb-api', title: 'adsb.lol: positions of aircraft' },
  { id: 'opensky',      group: 'data', number: 'OpenSky Network',        url: 'https://opensky-network.org/about/terms-of-use',  title: 'The OpenSky Network: aircraft database and live positions' },
  { id: 'metar',        group: 'data', number: 'NOAA / NWS, public domain', url: 'https://aviationweather.gov/data/api/',        title: 'Aviation Weather Center: METAR reports' },
  { id: 'osm',          group: 'data', number: 'ODbL 1.0',               url: 'https://www.openstreetmap.org/copyright',         title: 'OpenStreetMap: map background' },
  { id: 'openflights',  group: 'data', number: 'ODbL 1.0',               url: 'https://openflights.org/data.php',                title: 'OpenFlights: list of airports' },
  { id: 'photos',       group: 'data', number: 'Planespotters.net',      url: 'https://www.planespotters.net/photo/api',         title: 'Photographs of aircraft, each with the name of its photographer' },
] as const satisfies readonly Reference[];
export type RefId = typeof REFERENCES[number]['id'];
