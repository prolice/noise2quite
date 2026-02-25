/**
 * Mirrors Noise2Quite.Api.Models.PlanePhotoResponse (C# record).
 * Returned by GET /api/aircraft/{icao24}/photo.
 */
export interface PlanePhoto {
  thumbnailSrc:  string;
  link:          string;
  photographer:  string;
  aircraftReg:   string | null;
  aircraftType:  string | null;
  airline:       string | null;
}


