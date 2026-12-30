import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../core/auth/auth.service';
import { TwoFactorComponent, qrPath } from './two-factor.component';

describe('second step of the sign-in, in the account', () => {
  const replaceSession = vi.fn();
  let page: ComponentFixture<TwoFactorComponent>, http: HttpTestingController;
  const text   = () => page.nativeElement.textContent as string;
  const button = (name: string) => [...page.nativeElement.querySelectorAll('button')].find((b: HTMLElement) => b.textContent!.trim() === name) as HTMLButtonElement;
  const answer = (path: string, body: object, options = {}) => { http.expectOne(r => r.url.endsWith(path)).flush(body, options); page.detectChanges(); };
  const type   = async (value: string) => {
    page.detectChanges();
    await page.whenStable();
    const field = page.nativeElement.querySelector('input') as HTMLInputElement;
    field.value = value;
    field.dispatchEvent(new Event('input'));
    page.detectChanges();
  };

  beforeEach(() => {
    replaceSession.mockReset();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), { provide: AuthService, useValue: { replaceSession } }] });
    http = TestBed.inject(HttpTestingController);
    page = TestBed.createComponent(TwoFactorComponent);
    page.componentInstance.hasPassword = true;
    page.detectChanges();
  });

  it('goes from the password to the recovery codes, and takes the new session', async () => {
    answer('/two-factor', { enabled: false, required: true, recoveryCodesLeft: 0 });
    button('Turn on').click();
    await type('secret');
    button('Continue').click();
    answer('/setup', { secret: 'ABCDEFGH', uri: 'otpauth://totp/x?secret=ABCDEFGH' });
    expect(page.nativeElement.querySelector('svg path').getAttribute('d')).toContain('h1v1h-1z');
    expect(text()).toContain('ABCD EFGH');

    await type('123456');
    button('Turn on').click();
    answer('/enable', { recoveryCodes: ['AAAA-BBBB-CCCC'], tokens: { accessToken: 'new' } });
    expect(replaceSession).toHaveBeenCalledWith({ accessToken: 'new' });
    expect(text()).toContain('AAAA-BBBB-CCCC');
    answer('/two-factor', { enabled: true, required: false, recoveryCodesLeft: 10 });
    expect(text()).toContain('AAAA-BBBB-CCCC');   // until they are said to be kept
    button('I have kept them').click();
    page.detectChanges();
    expect(text()).not.toContain('AAAA-BBBB-CCCC');
  });

  it('turns it off with a code only', async () => {
    answer('/two-factor', { enabled: true, required: false, recoveryCodesLeft: 3 });
    button('Turn off').click();
    await type('000000');
    button('Turn off').click();
    answer('/disable', { error: 'This code is not right, or has already been used.' }, { status: 400, statusText: '' });
    expect(text()).toContain('not right');
    expect(replaceSession).not.toHaveBeenCalled();
  });

  it('draws the three corners of a QR code', () => {
    const { size, path } = qrPath('otpauth://totp/x');
    for (const [x, y] of [[0, 0], [size - 1, 0], [0, size - 1]]) expect(path).toContain(`M${x} ${y}h`);
    expect(path).not.toContain(`M${size} `);
  });
});
