import { NoiseDataResponse } from './noise.models';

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

/** Mirrors CsvAircraftRecord C# record: the aircraft in the registry of the server. */
export interface AircraftRecord {
  icao24:           string;
  registration:     string | null;
  manufacturerCode: string | null;
  manufacturerName: string | null;
  model:            string | null;
  /** ICAO type designator (e.g. "B738"). */
  typecode:         string | null;
  operatorIcao:     string | null;
  operatorName:     string | null;
  country:          string | null;
  /** ICAO description, such as L2J. */
  aircraftClass:    string | null;
}

/** Mirrors AircraftTypeResponse C# record. */
export interface AircraftTypeResponse {
  icao24:           string;
  noiseData:        NoiseDataResponse | null;
  noiseQueryString: string            | null;
  /** Who gave the type: the registry, the photo, or nobody. */
  typeSource:       'registry' | 'photo' | 'none';
  flightRoute:      FlightRouteInfo   | null;
  metadata:         AircraftRecord    | null;
}
