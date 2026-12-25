import { TestBed } from '@angular/core/testing';
import { beforeEach, expect, it } from 'vitest';
import { Reliability, ReliabilityComponent } from './reliability.component';

beforeEach(() => localStorage.clear());

it('opens at each visit until the visitor says that it is understood', () => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event('close')); };
  const notice = TestBed.inject(Reliability);
  notice.firstVisit();
  expect(notice.open()).toBe(true);

  notice.open.set(false);                      // Escape
  notice.firstVisit();
  expect(notice.open()).toBe(true);

  const f = TestBed.createComponent(ReliabilityComponent);
  f.detectChanges();
  expect(f.nativeElement.textContent).toContain('They are not measured.');
  (f.nativeElement.querySelector('footer button') as HTMLElement).click();
  notice.open.set(false);
  notice.firstVisit();
  expect(notice.open()).toBe(false);
  notice.show();
  expect(notice.open()).toBe(true);
});
