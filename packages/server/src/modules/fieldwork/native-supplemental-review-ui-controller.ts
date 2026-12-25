import { nativeSupplementalProcedureReview, nativeSupplementalReviewInbox, procedureReviews } from './native-supplemental-review.js';
import { supplementalApplicability } from './native-manual-procedures.js';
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
export class NativeSupplementalReviewUiController {
  private async respond<T>(request: Request, reply: Reply, operation: () => Promise<T>) {
    reply.header('cache-control', 'no-store');
    const result = await operation();
    await staffStillSignedIn(request, request.staffActor);
    return result;
  }

  @Post('procedures/:id/applicability')
  @HttpCode(200)
  applicability(@Req() request: Request, @Param('id') key: string, @Body() body:unknown,
    @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request,reply,()=>supplementalApplicability(request.staffActor,key,body,query));
  }

  @Get('procedures/:id/review')
  detail(@Req() request: Request, @Param('id') key: string, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => nativeSupplementalProcedureReview(request.staffActor, key, query));
  }

  /** Working papers of the audit workprogram that wait for this reviewer. */
  @Get('work/procedure-reviews')
  procedureReviews(@Req() request: Request, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => procedureReviews(request.staffActor, query));
  }

  @Get('work/reviews')
  queue(@Req() request: Request, @Query() query: unknown, @Res({ passthrough: true }) reply: Reply) {
    return this.respond(request, reply, () => nativeSupplementalReviewInbox(request.staffActor, query));
  }
}
