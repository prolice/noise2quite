import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../core/auth/auth.service';
import { DeleteAccountComponent } from './delete-account.component';

describe('deletion of the account', () => {
  const accountDeleted = vi.fn();
  let page: ComponentFixture<DeleteAccountComponent>, http: HttpTestingController;
  const button = (name: string) => [...page.nativeElement.querySelectorAll('button')].find((b: HTMLElement) => b.textContent!.trim() === name) as HTMLButtonElement;

  beforeEach(() => {
    accountDeleted.mockReset();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), { provide: AuthService, useValue: { accountDeleted } }] });
    http = TestBed.inject(HttpTestingController);
    page = TestBed.createComponent(DeleteAccountComponent);
    page.componentRef.setInput('hasPassword', true);
    page.detectChanges();
  });

  const type = (value: string) => {
    const field = page.nativeElement.querySelector('input') as HTMLInputElement;
    field.value = value;
    field.dispatchEvent(new Event('input'));
    page.detectChanges();
  };

  it('asks for the password, and signs out only once the server has erased it', async () => {
    button('Delete my account').click();
    page.detectChanges();
    await page.whenStable();
    expect(button('Delete for good').disabled).toBe(true);
    http.expectNone(() => true);

    type('wrong');
    button('Delete for good').click();
    http.expectOne(r => r.url.endsWith('/api/user/delete')).flush({ error: 'This is not right. The account was not deleted.' }, { status: 400, statusText: '' });
    page.detectChanges();
    expect(page.nativeElement.querySelector('.bad').textContent).toContain('not deleted');
    expect(accountDeleted).not.toHaveBeenCalled();

    button('Delete for good').click();
    http.expectOne(r => r.body.confirmation === 'wrong').flush(null, { status: 204, statusText: '' });
    expect(accountDeleted).toHaveBeenCalledOnce();
  });

  it('asks for the address when there is no password', async () => {
    page.componentRef.setInput('hasPassword', false);
    button('Delete my account').click();
    page.detectChanges();
    expect(page.nativeElement.querySelector('input').type).toBe('email');
  });
});
