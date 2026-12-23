/** Mirrors the C# MetarObservation record. */
export interface MetarObservation {
  icaoId?:         string;
  rawOb?:          string;
  temp?:           number;   // °C
  dewp?:           number;   // °C
  altim?:          number;   // hPa
  wspd?:           number;   // knots
  wdir?:           number;   // degrees FROM
  wgst?:           number;   // gust knots
  visib?:          number;   // statute miles (parsed numeric value)
  visibRaw?:       string;   // original string from API, e.g. "6+" or "10+"
  wdirVariable?:   boolean;  // true when wind direction is VRB
  wxString?:       string;
  clouds?:         string;
  lat?:            number;
  lon?:            number;
  reportTime?:     string;   // ISO-8601 UTC, rounded to the hour
  observedAtUtc:   string;
  flightCategory?: string;   // VFR | MVFR | IFR | LIFR

  // Decoded convenience fields set by the backend
  windSpeedMs?:    number;   // m/s
  weatherLabel?:   string;
  weatherIcon?:    string;   // sun | partly-cloudy | cloud | rain | snow | fog | storm
}


