import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import {
  buildArchiveManifest,
  createRecordsArchive,
  exportRecordsArchive,
  getEngagementArchiveHandoff,
  getRecordsArchive,
  listArchiveCommercialBundles,
  reviewArchiveManifest,
} from './records-archive.js';

type StaffRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };
type Reply = { header(name: string, value: string): Reply; send(data: unknown): unknown };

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
export class RecordsArchiveUiController {
  @Get('engagements/:id/archive')
  @Header('Cache-Control', 'no-store')
  handoff(@Req() request: StaffRequest, @Param('id') engagementId: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, getEngagementArchiveHandoff(actor, engagementId));
  }

  @Post('records/archives')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  create(@Req() request: StaffRequest, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, createRecordsArchive(actor, body));
  }

  @Get('records/archives/:id')
  @Header('Cache-Control', 'no-store')
  detail(@Req() request: StaffRequest, @Param('id') archiveId: string, @Query('afterOrdinal') afterOrdinal?: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, getRecordsArchive(actor, archiveId, afterOrdinal));
  }

  @Get('records/archives/:id/commercial-bundles')
  @Header('Cache-Control', 'no-store')
  bundles(@Req() request: StaffRequest, @Param('id') archiveId: string, @Query('page') page?: string) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, listArchiveCommercialBundles(actor, archiveId, page));
  }

  @Post('records/archives/:id/build')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  build(@Req() request: StaffRequest, @Param('id') archiveId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, buildArchiveManifest(actor, archiveId, body));
  }

  @Post('records/archives/:id/review')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  review(@Req() request: StaffRequest, @Param('id') archiveId: string, @Body() body: unknown) {
    const actor = actorOf(request);
    return runWithSessionCheck(request, actor, reviewArchiveManifest(actor, archiveId, body));
  }

  @Get('records/archives/:id/export')
  async download(@Req() request: StaffRequest, @Param('id') archiveId: string, @Res() reply: Reply) {
    const actor = actorOf(request);
    const exported = await runWithSessionCheck(request, actor, exportRecordsArchive(actor, archiveId));
    return reply
      .header('Content-Type', 'application/json; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${exported.fileName}"`)
      .header('Content-Length', String(exported.bytes.byteLength))
      .header('X-Content-SHA256', exported.sha256)
      .header('Cache-Control', 'private, no-store, no-transform')
      .header('X-Content-Type-Options', 'nosniff')
      .send(exported.bytes);
  }
}
