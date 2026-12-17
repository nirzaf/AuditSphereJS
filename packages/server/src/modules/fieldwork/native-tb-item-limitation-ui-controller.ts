import { Body,Controller,Get,HttpCode,Param,Post,Query,Req,Res,UseFilters,UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { guid,respond,type Reply,type Request } from './native-audit-differences-ui-controller.js';
import { nativeTbLimitationCommand,nativeTbLimitationReceipt } from './native-tb-item-limitation.js';

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class NativeTbItemLimitationUiController {
 @Post('selection-items/:id/native-test/preview') @HttpCode(200)
 preview(@Req() r:Request,@Param('id') i:string,@Body() b:unknown,@Res({passthrough:true}) p:Reply){
  return respond(r,p,()=>nativeTbLimitationCommand(r.staffActor,guid(i),'RECORD',b,false));
 }
 @Post('selection-items/:id/tests') @HttpCode(200)
 record(@Req() r:Request,@Param('id') i:string,@Body() b:unknown,@Res({passthrough:true}) p:Reply){
  return respond(r,p,()=>nativeTbLimitationCommand(r.staffActor,guid(i),'RECORD',b,true));
 }
 @Get('selection-items/:id/native-test/receipts/:requestId')
 makerReceipt(@Req() r:Request,@Param('id') i:string,@Param('requestId') k:string,@Query() q:unknown,@Res({passthrough:true}) p:Reply){
  return respond(r,p,()=>nativeTbLimitationReceipt(r.staffActor,guid(i),'RECORD',guid(k),q));
 }
 @Post('item-tests/:id/native-review/preview') @HttpCode(200)
 reviewPreview(@Req() r:Request,@Param('id') i:string,@Body() b:unknown,@Res({passthrough:true}) p:Reply){
  return respond(r,p,()=>nativeTbLimitationCommand(r.staffActor,guid(i),'REVIEW',b,false));
 }
 @Post('item-tests/:id/review') @HttpCode(200)
 review(@Req() r:Request,@Param('id') i:string,@Body() b:unknown,@Res({passthrough:true}) p:Reply){
  return respond(r,p,()=>nativeTbLimitationCommand(r.staffActor,guid(i),'REVIEW',b,true));
 }
 @Get('item-tests/:id/native-review/receipts/:requestId')
 reviewerReceipt(@Req() r:Request,@Param('id') i:string,@Param('requestId') k:string,@Query() q:unknown,@Res({passthrough:true}) p:Reply){
  return respond(r,p,()=>nativeTbLimitationReceipt(r.staffActor,guid(i),'REVIEW',guid(k),q));
 }
}
