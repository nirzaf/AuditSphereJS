import { Body,Controller,Get,Header,HttpCode,Inject,Optional,Param,Post,Query,Req,UseFilters,UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard,staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError,UiErrorFilter } from '../../platform/ui-errors.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { NATIVE_PBC_VERIFIED_TRANSFER_TEST_POLICY,type NativePbcVerifiedTransferTestPolicy } from './native-verified-pbc-transfer.js';
import {
 simulatedTaskApplicability,simulatedTaskApplicabilityHistory,simulatedTaskApplicabilityReceipt,
 proposedSimulatedTaskApplicability,decidedSimulatedTaskApplicability,
} from './native-simulated-task-applicability.js';
type Request={headers:Record<string,string|string[]|undefined>;staffActor?:StaffSessionActor};
const actor=(r:Request)=>{if(!r.staffActor)throw new UiError(401,'session.unavailable');return r.staffActor;};

@ApiExcludeController()
@UseFilters(UiErrorFilter) @UseGuards(StaffSessionGuard)
@Controller('api/ui/engagements/:engagementId/workflow/tasks/:taskId/applicability')
export class NativeSimulatedTaskApplicabilityUiController {
 constructor(@Optional() @Inject(NATIVE_PBC_VERIFIED_TRANSFER_TEST_POLICY) private readonly policy?:NativePbcVerifiedTransferTestPolicy){}
 @Get() @Header('Cache-Control','no-store')
 async work(@Req() r:Request,@Param('engagementId') g:string,@Param('taskId') t:string,@Query() q:unknown){
  const a=actor(r),value=await simulatedTaskApplicability(a,this.policy,g,t,q);await staffStillSignedIn(r,a);return value;
 }
 @Get('history') @Header('Cache-Control','no-store')
 async history(@Req() r:Request,@Param('engagementId') g:string,@Param('taskId') t:string,@Query() q:unknown){
  const a=actor(r),value=await simulatedTaskApplicabilityHistory(a,this.policy,g,t,q);await staffStillSignedIn(r,a);return value;
 }
 @Get('receipts/:key') @Header('Cache-Control','no-store')
 async receipt(@Req() r:Request,@Param('engagementId') g:string,@Param('taskId') t:string,@Param('key') k:string,@Query() q:unknown){
  const a=actor(r),value=await simulatedTaskApplicabilityReceipt(a,this.policy,g,t,k,q);await staffStillSignedIn(r,a);return value;
 }
 @Post('proposals') @HttpCode(200) @Header('Cache-Control','no-store')
 async propose(@Req() r:Request,@Param('engagementId') g:string,@Param('taskId') t:string,@Body() b:unknown){
  const a=actor(r),value=await proposedSimulatedTaskApplicability(a,this.policy,g,t,b);await staffStillSignedIn(r,a);return {value};
 }
 @Post('decisions') @HttpCode(200) @Header('Cache-Control','no-store')
 async decide(@Req() r:Request,@Param('engagementId') g:string,@Param('taskId') t:string,@Body() b:unknown){
  const a=actor(r),value=await decidedSimulatedTaskApplicability(a,this.policy,g,t,b);await staffStillSignedIn(r,a);return {value};
 }
}
