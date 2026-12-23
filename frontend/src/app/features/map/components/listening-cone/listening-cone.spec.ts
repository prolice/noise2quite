import { TestBed } from '@angular/core/testing';
import { describe, it, expect } from 'vitest';
import { ListeningConeComponent, coneReachM } from './listening-cone';

describe('listening cone', () => {
  it('gets wider with the height', () => {
    expect(coneReachM(300, 60, 5)).toBeCloseTo(520, 0);
    expect(coneReachM(600, 60, 5)).toBeCloseTo(1039, 0);
    expect(coneReachM(600, 75, 5)).toBeCloseTo(2239, 0);
  });

  it('stops at its length', () => {
    expect(coneReachM(4000, 60, 5)).toBeCloseTo(3000, 0);
    expect(coneReachM(5000, 60, 5)).toBe(0);
  });

  it('is the whole sky at 90 degrees', () => {
    expect(coneReachM(3000, 90, 5)).toBeCloseTo(4000, 0);
  });

  it('shows its angle, its length and its width', () => {
    const f = TestBed.createComponent(ListeningConeComponent);
    f.componentRef.setInput('halfAngleDeg', 60);
    f.componentRef.setInput('lengthKm', 1);
    f.detectChanges();
    const text = (f.nativeElement as HTMLElement).textContent!.replace(/\s+/g, ' ');
    expect(text).toContain('60°');
    expect(text).toContain('1 km');
    expect(text).toContain('600 m0.8 km');
    expect(text).toContain('1,500 mnot heard');
  });
});
