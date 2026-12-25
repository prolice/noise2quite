import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { expect, it, vi } from 'vitest';
import { NoiseTickService } from '../../services/noise-tick.service';
import { StationLocatorService } from '../../services/station-locator';
import { StationTableComponent } from './station-table.component';

it('gives the level of each station in figures and in words, and never a level without data', () => {
  const data = new Map<string, unknown>([['F101', { hasData: true, lpTotal_dB: 47.6, aircraftCount: 1 }], ['F102', { hasData: true, lpTotal_dB: 61, aircraftCount: 2 }], ['F103', { hasData: false, lpTotal_dB: 0, aircraftCount: 0 }]]);
  const locate = vi.fn();
  TestBed.configureTestingModule({ providers: [
    { provide: NoiseTickService, useValue: { data$: new BehaviorSubject(data), snapshot: data } },
    { provide: StationLocatorService, useValue: { stations: signal(['F101', 'F102', 'F103'].map(id => ({ id, name: 'Street ' + id, lat: 50, lon: 4 }))), locate } },
  ] });
  const f = TestBed.createComponent(StationTableComponent);
  f.detectChanges();
  const rows = () => [...f.nativeElement.querySelectorAll('tbody tr')].map(r => (r as HTMLElement).textContent!.replace(/\s+/g, ' ').trim());
  expect(rows().map(r => r.slice(0, 16))).toEqual(['F101 Street F101', 'F102 Street F102', 'F103 Street F103']);
  expect(rows()[0]).toMatch(/48\s*Moderate/);
  expect(rows()[2]).not.toMatch(/Quiet|\b0\b/);
  f.nativeElement.querySelectorAll('thead button')[1].click();
  f.detectChanges();
  expect(rows()[0]).toMatch(/61\s*Loud/);
  f.nativeElement.querySelector('tbody button').click();
  expect(locate).toHaveBeenCalledWith('F102');
});
