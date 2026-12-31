import { inject } from '@angular/core';
import { AirportService } from '../services/airport.service';

/** The pages about an airport wait until its position and its time zone are known. */
export const airportReady = (): Promise<boolean> => inject(AirportService).ready();
