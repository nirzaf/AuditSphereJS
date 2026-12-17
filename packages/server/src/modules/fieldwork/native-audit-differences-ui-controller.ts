import { Body,Controller,Get,HttpCode,Param,Post,Query,Req,Res,UseFilters,UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard,staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError,UiErrorFilter } from '../../platform/ui-errors.js';
import { accountingNativeDifferences,id,nativeDifferenceCommand,nativeDifferenceList,nativeDifferenceReceipt } from './native-audit-differences.js';

export type Request={headers:Record<string,string|string[]|undefined>;staffActor:StaffSessionActor};
export type Reply={header(name:string,value:string):Reply};
export function guid(value:string){
  const q=id.safeParse(value);
  if(!q.success)throw new UiError(404,'not.found');
  return q.data;
}
export async function respond<T>(req:Request,reply:Reply,fn:()=>Promise<T>){
  reply.header('cache-control','no-store');
  const result=await fn();
  await staffStillSignedIn(req,req.staffActor);
  return result;
}
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class NativeAuditDifferencesUiController{
  @Get('accounting/differences')
  accounting(@Req() r:Request,@Query() q:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>accountingNativeDifferences(r.staffActor,q));
  }
  @Get('engagements/:id/native-audit-differences')
  list(@Req() r:Request,@Param('id') g:string,@Query() q:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeDifferenceList(r.staffActor,guid(g),q));
  }
  @Post('engagements/:id/native-audit-differences/preview') @HttpCode(200)
  preview(@Req() r:Request,@Param('id') g:string,@Body() b:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeDifferenceCommand(r.staffActor,guid(g),b,false));
  }
  @Post('engagements/:id/native-audit-differences/actions') @HttpCode(200)
  execute(@Req() r:Request,@Param('id') g:string,@Body() b:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeDifferenceCommand(r.staffActor,guid(g),b,true));
  }
  @Get('engagements/:id/native-audit-differences/receipts/:requestId')
  receipt(@Req() r:Request,@Param('id') g:string,@Param('requestId') id:string,@Query() q:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeDifferenceReceipt(r.staffActor,guid(g),guid(id),q));
  }
}
