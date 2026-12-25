import { findingPapers, linkFindingPaper } from './finding-papers.js';
import { populationDetail, registerPopulation } from './native-populations.js';
import { applyFinding, createFinding, findingDetail, findingLookup, findingState, previewFinding,
  reviewedFindingResponse, reviewedLetterDesignation } from './native-findings.js';
import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };
type Reply = { header(name: string, value: string): Reply };

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class FindingsUiController {
  private async respond<T>(request: Request, reply: Reply, operation: () => Promise<T>) {
    reply.header('cache-control', 'no-store');
    const result = await operation();
    await staffStillSignedIn(request, request.staffActor);
    return result;
  }
  @Post('engagements/:id/audit-plan/populations')
  @HttpCode(200)
  population(@Req() request: Request, @Param('id') key: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({ value: await registerPopulation(request.staffActor, key, body) }));
  }

  @Get('audit/populations/:id')
  declaredPopulation(@Req() request: Request, @Param('id') key: string, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => populationDetail(request.staffActor, key, query));
  }

  @Post('engagements/:id/audit-plan/findings')
  @HttpCode(200)
  create(@Req() request: Request, @Param('id') key: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({ value: await createFinding(request.staffActor, key, body) }));
  }

  @Get('findings/:id')
  detail(@Req() request: Request, @Param('id') key: string, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => findingDetail(request.staffActor, key, query));
  }

  @Get('findings/:id/papers')
  papers(@Req() request: Request, @Param('id') key: string, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => findingPapers(request.staffActor, key));
  }

  @Post('findings/:id/papers')
  @HttpCode(200)
  linkPaper(@Req() request: Request, @Param('id') key: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({ value: await linkFindingPaper(request.staffActor, key, body) }));
  }

  @Get('findings/:findingId/commands/state')
  state(@Req() request: Request, @Param('findingId') key: string, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => findingState(request.staffActor, key, query));
  }

  @Post('findings/:id/response')
  @HttpCode(200)
  reviewedFindingResponse(@Req() request: Request, @Param('id') key: string, @Body() body: unknown,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => reviewedFindingResponse(request.staffActor, key, body, query));
  }

  @Post('findings/:id/management-letter-designation')
  @HttpCode(200)
  reviewedLetterDesignation(@Req() request: Request, @Param('id') key: string, @Body() body: unknown,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => reviewedLetterDesignation(request.staffActor, key, body, query));
  }

  @Post('findings/:findingId/commands/preview')
  @HttpCode(200)
  preview(@Req() request: Request, @Param('findingId') key: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({ value: await previewFinding(request.staffActor, key, body) }));
  }

  @Post('findings/:findingId/commands/actions')
  @HttpCode(200)
  act(@Req() request: Request, @Param('findingId') key: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, async () => ({ value: await applyFinding(request.staffActor, key, body) }));
  }

  @Get('findings/:findingId/commands/receipts/:requestId')
  receipt(@Req() request: Request, @Param('findingId') key: string, @Param('requestId') requestId: string,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => findingLookup(request.staffActor, key, requestId, query));
  }
}
