import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ɵresolveComponentResources as resolveResources } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AdminService } from '../../../core/services/admin.service';
import { AirportService } from '../../../core/services/airport.service';
import { AdminBarComponent } from './admin-bar.component';

beforeAll(() => resolveResources(() => Promise.resolve('')));

const LIST = [{ sheet: { icao: 'EBCI', city: 'Charleroi', open: true } }, { sheet: { icao: 'EBLG', city: 'Liege', open: false } }];
function bar(scope?: string, answer = of(LIST) as unknown) {
  const getAirportStates = vi.fn(() => answer);
  TestBed.configureTestingModule({ imports: [AdminBarComponent], providers: [provideRouter([]),
    { provide: AdminService, useValue: { getAirportStates } }, { provide: AirportService, useValue: { active: () => ({ icao: 'EBCI', city: 'Charleroi' }) } }] });
  const f = TestBed.createComponent(AdminBarComponent);
  f.componentRef.setInput('active', '/admin/nights');
  if (scope) f.componentRef.setInput('scope', scope);
  f.detectChanges();
  return { place: f.nativeElement.querySelector('.place') as HTMLElement, select: f.nativeElement.querySelector('.place select') as HTMLSelectElement | null, getAirportStates, f };
}

describe('Bar of the administration', () => {
  it('says the airport of the page, and offers the others, those being prepared too', () => {
    const { select, f } = bar();
    expect(select!.value).toBe('EBCI');
    expect([...select!.options].map(o => o.textContent)).toEqual(['EBCI · Charleroi', 'EBLG · Liege (In preparation)']);
    expect(document.title).toBe('EBCI · Admin · Noise2Quite');
    f.destroy();
    expect(document.title).not.toContain('EBCI');
  });

  it('still says it when the list cannot be read', () => {
    expect(bar(undefined, throwError(() => new Error('down'))).select!.options[0].textContent).toBe('EBCI · Charleroi');
  });

  it('says when a page is the same for all airports, and which airport is being changed', () => {
    const site = bar('site');
    expect(site.place.textContent).toBe('All airports');
    expect(site.getAirportStates).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    expect(bar('EBLG').place.textContent).toContain('EBLG');
  });

  it('is in every page of the administration', () => {
    const folder = 'src/app/features/admin';
    const pages = [...readFileSync(join(folder, 'admin.routes.ts'), 'utf8').matchAll(/import\('\.\/(.+?)'\)/g)].map(m => m[1]);
    expect(pages.length).toBeGreaterThan(11);
    const without = pages.filter(p => {
      const dir = join(folder, p, '..');
      return !readdirSync(dir).filter(f => /\.(html|ts)$/.test(f)).some(f => /<app-admin-(bar|page) active=/.test(readFileSync(join(dir, f), 'utf8')));
    });
    expect(without).toEqual([]);
  });
});
