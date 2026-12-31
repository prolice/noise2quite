import { Injectable, inject, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { ApiService } from './api.service';
import { ActiveAirportDto } from '../models/airport.models';
import { DEFAULT_AIRPORT, airportCode, forgetAirport } from '../airport/airport-choice';

/** Charleroi before the server answers: a sleeping server takes a while, and the map does not wait for it. */
const CHARLEROI: ActiveAirportDto = {
  icao: 'EBCI', iata: 'CRL', name: 'Brussels South Charleroi Airport', city: 'Charleroi', country: 'Belgium',
  lat: 50.4592, lon: 4.4525, radiusKm: 70, lamin: 49.8302, lomin: 2.9163, lamax: 51.0884, lomax: 5.9887,
  hasVnpFile: true, vnpCount: 0, timezone: 'Europe/Brussels', live: true,
  knows: { stations: true, ground: true, runways: true, satelliteAltitude: true, forecast: true }, runways: [], stations: [],
};
const KEY = 'n2q.airport.sheet';

/** The airport of this page (see airport-choice.ts), and those a visitor may choose. */
@Injectable({ providedIn: 'root' })
export class AirportService {
  private readonly api = inject(ApiService);

  private readonly _active = signal<ActiveAirportDto>(remembered() ?? CHARLEROI);
  readonly active = this._active.asReadonly();
  readonly choice = signal<ActiveAirportDto[]>([]);
  private asked?: Promise<boolean>;

  /** True as soon as the position and the time zone of the airport are known. */
  ready(): Promise<boolean> {
    const asked = this.load();
    return this._active().icao === airportCode() ? Promise.resolve(true) : asked;
  }

  private load(): Promise<boolean> {
    return this.asked ??= firstValueFrom(this.api.getActiveAirport()).then(dto => {
      this._active.set(dto);
      try { sessionStorage.setItem(KEY, JSON.stringify(dto)); } catch { /* asked again next time */ }
      return true;
    }).catch((e: unknown) => {
      this.asked = undefined;
      // Closed, or never there: the page of the default one rather than an empty map. An error of the network changes nothing.
      if (e instanceof HttpErrorResponse && e.status === 404) forgetAirport();
      return false;
    });
  }

  loadChoice(): void { this.api.getAirports().subscribe({ next: all => this.choice.set(all), error: () => { /* the menu says less */ } }); }
}

function remembered(): ActiveAirportDto | null {
  try {
    const dto = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as ActiveAirportDto | null;
    return dto?.icao === airportCode() && airportCode() !== DEFAULT_AIRPORT ? dto : null;
  } catch { return null; }
}
