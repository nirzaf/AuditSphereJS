import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { portalSessionTokenFromCookieHeader, requirePortalCsrf } from '../../platform/portal-auth.js';
import { csrfCookie, requireSameOrigin } from '../../platform/portal-auth-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { nativeSharedPbcStaffWorkspace,nativeSharedPbcStaffAction,nativeSharedPbcStaffReceipt,
  nativeSharedPbcDetail,nativeSharedPbcHistory,nativeSharedPbcReplyReceipt,nativeSharedPbcReplyCommand } from './native-shared-pbc.js';
import { SelfChecked } from '../../platform/access-policy.js';
import { PortalSession } from '../../platform/portal-session-guard.js';

const INPUT_FIRST = 'The service checks its input before the session, then resolves the portal session and client scope.';

type StaffRequest={headers:Record<string,string|string[]|undefined>;staffActor:StaffSessionActor};
type ClientRequest={portalToken?:string;headers:{cookie?:string;origin?:string;'x-csrf-token'?:string}};
const token=(req:ClientRequest)=>portalSessionTokenFromCookieHeader(req.headers.cookie)??'';
async function csrf(req:ClientRequest){
  requireSameOrigin(req);
  const t=token(req);
  if(!t)throw new UiError(401,'session.unavailable');
  let c:string;
  try{c=csrfCookie(req);}catch{throw new UiError(403,'access.denied','Invalid portal security token.');}
  await requirePortalCsrf(t,c);
  return t;
}
async function staff<T>(req:StaffRequest,work:()=>Promise<T>){
  const result=await work();
  await staffStillSignedIn(req,req.staffActor);
  return result;
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class NativeSharedPbcStaffController {
  @Get('engagements/:id/pbc')
  @Header('cache-control','no-store')
  workspace(@Req() req:StaffRequest,@Param('id') id:string,@Query() query:unknown){
    return staff(req,()=>nativeSharedPbcStaffWorkspace(req.staffActor,id,query));
  }

  @Post('engagements/:id/native-shared-pbc-proposals/preview')
  @HttpCode(200)
  @Header('cache-control','no-store')
  proposePreview(@Req() req:StaffRequest,@Param('id') id:string,@Body() body:unknown){
    return staff(req,()=>nativeSharedPbcStaffAction(req.staffActor,id,body,'PROPOSE',false));
  }

  @Post('engagements/:id/native-shared-pbc-proposals')
  @HttpCode(200)
  @Header('cache-control','no-store')
  propose(@Req() req:StaffRequest,@Param('id') id:string,@Body() body:unknown){
    return staff(req,()=>nativeSharedPbcStaffAction(req.staffActor,id,body,'PROPOSE',true));
  }

  @Post('engagements/:id/native-shared-pbc-publication/preview')
  @HttpCode(200)
  @Header('cache-control','no-store')
  publishPreview(@Req() req:StaffRequest,@Param('id') id:string,@Body() body:unknown){
    return staff(req,()=>nativeSharedPbcStaffAction(req.staffActor,id,body,'PUBLISH',false));
  }

  @Post('engagements/:id/pbc')
  @HttpCode(200)
  @Header('cache-control','no-store')
  publish(@Req() req:StaffRequest,@Param('id') id:string,@Body() body:unknown){
    return staff(req,()=>nativeSharedPbcStaffAction(req.staffActor,id,body,'PUBLISH',true));
  }

  @Post('pbc-requests/:id/more-files/preview')
  @HttpCode(200)
  @Header('cache-control','no-store')
  morePreview(@Req() req:StaffRequest,@Param('id') id:string,@Body() body:unknown){
    return staff(req,()=>nativeSharedPbcStaffAction(req.staffActor,id,body,'MORE_FILES',false));
  }

  @Post('pbc-requests/:id/more-files')
  @HttpCode(200)
  @Header('cache-control','no-store')
  more(@Req() req:StaffRequest,@Param('id') id:string,@Body() body:unknown){
    return staff(req,()=>nativeSharedPbcStaffAction(req.staffActor,id,body,'MORE_FILES',true));
  }

  @Get('engagements/:id/native-shared-pbc-receipts/:requestId')
  @Header('cache-control','no-store')
  receipt(@Req() req:StaffRequest,@Param('id') id:string,@Param('requestId') requestId:string,@Query() query:unknown){
    return staff(req,()=>nativeSharedPbcStaffReceipt(req.staffActor,id,requestId,query));
  }
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@Controller('api/ui/portal/requests')
export class NativeSharedPbcPortalController {
  @Get(':id')
  @Header('cache-control','no-store')
  @SelfChecked('portal-session', INPUT_FIRST)
  detail(@Req() req:ClientRequest,@Param('id') id:string,@Query() query:unknown){
    return nativeSharedPbcDetail(token(req),id,query);
  }

  @Get(':id/history')
  @Header('cache-control','no-store')
  @SelfChecked('portal-session', INPUT_FIRST)
  history(@Req() req:ClientRequest,@Param('id') id:string,@Query() query:unknown){
    return nativeSharedPbcHistory(token(req),id,query);
  }

  @Get(':id/reply-receipts/:requestId')
  @Header('cache-control','no-store')
  @SelfChecked('portal-session', INPUT_FIRST)
  receipt(@Req() req:ClientRequest,@Param('id') id:string,@Param('requestId') requestId:string,@Query() query:unknown){
    return nativeSharedPbcReplyReceipt(token(req),id,requestId,query);
  }

  @Post(':id/reply/preview')
  @HttpCode(200)
  @Header('cache-control','no-store')
  @PortalSession(csrf)
  preview(@Req() req:ClientRequest,@Param('id') id:string,@Body() body:unknown){
    return nativeSharedPbcReplyCommand(req.portalToken!,id,body,false);
  }

  @Post(':id/reply')
  @HttpCode(200)
  @Header('cache-control','no-store')
  @PortalSession(csrf)
  reply(@Req() req:ClientRequest,@Param('id') id:string,@Body() body:unknown){
    return nativeSharedPbcReplyCommand(req.portalToken!,id,body,true);
  }
}
