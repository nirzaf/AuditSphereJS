import { Body,Controller,Get,Header,HttpCode,Inject,Optional,Param,Post,Query,Req,Res,UseFilters,UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { PORTAL_SESSION_COOKIE,portalSessionTokenFromCookieHeader } from '../../platform/portal-auth.js';
import { csrfCookie,requireSameOrigin } from '../../platform/portal-auth-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard,staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError,UiErrorFilter } from '../../platform/ui-errors.js';
import { assertRepresentationMultipartEnvelope,readRepresentationMultipart,type RepresentationMultipartRequest } from './native-representation-scan-multipart.js';
import { NATIVE_REPRESENTATION_SCAN_TEST_POLICY,type NativeRepresentationScanTestPolicy,
 nativeRepresentationScanPortalState,nativeRepresentationScanUpload,nativeRepresentationScanStaffState,
 nativeRepresentationScanDownload,nativeRepresentationScanVerify } from './native-representation-scan.js';
import { SelfChecked } from '../../platform/access-policy.js';

const TEST_POLICY = 'The service answers for the test-only representation policy before the session, then checks the session and scope.';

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
 constructor(@Optional() @Inject(NATIVE_REPRESENTATION_SCAN_TEST_POLICY) private readonly fixture?:NativeRepresentationScanTestPolicy){}
 @Get('native-representations/:deliverableId/native-scan') @Header('Cache-Control','no-store')
 @SelfChecked('portal-session', TEST_POLICY)
 state(@Req() r:ClientReq,@Param('deliverableId') d:string,@Query() query:unknown){
  origin(r);return nativeRepresentationScanPortalState(token(r),this.fixture,d,query);
 }
 @Post('documents/:deliverableId/signed-representation') @HttpCode(200)
 @Header('Cache-Control','no-store') @Header('X-Content-Type-Options','nosniff')
 @SelfChecked('portal-session', TEST_POLICY)
 async upload(@Req() r:ClientReq,@Param('deliverableId') d:string,@Query() query:unknown){
  origin(r);const session=token(r),csrfToken=csrf(r);
  assertRepresentationMultipartEnvelope(r);
  // Validate actor, exact current acknowledged letter and approved scan policy *before* receiving the PDF.
  const current=await nativeRepresentationScanPortalState(session,this.fixture,d,query,csrfToken);
  const body=await readRepresentationMultipart(r);
  if(body.expectedHash!==current.letterSha256)throw new UiError(409,'revision.stale');
  if(body.signatory!==current.authorizedSignatory)throw forbidden();
  return nativeRepresentationScanUpload(session,this.fixture,d,csrfToken,body);
 }
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class NativeRepresentationScanStaffUiController{
 constructor(@Optional() @Inject(NATIVE_REPRESENTATION_SCAN_TEST_POLICY) private readonly fixture?:NativeRepresentationScanTestPolicy){}
 @Get('deliverables/:id/native-representation-scan') @Header('Cache-Control','no-store')
 state(@Req() r:StaffReq,@Param('id') d:string,@Query() q:unknown){
  const a=actor(r);return staff(r,a,nativeRepresentationScanStaffState(a,this.fixture,d,q));
 }
 @Post('representation-scans/:scanId/verify') @HttpCode(200) @Header('Cache-Control','no-store')
 verify(@Req() r:StaffReq,@Param('scanId') s:string,@Body() b:unknown,@Query() q:unknown){
  const a=actor(r);return staff(r,a,nativeRepresentationScanVerify(a,this.fixture,s,b,q));
 }
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/representation-scans')
export class NativeRepresentationScanDownloadController{
 constructor(@Optional() @Inject(NATIVE_REPRESENTATION_SCAN_TEST_POLICY) private readonly fixture?:NativeRepresentationScanTestPolicy){}
 @Get(':scanId/download')
 async file(@Req() r:StaffReq,@Param('scanId') s:string,@Query() q:unknown,@Res() reply:Reply){
  const a=actor(r),v=await staff(r,a,nativeRepresentationScanDownload(a,this.fixture,s,q));
  return reply.header('Content-Type','application/pdf').header('Content-Disposition','attachment; filename="'+v.fileName+'"')
   .header('Content-Length',String(v.content.byteLength)).header('X-Content-SHA256',v.sha256)
   .header('Cache-Control','private, no-store, no-transform').header('X-Content-Type-Options','nosniff')
   .send(v.content);
 }
}
