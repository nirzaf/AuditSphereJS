import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { Portal } from './portal';
import { PortalAuthClient } from './portal-auth-client';

const auth = {
  hasSession: vi.fn(),
  secondStep: vi.fn(),
  login: vi.fn(),
  redeemInvitation: vi.fn(),
  me: vi.fn(),
  setFirstPassword: vi.fn(),
  completePasswordReset: vi.fn(),
  logout: vi.fn(),
};

const key = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

describe('Client portal authentication', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.hasSession.mockReturnValue(false);
    auth.secondStep.mockReturnValue(of({ ready: false, key, uri: 'otpauth://totp/x?secret=' + key }));
    auth.login.mockReturnValue(of({ mustChangePassword: false }));
    auth.redeemInvitation.mockReturnValue(of({ mustChangePassword: true }));
    auth.me.mockReturnValue(of({ id: 'portal-user', email: 'client@example.test', mustChangePassword: false }));
    auth.setFirstPassword.mockReturnValue(of({ mustChangePassword: false }));
    auth.completePasswordReset.mockReturnValue(of({ passwordReset: true, signedOut: true }));
    auth.logout.mockReturnValue(of({ signedOut: true }));
    TestBed.configureTestingModule({ providers: [{ provide: PortalAuthClient, useValue: auth }] });
  });
  afterEach(() => TestBed.resetTestingModule());

  it('redeems an invitation, sets up the sign-in app and the password, then clears local identity on sign out', async () => {
    auth.me.mockReturnValueOnce(of({ id: 'portal-user', email: 'client@example.test', mustChangePassword: true }))
      .mockReturnValueOnce(of({ id: 'portal-user', email: 'client@example.test', mustChangePassword: false }));
    const fixture = TestBed.createComponent(Portal);
    fixture.detectChanges();
    const invitationTab = [...fixture.nativeElement.querySelectorAll('button')].find((button: HTMLButtonElement) => button.textContent.includes('Use invitation')) as HTMLButtonElement;
    invitationTab.click();
    fixture.detectChanges();
    const codeInput = fixture.nativeElement.querySelector('#invitation-token') as HTMLInputElement;
    codeInput.value = 'a'.repeat(64);
    codeInput.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    const continueButton = [...fixture.nativeElement.querySelectorAll('button')].find((button: HTMLButtonElement) => button.textContent.includes('Continue securely')) as HTMLButtonElement;
    continueButton.click();
    await vi.waitFor(() => expect(fixture.componentInstance.mode()).toBe('first-password'));
    fixture.detectChanges();
    expect(auth.redeemInvitation).toHaveBeenCalledWith('a'.repeat(64));
    expect(fixture.nativeElement.textContent).toContain('ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567');
    expect(fixture.nativeElement.querySelector('svg[role="img"] path').getAttribute('d')).toMatch(/^M0 0h1v1h-1z/);
    expect(fixture.nativeElement.querySelector('.portal-steps a').getAttribute('href')).toBe('otpauth://totp/x?secret=' + key);

    const password = fixture.nativeElement.querySelector('#new-password') as HTMLInputElement;
    password.value = 'LongEnoughPass123';
    password.dispatchEvent(new Event('input', { bubbles: true }));
    const digits = fixture.nativeElement.querySelector('#new-code') as HTMLInputElement;
    digits.value = '012 345';
    digits.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    const setButton = [...fixture.nativeElement.querySelectorAll('button')].find((button: HTMLButtonElement) => button.textContent.includes('Set password')) as HTMLButtonElement;
    setButton.click();
    await vi.waitFor(() => expect(fixture.componentInstance.mode()).toBe('signed-in'));
    fixture.detectChanges();
    expect(auth.setFirstPassword).toHaveBeenCalledWith('LongEnoughPass123', '012345');
    expect(fixture.nativeElement.innerHTML).not.toContain('ABCD EFGH');
    expect(fixture.componentInstance.app()).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('client@example.test');
    const signOut = [...fixture.nativeElement.querySelectorAll('button')].find((button: HTMLButtonElement) => button.textContent.includes('Sign out')) as HTMLButtonElement;
    signOut.click();
    await vi.waitFor(() => expect(fixture.componentInstance.mode()).toBe('login'));
    expect(fixture.componentInstance.identity()).toBeNull();
    expect(auth.logout).toHaveBeenCalledOnce();
    fixture.destroy();
  });

  it('takes the code of an e-mailed link out of the address bar and uses it only on a click', async () => {
    const link = () => { history.replaceState(null, '', '/portal#invitation=' + 'b'.repeat(64)); };
    link();
    const fixture = TestBed.createComponent(Portal);
    fixture.detectChanges();
    expect(location.pathname + location.hash).toBe('/portal');
    expect(fixture.componentInstance.mode()).toBe('link');
    expect(auth.redeemInvitation).not.toHaveBeenCalled();
    expect(fixture.nativeElement.innerHTML).not.toContain('b'.repeat(64));
    const button = [...fixture.nativeElement.querySelectorAll('button')].find((b: HTMLButtonElement) => b.textContent.includes('Continue')) as HTMLButtonElement;
    button.click();
    await vi.waitFor(() => expect(fixture.componentInstance.mode()).toBe('first-password'));
    expect(auth.redeemInvitation).toHaveBeenCalledExactlyOnceWith('b'.repeat(64));
    expect(fixture.componentInstance.invitationModel().token).toBe('');

    // Someone who is signed in keeps their own session when another link is opened in the same window.
    fixture.componentInstance.identity.set({ email: 'client@example.test' });
    link();
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(fixture.componentInstance.mode()).toBe('first-password');
    history.replaceState(null, '', '/');
    fixture.destroy();
  });

  it('goes on after a reload of the page: with the set-up, or signed in', async () => {
    auth.hasSession.mockReturnValue(true);
    auth.me.mockReturnValueOnce(of({ id: 'portal-user', email: 'client@example.test', mustChangePassword: true }));
    auth.secondStep.mockReturnValueOnce(of({ ready: true }));
    const setup = TestBed.createComponent(Portal);
    await vi.waitFor(() => expect(setup.componentInstance.mode()).toBe('first-password'));
    setup.detectChanges();
    expect(setup.nativeElement.textContent).toContain('Confirm it with the code that the sign-in app on your phone shows now.');
    expect(setup.nativeElement.querySelector('svg')).toBeNull();
    auth.setFirstPassword.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 403 })));
    setup.componentInstance.passwordModel.set({ password: 'LongEnoughPass123', code: '999999' });
    await setup.componentInstance.setFirstPassword(new Event('submit'));
    setup.detectChanges();
    expect(setup.nativeElement.querySelector('[role="alert"]').textContent).toContain('Enter the next code from your phone');
    expect(setup.componentInstance.passwordModel()).toEqual({ password: 'LongEnoughPass123', code: '' });
    setup.destroy();

    const signedIn = TestBed.createComponent(Portal);
    await vi.waitFor(() => expect(signedIn.componentInstance.mode()).toBe('signed-in'));
    signedIn.destroy();
    auth.me.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 401 })));
    const expired = TestBed.createComponent(Portal);
    await vi.waitFor(() => expect(expired.componentInstance.busy()).toBe(false));
    expect([expired.componentInstance.mode(), expired.componentInstance.error()]).toEqual(['login', '']);
    expired.destroy();
  });

  it('shows a non-enumerating sign-in error when credentials are rejected', async () => {
    auth.login.mockReturnValue(throwError(() => new Error('invalid credentials')));
    const fixture = TestBed.createComponent(Portal);
    fixture.detectChanges();
    fixture.componentInstance.loginModel.set({ email: 'client@example.test', password: 'wrong-password', code: '012345' });
    await fixture.componentInstance.signIn(new Event('submit'));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('We could not sign you in.');
    expect(fixture.nativeElement.textContent).not.toContain('invalid credentials');
    expect(fixture.componentInstance.loginModel()).toEqual({ email: 'client@example.test', password: 'wrong-password', code: '' });
    fixture.destroy();
  });

  it('completes a one-time password reset and returns to sign in', async () => {
    const fixture = TestBed.createComponent(Portal);
    fixture.detectChanges();
    fixture.componentInstance.selectMode('reset-token');
    fixture.detectChanges();
    fixture.componentInstance.resetModel.set({ token: 'b'.repeat(64), password: 'ResetPassword123' });
    await fixture.componentInstance.completeReset(new Event('submit'));
    fixture.detectChanges();
    expect(auth.completePasswordReset).toHaveBeenCalledWith('b'.repeat(64), 'ResetPassword123');
    expect(fixture.componentInstance.mode()).toBe('login');
    expect(fixture.nativeElement.textContent).toContain('Password updated. You can now sign in');
    fixture.destroy();
  });
});
