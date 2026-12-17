import { Body,Controller,Get,HttpCode,Param,Post,Query,Req,Res,UseFilters,UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { guid,respond,type Request,type Reply } from './native-audit-differences-ui-controller.js';
import { nativeBookedSources,nativeBookedSourcesApprovalState,nativeBookedSourceCommand,nativeBookedSourceReceipt } from './native-booked-bank-source.js';

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/engagements/:id')
export class NativeBookedBankSourceUiController {
 @Get('native-bank-source-approvals')
 approvalState(@Req() r:Request,@Res({passthrough:true}) b:Reply,@Param('id') id:string,@Query() q:unknown){
  return respond(r,b,()=>nativeBookedSourcesApprovalState(r.staffActor,guid(id),q));}
 @Post('native-bank-source-approvals/preview')
 @HttpCode(200)
 approvePreview(@Req() r:Request,@Res({passthrough:true}) b:Reply,@Param('id') id:string,@Body() q:unknown){
  return respond(r,b,()=>nativeBookedSourceCommand(r.staffActor,guid(id),q,false));}
 @Post('native-bank-source-approvals/actions')
 @HttpCode(200)
 approve(@Req() r:Request,@Res({passthrough:true}) b:Reply,@Param('id') id:string,@Body() q:unknown){
  return respond(r,b,()=>nativeBookedSourceCommand(r.staffActor,guid(id),q,true));}
 @Get('native-bank-source-approvals/receipts/:requestId')
 receipt(@Req() r:Request,@Res({passthrough:true}) b:Reply,@Param('id') id:string,@Param('requestId') k:string,@Query() q:unknown){
  return respond(r,b,()=>nativeBookedSourceReceipt(r.staffActor,guid(id),guid(k),q));}
 @Get('confirmations/bank-sources')
 page(@Req() r:Request,@Res({passthrough:true}) b:Reply,@Param('id') id:string,@Query() q:unknown){
  return respond(r,b,()=>nativeBookedSources(r.staffActor,guid(id),null,q));}
 @Get('confirmations/bank-sources/:reconciliationId')
 detail(@Req() r:Request,@Res({passthrough:true}) b:Reply,@Param('id') id:string,@Param('reconciliationId') k:string,@Query() q:unknown){
  return respond(r,b,()=>nativeBookedSources(r.staffActor,guid(id),guid(k),q));}
}
