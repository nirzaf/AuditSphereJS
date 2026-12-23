import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { exportMappedStatement, readMappedBalances, statementDrillDown } from './statement-basis.js';
import { readAcceptance, acceptPeriodSource } from './period-acceptance.js';
import { approveMappingVersion, mappingRecords, mappingWorkbench, approveMapping, createPeriodMapping, mappingEditor, mappingMemory, mappingReceipt, previewMapping, readMappingApproval, submitMapping } from './period-mapping.js';
import { packageInputs } from './package-inputs.js';
import { readTrialBalanceCurrencyReview } from './trial-balance-currency-review.js';
import { readPeriodSource, exportPeriodSource } from './period-source.js';
import { guid, respond, type Request, type Reply } from './ui-controller-support.js';

/** Account mappings, dataset source and review, mapped statements and package inputs. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class MappingStatementUiController {
  @Get('engagements/:id/financial-package-inputs')
  packageInputs(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => packageInputs(req.staffActor, guid(id)));
  }

  @Get('accounting/mappings')
  mappings(@Req() request: Request, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => mappingRecords(request.staffActor));
  }

  @Get('accounting/mappings/:id')
  mapping(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => mappingWorkbench(request.staffActor, guid(id)));
  }

  @Post('accounting/mappings/:id/approve')
  @HttpCode(200)
  approveVersion(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => approveMappingVersion(request.staffActor, guid(id), body));
  }

  @Get('accounting/mappings/:id/editor')
  editor(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => mappingEditor(request.staffActor, guid(id), query));
  }

  @Post('accounting/mappings/:id/draft-preview')
  @HttpCode(200)
  draftPreview(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => previewMapping(request.staffActor, guid(id), body));
  }

  @Post('accounting/mappings/:id/draft')
  @HttpCode(200)
  createDraft(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => submitMapping(request.staffActor, guid(id), body));
  }

  @Get('accounting/mappings/:id/draft-receipts/:requestId')
  draftReceipt(@Req() request: Request, @Param('id') id: string, @Param('requestId') requestId: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => mappingReceipt(request.staffActor, guid(id), guid(requestId)));
  }

  @Get('accounting/mappings/:id/approval')
  mappingApproval(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => readMappingApproval(request.staffActor, guid(id)));
  }

  @Post('accounting/mappings/:id/approval')
  @HttpCode(200)
  approvePeriodMapping(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => approveMapping(request.staffActor, guid(id), body));
  }

  @Get('datasets/:id/mapping-memory')
  memory(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => mappingMemory(request.staffActor, guid(id)));
  }

  @Post('datasets/:id/draft-mapping')
  @HttpCode(200)
  draftMapping(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => createPeriodMapping(request.staffActor, guid(id), body));
  }

  @Get('datasets/:id/source/acceptance')
  reviewSource(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => readAcceptance(request.staffActor, guid(id)));
  }

  @Post('datasets/:id/source/acceptance')
  @HttpCode(200)
  acceptSource(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => acceptPeriodSource(request.staffActor, guid(id), body));
  }

  @Get('datasets/:id/currency-review')
  currencyReview(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => readTrialBalanceCurrencyReview(request.staffActor, guid(id), query));
  }

  @Get('datasets/:id/source')
  source(@Req() request: Request, @Param('id') id: string, @Query() query: Record<string, unknown>, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => readPeriodSource(request.staffActor, guid(id), query));
  }

  @Post('datasets/:id/source/export')
  @HttpCode(200)
  async download(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    const datasetId = guid(id);
    const result = await respond(request, reply, () => exportPeriodSource(request.staffActor, datasetId, body));
    reply.header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${result.filename}"`)
      .header('x-dataset-id', datasetId)
      .header('x-dataset-revision', String(result.revision));
    return result.csv;
  }

  @Get('engagements/:id/statements')
  statementDrilldown(@Req() req: Request, @Param('id') id: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => statementDrillDown(req.staffActor, guid(id), query));
  }

  @Post('engagements/:id/statements/export')
  @HttpCode(200)
  async statementCsv(@Req() req: Request, @Param('id') id: string, @Query() query: unknown,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    const result = await respond(req, reply, () => exportMappedStatement(req.staffActor, guid(id), query, body));
    reply.header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${result.fileName}"`)
      .header('x-statement-basis', result.revision)
      .header('x-mapping-id', result.mappingId)
      .header('x-engagement-id', result.engagementId)
      .header('x-content-sha256', result.checksum);
    return result.bytes;
  }

  @Get('engagements/:id/statements/contexts')
  statementContexts(@Req() req: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => readMappedBalances(req.staffActor, guid(id), 'contexts', query));
  }

  @Get('engagements/:id/statements/workspace')
  statementWorkspace(@Req() req: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => readMappedBalances(req.staffActor, guid(id), 'workspace', query));
  }

  @Get('engagements/:id/statements/split')
  statementSplit(@Req() req: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => readMappedBalances(req.staffActor, guid(id), 'split', query));
  }

  @Get('engagements/:id/statements/contributions')
  statementContributions(@Req() req: Request, @Param('id') id: string, @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(req, reply, () => readMappedBalances(req.staffActor, guid(id), 'contributions', query));
  }
}
