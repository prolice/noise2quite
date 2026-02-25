import { NoiseDataResponse } from './noise.models';

/** Mirrors WikidataAircraftType C# record. */
export interface WikidataAircraftType {
  wikidataUri:    string;
  label:          string;
  icaoDesignator: string | null;
  iataCode:       string | null;
  manufacturer:   string | null;
  modelName:      string | null;
}

/** Mirrors AirportInfo C# record. */
export interface AirportInfo {
  icao:    string;
  iata:    string | null;
  name:    string | null;
  city:    string | null;
  country: string | null;
}

/** Mirrors FlightRouteInfo C# record. */
export interface FlightRouteInfo {
  icao24:             string;
  callsign:           string | null;
  originAirport:      AirportInfo | null;
  destinationAirport: AirportInfo | null;
  firstSeen:          number | null;
  lastSeen:           number | null;
  provider:           string;
  note:               string | null;
}

/** Mirrors OpenSkyAircraftMetadata C# record. */
export interface OpenSkyAircraftMetadata {
  icao24:             string | null;
  registration:       string | null;
  manufacturerName:   string | null;
  manufacturerIcao:   string | null;
  model:              string | null;
  /** ICAO type designator — most authoritative type source (e.g. "B738"). */
  typecode:           string | null;
  serialNumber:       string | null;
  lineNumber:         string | null;
  icaoAircraftClass:  string | null;
  operator:           string | null;
  operatorIcao:       string | null;
  operatorIata:       string | null;
  operatorCallsign:   string | null;
  country:            string | null;
  categoryDescription: string | null;
}

/** Mirrors AircraftTypeResponse C# record. */
export interface AircraftTypeResponse {
  icao24:           string;
  wikidataType:     WikidataAircraftType      | null;
  noiseData:        NoiseDataResponse         | null;
  noiseQueryString: string                    | null;
  typeSource:       string;
  hintsTried:       string[];
  flightRoute:      FlightRouteInfo           | null;
  /** OpenSky metadata: typecode, model, operator, registration. */
  metadata:         OpenSkyAircraftMetadata   | null;
}

