import { recordManualNote } from './native-manual-note.js';
import { Body, Controller, HttpCode, Param, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };
type Reply = { header(name: string, value: string): Reply };

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/review-notes')
export class NativeManualNoteUiController {
  private async respond<T>(request: Request, reply: Reply, operation: () => Promise<T>) {
    reply.header('cache-control', 'no-store');
    const result = await operation();
    await staffStillSignedIn(request, request.staffActor);
    return result;
  }

  @Post()
  @HttpCode(200)
  open(@Req() request: Request, @Body() body: unknown, @Res({passthrough:true}) reply: Reply) {
    return this.respond(request,reply,()=>recordManualNote(request.staffActor,null,body));
  }

  @Post(':id/events')
  @HttpCode(200)
  event(@Req() request: Request, @Param('id') id: string, @Body() body: unknown, @Res({passthrough:true}) reply: Reply) {
    return this.respond(request,reply,()=>recordManualNote(request.staffActor,id,body));
  }
}
