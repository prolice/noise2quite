import { ActiveAirportDto, AirportRunway } from './airport.models';

/** What an administrator fills in for an airport (AirportSheet on the server). */
export interface AirportSheet {
  icao: string; iata: string | null; name: string; city: string; country: string;
  lat: number; lon: number; timezone: string; elevationM: number;
  /** Height of mean sea level above the ellipsoid there; null: the altitudes given by satellites are not used. */
  geoidUndulationM: number | null;
  radiusKm: number; runways: AirportRunway[];
  /** Visitors may choose it. */
  open: boolean;
  /** The night agent saves its flights and computes its noise. */
  nightly: boolean;
}
export interface AirportState {
  sheet: AirportSheet; shipped: boolean; default: boolean; knows: ActiveAirportDto['knows']; stations: number;
  /** Stands of its ground map; null without a map. */
  stands: number | null; groundOnline: boolean; routes: boolean; charts: boolean;
  /** Departures over the sea are checked when they come back over land. Null: its coast was never read. */
  landReturn: LandReturnChoice | null;
  /** The latest day whose flights are saved, among the last ones. */
  lastDay: string | null;
}
export interface LandReturnChoice { enabled: boolean; minFt: number }
/** Outlines of the land, [lat, lon], in the box: south, west, north, east. */
export interface AirportCoast { land: [number, number][][]; box: [number, number, number, number]; source: string }
export interface AirportProposal { sheet: AirportSheet; known: boolean }
export interface AirportSurvey { runways: AirportRunway[]; taxiways: number; stands: number; source: string }
