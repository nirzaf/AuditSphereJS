import { describe, expect, it } from 'bun:test';
import { paginationQuerySchema, trialBalanceRowsQuerySchema } from '@auditsphere/contracts';
import { ApiProblemExceptionFilter } from '../apps/api/src/problem-filter.js';
import { BODY_LIMIT_BYTES, MAX_REQUEST_URL_LENGTH, rateLimitPolicyFor, requestEnvelopeViolation, requestRateLimitPolicies } from '../apps/api/src/security-controls.js';

describe('HTTP security envelope', () => {
  it('admits binary input only on the exact PDF chunk routes, and nowhere once the operator switches them off', () => {
    const flag='NATIVE_PBC_PDF_STAGING_ENABLED', before=process.env[flag];
    const base='/api/pbc/uploads/12345678-1234-1234-1234-123456789abc/chunks/';
    const attempt=(index:string,verb='POST',type='application/octet-stream')=>requestEnvelopeViolation(verb,base+index,
      {'content-type':type,'content-length':'32'});
    try {
      process.env[flag]='false';
      expect(attempt('0')?.status).toBe(415);
      delete process.env[flag];
      for(let i=0;i<16;i++)expect(attempt(String(i))).toBeNull();
      for(const index of ['00','16','-1','0?x','0/','0/extra'])expect(attempt(index)?.status).toBe(415);
      expect(attempt('4','PUT')?.status).toBe(415);
      expect(attempt('4','POST','application/octet-stream; x=1')?.status).toBe(415);
      expect(rateLimitPolicyFor('POST',base+'0')).toBe(requestRateLimitPolicies.uploads);
    } finally { if(before===undefined)delete process.env[flag];else process.env[flag]=before; }
  });
  it('rejects non-JSON request bodies, methods carrying a body, and oversized query strings', () => {
    expect(BODY_LIMIT_BYTES).toBe(16 * 1024 * 1024);
    expect(MAX_REQUEST_URL_LENGTH).toBe(8 * 1024);
    expect(requestEnvelopeViolation('POST', '/api/v1/probe', { 'content-length': '3', 'content-type': 'text/plain' }))
      .toMatchObject({ status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' });
    expect(requestEnvelopeViolation('GET', '/api/v1/probe', { 'content-length': '2', 'content-type': 'application/json' }))
      .toMatchObject({ status: 400, code: 'BAD_REQUEST' });
    expect(requestEnvelopeViolation('POST', '/api/v1/probe', { 'transfer-encoding': 'chunked', 'content-type': 'application/json; charset=utf-8' }))
      .toBeNull();
    expect(requestEnvelopeViolation('GET', `/api/v1/probe?filter=${'x'.repeat(8192)}`, {}))
      .toMatchObject({ status: 400, code: 'BAD_REQUEST' });
    expect(requestEnvelopeViolation('POST', '/api/v1/probe/logout', {})).toBeNull();
  });

  it('allows multipart bodies only for bounded document and firm-practice receipt upload routes', () => {
    const headers = { 'content-length': '400', 'content-type': 'multipart/form-data; boundary=----audit-sphere-boundary' };
    expect(requestEnvelopeViolation('PUT', '/api/v1/documents/uploads/9b139a57-847f-4963-9fd2-13b879a1760f/content', headers)).toBeNull();
    expect(requestEnvelopeViolation('PUT', '/api/v1/engagements/9b139a57-847f-4963-9fd2-13b879a1760f/practice/expenses/8c9c264a-9f56-4b11-84c1-80c95bd75910/receipts', headers)).toBeNull();
    expect(requestEnvelopeViolation('POST', '/api/v1/documents/uploads', headers)).toMatchObject({ status: 415 });
    expect(requestEnvelopeViolation('PUT', '/api/v1/documents/uploads/not-a-uuid/content', headers)).toMatchObject({ status: 415 });
    expect(requestEnvelopeViolation('PUT', '/api/v1/engagements/not-a-uuid/practice/expenses/8c9c264a-9f56-4b11-84c1-80c95bd75910/receipts', headers)).toMatchObject({ status: 415 });
    expect(requestEnvelopeViolation('PUT', '/api/v1/documents/uploads/9b139a57-847f-4963-9fd2-13b879a1760f/content', { ...headers, 'content-type': 'multipart/form-data' })).toMatchObject({ status: 415 });
    expect(requestEnvelopeViolation('POST', '/api/ui/signatures', headers)).toBeNull();
    expect(requestEnvelopeViolation('POST', '/api/ui/firm-seal', headers)).toBeNull();
    expect(requestEnvelopeViolation('PUT', '/api/ui/signatures', headers)).toMatchObject({ status: 415 });
    expect(requestEnvelopeViolation('POST', '/api/ui/signatures?x=1', headers)).toMatchObject({ status: 415 });
    expect(requestEnvelopeViolation('POST', '/api/ui/signatures/extra', headers)).toMatchObject({ status: 415 });
    expect(requestEnvelopeViolation('POST', '/api/ui/firm-seal', { ...headers, 'content-type': 'multipart/form-data' })).toMatchObject({ status: 415 });
    const intake = '/api/ui/engagements/11111111-1111-4111-8111-111111111111/tb-intake/';
    for (const action of ['preview', 'import', 'reconcile']) {
      expect(requestEnvelopeViolation('POST', intake + action, headers)).toBeNull();
      expect(requestEnvelopeViolation('PUT', intake + action, headers)?.status).toBe(415);
      expect(rateLimitPolicyFor('POST', '/api/ui/engagements/:id/tb-intake/' + action)).toBe(requestRateLimitPolicies.uploads);
    }
    for (const path of [intake, intake + 'other', intake + 'preview?x=1', '/api/ui/engagements/:id/tb-intake/import']) {
      expect(requestEnvelopeViolation('POST', path, headers)?.status).toBe(415);
    }
    const evidence = '/api/ui/clients/11111111-1111-4111-8111-111111111111/acceptance/answers/CE-001/evidence';
    expect(requestEnvelopeViolation('POST', evidence, headers)).toBeNull();
    expect(requestEnvelopeViolation('POST', evidence.replace('CE-001', 'RV-023'), headers)).toBeNull();
    expect(rateLimitPolicyFor('POST', '/api/ui/clients/:id/acceptance/answers/:code/evidence').key).toBe('uploads');
    for (const path of [evidence + '/skip', evidence + '?x=1', evidence.replace('CE-001', 'bad')])
      expect(requestEnvelopeViolation('POST', path, headers)).toMatchObject({ status: 415 });
    const signedLetter = '/api/ui/proposals/11111111-1111-4111-8111-111111111111/documents/22222222-2222-4222-8222-222222222222/acceptance/33333333-3333-4333-8333-333333333333/signed-pdf';
    expect(requestEnvelopeViolation('POST', signedLetter, headers)).toBeNull();
    expect(requestEnvelopeViolation('PUT', signedLetter, headers)).toMatchObject({ status: 415 });
    expect(requestEnvelopeViolation('POST', `${signedLetter}?x=1`, headers)).toMatchObject({ status: 415 });
    expect(requestEnvelopeViolation('POST', signedLetter.replace('/signed-pdf', '/signed-pdfs'), headers)).toMatchObject({ status: 415 });
    expect(requestEnvelopeViolation('POST', '/api/ui/proposals/:id/documents/:documentId/acceptance/:acceptanceId/signed-pdf', headers)).toMatchObject({ status: 415 });
    const signedReport = '/api/ui/deliverables/11111111-1111-4111-8111-111111111111/signed-copy';
    expect(requestEnvelopeViolation('POST', `${signedReport}?reportDate=2027-02-20`, headers)).toBeNull();
    for (const path of [`${signedReport}?x=1`, `${signedReport}/extra`, '/api/ui/deliverables/:id/signed-copy', '/api/ui/deliverables/11111111-1111-4111-8111-111111111111/sign'])
      expect(requestEnvelopeViolation('POST', path, headers)).toMatchObject({ status: 415 });
    expect(rateLimitPolicyFor('POST', '/api/ui/deliverables/:id/signed-copy').key).toBe('uploads');
  });

  it('assigns independent, progressively bounded budgets to credentials, uploads, expensive reads and normal traffic', () => {
    expect(rateLimitPolicyFor('POST', '/api/v1/portal/auth/login').key).toBe('credentials');
    expect(rateLimitPolicyFor('POST', '/api/v1/portal/auth/invitations/redeem').key).toBe('credentials');
    expect(rateLimitPolicyFor('POST', '/api/v1/portal/auth/second-step').key).toBe('credentials');
    expect(rateLimitPolicyFor('POST', '/api/v1/engagements/:engagementId/imports').key).toBe('uploads');
    expect(rateLimitPolicyFor('POST', '/api/ui/signatures').key).toBe('uploads');
    expect(rateLimitPolicyFor('POST', '/api/ui/firm-seal').key).toBe('uploads');
    expect(rateLimitPolicyFor('POST', '/api/ui/proposals/:id/documents/:documentId/acceptance/:acceptanceId/signed-pdf').key).toBe('uploads');
    expect(rateLimitPolicyFor('POST', '/api/ui/proposals/:id/documents/:documentId/acceptance').key).toBe('general');
    expect(rateLimitPolicyFor('GET', '/api/v1/engagements/:engagementId/imports/:id/rows').key).toBe('expensive-reads');
    expect(rateLimitPolicyFor('GET', '/api/v1/engagements/:engagementId/lifecycle').key).toBe('general');
    for (const action of ['render', 'artifact'])
      expect(rateLimitPolicyFor('POST', '/api/ui/accounting/packages/:packageId/' + action)).toBe(requestRateLimitPolicies.expensiveReads);
    expect(rateLimitPolicyFor('GET', '/api/ui/datasets/:id/source?filter=1')).toBe(requestRateLimitPolicies.expensiveReads);
    expect(rateLimitPolicyFor('POST', '/api/ui/datasets/:id/source/export')).toBe(requestRateLimitPolicies.expensiveReads);
    expect(requestRateLimitPolicies.credentials.max).toBeLessThan(requestRateLimitPolicies.uploads.max);
    for (const path of ['issued', ':deliverableId', 'issued/download', ':deliverableId/download'])
      expect(rateLimitPolicyFor('GET', '/api/ui/consolidation/scopes/:scopeId/deliverables/' + path)).toBe(requestRateLimitPolicies.expensiveReads);
    expect(requestRateLimitPolicies.uploads.max).toBeLessThan(requestRateLimitPolicies.expensiveReads.max);
    expect(requestRateLimitPolicies.expensiveReads.max).toBeLessThan(requestRateLimitPolicies.general.max);
  });

  it('keeps list filters and pagination bounded at the shared transport contract', () => {
    expect(paginationQuerySchema.safeParse({ offset: 1_000_001, limit: 200 }).success).toBe(false);
    expect(paginationQuerySchema.safeParse({ offset: 0, limit: 201 }).success).toBe(false);
    expect(trialBalanceRowsQuerySchema.safeParse({ offset: 0, limit: 200, search: 'x'.repeat(101) }).success).toBe(false);
  });

  it('does not expose arbitrary internal error text in problem responses or error logs', () => {
    const secret = 'database-password=fixture-secret';
    const captured: { status: number; body: unknown; logs: string[] } = { status: 0, body: undefined, logs: [] };
    const request = { id: 'security-test-correlation', log: { error: (value: unknown) => captured.logs.push(JSON.stringify(value)) } };
    const response = {
      status(status: number) {
        captured.status = status;
        return { send(body: unknown) { captured.body = body; } };
      },
    };
    const host = {
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
    } as never;

    new ApiProblemExceptionFilter().catch(new Error(secret), host);

    expect(captured.status).toBe(500);
    expect(JSON.stringify(captured.body)).not.toContain(secret);
    expect(captured.logs.join('\n')).not.toContain(secret);
    expect(JSON.stringify(captured.body)).toContain('security-test-correlation');
  });
});
