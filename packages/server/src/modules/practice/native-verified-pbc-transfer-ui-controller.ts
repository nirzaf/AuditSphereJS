import { Body,Controller,Get,Header,HttpCode,Inject,Optional,Param,Post,Query,Req,UseFilters,UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard,staffStillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError,UiErrorFilter } from '../../platform/ui-errors.js';
import { advanceVerifiedPbcState,NATIVE_PBC_VERIFIED_TRANSFER_TEST_POLICY,previewVerifiedPbcTransfer,
  verifiedPbcTransferReceipt,verifiedPbcTransferState,verifyPbcTransfer,type NativePbcVerifiedTransferTestPolicy } from './native-verified-pbc-transfer.js';
type Request={headers:Record<string,string|string[]|undefined>;staffActor?:StaffSessionActor};
const actorOf=(r:Request)=>{if(!r.staffActor)throw new UiError(401,'session.unavailable');return r.staffActor;};
@ApiExcludeController()
@UseFilters(UiErrorFilter) @UseGuards(StaffSessionGuard)
@Controller('api/ui/pbc-requests')
export class NativeVerifiedPbcTransferUiController {
 constructor(@Optional() @Inject(NATIVE_PBC_VERIFIED_TRANSFER_TEST_POLICY) private readonly policy?:NativePbcVerifiedTransferTestPolicy){}
 @Get(':id/local-transfer') @Header('Cache-Control','no-store')
 async state(@Req() req:Request,@Param('id') id:string,@Query() q:unknown){
  const a=actorOf(req),out=await verifiedPbcTransferState(a,this.policy,id,q);await staffStillSignedIn(req,a);return out;
 }
 @Post(':id/local-transfer/preview') @HttpCode(200) @Header('Cache-Control','no-store')
 async preview(@Req() req:Request,@Param('id') id:string,@Body() b:unknown){
  const a=actorOf(req),value=await previewVerifiedPbcTransfer(a,this.policy,id,b);await staffStillSignedIn(req,a);return {value};
 }
 @Post(':id/local-transfer') @HttpCode(200) @Header('Cache-Control','no-store')
 async verify(@Req() req:Request,@Param('id') id:string,@Body() b:unknown){
  const a=actorOf(req),value=await verifyPbcTransfer(a,this.policy,id,b);await staffStillSignedIn(req,a);return {value};
 }
 @Post(':id/state') @HttpCode(200) @Header('Cache-Control','no-store')
 async transition(@Req() req:Request,@Param('id') id:string,@Body() b:unknown){
  const a=actorOf(req),value=await advanceVerifiedPbcState(a,this.policy,id,b);await staffStillSignedIn(req,a);return {value};
 }
 @Get(':id/local-transfer/receipts/:requestId') @Header('Cache-Control','no-store')
 async receipt(@Req() req:Request,@Param('id') id:string,@Param('requestId') requestId:string,@Query() q:unknown){
  const a=actorOf(req),out=await verifiedPbcTransferReceipt(a,this.policy,id,requestId,q);await staffStillSignedIn(req,a);return out;
 }
}
