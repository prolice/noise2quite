import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { AuthService } from '../../core/auth/auth.service';
import { SocialButtonsComponent } from './social-buttons.component';

async function shown(providers: string[]): Promise<HTMLElement> {
  TestBed.configureTestingModule({ providers: [{ provide: AuthService, useValue: { socialProviders: async () => providers } }] });
  const page = TestBed.createComponent(SocialButtonsComponent);
  await page.whenStable();
  page.detectChanges();
  return page.nativeElement;
}

describe('buttons of the other services', () => {
  it('are only those of the server, each with its logo', async () => {
    const buttons = [...(await shown(['google', 'twitter'])).querySelectorAll('button')];
    expect(buttons.map(b => b.textContent!.trim())).toEqual(['Continue with Google', 'Continue with X']);
    expect(buttons.every(b => b.querySelector('svg path'))).toBe(true);
  });

  it('leave nothing behind when there is none', async () => {
    expect((await shown([])).textContent!.trim()).toBe('');
  });
});
