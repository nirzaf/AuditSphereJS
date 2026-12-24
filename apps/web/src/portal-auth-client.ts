import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import {
  portalAuthResultSchema,
  portalFirstPasswordRequestSchema,
  portalIdentitySchema,
  portalInvitationRedeemRequestSchema,
  portalLoginRequestSchema,
  portalLogoutResultSchema,
  portalPasswordResetRequestSchema,
  portalPasswordResetResultSchema,
  portalSecondStepSchema,
} from '@auditsphere/contracts';
import type {
  PortalAuthResult,
  PortalIdentity,
  PortalLogoutResult,
  PortalPasswordResetResult,
  PortalSecondStep,
} from '@auditsphere/contracts';
import type { z } from 'zod';
import { map, type Observable } from 'rxjs';
import { parseContractValue } from './api-client';

@Injectable({ providedIn: 'root' })
export class PortalAuthClient {
  private readonly http = inject(HttpClient);
  private readonly base = '/api/v1/portal/auth';

  /** Whether this browser may still be signed in. The server decides; this only avoids a request that must fail. */
  hasSession(): boolean { return this.cookie('auditsphere_portal_csrf') !== ''; }

  login(email: string, password: string, code: string): Observable<PortalAuthResult> {
    const body = portalLoginRequestSchema.parse({ email, password, code });
    return this.post(this.base + '/login', body, portalAuthResultSchema);
  }

  redeemInvitation(token: string): Observable<PortalAuthResult> {
    const body = portalInvitationRedeemRequestSchema.parse({ token });
    return this.post(this.base + '/invitations/redeem', body, portalAuthResultSchema);
  }

  me(): Observable<PortalIdentity> {
    return this.http.get<unknown>(this.base + '/me', { withCredentials: true }).pipe(
      map((payload) => parseContractValue(portalIdentitySchema, payload)),
    );
  }

  /** Tells whether the person has a sign-in app, otherwise starts one and answers its key. */
  secondStep(): Observable<PortalSecondStep> {
    return this.post(this.base + '/second-step', {}, portalSecondStepSchema, this.csrf());
  }

  setFirstPassword(password: string, code: string): Observable<PortalAuthResult> {
    const body = portalFirstPasswordRequestSchema.parse({ password, code });
    return this.post(this.base + '/first-password', body, portalAuthResultSchema, this.csrf());
  }

  completePasswordReset(token: string, password: string): Observable<PortalPasswordResetResult> {
    const body = portalPasswordResetRequestSchema.parse({ token, password });
    return this.post(this.base + '/password-reset/complete', body, portalPasswordResetResultSchema);
  }

  logout(): Observable<PortalLogoutResult> {
    return this.post(this.base + '/logout', {}, portalLogoutResultSchema, this.csrf());
  }

  private csrf(): HttpHeaders { return new HttpHeaders({ 'x-csrf-token': this.cookie('auditsphere_portal_csrf') }); }

  private post<TSchema extends z.ZodType>(
    url: string,
    body: unknown,
    schema: TSchema,
    headers?: HttpHeaders,
  ): Observable<z.output<TSchema>> {
    return this.http.post<unknown>(url, body, { withCredentials: true, ...(headers ? { headers } : {}) }).pipe(
      map((payload) => parseContractValue(schema, payload)),
    );
  }

  private cookie(name: string): string {
    const prefix = name + '=';
    const item = document.cookie.split(';').map((value) => value.trim()).find((value) => value.startsWith(prefix));
    return item ? decodeURIComponent(item.slice(prefix.length)) : '';
  }
}
