import { Body,Controller,Get,HttpCode,Param,Post,Query,Req,Res,UseFilters,UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { guid,respond,type Request,type Reply } from './native-audit-differences-ui-controller.js';
import { nativeBankScheduleList,nativeBankScheduleCommand,nativeBankReceipt,nativeBankReconState,nativeBankReconInspect,nativeBankReconCommand } from './native-bank-controls.js';
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class NativeBankScheduleUiController {
 @Get('engagements/:id/native-bank-schedules')
 list(@Req() r:Request,@Res({passthrough:true}) reply:Reply,@Param('id') g:string,@Query() q:unknown){return respond(r,reply,()=>nativeBankScheduleList(r.staffActor,guid(g),q));}
 @Post('engagements/:id/native-bank-schedules/preview')
 @HttpCode(200)
 preview(@Req() r:Request,@Res({passthrough:true}) reply:Reply,@Param('id') g:string,@Body() q:unknown){return respond(r,reply,()=>nativeBankScheduleCommand(r.staffActor,guid(g),q,false));}
 @Post('engagements/:id/native-bank-schedules')
 @HttpCode(200)
 execute(@Req() r:Request,@Res({passthrough:true}) reply:Reply,@Param('id') g:string,@Body() q:unknown){return respond(r,reply,()=>nativeBankScheduleCommand(r.staffActor,guid(g),q,true));}
 @Get('engagements/:id/native-bank-schedules/receipts/:key')
 receipt(@Req() r:Request,@Res({passthrough:true}) reply:Reply,@Param('id') g:string,@Param('key') k:string,@Query() q:unknown){return respond(r,reply,()=>nativeBankReceipt(r.staffActor,guid(g),guid(k),q,false));}
}
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/engagements/:id/fieldwork/bank-reconciliations')
export class NativeBankReconciliationUiController {
 @Get('command-state')
 state(@Req() r:Request,@Res({passthrough:true}) reply:Reply,@Param('id') g:string,@Query() q:unknown){return respond(r,reply,()=>nativeBankReconState(r.staffActor,guid(g),q));}
 @Get()
 list(@Req() r:Request,@Res({passthrough:true}) reply:Reply,@Param('id') g:string,@Query() q:unknown){return respond(r,reply,()=>nativeBankReconInspect(r.staffActor,guid(g),null,q));}
 @Get(':key')
 detail(@Req() r:Request,@Res({passthrough:true}) reply:Reply,@Param('id') g:string,@Param('key') k:string,@Query() q:unknown){return respond(r,reply,()=>nativeBankReconInspect(r.staffActor,guid(g),guid(k),q));}
 @Post('create/preview')
 @HttpCode(200)
 previewCreate(@Req() r:Request,@Res({passthrough:true}) reply:Reply,@Param('id') g:string,@Body() q:unknown){return respond(r,reply,()=>nativeBankReconCommand(r.staffActor,guid(g),null,q,false));}
 @Post('create')
 @HttpCode(200)
 executeCreate(@Req() r:Request,@Res({passthrough:true}) reply:Reply,@Param('id') g:string,@Body() q:unknown){return respond(r,reply,()=>nativeBankReconCommand(r.staffActor,guid(g),null,q,true));}
 @Post(':key/review/preview')
 @HttpCode(200)
 previewReview(@Req() r:Request,@Res({passthrough:true}) reply:Reply,@Param('id') g:string,@Param('key') k:string,@Body() q:unknown){return respond(r,reply,()=>nativeBankReconCommand(r.staffActor,guid(g),guid(k),q,false));}
 @Post(':key/review')
 @HttpCode(200)
 executeReview(@Req() r:Request,@Res({passthrough:true}) reply:Reply,@Param('id') g:string,@Param('key') k:string,@Body() q:unknown){return respond(r,reply,()=>nativeBankReconCommand(r.staffActor,guid(g),guid(k),q,true));}
 @Get('receipts/:key')
 receipt(@Req() r:Request,@Res({passthrough:true}) reply:Reply,@Param('id') g:string,@Param('key') k:string,@Query() q:unknown){return respond(r,reply,()=>nativeBankReceipt(r.staffActor,guid(g),guid(k),q,true));}
}
