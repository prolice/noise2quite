import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ApiService } from '../../../core/services/api.service';
import { NoiseTickService } from './noise-tick.service';

describe('NoiseTickService', () => {
  it('asks for the levels even without aircraft, so that points do not keep an old one', () => {
    const quiet = { pointId: 'p1', lpTotal_dB: 0, aircraftCount: 0, capturedAtUtc: '', hasData: false };
    const api = { computeNoiseFromVisible: vi.fn(() => of([quiet])) };
    TestBed.configureTestingModule({ providers: [NoiseTickService, { provide: ApiService, useValue: api }] });
    const service = TestBed.inject(NoiseTickService);

    service.start();
    service.pushInterpolatedFrame([]);

    expect(api.computeNoiseFromVisible).toHaveBeenCalledWith([]);
    expect(service.getLatest('p1')?.hasData).toBe(false);
    service.stop();
  });
});
