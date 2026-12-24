import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { apiProblemSchema } from '@auditsphere/contracts';
import { RequestMethod } from '@nestjs/common';
import { ApiProblemExceptionFilter } from './problem-filter.js';
import { BODY_LIMIT_BYTES, RATE_LIMIT_WINDOW_MS, isLocalPbcChunk, presentedSession, rateLimitPolicyFor, requestEnvelopeViolation, requestRateLimitPolicies } from './security-controls.js';
import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { IncomingMessage } from 'node:http';
import { performance } from 'node:perf_hooks';
import { operationalMetrics } from '@auditsphere/server/observability/metrics';

const CORRELATION_ID_HEADER = 'x-correlation-id';
const SAFE_CORRELATION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const REDACTED_LOG_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers[\'x-pbc-upload-capability\']',
  '**.capability',
  'req.headers[\'x-api-key\']',
  '**.authorization',
  '**.cookie',
  '**.password',
  '**.secret',
  '**.token',
  '**.access_token',
  '**.refresh_token',
  '**.accessToken',
  '**.refreshToken',
  '**.client_secret',
  '**.clientSecret',
  '**.secret_key',
  '**.privateKey',
  '**.evidence',
  '**.evidenceBody',
  '**.evidenceBytes',
  '**.document',
  '**.documentBody',
  '**.documentBytes',
  '**.payload',
  'req.url',
  'req.body',
  'res.headers[\'set-cookie\']',
];

export function createRequestId(request: Pick<IncomingMessage, 'headers'>): string {
  const incoming = request.headers[CORRELATION_ID_HEADER];
  return typeof incoming === 'string' && SAFE_CORRELATION_ID.test(incoming) ? incoming : randomUUID();
}

/** Only the named proxies may state the address of a caller. Without one, the address is the peer of the connection. */
export function createFastifyAdapter(trustedProxies: string[] = []): FastifyAdapter {
  return new FastifyAdapter({
    bodyLimit: BODY_LIMIT_BYTES,
    trustProxy: trustedProxies.length ? trustedProxies : false,
    requestIdHeader: false,
    genReqId: createRequestId,
    logger: { redact: { paths: REDACTED_LOG_PATHS, censor: '[REDACTED]' } },
  });
}

export async function configureHttpSecurity(app: NestFastifyApplication, config: { NODE_ENV: string; WEB_ORIGIN: string }): Promise<void> {
  // The earlier engagement workspace fetches its Microsoft token itself. Everything else stays on this address.
  await app.register(helmet, { contentSecurityPolicy: config.NODE_ENV === 'production' && { directives: { connectSrc: ["'self'", 'https://login.microsoftonline.com'] } } });
  await app.register(multipart, { limits: { fileSize: 15_000_000, files: 1, fields: 0, parts: 1 } });
  // /api/ui, /api/setup and /auth are the ported AuditSphere UI's same-origin contract (docs/parity/README.md).
  app.setGlobalPrefix('api/v1', { exclude: ['/', 'health', 'health/{*splat}', 'api/ui/{*splat}', 'api/pbc/uploads/{*splat}', 'api/deliverables/{*splat}', 'api/deliverable-bundles/{*splat}', { path: 'api/representation-scans/:scanId/download', method: RequestMethod.GET }, 'api/setup/{*splat}', 'api/commercial/{*splat}', 'auth/{*splat}'] });
  app.useGlobalFilters(new ApiProblemExceptionFilter());
  app.enableShutdownHooks();
  const fastify = app.getHttpAdapter().getInstance();
  // Accept raw bytes only for the bounded local staged-PDF chunk operation.
  fastify.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 524_288 },
    (request, bytes, done) => {
      if (!isLocalPbcChunk(request.method,request.url,request.headers['content-type'])) {
        return done(Object.assign(new Error('Unsupported content type'), { statusCode: 415 }));
      }
      done(null, bytes);
    });
  const requestStartedAt = new WeakMap<object, number>();
  fastify.addHook('onRequest', async request => { requestStartedAt.set(request, performance.now()); });
  fastify.addHook('onResponse', async (request, reply) => {
    operationalMetrics.recordHttp(
      request.method,
      request.routeOptions.url,
      reply.statusCode,
      performance.now() - (requestStartedAt.get(request) ?? performance.now()),
    );
  });
  await app.register(rateLimit, {
    global: false,
    max: requestRateLimitPolicies.general.max,
    timeWindow: RATE_LIMIT_WINDOW_MS,
    skipOnError: false,
  });
  const limiter = (max: number, keyGenerator: (request: FastifyRequest) => string) =>
    ({ max, check: fastify.createRateLimit({ max, timeWindow: RATE_LIMIT_WINDOW_MS, keyGenerator }) });
  const byAddress = (request: FastifyRequest) => request.ip, bySession = (request: FastifyRequest) => `${request.ip} ${presentedSession(request.headers)}`;
  const limiters = new Map(Object.values(requestRateLimitPolicies).map(policy => [policy.key, {
    anonymous: [limiter(policy.max, byAddress)],
    signedIn: policy.session === null ? null : [limiter(policy.session, bySession), limiter(policy.address, byAddress)],
  }]));
  fastify.addHook('onRequest', async (request, reply) => {
    reply.header(CORRELATION_ID_HEADER, request.id);
    const violation = requestEnvelopeViolation(request.method, request.raw.url ?? '', request.headers);
    if (violation) {
      return reply.code(violation.status).send(apiProblemSchema.parse({ error: {
        code: violation.code, status: violation.status, message: violation.message, correlationId: request.id,
      } }));
    }
    if (request.routeOptions.config.webFile) return;
    const policy = rateLimitPolicyFor(request.method, request.routeOptions.url ?? request.raw.url ?? '');
    if (request.routeOptions.url && policy.key === requestRateLimitPolicies.uploads.key) {
      // An upload can be fully received yet lose its response while waiting for a commit.
      reply.raw.once('close', () => {
        if (reply.raw.writableFinished) return;
        operationalMetrics.recordUploadDisconnect();
        request.log.warn({ event: 'upload.disconnected', owner: 'application-operations',
          correlationId: request.id, runbook: 'docs/runbooks/queue-monitor.md#interrupted-uploads' });
      });
    }
    const configured = limiters.get(policy.key);
    if (!configured) throw new Error('HTTP rate-limit policy is not configured');
    const [budget, ...ceilings] = configured.signedIn && presentedSession(request.headers) ? configured.signedIn : configured.anonymous;
    let result = await budget!.check(request), max = budget!.max;
    for (const ceiling of ceilings) {
      if (!result.isAllowed && result.isExceeded) break;
      const above = await ceiling.check(request);
      if (!above.isAllowed && above.isExceeded) { result = above; max = ceiling.max; }
    }
    if (!result.isAllowed && result.isExceeded) {
      reply.header('retry-after', String(result.ttlInSeconds));
      reply.header('x-ratelimit-limit', String(max));
      reply.header('x-ratelimit-remaining', '0');
      return reply.code(429).send(apiProblemSchema.parse({ error: {
        code: 'TOO_MANY_REQUESTS', status: 429, message: 'Request rate limit exceeded.', correlationId: request.id,
      } }));
    }
    reply.header('x-ratelimit-limit', String(max));
    reply.header('x-ratelimit-remaining', String(result.isAllowed ? max : result.remaining));
    reply.header('x-ratelimit-reset', String(result.isAllowed ? 0 : result.ttlInSeconds));
  });
  app.enableCors({ origin: config.WEB_ORIGIN, credentials: true });
}
