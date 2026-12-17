import { decidePeriod, periodReadiness } from './period-readiness.js';
import { reviewPage, reviewQueue } from './package-review-queue.js';
import { recordPackageDecision } from './package-decisions.js';
import { composeStatement, promoteStatement, statementArtifact } from './statement-artifacts.js';
import { contentReview, decideContentReview } from './statement-content-review.js';
import { saveStatementPin, statementPins } from './statement-pins.js';
import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { packagePresentation } from './package-presentation.js';
import { exportFinalStatementPresentation, nativeFinalPresentationExportHint } from './final-statement-export.js';
import { periodRecord } from './period-record.js';
import { cashReview, decideCashReview } from './cash-review.js';
import { enqueueText } from './package-text-job.js';
import { downloadPackageArtifact, enqueuePackage, packageDetail, packageStatus } from './package-build.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };
function guid(value: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) throw new UiError(404, 'not.found');
  return value.toLowerCase();
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class FinancialPackageController {
  private async respond<T>(request: Request, operation: Promise<T>) {
    const result = await operation;
    await staffStillSignedIn(request, request.staffActor);
    return result;
  }

  @Post('accounting/packages/:packageId/render')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  renderText(@Req() req: Request, @Param('packageId') id: string) {
    return this.respond(req, enqueueText(req.staffActor, guid(id)));
  }

  @Post('accounting/packages/:packageId/artifact')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  @Header('x-content-type-options', 'nosniff')
  async packageFile(@Req() req: Request, @Param('packageId') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: { header(name: string, value: string): unknown }) {
    const packageId = guid(id);
    const { bytes, contentType, extension } = await this.respond(req, downloadPackageArtifact(req.staffActor, packageId, body));
    reply.header('content-type', contentType);
    reply.header('content-disposition', 'attachment; filename="auditsphere-financial-package-' + packageId + '-r1.' + extension + '"');
    return bytes;
  }

  @Get('accounting/clients/:id/periods/:periodId/readiness')
  @Header('cache-control', 'no-store')
  readiness(@Req() req: Request, @Param('id') client: string, @Param('periodId') period: string) {
    return this.respond(req, periodReadiness(req.staffActor, guid(client), guid(period)));
  }

  @Post('accounting/clients/:id/periods/:periodId/close')
  @HttpCode(204)
  @Header('cache-control', 'no-store')
  closePeriod(@Req() req: Request, @Param('id') client: string, @Param('periodId') period: string, @Body() body: unknown) {
    return this.respond(req, decidePeriod(req.staffActor, guid(client), guid(period), 'CLOSE', body));
  }

  @Post('accounting/clients/:id/periods/:periodId/reopen')
  @HttpCode(204)
  @Header('cache-control', 'no-store')
  reopenPeriod(@Req() req: Request, @Param('id') client: string, @Param('periodId') period: string, @Body() body: unknown) {
    return this.respond(req, decidePeriod(req.staffActor, guid(client), guid(period), 'REOPEN', body));
  }

  @Get('accounting/reviews')
  @Header('cache-control', 'no-store')
  queue(@Req() req: Request) {
    return this.respond(req, reviewQueue(req.staffActor));
  }

  @Get('accounting/reviews/page')
  @Header('cache-control', 'no-store')
  queuePage(@Req() req: Request, @Query() query: unknown) {
    return this.respond(req, reviewPage(req.staffActor, query));
  }

  @Post('accounting/packages/:packageId/reviews')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  formalReview(@Req() req: Request, @Param('packageId') id: string, @Body() body: unknown) {
    return this.respond(req, recordPackageDecision(req.staffActor, guid(id), body));
  }

  @Post('accounting/packages/builds')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  enqueue(@Req() req: Request, @Body() body: unknown) {
    return this.respond(req, enqueuePackage(req.staffActor, body));
  }

  @Get('engagements/:engagementId/financial-package-builds/:operationId')
  @Header('cache-control', 'no-store')
  status(@Req() req: Request, @Param('engagementId') engagement: string, @Param('operationId') operation: string) {
    return this.respond(req, packageStatus(req.staffActor, guid(engagement), guid(operation)));
  }

  @Get('accounting/periods/:id')
  @Header('cache-control', 'no-store')
  period(@Req() req: Request, @Param('id') id: string) {
    return this.respond(req, periodRecord(req.staffActor, guid(id)));
  }

  @Get('accounting/packages/:packageId')
  @Header('cache-control', 'no-store')
  detail(@Req() req: Request, @Param('packageId') id: string) {
    return this.respond(req, packageDetail(req.staffActor, guid(id)));
  }

  @Get('accounting/packages/:packageId/presentation')
  @Header('cache-control', 'no-store')
  async presentation(@Req() req: Request, @Param('packageId') id: string, @Query() query: unknown) {
    const packageId = guid(id);
    return this.respond(req, (async () => {
      const draft = await packagePresentation(req.staffActor, packageId, query);
      const exportBasis = await nativeFinalPresentationExportHint(req.staffActor, packageId, query);
      return exportBasis ? { ...draft, nativeFinalPresentationExport: exportBasis } : draft;
    })());
  }

  @Post('accounting/packages/:packageId/presentation/export')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  @Header('x-content-type-options', 'nosniff')
  async directPresentationExport(@Req() req: Request, @Param('packageId') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: { header(name: string, value: string): unknown }) {
    const file = await this.respond(req, exportFinalStatementPresentation(req.staffActor, guid(id), body));
    reply.header('content-type', file.contentType);
    reply.header('content-disposition', 'attachment; filename="' + file.name + '"');
    reply.header('x-statement-presentation-revision', file.presentationRevisionId);
    reply.header('x-statement-presentation-composition', file.compositionId);
    reply.header('x-statement-presentation-manifest-sha256', file.manifestDigest);
    reply.header('x-statement-presentation-sha256', file.digest);
    reply.header('x-statement-presentation-format', file.format);
    return file.bytes;
  }

  @Get('accounting/packages/:packageId/presentation/pins')
  @Header('cache-control', 'no-store')
  pins(@Req() req: Request, @Param('packageId') id: string) {
    return this.respond(req, statementPins(req.staffActor, guid(id)));
  }

  @Post('accounting/packages/:packageId/presentation/pins')
  @Header('cache-control', 'no-store')
  @HttpCode(200)
  savePin(@Req() req: Request, @Param('packageId') id: string, @Body() body: unknown) {
    return this.respond(req, saveStatementPin(req.staffActor, guid(id), body));
  }

  @Get('accounting/packages/:packageId/presentation/pins/:revisionId')
  @Header('cache-control', 'no-store')
  saved(@Req() req: Request, @Param('packageId') id: string, @Param('revisionId') revision: string) {
    return this.respond(req, statementPins(req.staffActor, guid(id), guid(revision)));
  }

  @Post('accounting/packages/:packageId/presentation/pins/:revisionId/candidate')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  promote(@Req() req: Request, @Param('packageId') id: string, @Param('revisionId') revision: string, @Body() body: unknown) {
    return this.respond(req, promoteStatement(req.staffActor, guid(id), guid(revision), body));
  }

  @Post('accounting/packages/:packageId/presentation/pins/:revisionId/composition')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  compose(@Req() req: Request, @Param('packageId') id: string, @Param('revisionId') revision: string, @Body() body: unknown) {
    return this.respond(req, composeStatement(req.staffActor, guid(id), guid(revision), body));
  }

  @Post('accounting/packages/:packageId/presentation/pins/:revisionId/artifacts')
  @HttpCode(200)
  async artifact(@Req() req: Request, @Param('packageId') id: string, @Param('revisionId') revision: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: { header(name: string, value: string): unknown }) {
    const pinId = guid(revision);
    const file = await this.respond(req, statementArtifact(req.staffActor, guid(id), pinId, body));
    reply.header('cache-control', 'no-store');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('content-type', file.contentType);
    reply.header('content-disposition', 'attachment; filename="' + file.name + '"');
    reply.header('x-statement-presentation-revision', pinId);
    reply.header('x-statement-presentation-sha256', file.digest);
    return file.bytes;
  }

  @Get('accounting/packages/:packageId/presentation/pins/:revisionId/content-review')
  @Header('cache-control', 'no-store')
  content(@Req() req: Request, @Param('packageId') id: string, @Param('revisionId') revision: string) {
    return this.respond(req, contentReview(req.staffActor, guid(id), guid(revision)));
  }

  @Post('accounting/packages/:packageId/presentation/pins/:revisionId/content-review')
  @Header('cache-control', 'no-store')
  @HttpCode(200)
  decideContent(@Req() req: Request, @Param('packageId') id: string, @Param('revisionId') revision: string, @Body() body: unknown) {
    return this.respond(req, decideContentReview(req.staffActor, guid(id), guid(revision), body));
  }

  @Get('accounting/packages/:packageId/cash-flow-source-review')
  @Header('cache-control', 'no-store')
  sources(@Req() req: Request, @Param('packageId') id: string) {
    return this.respond(req, cashReview(req.staffActor, guid(id)));
  }

  @Post('accounting/packages/:packageId/cash-flow-source-review')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  review(@Req() req: Request, @Param('packageId') id: string, @Body() body: unknown) {
    return this.respond(req, decideCashReview(req.staffActor, guid(id), body));
  }
}
