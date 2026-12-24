import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { CLOSED_FILE_MESSAGE, isClosedFileRefusal } from './closed-file.js';
import { SETUP_LOGIN_MESSAGE, isSetupLoginRefusal } from './setup-login.js';

/** The UI's own refusal shape: { code, message? } with the source application's status codes. */
export class UiError extends HttpException {
  constructor(status: number, code: string, message?: string) { super(message ? { code, message } : { code }, status); }
}

const CODE_BY_STATUS: Record<number, string> = {
  400: 'request.invalid', 401: 'session.unavailable', 403: 'access.denied', 404: 'not.found', 409: 'state.conflict',
  413: 'request.too-large', 422: 'request.invalid', 429: 'rate.limited',
};

/**
 * The AuditSphere UI reads refusals as { code, message } (see apps/ui core/api.ts), as the source
 * application returns them. This filter keeps that wire shape for /api/ui and /auth only; the
 * versioned /api/v1 API keeps its problem envelope. Server faults never leak exception text.
 */
@Catch()
export class UiErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const request = http.getRequest<{ method?: string; id?: string; log?: { error(value: unknown, message: string): void } }>();
    const reply = http.getResponse<{ status(code: number): { send(value: unknown): unknown }; header(name: string, value: string): unknown }>();
    reply.header('cache-control', 'no-store');
    if (isClosedFileRefusal(error)) return reply.status(409).send({ code: 'engagement.closed', message: CLOSED_FILE_MESSAGE });
    if (isSetupLoginRefusal(error)) return reply.status(400).send({ code: 'setup.operator-required', message: SETUP_LOGIN_MESSAGE });
    const status = error instanceof HttpException ? error.getStatus() : 500;
    if (status >= 500 || status < 400) {
      request.log?.error({ status, correlationId: request.id }, 'UI request failed');
      const read = (request.method ?? 'GET').toUpperCase() === 'GET';
      return reply.status(read ? 503 : 500).send(read
        ? { code: 'read.unavailable', message: 'Please retry shortly.', correlationId: request.id }
        : { code: 'outcome.unknown', message: 'The outcome is not confirmed. Refresh before repeating this action.', correlationId: request.id });
    }
    const body = (error as HttpException).getResponse();
    if (body && typeof body === 'object' && typeof (body as { code?: unknown }).code === 'string') return reply.status(status).send(body);
    const raw = typeof body === 'string' ? body : (body as { message?: unknown })?.message;
    const message = Array.isArray(raw) ? raw.join('; ') : typeof raw === 'string' ? raw : undefined;
    return reply.status(status).send({ code: CODE_BY_STATUS[status] ?? 'request.refused', ...(message ? { message } : {}) });
  }
}
