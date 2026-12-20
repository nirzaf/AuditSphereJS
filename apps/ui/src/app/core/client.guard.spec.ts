import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { describe, expect, it } from 'vitest';
import { clientGuard } from './client.guard';
import { SessionService } from './session';

@Component({ template: '' })
class Destination {}

const id = 'ab123456-789a-4abc-8def-012345678901';
const original = '/portal/requests/' + id;
const native = '/portal/text-requests/' + id;

describe('saved portal request links', () => {
  async function visit(url: string, actor: { staff: boolean; nativePortalAccount?: boolean } | null, refreshed = true) {
    TestBed.configureTestingModule({ providers: [
      provideRouter([
        { path: 'app', component: Destination },
        { path: 'portal', component: Destination, canActivate: [clientGuard] },
        { path: 'portal/requests/:id', component: Destination, canActivate: [clientGuard] },
        { path: 'portal/text-requests/:id', component: Destination, canActivate: [clientGuard] },
        { path: 'portal/accounting/journals/:id', component: Destination, canActivate: [clientGuard] },
      ]),
      { provide: SessionService, useValue: { refresh: async () => refreshed, current: () => actor } },
    ] });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    return TestBed.inject(Router).url;
  }

  const client = { staff: false, nativePortalAccount: true };
  it('preserves the exact request and drops unrelated URL state', async () => {
    expect(await visit('/portal/requests/' + id.toUpperCase() + '?other=ignored#old', client)).toBe(native);
  });
  it('retains the original request screen for earlier accounts', async () => {
    expect(await visit(original, { staff: false })).toBe(original);
  });
  it('leaves journal links alone', async () => {
    const journal = '/portal/accounting/journals/' + id;
    expect(await visit(journal, client)).toBe(journal);
  });
  it('sends staff to their own workspace', async () => {
    expect(await visit(original, { staff: true })).toBe('/app');
  });
  it('rejects a failed refresh even with a cached account', async () => {
    expect(await visit(original, client, false)).toBe('/');
  });
  it('rejects an absent identity', async () => {
    expect(await visit(original, null)).toBe('/');
  });
  it('does not turn malformed request IDs into native links', async () => {
    expect(await visit('/portal/requests/not-an-id', client)).toBe('/portal');
  });
});
