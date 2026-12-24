import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { portalSessionTokenFromCookieHeader } from '../../platform/portal-auth.js';
import { STAFF_SESSION_COOKIE, cookieFromHeader, resolveStaffSession, type StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { getManagerReviewSummary } from './audit-completion.js';
import {
  approveArchiveAmendment,
  assembleAuditBundle,
  closeArchiveAmendment,
  dispatchHoldingLetter,
  downloadDeliverableBundleForPortal,
  downloadDeliverableBundleForStaff,
  downloadReportToSign,
  requestArchiveAmendment,
  signAuditDeliverable,
  uploadSignedReport,
  verifyAuditDeliverableSignature,
} from './audit-deliverables-amendments.js';
import {
  createReleaseCandidate,
  getReleaseCandidate,
  issueReleaseCandidate,
  releaseCandidateManifest,
  verifyReleaseCheckpoint,
} from './audit-release-candidates.js';
import { SelfChecked } from '../../platform/access-policy.js';

type StaffRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };
type RawRequest = { headers: Record<string, string | string[] | undefined> };
type Reply = { header(name: string, value: string): Reply; send(data: unknown): unknown };

type UploadRequest = {
  isMultipart(): boolean;
  file(options: { limits: { fileSize: number; files: number; fields: number; parts: number }; throwFileSizeLimit: boolean }):
    Promise<{ fieldname: string; file: AsyncIterable<Uint8Array> & { truncated?: boolean } } | undefined>;
};
const MAX_SIGNED_REPORT_BYTES = 5 * 1024 * 1024;

/** The one "file" part of the form, read whole up to the limit. */
async function readSignedReport(request: UploadRequest): Promise<Buffer> {
  const refused = () => new UiError(400, 'request.invalid', 'Choose the signed PDF, at most 5 MB.');
  if (!request.isMultipart()) throw refused();
  const chunks: Buffer[] = [];
  let part: Awaited<ReturnType<UploadRequest['file']>>;
  try {
    part = await request.file({ limits: { fileSize: MAX_SIGNED_REPORT_BYTES, files: 1, fields: 0, parts: 1 }, throwFileSizeLimit: false });
    for await (const chunk of part?.file ?? []) chunks.push(Buffer.from(chunk));
  } catch { throw refused(); }
  const bytes = Buffer.concat(chunks);
  if (part?.fieldname !== 'file' || part.file.truncated || !bytes.length) throw refused();
  return bytes;
}

const actorOf = (request: StaffRequest) => {
  if (!request.staffActor) throw new UiError(401, 'session.unavailable');
  return request.staffActor;
};

async function runWithSessionCheck<T>(request: StaffRequest, actor: StaffSessionActor, work: Promise<T>): Promise<T> {
  const result = await work;
  await staffStillSignedIn(request, actor);
  return result;
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class AuditDeliverablesAndAmendmentsUiController {
  @Post('deliverables/:id/sign')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  sign(@Req() request: StaffRequest, @Param('id') deliverableId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, signAuditDeliverable(actor, deliverableId, body));
  }

  /** The dated report that the Partner signs with their own certificate, outside this application. */
  @Post('deliverables/:id/signing-copy')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async signingCopy(@Req() request: StaffRequest, @Param('id') deliverableId: string, @Body() body: unknown, @Res() reply: Reply) {
    const actor = actorOf(request);
    const copy = await runWithSessionCheck(request, actor, downloadReportToSign(actor.userId, deliverableId, body));
    return reply.header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="${copy.fileName}"`).send(Buffer.from(copy.bytes));
  }

  @Post('deliverables/:id/signed-copy')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async signedCopy(@Req() request: StaffRequest & UploadRequest, @Param('id') deliverableId: string, @Query() query: unknown) {
    const actor = actorOf(request), file = await readSignedReport(request);
    return { value: await runWithSessionCheck(request, actor, uploadSignedReport(actor, deliverableId, query, file)) };
  }

  @Get('deliverables/:id/signature')
  @Header('Cache-Control', 'no-store')
  signature(@Req() request: StaffRequest, @Param('id') deliverableId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, verifyAuditDeliverableSignature(actor.userId, deliverableId));
  }

  @Post('engagements/:id/completion/bundle')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  bundle(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, assembleAuditBundle(actor.userId, engagementId, body));
  }

  @Post('engagements/:id/amendments')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  requestAmendment(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, requestArchiveAmendment(actor.userId, engagementId, body));
  }

  @Post('amendments/:id/approve')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  approveAmendment(@Req() request: StaffRequest, @Param('id') amendmentId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, approveArchiveAmendment(actor.userId, amendmentId));
  }

  @Post('amendments/:id/close')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  closeAmendment(@Req() request: StaffRequest, @Param('id') amendmentId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, closeArchiveAmendment(actor.userId, amendmentId));
  }

  @Get('engagements/:id/manager-review')
  @Header('Cache-Control', 'no-store')
  managerReview(@Req() request: StaffRequest, @Param('id') engagementId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, getManagerReviewSummary(actor.userId, engagementId));
  }

  @Post('engagements/:id/holding-letter/dispatch')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async holdingLetter(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return { value: await runWithSessionCheck(request, actor, dispatchHoldingLetter(actor.userId, engagementId, body)) };
  }

  @Post('engagements/:id/completion/release-candidate')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async prepareReleaseCandidate(@Req() request: StaffRequest, @Param('id') engagementId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return { value: await runWithSessionCheck(request, actor, createReleaseCandidate(actor.userId, engagementId, body)) };
  }

  @Get('releases/:id')
  @Header('Cache-Control', 'no-store')
  releaseDetail(@Req() request: StaffRequest, @Param('id') candidateId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, getReleaseCandidate(actor.userId, candidateId));
  }

  @Get('releases/:id/manifest')
  @Header('Cache-Control', 'no-store')
  releaseManifest(@Req() request: StaffRequest, @Param('id') candidateId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, releaseCandidateManifest(actor.userId, candidateId));
  }

  @Post('releases/:id/checkpoint')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async checkpoint(@Req() request: StaffRequest, @Param('id') candidateId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return { value: await runWithSessionCheck(request, actor, verifyReleaseCheckpoint(actor.userId, candidateId, body)) };
  }

  @Post('releases/:id/issue')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async issue(@Req() request: StaffRequest, @Param('id') candidateId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return { value: await runWithSessionCheck(request, actor, issueReleaseCandidate(actor.userId, candidateId, body)) };
  }
}

function cookieHeaderOf(request: RawRequest): string | undefined {
  const value = request.headers['cookie'];
  return Array.isArray(value) ? value[0] : value;
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@Controller('api/deliverable-bundles')
export class DeliverableBundlesDownloadController {
  @Get(':bundleId/download')
  @SelfChecked('staff-or-portal', 'A staff cookie is judged as staff only; otherwise the portal session and bundle grant.')
  async download(@Req() request: RawRequest, @Param('bundleId') bundleId: string, @Res() reply: Reply) {
    const cookie = cookieHeaderOf(request);
    const staffToken = cookieFromHeader(cookie, STAFF_SESSION_COOKIE);
    const staffActor = await resolveStaffSession(staffToken);

    let file: { fileName: string; sha256: string; bytes: Buffer };
    if (staffActor) {
      file = await downloadDeliverableBundleForStaff(staffActor.userId, bundleId);
      await staffStillSignedIn(request, staffActor);
    } else {
      const portalToken = portalSessionTokenFromCookieHeader(cookie) ?? '';
      if (!portalToken) throw new UiError(401, 'session.unavailable');
      file = await downloadDeliverableBundleForPortal(portalToken, bundleId);
    }

    return reply
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', `attachment; filename="${file.fileName}"`)
      .header('Content-Length', String(file.bytes.byteLength))
      .header('X-Content-SHA256', file.sha256)
      .header('Cache-Control', 'private, no-store, no-transform')
      .header('X-Content-Type-Options', 'nosniff')
      .send(file.bytes);
  }
}
