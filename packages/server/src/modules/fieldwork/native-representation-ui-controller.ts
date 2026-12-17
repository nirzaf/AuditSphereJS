import { Body,Controller,Get,Header,HttpCode,Inject,Optional,Param,Post,Query,Req,Res,UseFilters,UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { PORTAL_SESSION_COOKIE,portalSessionTokenFromCookieHeader } from '../../platform/portal-auth.js';
import { csrfCookie,requireSameOrigin } from '../../platform/portal-auth-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard,staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError,UiErrorFilter } from '../../platform/ui-errors.js';
import { NATIVE_REPRESENTATION_TEST_POLICY,type NativeRepresentationTestPolicy,representationMime,
 nativeRepresentationState,nativeRepresentationDraft,nativeRepresentationShare,nativeRepresentationReceipt,
 nativeRepresentationStaffDownload,nativeRepresentationClientList,nativeRepresentationClientDownload,nativeRepresentationAck } from './native-representation.js';

type StaffReq={headers:Record<string,string|string[]|undefined>;staffActor?:StaffSessionActor};
type ClientReq={headers:{cookie?:string;origin?:string;'x-csrf-token'?:string;'sec-fetch-site'?:string}};
type Reply={header(name:string,value:string):Reply;send(data:unknown):unknown};
type FileView={fileName:string;content:Uint8Array;sha256:string};
const session=()=>new UiError(401,'session.unavailable');
const actor=(r:StaffReq)=>{if(!r.staffActor)throw session();return r.staffActor;};
async function recheck<T>(r:StaffReq,a:StaffSessionActor,p:Promise<T>){
 const value=await p;await staffStillSignedIn(r,a);return value;
}
function cookieCount(r:ClientReq,name:string){
 return (r.headers.cookie??'').split(';').filter(v=>v.split('=',1)[0]?.trim()===name).length;
}
function portalToken(r:ClientReq){
 if(typeof r.headers.cookie!=='string'||r.headers.cookie.length>12_288||cookieCount(r,PORTAL_SESSION_COOKIE)!==1)throw session();
 if(r.headers.origin!==undefined) {
  try{requireSameOrigin(r);}catch{throw new UiError(403,'scope.denied');}
 }
 if(r.headers['sec-fetch-site']!==undefined&&!['same-origin','none'].includes(r.headers['sec-fetch-site']))throw new UiError(403,'scope.denied');
 const u=portalSessionTokenFromCookieHeader(r.headers.cookie);if(!u)throw session();return u;
}
function portalCsrf(r:ClientReq){
 try{requireSameOrigin(r);if(cookieCount(r,'auditsphere_portal_csrf')!==1)throw session();return csrfCookie(r);}
 catch{throw new UiError(403,'csrf.invalid');}
}
function attachment(res:Reply,file:FileView){
 return res.header('Content-Type',representationMime).header('Content-Disposition','attachment; filename="'+file.fileName+'"')
  .header('Content-Length',String(file.content.byteLength)).header('X-Content-SHA256',file.sha256)
  .header('Cache-Control','private, no-store, no-transform').header('X-Content-Type-Options','nosniff')
  .send(Buffer.from(file.content));
}
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class NativeRepresentationStaffUiController{
 constructor(@Optional() @Inject(NATIVE_REPRESENTATION_TEST_POLICY) private readonly fixture?:NativeRepresentationTestPolicy){}
 @Get('engagements/:id/native-representation') @Header('Cache-Control','no-store')
 state(@Req() r:StaffReq,@Param('id') id:string,@Query() q:unknown){
  const a=actor(r);return recheck(r,a,nativeRepresentationState(a,this.fixture,id,q));
 }
 @Post('engagements/:id/native-representation/preview') @HttpCode(200) @Header('Cache-Control','no-store')
 previewDraft(@Req() r:StaffReq,@Param('id') id:string,@Body() b:unknown,@Query() q:unknown){
  const a=actor(r);return recheck(r,a,nativeRepresentationDraft(a,this.fixture,id,b,false,q));
 }
 @Post('deliverables/:id/native-representation-share/preview') @HttpCode(200) @Header('Cache-Control','no-store')
 previewShare(@Req() r:StaffReq,@Param('id') id:string,@Body() b:unknown,@Query() q:unknown){
  const a=actor(r);return recheck(r,a,nativeRepresentationShare(a,this.fixture,id,b,false,q));
 }
 @Get('engagements/:id/native-representation/receipts/:requestId') @Header('Cache-Control','no-store')
 receipt(@Req() r:StaffReq,@Param('id') id:string,@Param('requestId') requestId:string,@Query() q:unknown){
  const a=actor(r);return recheck(r,a,nativeRepresentationReceipt(a,this.fixture,id,requestId,q));
 }
 @Get('deliverables/:id/native-representation/download')
 async download(@Req() r:StaffReq,@Param('id') id:string,@Query() q:unknown,@Res() res:Reply){
  const a=actor(r);return attachment(res,await recheck(r,a,nativeRepresentationStaffDownload(a,this.fixture,id,q)));
 }
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@Controller('api/ui/portal/native-representations')
export class NativeRepresentationPortalUiController{
 constructor(@Optional() @Inject(NATIVE_REPRESENTATION_TEST_POLICY) private readonly fixture?:NativeRepresentationTestPolicy){}
 @Get() @Header('Cache-Control','no-store')
 list(@Req() r:ClientReq,@Query() q:unknown){return nativeRepresentationClientList(portalToken(r),this.fixture,q);}
 @Get(':reviewId/download')
 async download(@Req() r:ClientReq,@Param('reviewId') id:string,@Query() q:unknown,@Res() res:Reply){
  return attachment(res,await nativeRepresentationClientDownload(portalToken(r),this.fixture,id,q));
 }
 @Post(':reviewId/acknowledge') @HttpCode(200) @Header('Cache-Control','no-store')
 ack(@Req() r:ClientReq,@Param('reviewId') id:string,@Body() b:unknown,@Query() q:unknown){
  return nativeRepresentationAck(portalToken(r),portalCsrf(r),this.fixture,id,b,q);
 }
}
