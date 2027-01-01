/** GET /api/history/density – how many flights passed near each square of the map, added up over several days. */
export interface FlightDensity {
  airport: string;
  lat: number; lon: number;
  /** Days added up, from the first to the last: a day without enough traffic data is left out. */
  days: number; from: string; to: string;
  /** First column and first row (the one in the south) of the squares of `cellM` metres of the Mercator projection. */
  x: number; y: number; width: number; height: number; cellM: number;
  /** A flight counts when it passes this close to the centre of a square, seen from above, below `belowFt` above the airport. */
  withinM: number; belowFt: number;
  /** Further from the airport, some flights are not recorded. */
  knownKm: number;
  /** Gzip, in base64: 16 bits per square, the whole day then the night, each row from west to east. */
  cells: string;
}
