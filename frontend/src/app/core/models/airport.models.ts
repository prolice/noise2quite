/** Airport record from airports.dat */
export interface AirportDto {
  icao:       string;
  iata:       string;
  name:       string;
  city:       string;
  country:    string;
  lat:        number;
  lon:        number;
  hasVnpFile: boolean;
  /** IANA timezone identifier, e.g. "Europe/Brussels". Empty string if unknown. */
  timezone:   string;
}

/** One direction of a runway, at its threshold. */
export interface RunwayEnd { id: string; lat: number; lon: number; bearing: number; elevationFt?: number | null }
export interface AirportRunway { id: string; lengthM: number; widthM?: number | null; ends: RunwayEnd[] }

/** An airport of the site, as its sheet describes it. */
export interface ActiveAirportDto {
  icao:       string;
  iata:       string | null;
  name:       string;
  city:       string;
  country:    string;
  lat:        number;
  lon:        number;
  radiusKm:   number;
  lamin:      number;
  lomin:      number;
  lamax:      number;
  lomax:      number;
  hasVnpFile: boolean;
  vnpCount:   number;
  /** IANA timezone identifier, e.g. "Europe/Brussels". */
  timezone:   string;
  /** The live traffic of the server is that of this airport. */
  live:       boolean;
  /** What is known of it. What depends on the rest is not shown. */
  knows:      { stations: boolean; ground: boolean; runways: boolean; satelliteAltitude: boolean; forecast: boolean };
  runways:    AirportRunway[];
  /** Latitude and longitude of the public stations. */
  stations:   [number, number][];
}
