import { Body,Controller,Get,HttpCode,Param,Post,Query,Req,Res,UseFilters,UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { guid,respond,type Reply,type Request } from './native-audit-differences-ui-controller.js';
import { nativeTbKeyItemCommand,nativeTbSampleSet,nativeTbScheduleCommand,nativeTbScheduleList,nativeTbScheduleReceipt } from './native-tb-account-schedules.js';

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class NativeTbAccountSchedulesUiController {
  @Get('engagements/:id/native-tb-account-schedules')
  list(@Req() r:Request,@Param('id') g:string,@Query() q:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeTbScheduleList(r.staffActor,guid(g),q));
  }
  @Post('engagements/:id/native-tb-account-schedules/preview') @HttpCode(200)
  schedulePreview(@Req() r:Request,@Param('id') g:string,@Body() b:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeTbScheduleCommand(r.staffActor,guid(g),b,false));
  }
  @Post('engagements/:id/native-tb-account-schedules/actions') @HttpCode(200)
  scheduleExecute(@Req() r:Request,@Param('id') g:string,@Body() b:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeTbScheduleCommand(r.staffActor,guid(g),b,true));
  }
  @Get('engagements/:id/native-tb-account-schedules/receipts/:requestId')
  receipt(@Req() r:Request,@Param('id') g:string,@Param('requestId') k:string,@Query() q:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeTbScheduleReceipt(r.staffActor,guid(g),guid(k),q));
  }
  @Post('engagements/:id/fieldwork/sampling/preview') @HttpCode(200)
  samplePreview(@Req() r:Request,@Param('id') g:string,@Body() b:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeTbKeyItemCommand(r.staffActor,guid(g),b,false));
  }
  @Post('engagements/:id/fieldwork/sampling') @HttpCode(200)
  sampleExecute(@Req() r:Request,@Param('id') g:string,@Body() b:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeTbKeyItemCommand(r.staffActor,guid(g),b,true));
  }
  @Get('selections/:id/sample-set')
  sampleSet(@Req() r:Request,@Param('id') s:string,@Query() q:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeTbSampleSet(r.staffActor,guid(s),q));
  }
}
