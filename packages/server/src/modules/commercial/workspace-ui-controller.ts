import { engagementCommunicationTimeline, engagementActivity } from '../practice/public.js';
import { groupedProgress, type GroupedProgressQuery } from './grouped-progress-ui.js';
import { engagementLifecycle, engagementProgress, engagementProgressPage } from './engagement-lifecycle-ui.js';
import { onboardingReadiness } from './onboarding-readiness.js';
import { activateDirect, activationState, executeActivation, lookupActivation, previewActivation } from '../governance/public.js';
import { recordEvidence, downloadEvidence, MAX_QUESTION_BYTES } from './question-evidence.js';
import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { clientWorkspace, engagementWorkspace } from './workspace-ui.js';
import type { ClientWorkspaceQuery } from './workspace-ui.js';
import { annualRenewals } from './renewals-ui.js';
import { clientOffboardingReadiness } from './client-offboarding-readiness.js';
import { offboardingReview } from './client-offboarding-closeout.js';
import { setClientArchiveState } from './client-archive-ui.js';
import {
  contactMaintenanceState, executeContactMaintenance, executeProfileMaintenance, lookupContactMaintenance, lookupProfileMaintenance,
  previewContactMaintenance, previewProfileMaintenance, profileMaintenanceState,
} from './client-maintenance-ui.js';
import {
  clientHierarchy, clientHierarchyPages, createClientRelationship, relationshipCandidates, revokeClientRelationship,
} from './client-relationships-ui.js';
import { createOpportunity, leadWorkspace } from './opportunities-ui.js';
import { proposalWorkspace, recordProposalResponse, reviewProposal, reviseProposal, sendProposal } from './proposals-ui.js';
import { approveQuotation, previewQuotation, quotationWorkspace, revokeQuotationApproval, saveQuotation, submitQuotation } from './quotations-ui.js';
import { amendEngagementLetter, documentsWorkspace, generateBriefQuotation, generateEngagementLetter, generateTender } from './commercial-documents-ui.js';
import { clientAcceptanceWorkspace, recordClientAcceptanceDecision, recordClientAcceptanceAnswer, recordClientAcceptanceReview, requestClientAcceptanceReview, startClientAcceptanceContinuance } from './client-acceptance-ui.js';
import { acceptanceScoringWorkspace, createScoringRevision, decideScoringRevision } from './acceptance-scoring-ui.js';
import { approvePricingPolicy, pricingPolicyWorkspace, savePricingPolicy, submitPricingPolicy } from './pricing-policy-ui.js';
import { commercialSettingsWorkspace, deactivateApprovalRule, saveApprovalRule, saveCommercialProfile } from './commercial-settings-ui.js';
import { clientAssessmentWorkspace, executeAssessmentCommand, lookupAssessmentReceipt, previewAssessmentCommand, resolveAssessmentRoute } from './client-assessment-ui.js';
import { decideUnlistedServiceRequest, submitUnlistedServiceRequest } from './unlisted-service-requests-ui.js';
import { createPracticeLead, practiceLeads, qualifyPracticeLead } from './leads-ui.js';
import { commercialPipeline } from './pipeline-ui.js';
import { clientConversionState, executeClientConversion, lookupClientConversion, previewClientConversion } from './client-conversion-ui.js';
import { createFeeAgreement, feeAgreementWorkspace, issueFeeInvoice, linkFeeAgreementEngagement } from './fee-agreements-ui.js';
import { feeSettlementPage, feeSettlementWorkspace } from './fee-settlements-ui.js';
import { recordFeePayment } from './fee-payments-ui.js';
import {
  MAX_SIGNED_LETTER_PDF_BYTES, recordLetterAcceptance, recordLetterAuthorization, recordLetterDispatch, signedLetterPdf, uploadSignedLetterPdf,
  verifySignedLetterPdf,
} from './engagement-letter-terms-ui.js';
import { disposition } from './commercial-document-download-controller.js';
import { MAX_SIGNATURE_BYTES, registerFirmSeal, registerSignature } from './signature-specimens-ui.js';
import type { UploadFilePart } from '../../platform/document-uploads.js';
import { assignClientRouting, clientRoutings, resolveClientRouting, revokeClientRouting } from './client-routing-ui.js';
import { contactCreationState, createContactDirect, executeContactCreation, lookupContactCreation, previewContactCreation } from './client-contact-creation-ui.js';
import { annualPreparationState } from './annual-engagement-preparation.js';
import { createEngagementDirect, engagementCreationState, executeEngagementCreation, lookupEngagementCreation, previewEngagementCreation } from './engagement-creation-ui.js';

type UiRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };
type UiReply = { header(name: string, value: string): UiReply };
type UiUploadRequest = UiRequest & {
  isMultipart(): boolean;
  file(options?: { limits?: { fileSize?: number; files?: number; fields?: number; parts?: number }; throwFileSizeLimit?: boolean }): Promise<(UploadFilePart & { fieldname: string }) | undefined>;
  parts(options?: { limits?: { fileSize?: number; files?: number; fields?: number; parts?: number; fieldSize?: number }; throwFileSizeLimit?: boolean }):
    AsyncIterableIterator<(UploadFilePart & { type: 'file'; fieldname: string; filename: string }) | { type: 'field'; fieldname: string; value: unknown; valueTruncated?: boolean }>;
};
/**
 * Source ReadUploadAsync: the one multipart "file" field, read whole up to the limit; null when the body is not
 * multipart, has no such file, or the file is empty or over the limit (the excess is never kept).
 */
async function readUpload(request: UiUploadRequest, maxBytes: number): Promise<Buffer | null> {
  if (!request.isMultipart()) return null;
  let part: (UploadFilePart & { fieldname: string }) | undefined;
  try {
    part = await request.file({ limits: { fileSize: maxBytes, files: 1, fields: 0, parts: 1 }, throwFileSizeLimit: false });
  } catch {
    return null;
  }
  if (!part) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of part.file) {
    size += chunk.byteLength;
    if (size <= maxBytes) chunks.push(Buffer.from(chunk));
  }
  if (part.fieldname !== 'file' || part.file.truncated || size <= 0 || size > maxBytes) return null;
  return Buffer.concat(chunks, size);
}
/**
 * The signed engagement letter upload (source ReadUploadAsync plus ReadFormAsync): the one "file" part, read whole up
 * to the limit, and the one "letterSha256" text field. Null when the body is not multipart, carries any other part, or
 * the file is empty or over the limit (the excess is never kept).
 */
async function readSignedPdfUpload(request: UiUploadRequest, maxBytes: number): Promise<{ fileName: string; bytes: Buffer; letterSha256: string } | null> {
  if (!request.isMultipart()) return null;
  let file: { fileName: string; bytes: Buffer } | null = null;
  let letterSha256 = '';
  try {
    for await (const part of request.parts({ limits: { fileSize: maxBytes, files: 1, fields: 1, parts: 2, fieldSize: 256 }, throwFileSizeLimit: false })) {
      if (part.type === 'field') {
        if (part.fieldname !== 'letterSha256' || typeof part.value !== 'string') return null;
        letterSha256 = part.value;
        continue;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of part.file) {
        size += chunk.byteLength;
        if (size <= maxBytes) chunks.push(Buffer.from(chunk));
      }
      if (part.fieldname !== 'file' || part.file.truncated || size <= 0 || size > maxBytes) return null;
      file = { fileName: part.filename ?? '', bytes: Buffer.concat(chunks, size) };
    }
  } catch {
    return null;
  }
  return file ? { ...file, letterSha256 } : null;
}
/** Matches the source's {id:guid} route constraint: anything else is not a route. */
const guid = (value: string) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new UiError(404, 'not.found');
  return value.toLowerCase();
};

/** Client and engagement workspace reads for the ported AuditSphere UI. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class WorkspaceUiController {
  @Get('portfolio/renewals')
  async renewals(@Req() request: UiRequest, @Query() query: { search?: unknown; status?: unknown; page?: unknown }, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await annualRenewals(request.staffActor!, query);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Get('clients/:id')
  async client(@Req() request: UiRequest, @Param('id') id: string, @Query() query: ClientWorkspaceQuery, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await clientWorkspace(request.staffActor!, guid(id), query);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Get('engagements/:id')
  async engagement(@Req() request: UiRequest, @Param('id') id: string, @Query() query: { holdPage?: unknown; holdPageSize?: unknown }, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await engagementWorkspace(request.staffActor!, guid(id), query);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Get('clients/:id/progress')
  async clientProgress(@Req() request: UiRequest, @Param('id') id: string, @Query('page') page: unknown,
    @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const report = await engagementProgressPage(request.staffActor!, page, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return report;
  }

  @Get('portfolio/client-progress')
  async groupedProgressSummary(@Req() request: UiRequest, @Query() query: GroupedProgressQuery,
    @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const report = await groupedProgress(request.staffActor!, query);
    await staffStillSignedIn(request, request.staffActor!);
    return report;
  }

  @Get('portfolio/client-progress/:id/engagements')
  async groupedProgressDetail(@Req() request: UiRequest, @Param('id') id: string, @Query() query: GroupedProgressQuery,
    @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const report = await groupedProgress(request.staffActor!, query, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return report;
  }

  @Get('portfolio/progress')
  async portfolioProgress(@Req() request: UiRequest, @Query('page') page: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const report = await engagementProgressPage(request.staffActor!, page);
    await staffStillSignedIn(request, request.staffActor!);
    return report;
  }

  @Get('engagements/:id/progress')
  async progress(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const report = await engagementProgress(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return report;
  }

  @Get('engagements/:id/activity')
  async activity(@Req() request: UiRequest, @Param('id') id: string, @Query() query: Record<string,unknown>,
    @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const page = await engagementActivity(request.staffActor!, guid(id), query);
    await staffStillSignedIn(request, request.staffActor!);
    return page;
  }

  @Get('engagements/:id/communications')
  async communications(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const timeline = await engagementCommunicationTimeline(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return timeline;
  }

  @Get('engagements/:id/lifecycle')
  async lifecycle(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const report = await engagementLifecycle(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return report;
  }

  @Get('engagements/:id/onboarding-readiness')
  async onboarding(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const report = await onboardingReadiness(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return report;
  }

  @Get('engagements/:id/activation-review')
  async activationState(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await activationState(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('engagements/:id/activation-review/preview')
  @HttpCode(200)
  async activationPreview(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return { value: await previewActivation(request.staffActor!, guid(id), body) };
  }

  @Post('engagements/:id/activation-review')
  @HttpCode(200)
  async activationExecute(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return { value: await executeActivation(request.staffActor!, guid(id), body) };
  }

  @Get('engagements/:id/activation-review/receipts/:requestId')
  async activationReceipt(@Req() request: UiRequest, @Param('id') id: string, @Param('requestId') requestId: string, @Query('requestHash') requestHash: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await lookupActivation(request.staffActor!, guid(id), guid(requestId), requestHash);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('engagements/:id/activate')
  @HttpCode(200)
  async activate(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return activateDirect(request.staffActor!, guid(id));
  }

  @Get('clients/:id/annual-engagement/:sourceEngagementId')
  async annualPreparation(@Req() request: UiRequest, @Param('id') id: string, @Param('sourceEngagementId') sourceId: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await annualPreparationState(request.staffActor!, guid(id), guid(sourceId));
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Get('clients/:id/engagement-creation')
  async creationState(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await engagementCreationState(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('clients/:id/engagement-creation/preview')
  @HttpCode(200)
  async creationPreview(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return { value: await previewEngagementCreation(request.staffActor!, guid(id), body) };
  }

  @Post('clients/:id/engagement-creation')
  @HttpCode(200)
  async creationExecute(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return { value: await executeEngagementCreation(request.staffActor!, guid(id), body) };
  }

  @Get('clients/:id/engagement-creation/receipts/:requestId')
  async creationReceipt(@Req() request: UiRequest, @Param('id') id: string, @Param('requestId') requestId: string, @Query('requestHash') requestHash: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await lookupEngagementCreation(request.staffActor!, guid(id), guid(requestId), requestHash);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  /** Source plain creation route: answers { id } of the new or matching draft. */
  @Post('clients/:id/engagements')
  @HttpCode(200)
  async createEngagement(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return createEngagementDirect(request.staffActor!, guid(id), body);
  }

  /** Source plain contact route: answers { id } of the new contact. */
  @Post('clients/:id/contacts')
  @HttpCode(200)
  async createContact(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return createContactDirect(request.staffActor!, guid(id), body);
  }

  @Get('clients/:id/contact-creation')
  async contactState(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await contactCreationState(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('clients/:id/contact-creation/preview')
  @HttpCode(200)
  async contactPreview(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return { value: await previewContactCreation(request.staffActor!, guid(id), body) };
  }

  @Post('clients/:id/contact-creation')
  @HttpCode(200)
  async contactExecute(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return { value: await executeContactCreation(request.staffActor!, guid(id), body) };
  }

  @Get('clients/:id/contact-creation/receipts/:requestId')
  async contactReceipt(@Req() request: UiRequest, @Param('id') id: string, @Param('requestId') requestId: string, @Query('requestHash') requestHash: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await lookupContactCreation(request.staffActor!, guid(id), guid(requestId), requestHash);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Get('clients/:id/profile-maintenance')
  async profileState(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await profileMaintenanceState(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('clients/:id/profile-maintenance/preview')
  @HttpCode(200)
  async profilePreview(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return { value: await previewProfileMaintenance(request.staffActor!, guid(id), body) };
  }

  @Post('clients/:id/profile-maintenance')
  @HttpCode(200)
  async profileExecute(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return { value: await executeProfileMaintenance(request.staffActor!, guid(id), body) };
  }

  @Get('clients/:id/profile-maintenance/receipts/:requestId')
  async profileReceipt(@Req() request: UiRequest, @Param('id') id: string, @Param('requestId') requestId: string, @Query('requestHash') requestHash: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await lookupProfileMaintenance(request.staffActor!, guid(id), guid(requestId), requestHash);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Get('clients/:id/contacts/:contactId/maintenance')
  async contactMaintenance(@Req() request: UiRequest, @Param('id') id: string, @Param('contactId') contactId: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await contactMaintenanceState(request.staffActor!, guid(id), guid(contactId));
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('clients/:id/contacts/:contactId/maintenance/preview')
  @HttpCode(200)
  async contactMaintenancePreview(@Req() request: UiRequest, @Param('id') id: string, @Param('contactId') contactId: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return { value: await previewContactMaintenance(request.staffActor!, guid(id), guid(contactId), body) };
  }

  @Post('clients/:id/contacts/:contactId/maintenance')
  @HttpCode(200)
  async contactMaintenanceExecute(@Req() request: UiRequest, @Param('id') id: string, @Param('contactId') contactId: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return { value: await executeContactMaintenance(request.staffActor!, guid(id), guid(contactId), body) };
  }

  @Get('clients/:id/contacts/:contactId/maintenance/receipts/:requestId')
  async contactMaintenanceReceipt(@Req() request: UiRequest, @Param('id') id: string, @Param('contactId') contactId: string, @Param('requestId') requestId: string, @Query('requestHash') requestHash: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await lookupContactMaintenance(request.staffActor!, guid(id), guid(contactId), guid(requestId), requestHash);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Get('clients/:id/routings')
  async routings(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await clientRoutings(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Get('clients/:id/routings/resolve')
  async resolveRouting(@Req() request: UiRequest, @Param('id') id: string, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await resolveClientRouting(request.staffActor!, guid(id), query);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('clients/:id/routings')
  @HttpCode(200)
  async assignRouting(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return assignClientRouting(request.staffActor!, guid(id), body);
  }

  @Delete('clients/:id/routings/:routingId')
  async revokeRouting(@Req() request: UiRequest, @Param('id') id: string, @Param('routingId') routingId: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return revokeClientRouting(request.staffActor!, guid(id), guid(routingId).toLowerCase(), body);
  }

  @Get('clients/:id/relationship-candidates')
  async relationshipCandidates(@Req() request: UiRequest, @Param('id') id: string, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await relationshipCandidates(request.staffActor!, guid(id), query);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Get('clients/:id/hierarchy')
  async hierarchy(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await clientHierarchy(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Get('clients/:id/hierarchy-pages')
  async hierarchyPages(@Req() request: UiRequest, @Param('id') id: string, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await clientHierarchyPages(request.staffActor!, guid(id), query);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('clients/:id/relationships')
  @HttpCode(200)
  async createRelationship(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return createClientRelationship(request.staffActor!, guid(id), body);
  }

  @Delete('clients/:id/relationships/:relationshipId')
  async revokeRelationship(@Req() request: UiRequest, @Param('id') id: string, @Param('relationshipId') relationshipId: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return revokeClientRelationship(request.staffActor!, guid(id), guid(relationshipId), body);
  }

  @Get('pipeline')
  async pipeline(@Req() request: UiRequest, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await commercialPipeline(request.staffActor!, query);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Get('leads')
  async leads(@Req() request: UiRequest, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await practiceLeads(request.staffActor!, query);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('leads')
  @HttpCode(200)
  async createLead(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return createPracticeLead(request.staffActor!, body);
  }

  @Post('leads/:id/qualify')
  @HttpCode(204)
  async qualifyLead(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    await qualifyPracticeLead(request.staffActor!, guid(id));
  }

  @Get('leads/:id')
  async lead(@Req() request: UiRequest, @Param('id') id: string, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await leadWorkspace(request.staffActor!, guid(id), query);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('leads/:id/opportunities')
  @HttpCode(200)
  async createOpportunity(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return createOpportunity(request.staffActor!, guid(id), body);
  }

  @Post('opportunities/:id/proposals')
  @HttpCode(200)
  async reviseProposal(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return reviseProposal(request.staffActor!, guid(id), body);
  }

  @Get('proposals/:id')
  async proposal(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await proposalWorkspace(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('proposals/:id/review')
  @HttpCode(204)
  async reviewProposal(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    await reviewProposal(request.staffActor!, guid(id));
  }

  @Post('proposals/:id/sent')
  @HttpCode(204)
  async sendProposal(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    await sendProposal(request.staffActor!, guid(id));
  }

  @Post('proposals/:id/response')
  @HttpCode(204)
  async recordProposalResponse(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    await recordProposalResponse(request.staffActor!, guid(id), body);
  }

  @Get('proposals/:id/client-conversion')
  async conversionState(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await clientConversionState(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('proposals/:id/client-conversion/preview')
  @HttpCode(200)
  async conversionPreview(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return { value: await previewClientConversion(request.staffActor!, guid(id), body) };
  }

  @Post('proposals/:id/client-conversion')
  @HttpCode(200)
  async conversionExecute(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return { value: await executeClientConversion(request.staffActor!, guid(id), body) };
  }

  @Get('proposals/:id/client-conversion/receipts/:requestId')
  async conversionReceipt(@Req() request: UiRequest, @Param('id') id: string, @Param('requestId') requestId: string, @Query('requestHash') requestHash: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await lookupClientConversion(request.staffActor!, guid(id), guid(requestId), requestHash);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Get('proposals/:id/fee-agreement')
  async feeAgreement(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await feeAgreementWorkspace(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  /** Source FeeSettlementWorkspaceQuery.ListAsync: the finance queue of fee agreements, 20 a page. */
  @Get('finance/fee-agreements')
  async feeSettlements(@Req() request: UiRequest, @Query('page') page: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await feeSettlementPage(request.staffActor!, page);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  /** Source FeeSettlementWorkspaceQuery.GetAsync: one agreement's finance settlement workspace. */
  @Get('finance/fee-agreements/:id')
  async feeSettlement(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await feeSettlementWorkspace(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('proposals/:id/fee-agreement')
  @HttpCode(200)
  async createFeeAgreement(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return createFeeAgreement(request.staffActor!, guid(id), body);
  }

  @Post('fee-agreements/:id/engagement')
  @HttpCode(204)
  async linkFeeAgreement(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    await linkFeeAgreementEngagement(request.staffActor!, guid(id), body);
  }

  @Post('fee-agreements/:id/advance-invoice')
  @HttpCode(200)
  async issueAdvanceInvoice(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return issueFeeInvoice(request.staffActor!, guid(id), 'ADVANCE', body);
  }

  @Post('fee-agreements/:id/balance-invoice')
  @HttpCode(200)
  async issueBalanceInvoice(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return issueFeeInvoice(request.staffActor!, guid(id), 'BALANCE', body);
  }

  @Post('fee-agreements/:id/advance-payment')
  @HttpCode(200)
  async recordAdvancePayment(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return recordFeePayment(request.staffActor!, guid(id), 'ADVANCE', body);
  }

  @Post('fee-agreements/:id/balance-payment')
  @HttpCode(200)
  async recordBalancePayment(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return recordFeePayment(request.staffActor!, guid(id), 'BALANCE', body);
  }

  @Post('signatures')
  @HttpCode(200)
  async registerSignature(@Req() request: UiUploadRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const png = await readUpload(request, MAX_SIGNATURE_BYTES);
    if (!png) throw new UiError(400, 'request.invalid', 'Upload a PNG of at most 512 KB.');
    return registerSignature(request.staffActor!, png);
  }

  @Post('firm-seal')
  @HttpCode(200)
  async registerFirmSeal(@Req() request: UiUploadRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const png = await readUpload(request, MAX_SIGNATURE_BYTES);
    if (!png) throw new UiError(400, 'request.invalid', 'Seal PNG must be at most 512 KB.');
    return registerFirmSeal(request.staffActor!, png);
  }

  @Get('proposals/:id/quotation')
  async quotation(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await quotationWorkspace(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('proposals/:id/quotation/preview')
  @HttpCode(200)
  async previewQuotation(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await previewQuotation(request.staffActor!, guid(id), body);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('proposals/:id/quotation')
  @HttpCode(200)
  async saveQuotation(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return saveQuotation(request.staffActor!, guid(id), body);
  }

  @Get('proposals/:id/documents')
  async documents(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await documentsWorkspace(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('proposals/:id/documents/quotation')
  @HttpCode(200)
  async generateQuotationDocument(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return generateBriefQuotation(request.staffActor!, guid(id), body);
  }

  @Post('proposals/:id/documents/tender')
  @HttpCode(200)
  async generateTenderDocument(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return generateTender(request.staffActor!, guid(id), body);
  }

  @Post('proposals/:id/documents/letter')
  @HttpCode(200)
  async generateEngagementLetterDocument(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return generateEngagementLetter(request.staffActor!, guid(id), body);
  }

  @Post('proposals/:id/documents/:documentId/amendment')
  @HttpCode(200)
  async amendEngagementLetterDocument(@Req() request: UiRequest, @Param('id') id: string, @Param('documentId') documentId: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return amendEngagementLetter(request.staffActor!, guid(id), guid(documentId), body);
  }

  @Post('proposals/:id/documents/:documentId/authorization')
  @HttpCode(200)
  async authorizeEngagementLetter(@Req() request: UiRequest, @Param('id') id: string, @Param('documentId') documentId: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return recordLetterAuthorization(request.staffActor!, guid(id), guid(documentId), body);
  }

  @Post('proposals/:id/documents/:documentId/dispatch')
  @HttpCode(200)
  async dispatchEngagementLetter(@Req() request: UiRequest, @Param('id') id: string, @Param('documentId') documentId: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return recordLetterDispatch(request.staffActor!, guid(id), guid(documentId), body);
  }

  @Post('proposals/:id/documents/:documentId/acceptance')
  @HttpCode(200)
  async acceptEngagementLetter(@Req() request: UiRequest, @Param('id') id: string, @Param('documentId') documentId: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return recordLetterAcceptance(request.staffActor!, guid(id), guid(documentId), body);
  }

  @Post('proposals/:id/documents/:documentId/acceptance/:acceptanceId/signed-pdf')
  @HttpCode(200)
  async uploadSignedEngagementLetter(@Req() request: UiUploadRequest, @Param('id') id: string, @Param('documentId') documentId: string,
    @Param('acceptanceId') acceptanceId: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const [proposalId, letterId, acceptanceEvidenceId] = [guid(id), guid(documentId), guid(acceptanceId)];
    const upload = await readSignedPdfUpload(request, MAX_SIGNED_LETTER_PDF_BYTES);
    if (!upload) throw new UiError(400, 'request.invalid');
    const result = await uploadSignedLetterPdf(request.staffActor!, proposalId, letterId, acceptanceEvidenceId, upload);
    await staffStillSignedIn(request, request.staffActor!);
    return result;
  }

  @Post('proposals/:id/documents/:documentId/acceptance/:acceptanceId/signed-pdfs/:pdfId/verification')
  @HttpCode(200)
  async verifySignedEngagementLetter(@Req() request: UiRequest, @Param('id') id: string, @Param('documentId') documentId: string,
    @Param('acceptanceId') acceptanceId: string, @Param('pdfId') pdfId: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const result = await verifySignedLetterPdf(request.staffActor!, guid(id), guid(documentId), guid(acceptanceId), guid(pdfId), body);
    await staffStillSignedIn(request, request.staffActor!);
    return result;
  }

  @Get('proposals/:id/documents/:documentId/acceptance/:acceptanceId/signed-pdfs/:pdfId')
  async signedEngagementLetter(@Req() request: UiRequest, @Param('id') id: string, @Param('documentId') documentId: string,
    @Param('acceptanceId') acceptanceId: string, @Param('pdfId') pdfId: string,
    @Res() reply: { header(name: string, value: string): { header(name: string, value: string): unknown }; send(payload: Buffer): unknown }) {
    const file = await signedLetterPdf(request.staffActor!, guid(id), guid(documentId), guid(acceptanceId), guid(pdfId));
    await staffStillSignedIn(request, request.staffActor!);
    reply.header('cache-control', 'no-store');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('content-type', 'application/pdf');
    reply.header('content-disposition', disposition(file.fileName));
    return reply.send(file.content);
  }

  @Post('quotations/:id/submit')
  @HttpCode(204)
  async submitQuotation(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    await submitQuotation(request.staffActor!, guid(id));
  }

  @Post('quotations/:id/approve')
  @HttpCode(204)
  async approveQuotation(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    await approveQuotation(request.staffActor!, guid(id), body);
  }

  @Post('quotations/approvals/:id/revoke')
  @HttpCode(204)
  async revokeQuotationApproval(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    await revokeQuotationApproval(request.staffActor!, guid(id), body);
  }

  @Post('leads/:id/unlisted-service-requests')
  @HttpCode(200)
  async submitUnlistedService(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return submitUnlistedServiceRequest(request.staffActor!, guid(id), body);
  }

  @Post('unlisted-service-requests/:id/decision')
  @HttpCode(200)
  async decideUnlistedService(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return decideUnlistedServiceRequest(request.staffActor!, guid(id), body);
  }

  @Get('acceptance/scoring/:bank')
  async acceptanceScoring(@Req() request: UiRequest, @Param('bank') bank: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await acceptanceScoringWorkspace(request.staffActor!, bank);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('acceptance/scoring/:bank/revisions')
  @HttpCode(200)
  async acceptanceScoringRevision(@Req() request: UiRequest, @Param('bank') bank: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return createScoringRevision(request.staffActor!, bank, body);
  }

  @Post('acceptance/scoring/revisions/:id/decision')
  @HttpCode(200)
  async acceptanceScoringDecision(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return decideScoringRevision(request.staffActor!, guid(id), body);
  }

  @Get('commercial-settings')
  async commercialSettings(@Req() request: UiRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await commercialSettingsWorkspace(request.staffActor!);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('commercial-settings/profile')
  @HttpCode(200)
  async saveCommercialProfile(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return saveCommercialProfile(request.staffActor!, body);
  }

  @Post('commercial-settings/rules')
  @HttpCode(200)
  async saveApprovalRule(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return saveApprovalRule(request.staffActor!, body);
  }

  @Post('commercial-settings/rules/:id/deactivate')
  @HttpCode(204)
  async deactivateApprovalRule(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown): Promise<void> {
    await deactivateApprovalRule(request.staffActor!, guid(id), body);
  }

  @Get('commercial-settings/pricing-policy')
  async pricingPolicies(@Req() request: UiRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await pricingPolicyWorkspace(request.staffActor!);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('commercial-settings/pricing-policy')
  @HttpCode(200)
  async savePricingPolicy(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return savePricingPolicy(request.staffActor!, body);
  }

  @Post('commercial-settings/pricing-policy/:id/submit')
  @HttpCode(204)
  async submitPricingPolicy(@Req() request: UiRequest, @Param('id') id: string): Promise<void> {
    await submitPricingPolicy(request.staffActor!, guid(id));
  }

  @Post('commercial-settings/pricing-policy/:id/approve')
  @HttpCode(204)
  async approvePricingPolicy(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown): Promise<void> {
    await approvePricingPolicy(request.staffActor!, guid(id), body);
  }

  @Get('clients/:id/assessment')
  async assessment(@Req() request: UiRequest, @Param('id') id: string, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await clientAssessmentWorkspace(request.staffActor!, guid(id), query);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('clients/:id/assessment/preview')
  @HttpCode(200)
  async assessmentPreview(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return previewAssessmentCommand(request.staffActor!, guid(id), body);
  }

  @Post('clients/:id/assessment/commands')
  @HttpCode(200)
  async assessmentCommand(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    return executeAssessmentCommand(request.staffActor!, guid(id), body);
  }

  @Get('clients/:id/assessment/receipts/:requestId')
  async assessmentReceipt(@Req() request: UiRequest, @Param('id') id: string, @Param('requestId') requestId: string, @Query('requestHash') requestHash: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await lookupAssessmentReceipt(request.staffActor!, guid(id), guid(requestId), requestHash);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Get('assessments/:id')
  async assessmentRoute(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await resolveAssessmentRoute(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Get('assessments/:id/decision')
  async assessmentDecisionRoute(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await resolveAssessmentRoute(request.staffActor!, guid(id), true);
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Get('clients/:id/acceptance')
  async acceptance(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await clientAcceptanceWorkspace(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('clients/:id/acceptance/answers/:code')
  @HttpCode(204)
  async acceptanceAnswer(@Req() request: UiRequest, @Param('id') id: string, @Param('code') code: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    await recordClientAcceptanceAnswer(request.staffActor!, guid(id), code, body);
  }

  @Post('clients/:id/acceptance/answers/:code/evidence')
  @HttpCode(200)
  async attachEvidence(@Req() request: UiUploadRequest, @Param('id') id: string, @Param('code') code: string,
    @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const fields: Record<string, string> = Object.create(null);
    let file: { fileName: string; bytes: Buffer; mediaType: string } | undefined;
    const invalid = () => new UiError(400, 'acceptance.evidence.invalid');
    if (!request.isMultipart()) throw invalid();
    try {
      for await (const part of request.parts({ limits: { files: 1, fields: 6, parts: 8, fileSize: MAX_QUESTION_BYTES + 1, fieldSize: 512 } })) {
        if (part.type === 'field') {
          if (part.valueTruncated || typeof part.value !== 'string' || Object.hasOwn(fields, part.fieldname)) throw invalid();
          fields[part.fieldname] = part.value;
        } else {
          const chunks: Buffer[] = [];
          for await (const chunk of part.file) chunks.push(Buffer.from(chunk));
          if (file || part.fieldname !== 'file' || part.file.truncated) throw invalid();
          file = { fileName: part.filename, mediaType: part.mimetype, bytes: Buffer.concat(chunks) };
        }
      }
    } catch { throw invalid(); }
    if (!file) throw invalid();
    const result = await recordEvidence(request.staffActor!, guid(id), code, fields, file);
    await staffStillSignedIn(request, request.staffActor!);
    return result;
  }

  @Post('clients/:id/acceptance/answers/:code/evidence/skip')
  @HttpCode(204)
  async deferEvidence(@Req() request: UiRequest, @Param('id') id: string, @Param('code') code: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    await recordEvidence(request.staffActor!, guid(id), code, body);
    await staffStillSignedIn(request, request.staffActor!);
  }

  @Get('clients/:id/acceptance/evidence/:evidenceId')
  async questionEvidence(@Req() request: UiRequest, @Param('id') id: string, @Param('evidenceId') evidenceId: string,
    @Query('preview') preview: unknown, @Res() reply: UiReply & { send(payload: Buffer): unknown }) {
    const file = await downloadEvidence(request.staffActor!, guid(id), guid(evidenceId), preview === 'true');
    await staffStillSignedIn(request, request.staffActor!);
    reply.header('cache-control', 'no-store').header('x-content-type-options', 'nosniff')
      .header('content-security-policy', 'sandbox')
      .header('content-type', file.mediaType).header('content-disposition', file.inline ? 'inline' : disposition(file.fileName));
    return reply.send(file.content);
  }

  @Post('clients/:id/acceptance/reviews')
  @HttpCode(204)
  async acceptanceReviewRequest(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    await requestClientAcceptanceReview(request.staffActor!, guid(id), body);
  }

  @Post('clients/:id/acceptance/reviews/:reviewId')
  @HttpCode(204)
  async acceptanceReviewResult(@Req() request: UiRequest, @Param('id') id: string, @Param('reviewId') reviewId: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    await recordClientAcceptanceReview(request.staffActor!, guid(id), guid(reviewId), body);
  }

  @Post('clients/:id/acceptance/decision')
  @HttpCode(204)
  async acceptanceDecision(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    await recordClientAcceptanceDecision(request.staffActor!, guid(id), body);
  }

  @Post('clients/:id/acceptance/continuance')
  @HttpCode(204)
  async acceptanceContinuance(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    await startClientAcceptanceContinuance(request.staffActor!, guid(id), body);
  }

  @Get('clients/:id/offboarding-readiness')
  async offboardingReadiness(@Req() request: UiRequest, @Param('id') id: string, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const view = await clientOffboardingReadiness(request.staffActor!, guid(id));
    await staffStillSignedIn(request, request.staffActor!);
    return view;
  }

  @Post('clients/:id/offboarding-closeout')
  @HttpCode(200)
  async recordOffboarding(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const result = await offboardingReview(request.staffActor!, guid(id), body, false);
    await staffStillSignedIn(request, request.staffActor!);
    return result;
  }

  @Post('clients/:id/offboarding-closeout/recovery')
  @HttpCode(200)
  async recoverOffboarding(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const result = await offboardingReview(request.staffActor!, guid(id), body, true);
    await staffStillSignedIn(request, request.staffActor!);
    return result;
  }

  @Put('clients/:id/archive-state')
  async archiveState(@Req() request: UiRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const state = await setClientArchiveState(request.staffActor!, guid(id), body);
    await staffStillSignedIn(request, request.staffActor!);
    return state;
  }
}
