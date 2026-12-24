import { createHash } from 'node:crypto';
import type { ApiProblemCode } from '@auditsphere/contracts';

export const BODY_LIMIT_BYTES = 16 * 1024 * 1024;
export const MAX_REQUEST_URL_LENGTH = 8 * 1024;
export const RATE_LIMIT_WINDOW_MS = 60_000;

/**
 * Requests per minute. `max` counts everything without a session from one address. A signed-in person has a budget of their
 * own (`session`), so an office behind one address does not share one. A made-up session cookie does not help much: all
 * sessions of one address together stay under `address`. Sign-in attempts always count per address.
 */
export const requestRateLimitPolicies = {
  credentials: { key: 'credentials', max: 8, session: null, address: null },
  uploads: { key: 'uploads', max: 20, session: 60, address: 300 },
  expensiveReads: { key: 'expensive-reads', max: 60, session: 120, address: 600 },
  general: { key: 'general', max: 180, session: 600, address: 3000 },
} as const;

export type RequestRateLimitPolicy = (typeof requestRateLimitPolicies)[keyof typeof requestRateLimitPolicies];
export type RequestEnvelopeViolation = { status: 400 | 415; code: Extract<ApiProblemCode, 'BAD_REQUEST' | 'UNSUPPORTED_MEDIA_TYPE'>; message: string };

type RequestHeaders = {
  'content-length'?: string | string[];
  'content-type'?: string | string[];
  'transfer-encoding'?: string | string[];
};

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function hasRequestBody(headers: RequestHeaders): boolean {
  const length = headerValue(headers['content-length']);
  return (length !== undefined && Number(length) !== 0) || headerValue(headers['transfer-encoding']) !== undefined;
}

function isSupportedJsonContentType(value: string | undefined): boolean {
  if (!value) return false;
  const [mediaType, ...parameters] = value.split(';');
  if (mediaType.trim().toLowerCase() !== 'application/json') return false;
  return parameters.every(parameter => /^\s*charset\s*=\s*(?:"utf-8"|utf-8)\s*$/i.test(parameter));
}

/** The ported UI's PNG signature and firm seal registrations (source UiEndpoints.Completion, 512 KB file uploads). */
const UI_PNG_UPLOAD_ROUTE = /^\/api\/ui\/(?:signatures|firm-seal)$/;
/** The signed engagement letter PDF (source UiEndpoints.CommercialDocuments, a 10 MB FileUpload-class route), by URL or route pattern. */
const UI_SIGNED_LETTER_UPLOAD_ROUTE =
  /^\/api\/ui\/proposals\/(?:[0-9a-f-]{36}|:id)\/documents\/(?:[0-9a-f-]{36}|:documentId)\/acceptance\/(?:[0-9a-f-]{36}|:acceptanceId)\/signed-pdf$/i;

/**
 * The firm manual journal, the firm expense and the end-of-service accrual with their documents (source POST
 * /finance/journals, POST /finance/books/expenses and POST /finance/end-of-service/accruals, FileUpload-class routes).
 */
const UI_FIRM_JOURNAL_UPLOAD_ROUTE = /^\/api\/ui\/finance\/(?:journals|books\/expenses|end-of-service\/accruals)$/;

const UI_QUESTION_UPLOAD_ROUTE =
  /^\/api\/ui\/clients\/(?:[0-9a-f-]{36}|:id)\/acceptance\/answers\/(?:(?:CE|RV)-[0-9]{3}|:code)\/evidence$/i;

const UI_INTAKE_UPLOAD_ROUTE =
  /^\/api\/ui\/engagements\/(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|:id)\/(?:(?:tb-intake|general-ledger)\/(?:preview|import|reconcile)|general-ledger\/stage(?:\?[^#]*)?)$/i;

/** The audit report that the Partner signed with their own certificate (docs/parity D-P77). */
const UI_SIGNED_REPORT_UPLOAD_ROUTE =
  /^\/api\/ui\/deliverables\/(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|:id)\/signed-copy(?:\?reportDate=[0-9-]{10})?$/i;

export function isLocalPbcChunk(method:string,url:string,contentType:string|undefined):boolean {
  // On unless switched off, as in the server's feature-switches.ts.
  return process.env['NATIVE_PBC_PDF_STAGING_ENABLED']!=='false' && method==='POST' &&
    contentType==='application/octet-stream' &&
    /^\/api\/pbc\/uploads\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/chunks\/(?:[0-9]|1[0-5])$/i.test(url);
}

const UI_REPRESENTATION_SCAN_UPLOAD_ROUTE =
  /^\/api\/ui\/portal\/documents\/(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|:deliverableId)\/signed-representation$/i;
const REPRESENTATION_SCAN_EXPORT_ROUTE =
  /^\/api\/representation-scans\/(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|:scanId)\/download$/i;
function isAuthorizedMultipartRoute(method: string, url: string, value: string | undefined): boolean {
  const verb = method.toUpperCase();
  return ((verb === 'PUT'
    && (/^\/api\/v1\/documents\/uploads\/[0-9a-f-]{36}\/content(?:\?.*)?$/i.test(url)
      || /^\/api\/v1\/engagements\/[0-9a-f-]{36}\/practice\/expenses\/[0-9a-f-]{36}\/receipts(?:\?.*)?$/i.test(url)))
    || (verb === 'POST' && ((UI_REPRESENTATION_SCAN_UPLOAD_ROUTE.test(url) && !url.includes(':')) || UI_PNG_UPLOAD_ROUTE.test(url) || UI_FIRM_JOURNAL_UPLOAD_ROUTE.test(url) || ((UI_SIGNED_LETTER_UPLOAD_ROUTE.test(url) || UI_QUESTION_UPLOAD_ROUTE.test(url) || UI_INTAKE_UPLOAD_ROUTE.test(url) || UI_SIGNED_REPORT_UPLOAD_ROUTE.test(url)) && !url.includes(':')))))
    && /^multipart\/form-data\s*;\s*boundary=(?:"[^"]{1,200}"|[^;\s]{1,200})(?:\s*;.*)?$/i.test(value ?? '');
}

/** Restrict raw query/filter input before Fastify parses it; endpoint schemas apply tighter field bounds. */
export function requestEnvelopeViolation(method: string, url: string, headers: RequestHeaders): RequestEnvelopeViolation | null {
  if (url.length > MAX_REQUEST_URL_LENGTH) {
    return { status: 400, code: 'BAD_REQUEST', message: 'Request URL exceeds the allowed length.' };
  }
  if (!hasRequestBody(headers)) return null;
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase())) {
    return { status: 400, code: 'BAD_REQUEST', message: 'Request bodies are not allowed for this method.' };
  }
  const contentType = headerValue(headers['content-type']);
  if (!isSupportedJsonContentType(contentType) && !isAuthorizedMultipartRoute(method, url, contentType) && !isLocalPbcChunk(method, url, contentType)) {
    return { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Request bodies must use application/json.' };
  }
  return null;
}

/** The session a request presents, as a digest for counting only. Whether the session is real is decided later, by the guards. */
export function presentedSession(headers: { cookie?: string; authorization?: string }): string | null {
  const token = /(?:^|;)\s*auditsphere_(?:portal_)?session=([^;]+)/.exec(headers.cookie ?? '')?.[1] ?? headers.authorization;
  return token ? createHash('sha256').update(token).digest('base64url') : null;
}

/** Separate policies keep the credential, upload and expensive-read budgets independent. */
export function rateLimitPolicyFor(method: string, routeUrl: string): RequestRateLimitPolicy {
  const verb = method.toUpperCase();
  const path = routeUrl.split('?', 1)[0].replace(/\/$/, '') || '/';
  if (verb === 'POST' && /^\/api\/ui\/engagements\/[^/]+\/general-ledger\/stage\/[^/]+\/(?:review|publish)$/.test(path))
    return requestRateLimitPolicies.expensiveReads;
  if (verb === 'POST' && UI_REPRESENTATION_SCAN_UPLOAD_ROUTE.test(path)) return requestRateLimitPolicies.uploads;
  if (verb === 'GET' && REPRESENTATION_SCAN_EXPORT_ROUTE.test(path)) return requestRateLimitPolicies.expensiveReads;
  if (verb === 'POST' && /^\/api\/ui\/accounting\/packages\/[^/]+\/(?:render|artifact)$/i.test(path))
    return requestRateLimitPolicies.expensiveReads;
  if (verb === 'POST' && /^\/api\/ui\/portal\/accounting\/packages\/[^/]+\/compositions\/[^/]+\/pdf$/i.test(path))
    return requestRateLimitPolicies.expensiveReads;
  // The installation proof is a credential, so its endpoint shares the sign-in budget (docs/parity D-P55).
  if (verb === 'POST' && /^\/api\/setup\/bootstrap$/i.test(path)) return requestRateLimitPolicies.credentials;
  if (verb === 'POST' && /\/portal\/auth\/(?:login|logout|first-password|second-step|invitations\/redeem|password-reset(?:\/complete)?)$/.test(path)) {
    return requestRateLimitPolicies.credentials;
  }
  if (['POST', 'PUT', 'PATCH'].includes(verb) && (/\/(?:imports|uploads)(?:\/|$)|\/upload(?:-completion|s?)(?:\/|$)/.test(path) || UI_PNG_UPLOAD_ROUTE.test(path) || UI_FIRM_JOURNAL_UPLOAD_ROUTE.test(path) || UI_SIGNED_LETTER_UPLOAD_ROUTE.test(path) || UI_QUESTION_UPLOAD_ROUTE.test(path) || UI_INTAKE_UPLOAD_ROUTE.test(path) || UI_SIGNED_REPORT_UPLOAD_ROUTE.test(path))) {
    return requestRateLimitPolicies.uploads;
  }
  if ((verb === 'GET' && /^\/api\/ui\/datasets\/(?:[0-9a-f-]{36}|:id)\/source$/i.test(path)) ||
      (verb === 'POST' && /^\/api\/ui\/datasets\/(?:[0-9a-f-]{36}|:id)\/source\/export$/i.test(path))) {
    return requestRateLimitPolicies.expensiveReads;
  }
  if (verb === 'GET' && /^\/api\/ui\/consolidation\/scopes\/[^/]+\/deliverables\/[^/]+(?:\/download)?$/.test(path))
    return requestRateLimitPolicies.expensiveReads;
  if (verb === 'GET' && /\/(?:rows|suggestions|summary|adjusted-balances|audit-chain|audit-events)$/.test(path)) {
    return requestRateLimitPolicies.expensiveReads;
  }
  return requestRateLimitPolicies.general;
}
