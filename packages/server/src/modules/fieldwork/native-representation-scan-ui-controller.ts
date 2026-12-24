import { Body,Controller,Get,Header,HttpCode,Param,Post,Query,Req,Res,UseFilters,UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { PORTAL_SESSION_COOKIE,portalSessionTokenFromCookieHeader } from '../../platform/portal-auth.js';
import { csrfCookie,requireSameOrigin } from '../../platform/portal-auth-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard,staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError,UiErrorFilter } from '../../platform/ui-errors.js';
import { assertRepresentationMultipartEnvelope,readRepresentationMultipart,type RepresentationMultipartRequest } from './native-representation-scan-multipart.js';
import { nativeRepresentationScanPortalState,nativeRepresentationScanUpload,nativeRepresentationScanStaffState,
 nativeRepresentationScanDownload,nativeRepresentationScanReturn,nativeRepresentationScanVerify } from './native-representation-scan.js';
import { SelfChecked } from '../../platform/access-policy.js';

const PORTAL = 'The service checks the client session, the accepted terms and the engagement in one transaction.';

type StaffReq={headers:Record<string,string|string[]|undefined>;staffActor?:StaffSessionActor};
type ClientReq=RepresentationMultipartRequest&{headers:{cookie?:string;origin?:string;'x-csrf-token'?:string;'sec-fetch-site'?:string}};
type Reply={header(name:string,value:string):Reply;send(data:unknown):unknown};
const none=()=>new UiError(401,'session.unavailable');
const forbidden=()=>new UiError(403,'scope.denied');
const actor=(r:StaffReq)=>{if(!r.staffActor)throw none();return r.staffActor;};
async function staff<T>(r:StaffReq,a:StaffSessionActor,out:Promise<T>){
 const value=await out;await staffStillSignedIn(r,a);return value;
}
function cookieCount(r:ClientReq,name:string){
 return (r.headers.cookie??'').split(';').filter(v=>v.split('=',1)[0]?.trim()===name).length;
}
function token(r:ClientReq){
 if(typeof r.headers.cookie!=='string'||r.headers.cookie.length>12_288||cookieCount(r,PORTAL_SESSION_COOKIE)!==1)throw none();
 const u=portalSessionTokenFromCookieHeader(r.headers.cookie);if(!u)throw none();return u;
}
function csrf(r:ClientReq){
 try{requireSameOrigin(r);if(cookieCount(r,'auditsphere_portal_csrf')!==1)throw none();return csrfCookie(r);}
 catch{throw new UiError(403,'csrf.invalid');}
}
function origin(r:ClientReq){
 if(r.headers.origin!==undefined){try{requireSameOrigin(r);}catch{throw forbidden();}}
 const site=r.headers['sec-fetch-site'];
 if(site!==undefined&&site!=='same-origin'&&site!=='none')throw forbidden();
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@Controller('api/ui/portal')
export class NativeRepresentationScanPortalUiController{
 @Get('native-representations/:deliverableId/native-scan') @Header('Cache-Control','no-store')
 @SelfChecked('portal-session', PORTAL)
 state(@Req() r:ClientReq,@Param('deliverableId') d:string,@Query() query:unknown){
  origin(r);return nativeRepresentationScanPortalState(token(r),d,query);
 }
 @Post('documents/:deliverableId/signed-representation') @HttpCode(200)
 @Header('Cache-Control','no-store') @Header('X-Content-Type-Options','nosniff')
 @SelfChecked('portal-session', PORTAL)
 async upload(@Req() r:ClientReq,@Param('deliverableId') d:string,@Query() query:unknown){
  origin(r);const session=token(r),csrfToken=csrf(r);
  assertRepresentationMultipartEnvelope(r);
  // Validate actor, exact current acknowledged letter and approved scan policy *before* receiving the PDF.
  const current=await nativeRepresentationScanPortalState(session,d,query,csrfToken);
  const body=await readRepresentationMultipart(r);
  if(body.expectedHash!==current.letterSha256)throw new UiError(409,'revision.stale');
  if(body.signatory!==current.authorizedSignatory)throw forbidden();
  return nativeRepresentationScanUpload(session,d,csrfToken,body);
 }
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class NativeRepresentationScanStaffUiController{
 @Get('deliverables/:id/native-representation-scan') @Header('Cache-Control','no-store')
 state(@Req() r:StaffReq,@Param('id') d:string,@Query() q:unknown){
  const a=actor(r);return staff(r,a,nativeRepresentationScanStaffState(a,d,q));
 }
 /** The copy is unreadable, incomplete or unsigned: the client gets the reason and sends another one. */
 @Post('representation-scans/:scanId/return') @HttpCode(200) @Header('Cache-Control','no-store')
 sendBack(@Req() r:StaffReq,@Param('scanId') s:string,@Body() b:unknown,@Query() q:unknown){
  const a=actor(r);return staff(r,a,nativeRepresentationScanReturn(a,s,b,q));
 }
 @Post('representation-scans/:scanId/verify') @HttpCode(200) @Header('Cache-Control','no-store')
 verify(@Req() r:StaffReq,@Param('scanId') s:string,@Body() b:unknown,@Query() q:unknown){
  const a=actor(r);return staff(r,a,nativeRepresentationScanVerify(a,s,b,q));
 }
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/representation-scans')
export class NativeRepresentationScanDownloadController{
 @Get(':scanId/download')
 async file(@Req() r:StaffReq,@Param('scanId') s:string,@Query() q:unknown,@Res() reply:Reply){
  const a=actor(r),v=await staff(r,a,nativeRepresentationScanDownload(a,s,q));
  return reply.header('Content-Type','application/pdf').header('Content-Disposition','attachment; filename="'+v.fileName+'"')
   .header('Content-Length',String(v.content.byteLength)).header('X-Content-SHA256',v.sha256)
   .header('Cache-Control','private, no-store, no-transform').header('X-Content-Type-Options','nosniff')
   .send(v.content);
 }
}
