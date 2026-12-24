import { Body, Controller, Get, HttpCode, Param, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { createSample, decideSample, listSamples, previewSample, recordSampleResults, sampleDetail } from './audit-samples.js';
import { guid, respond, type Reply, type Request } from './ui-controller-support.js';

/** Samples of ledger entries for the procedures of an audit. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/engagements/:id/samples')
export class AuditSamplesUiController {
  @Get()
  list(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => listSamples(request.staffActor, guid(id)));
  }

  @Post('preview')
  @HttpCode(200)
  preview(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => previewSample(request.staffActor, guid(id), body));
  }

  @Post()
  @HttpCode(200)
  create(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => createSample(request.staffActor, guid(id), body));
  }

  @Get(':sampleId')
  detail(@Req() request: Request, @Param('id') id: string, @Param('sampleId') sampleId: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => sampleDetail(request.staffActor, guid(id), guid(sampleId)));
  }

  @Post(':sampleId/results')
  @HttpCode(200)
  results(@Req() request: Request, @Param('id') id: string, @Param('sampleId') sampleId: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => recordSampleResults(request.staffActor, guid(id), guid(sampleId), body));
  }

  @Post(':sampleId/decision')
  @HttpCode(200)
  decide(@Req() request: Request, @Param('id') id: string, @Param('sampleId') sampleId: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => decideSample(request.staffActor, guid(id), guid(sampleId), body));
  }
}
