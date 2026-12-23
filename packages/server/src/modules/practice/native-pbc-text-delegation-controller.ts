import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { portalSessionTokenFromCookieHeader, requirePortalCsrf } from '../../platform/portal-auth.js';
import { csrfCookie, requireSameOrigin } from '../../platform/portal-auth-controller.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { nativePbcPermitCommand,nativePbcPermitReceipt,nativePbcOwnerDelegationCommand,nativePbcOwnerDelegationReceipt } from './native-pbc-text-delegation.js';
import { SelfChecked } from '../../platform/access-policy.js';
import { PortalSession } from '../../platform/portal-session-guard.js';

const REFUSAL = 'The service resolves the portal session and answers with this route\'s own refusal.';
type StaffRequest={headers:Record<string,string|string[]|undefined>;staffActor:StaffSessionActor};
type ClientRequest={portalToken?:string;headers:{cookie?:string;origin?:string;'x-csrf-token'?:string}};
const token=(r:ClientRequest)=>portalSessionTokenFromCookieHeader(r.headers.cookie)??'';
async function signed(r:ClientRequest){
  requireSameOrigin(r);
  const t=token(r);
  if(!t)throw new UiError(401,'session.unavailable');
  let c:string;
  try{c=csrfCookie(r);}catch{throw new UiError(403,'access.denied','Invalid portal security token.');}
  await requirePortalCsrf(t,c);
  return t;
}
async function reply<T>(r:StaffRequest,fn:()=>Promise<T>){
  const value=await fn();
  await staffStillSignedIn(r,r.staffActor);
  return value;
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/pbc-requests/:id/native-delegation-permits')
export class NativePbcDelegationPermitController {
  @Post('preview')
  @HttpCode(200)
  @Header('cache-control','no-store')
  preview(@Req() r:StaffRequest,@Param('id') id:string,@Body() body:unknown){
    return reply(r,()=>nativePbcPermitCommand(r.staffActor,id,body,false));
  }

  @Post()
  @HttpCode(200)
  @Header('cache-control','no-store')
  execute(@Req() r:StaffRequest,@Param('id') id:string,@Body() body:unknown){
    return reply(r,()=>nativePbcPermitCommand(r.staffActor,id,body,true));
  }

  @Get('receipts/:requestId')
  @Header('cache-control','no-store')
  recover(@Req() r:StaffRequest,@Param('id') id:string,@Param('requestId') requestId:string,@Query() query:unknown){
    return reply(r,()=>nativePbcPermitReceipt(r.staffActor,id,requestId,query));
  }
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@Controller('api/ui/portal/requests/:id/delegations')
export class NativePbcTextDelegationController {
  @Post('preview')
  @HttpCode(200)
  @Header('cache-control','no-store')
  @PortalSession(signed)
  preview(@Req() r:ClientRequest,@Param('id') id:string,@Body() body:unknown){
    return nativePbcOwnerDelegationCommand(r.portalToken!,id,null,body,false);
  }

  @Post()
  @HttpCode(200)
  @Header('cache-control','no-store')
  @PortalSession(signed)
  grant(@Req() r:ClientRequest,@Param('id') id:string,@Body() body:unknown){
    return nativePbcOwnerDelegationCommand(r.portalToken!,id,null,body,true);
  }

  @Post(':delegationId/revoke/preview')
  @HttpCode(200)
  @Header('cache-control','no-store')
  @PortalSession(signed)
  revokePreview(@Req() r:ClientRequest,@Param('id') id:string,@Param('delegationId') delegationId:string,@Body() body:unknown){
    return nativePbcOwnerDelegationCommand(r.portalToken!,id,delegationId,body,false);
  }

  @Post(':delegationId/revoke')
  @HttpCode(200)
  @Header('cache-control','no-store')
  @PortalSession(signed)
  revoke(@Req() r:ClientRequest,@Param('id') id:string,@Param('delegationId') delegationId:string,@Body() body:unknown){
    return nativePbcOwnerDelegationCommand(r.portalToken!,id,delegationId,body,true);
  }

  @Get('receipts/:requestId')
  @Header('cache-control','no-store')
  @SelfChecked('portal-session', REFUSAL)
  recover(@Req() r:ClientRequest,@Param('id') id:string,@Param('requestId') requestId:string,@Query() query:unknown){
    return nativePbcOwnerDelegationReceipt(token(r),id,requestId,query);
  }
}
