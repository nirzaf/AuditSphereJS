import { Body, Controller, Get, Put, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn as stillSignedIn } from './staff-session-controller.js';
import type { StaffSessionActor } from './staff-session.js';
import { UiError, UiErrorFilter } from './ui-errors.js';
import { updateUserProfile, userProfile } from './ui-profile.js';
import { searchLibrary } from '../modules/practice/public.js';
import { globalSearch, SEARCH_MAXIMUM_TERM_LENGTH } from './ui-search.js';

type UiRequest = { headers: Record<string, string | string[] | undefined>; staffActor?: StaffSessionActor };
type UiReply = { header(name: string, value: string): UiReply };

const actorOf = (request: UiRequest): StaffSessionActor => {
  if (!request.staffActor) throw new UiError(401, 'session.unavailable', 'Sign in again.');
  return request.staffActor;
};

/** Self-service profile and staff navigation search for the ported UI. Neither route takes a user identifier. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class UiAccountController {
  @Get('me/profile')
  async profile(@Req() request: UiRequest, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const view = await userProfile(actor);
    await stillSignedIn(request, actor);
    return view;
  }

  @Put('me/profile')
  async updateProfile(@Req() request: UiRequest, @Body() body: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    const value = await updateUserProfile(actor, body);
    await stillSignedIn(request, actor);
    return { value };
  }

  @Get('search')
  async search(@Req() request: UiRequest, @Query('term') term: unknown, @Res({ passthrough: true }) reply: UiReply) {
    reply.header('cache-control', 'no-store');
    const actor = actorOf(request);
    if (term !== undefined && typeof term !== 'string') throw new UiError(400, 'request.invalid');
    if (typeof term === 'string' && term.length > SEARCH_MAXIMUM_TERM_LENGTH) throw new UiError(400, 'request.invalid');
    const result = await globalSearch(actor, term, searchLibrary);
    await stillSignedIn(request, actor);
    return result;
  }
}
