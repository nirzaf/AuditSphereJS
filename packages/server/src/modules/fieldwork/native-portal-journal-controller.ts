import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { portalSessionTokenFromCookieHeader, requirePortalCsrf } from '../../platform/portal-auth.js';
import { csrfCookie, requireSameOrigin } from '../../platform/portal-auth-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import {
  nativePortalJournalCommand, nativePortalJournalDetail, nativePortalJournalQueue, nativePortalJournalReceipt,
  nativeStaffPublicationCommand, nativeStaffPublicationReceipt, nativeStaffPublicationState,
} from './native-portal-journal.js';
import { SelfChecked } from '../../platform/access-policy.js';
import { PortalSession } from '../../platform/portal-session-guard.js';

const INPUT_FIRST = 'The service checks its input before the session, then resolves the portal session and client scope.';

type PortalRequest={portalToken?:string;headers:{cookie?:string;origin?:string;'x-csrf-token'?:string}};
type StaffRequest={headers:Record<string,string|string[]|undefined>;staffActor:StaffSessionActor};
const portalToken=(req:PortalRequest)=>portalSessionTokenFromCookieHeader(req.headers.cookie)??'';
async function portalWrite(req:PortalRequest) {
  requireSameOrigin(req);
  const token=portalToken(req);
  if(!token)throw new UiError(401,'session.unavailable');
  let csrf:string;
  try{csrf=csrfCookie(req);}catch{throw new UiError(403,'access.denied','Invalid portal security token.');}
  await requirePortalCsrf(token,csrf);
  return token;
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/accounting/journals/:id/portal-publication')
export class NativePortalJournalPublicationController {
  private async reply<T>(req:StaffRequest,operation:()=>Promise<T>) {
    const result=await operation();
    await staffStillSignedIn(req,req.staffActor);
    return result;
  }

  @Get()
  @Header('cache-control','no-store')
  state(@Req() req:StaffRequest,@Param('id') id:string,@Query() query:unknown) {
    return this.reply(req,()=>nativeStaffPublicationState(req.staffActor,id,query));
  }

  @Get('receipts/:requestId')
  @Header('cache-control','no-store')
  receipt(@Req() req:StaffRequest,@Param('id') id:string,@Param('requestId') requestId:string,@Query() query:unknown) {
    return this.reply(req,()=>nativeStaffPublicationReceipt(req.staffActor,id,requestId,query));
  }

  @Post('preview')
  @HttpCode(200)
  @Header('cache-control','no-store')
  preview(@Req() req:StaffRequest,@Param('id') id:string,@Body() body:unknown) {
    return this.reply(req,()=>nativeStaffPublicationCommand(req.staffActor,id,body,false));
  }

  @Post()
  @HttpCode(200)
  @Header('cache-control','no-store')
  execute(@Req() req:StaffRequest,@Param('id') id:string,@Body() body:unknown) {
    return this.reply(req,()=>nativeStaffPublicationCommand(req.staffActor,id,body,true));
  }
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@Controller('api/ui/portal/accounting/journals')
export class NativePortalJournalController {
  @Get()
  @Header('cache-control','no-store')
  @SelfChecked('portal-session', INPUT_FIRST)
  queue(@Req() req:PortalRequest,@Query() query:unknown) {
    return nativePortalJournalQueue(portalToken(req),query);
  }

  @Get(':id')
  @Header('cache-control','no-store')
  @SelfChecked('portal-session', INPUT_FIRST)
  detail(@Req() req:PortalRequest,@Param('id') id:string,@Query() query:unknown) {
    return nativePortalJournalDetail(portalToken(req),id,query);
  }

  @Get(':id/receipts/:requestId')
  @Header('cache-control','no-store')
  @SelfChecked('portal-session', INPUT_FIRST)
  receipt(@Req() req:PortalRequest,@Param('id') id:string,@Param('requestId') requestId:string,@Query() query:unknown) {
    return nativePortalJournalReceipt(portalToken(req),id,requestId,query);
  }

  @Post(':id/preview')
  @HttpCode(200)
  @Header('cache-control','no-store')
  @PortalSession(portalWrite)
  preview(@Req() req:PortalRequest,@Param('id') id:string,@Body() body:unknown) {
    return nativePortalJournalCommand(req.portalToken!,id,body,false);
  }

  @Post(':id')
  @HttpCode(200)
  @Header('cache-control','no-store')
  @PortalSession(portalWrite)
  execute(@Req() req:PortalRequest,@Param('id') id:string,@Body() body:unknown) {
    return nativePortalJournalCommand(req.portalToken!,id,body,true);
  }
}
