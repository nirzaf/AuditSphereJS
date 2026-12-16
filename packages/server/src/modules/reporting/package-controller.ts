import { contentReview, decideContentReview } from './statement-content-review.js';
import { saveStatementPin, statementPins } from './statement-pins.js';
import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { packagePresentation } from './package-presentation.js';
import { periodRecord } from './period-record.js';
import { cashReview, decideCashReview } from './cash-review.js';
import { enqueuePackage, packageDetail, packageStatus } from './package-build.js';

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
  presentation(@Req() req: Request, @Param('packageId') id: string, @Query() query: unknown) {
    return this.respond(req, packagePresentation(req.staffActor, guid(id), query));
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
