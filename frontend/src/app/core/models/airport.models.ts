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

/** Full active airport with computed bbox */
export interface ActiveAirportDto {
  icao:       string;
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
  /** IANA timezone identifier, e.g. "Europe/Brussels". Empty string if unknown. */
  timezone:   string;
}

export interface SetActiveAirportRequest {
  icao:     string;
  radiusKm: number;
}

