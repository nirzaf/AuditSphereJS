import { Controller, type ExecutionContext, Get, Injectable, Param, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { portalSessionTokenFromCookieHeader } from '../../platform/portal-auth.js';
import { portalReceiptDownload } from './portal-finance.js';
import { STAFF_SESSION_COOKIE, cookieFromHeader, type StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { commercialDocumentDownload } from './commercial-documents-ui.js';
import { SelfChecked } from '../../platform/access-policy.js';

type DownloadRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor; receiptToken?: string };
type DownloadReply = { header(name: string, value: string): DownloadReply; send(payload: Buffer): unknown };

/** RFC 6266 content disposition with an ASCII fallback, as ASP.NET's Results.File writes it. */
export function disposition(fileName: string) {
  const ascii = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename=${/[\s;,]/.test(ascii) ? `"${ascii}"` : ascii}; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

// Stay on the staff path whenever a staff cookie is present. A staff denial cannot fall through
// to another principal. Portal-only requests still undergo session and exact grant checks in the snapshot.
@Injectable()
class DownloadGuard extends StaffSessionGuard {
  override async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<DownloadRequest>();
    const cookie = request.headers.cookie;
    if (typeof cookie === 'string' && !cookieFromHeader(cookie, STAFF_SESSION_COOKIE)) {
      const token = portalSessionTokenFromCookieHeader(cookie);
      if (token) {
        request.receiptToken = token;
        return true;
      }
    }
    return super.canActivate(context);
  }
}

/** The generated commercial document download the UI links to (source GET /api/commercial/documents/{id}/download). */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(DownloadGuard)
@Controller('api/commercial')
export class CommercialDocumentDownloadController {
  @Get('documents/:id/download')
  @SelfChecked('staff-or-portal', 'DownloadGuard: a staff cookie is judged as staff only; otherwise the service checks the portal grant.')
  async download(@Req() request: DownloadRequest, @Param('id') id: string, @Res() reply: DownloadReply) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new UiError(404, 'not.found');
    const document = request.receiptToken
      ? await portalReceiptDownload(request.receiptToken, id.toLowerCase())
      : await commercialDocumentDownload(request.staffActor!, id.toLowerCase());
    if (!request.receiptToken) await staffStillSignedIn(request, request.staffActor!);
    reply.header('cache-control', 'no-store').header('x-content-type-options', 'nosniff')
      .header('content-type', document.contentType).header('content-disposition', disposition(document.fileName));
    return reply.send(Buffer.from(document.bytes));
  }
}
