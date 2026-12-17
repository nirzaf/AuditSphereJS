import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { nativeReminderId, nativeReminderInput, nativeTaskReminderExecutions, nativeTaskReminderPulse,
  nativeTaskReminderReceipt, nativeTaskReminderState } from './native-local-task-reminders.js';

type Request = { headers: Record<string,string|string[]|undefined>; staffActor?:StaffSessionActor };
type Reply = { header(name:string,value:string):Reply };
function actorOf(req: Request, reply: Reply) {
  reply.header('cache-control','no-store');
  if (!req.staffActor) throw new UiError(401,'session.unavailable');
  return req.staffActor;
}
function exactQuery(q: Record<string,unknown>, ...keys: string[]) {
  if (Object.keys(q).some(k => !keys.includes(k))) throw new UiError(400,'request.invalid');
}
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/practice/reminder-rules')
export class NativeLocalTaskRemindersUiController {
  @Get(':ruleId/native-pulse/state')
  async state(@Req() req:Request,@Res({passthrough:true}) reply:Reply,@Param('ruleId') id:string,@Query() q:Record<string,unknown>) {
    const actor=actorOf(req,reply);
    exactQuery(q);
    const result=await nativeTaskReminderState(actor,nativeReminderId(id));
    await staffStillSignedIn(req,actor);
    return result;
  }
  @Get(':ruleId/executions')
  async executions(@Req() req:Request,@Res({passthrough:true}) reply:Reply,@Param('ruleId') id:string,@Query() q:Record<string,unknown>) {
    const actor=actorOf(req,reply);
    const result=await nativeTaskReminderExecutions(actor,nativeReminderId(id),q);
    await staffStillSignedIn(req,actor);
    return result;
  }
  @Post(':ruleId/native-pulse/preview')
  @HttpCode(200)
  async preview(@Req() req:Request,@Res({passthrough:true}) reply:Reply,@Param('ruleId') id:string,@Body() body:unknown) {
    const actor=actorOf(req,reply);
    const value=await nativeTaskReminderPulse(actor,nativeReminderId(id),nativeReminderInput(body,false),false);
    await staffStillSignedIn(req,actor);
    return {value};
  }
  @Post(':ruleId/native-pulse')
  @HttpCode(200)
  async execute(@Req() req:Request,@Res({passthrough:true}) reply:Reply,@Param('ruleId') id:string,@Body() body:unknown) {
    const actor=actorOf(req,reply);
    const value=await nativeTaskReminderPulse(actor,nativeReminderId(id),nativeReminderInput(body,true),true);
    await staffStillSignedIn(req,actor);
    return {value};
  }
  @Get(':ruleId/native-pulse/receipts/:requestId')
  async receipt(@Req() req:Request,@Res({passthrough:true}) reply:Reply,@Param('ruleId') id:string,
    @Param('requestId') requestId:string,@Query() q:Record<string,unknown>) {
    const actor=actorOf(req,reply);
    exactQuery(q,'requestHash');
    const result=await nativeTaskReminderReceipt(actor,nativeReminderId(id),nativeReminderId(requestId),q.requestHash);
    await staffStillSignedIn(req,actor);
    return result;
  }
}
