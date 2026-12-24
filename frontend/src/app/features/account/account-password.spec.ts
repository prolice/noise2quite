import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import { AccountComponent } from './account.component';

describe('AccountComponent › change of password', () => {
  let page: AccountComponent;
  let http: HttpTestingController;
  const replace = vi.fn();

  beforeEach(() => {
    replace.mockReset();
    TestBed.configureTestingModule({ providers: [
      provideHttpClient(), provideHttpClientTesting(),
      { provide: AuthService, useValue: { currentUser: () => ({ mustChangePassword: true }), replaceSession: replace } },
      { provide: Router, useValue: { navigate: vi.fn() } },
    ] });
    http = TestBed.inject(HttpTestingController);
    page = TestBed.runInInjectionContext(() => new AccountComponent());
  });

  const change = (current: string, next: string, confirm = next) => {
    [page.currentPassword, page.newPassword, page.confirmPassword] = [current, next, confirm];
    page.onChangePassword();
  };

  it('explains a new password equal to the current one, or typed wrong, without asking the server', () => {
    change('Temporary1234', 'Temporary1234');
    expect(page.pwMsg()).toContain('Show passwords');
    change('Temporary1234', 'Another12345', 'Another1234');
    expect(page.pwMsg()).toContain('not the same');
    change('', 'Another12345');
    expect(page.pwMsg()).toContain('Fill in');
    http.expectNone(() => true);
  });

  it('sends the change, clears the fields and goes on with the new session', () => {
    page.showPasswords.set(true);
    change('Temporary1234', 'Another12345');
    const sent = http.expectOne(r => r.url.endsWith('/api/user/password'));
    expect(sent.request.body).toEqual({ currentPassword: 'Temporary1234', newPassword: 'Another12345' });
    const tokens = { accessToken: 'A', refreshToken: 'R', expiresAt: '' };
    sent.flush(tokens);
    expect(page.pwMsg()).toBe('Password changed successfully.');
    expect([page.currentPassword, page.newPassword, page.confirmPassword, page.showPasswords()]).toEqual(['', '', '', false]);
    expect(replace).toHaveBeenCalledExactlyOnceWith(tokens);
  });
});
