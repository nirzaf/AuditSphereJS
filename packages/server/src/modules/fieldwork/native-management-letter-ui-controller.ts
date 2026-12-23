import { NATIVE_REPRESENTATION_TEST_POLICY,type NativeRepresentationTestPolicy,representationKind,
 nativeRepresentationDraft,nativeRepresentationShare } from './native-representation.js';
const representationRequest=(b:unknown)=>!!b&&typeof b==='object'&&!Array.isArray(b)&&
 Object.hasOwn(b,'kind')&&(b as {kind?:unknown}).kind===representationKind;
import { Inject,Optional,Body,Controller,Get,Header,HttpCode,Param,Post,Query,Req,Res,UseFilters,UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { portalSessionTokenFromCookieHeader } from '../../platform/portal-auth.js';
import { csrfCookie,requireSameOrigin } from '../../platform/portal-auth-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard,staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError,UiErrorFilter } from '../../platform/ui-errors.js';
import { guid } from './native-audit-differences-ui-controller.js';
import { letterMime,nativeLetterDraft,nativeLetterDisclose,nativeLetterResolve,nativeLetterStaffList,nativeLetterStaffReceipt,
 nativeLetterStaffDownload,nativePortalLetterDocuments,nativePortalLetterDownload,nativePortalLetterComment,
 nativePortalLetterCommentReceipt,nativePortalLetterAck } from './native-management-letter.js';
import { SelfChecked } from '../../platform/access-policy.js';

const INPUT_FIRST = 'The service checks its input before the session, then resolves the portal session and client scope.';

type StaffRequest={headers:Record<string,string|string[]|undefined>;staffActor:StaffSessionActor};
type ClientRequest={headers:{cookie?:string;origin?:string;'x-csrf-token'?:string}};
type Reply={header(name:string,value:string):Reply;send(value:unknown):unknown};
const token=(r:ClientRequest)=>portalSessionTokenFromCookieHeader(r.headers.cookie)??'';
const csrf=(r:ClientRequest)=>{
 requireSameOrigin(r);
 try{return csrfCookie(r);}catch{throw new UiError(403,'access.denied','Invalid portal security token.');}
};
async function staff<T>(req:StaffRequest,cb:()=>Promise<T>){
 const result=await cb();await staffStillSignedIn(req,req.staffActor);return result;
}
function download(res:Reply,b:{fileName:string;sha256:string;content:Uint8Array}){
 return res.header('Content-Type',letterMime).header('Content-Disposition','attachment; filename="'+b.fileName+'"')
  .header('Content-Length',String(b.content.byteLength)).header('X-Content-SHA256',b.sha256)
  .header('Cache-Control','private, no-store, no-transform').header('X-Content-Type-Options','nosniff').send(Buffer.from(b.content));
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class NativeManagementLetterStaffUiController {
 constructor(@Optional() @Inject(NATIVE_REPRESENTATION_TEST_POLICY) private readonly representationFixture?:NativeRepresentationTestPolicy){}
 @Get('engagements/:id/native-management-letter')
 @Header('cache-control','no-store')
 list(@Req() r:StaffRequest,@Param('id') id:string,@Query() q:unknown){return staff(r,()=>nativeLetterStaffList(r.staffActor,guid(id),q));}
 @Get('engagements/:id/native-management-letter/receipts/:requestId')
 @Header('cache-control','no-store')
 receipt(@Req() r:StaffRequest,@Param('id') id:string,@Param('requestId') k:string,@Query() q:unknown){return staff(r,()=>nativeLetterStaffReceipt(r.staffActor,guid(id),guid(k),q));}
 @Post('engagements/:id/native-management-letter/preview')
 @HttpCode(200)
 @Header('cache-control','no-store')
 draftPreview(@Req() r:StaffRequest,@Param('id') id:string,@Body() b:unknown){return staff(r,()=>nativeLetterDraft(r.staffActor,guid(id),b,false));}
 @Post('engagements/:id/completion/reports')
 @HttpCode(200)
 @Header('cache-control','no-store')
 draft(@Req() r:StaffRequest,@Param('id') id:string,@Body() b:unknown,@Query() q:unknown){

 return staff<unknown>(r,()=>representationRequest(b)?nativeRepresentationDraft(r.staffActor,this.representationFixture,guid(id),b,true,q):
  nativeLetterDraft(r.staffActor,guid(id),b,true));
 }
 @Post('deliverables/:id/native-share/preview')
 @HttpCode(200)
 @Header('cache-control','no-store')
 sharePreview(@Req() r:StaffRequest,@Param('id') id:string,@Body() b:unknown){return staff(r,()=>nativeLetterDisclose(r.staffActor,guid(id),'SHARE',b,false));}
 @Post('deliverables/:id/share')
 @HttpCode(200)
 @Header('cache-control','no-store')
 share(@Req() r:StaffRequest,@Param('id') id:string,@Body() b:unknown,@Query() q:unknown){

 return staff<unknown>(r,()=>representationRequest(b)?nativeRepresentationShare(r.staffActor,this.representationFixture,guid(id),b,true,q):
  nativeLetterDisclose(r.staffActor,guid(id),'SHARE',b,true));
 }
 @Post('deliverables/:id/native-withdraw/preview')
 @HttpCode(200)
 @Header('cache-control','no-store')
 withdrawPreview(@Req() r:StaffRequest,@Param('id') id:string,@Body() b:unknown){return staff(r,()=>nativeLetterDisclose(r.staffActor,guid(id),'WITHDRAW',b,false));}
 @Post('deliverables/:id/native-withdraw')
 @HttpCode(200)
 @Header('cache-control','no-store')
 withdraw(@Req() r:StaffRequest,@Param('id') id:string,@Body() b:unknown){return staff(r,()=>nativeLetterDisclose(r.staffActor,guid(id),'WITHDRAW',b,true));}
 @Post('deliverable-comments/:id/native-resolve/preview')
 @HttpCode(200)
 @Header('cache-control','no-store')
 resolvePreview(@Req() r:StaffRequest,@Param('id') id:string,@Body() b:unknown){return staff(r,()=>nativeLetterResolve(r.staffActor,guid(id),b,false));}
 @Post('deliverable-comments/:id/resolve')
 @HttpCode(200)
 @Header('cache-control','no-store')
 resolve(@Req() r:StaffRequest,@Param('id') id:string,@Body() b:unknown){return staff(r,()=>nativeLetterResolve(r.staffActor,guid(id),b,true));}
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/deliverables')
export class NativeManagementLetterArtifactController {
 @Get(':id/download')
 async binary(@Req() r:StaffRequest,@Param('id') id:string,@Res() res:Reply){
  return download(res,await staff(r,()=>nativeLetterStaffDownload(r.staffActor,guid(id))));
 }
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@Controller('api/ui/portal/documents')
export class NativeManagementLetterPortalController {
 @Get()
 @Header('cache-control','no-store')
 @SelfChecked('portal-session', INPUT_FIRST)
 list(@Req() r:ClientRequest,@Query() q:unknown){return nativePortalLetterDocuments(token(r),q);}
 @Get(':id/download')
 @SelfChecked('portal-session', INPUT_FIRST)
 async binary(@Req() r:ClientRequest,@Param('id') id:string,@Res() res:Reply){return download(res,await nativePortalLetterDownload(token(r),guid(id)));}
 @Post(':id/comment')
 @HttpCode(200)
 @Header('cache-control','no-store')
 @SelfChecked('portal-session', INPUT_FIRST)
 comment(@Req() r:ClientRequest,@Param('id') id:string,@Body() body:unknown){return nativePortalLetterComment(token(r),csrf(r),guid(id),body);}
 @Get(':id/comment-receipts/:requestId')
 @SelfChecked('portal-session', INPUT_FIRST)
 async receipt(@Req() r:ClientRequest,@Param('id') id:string,@Param('requestId') k:string,@Query() q:unknown,@Res() res:Reply){
  const value=await nativePortalLetterCommentReceipt(token(r),guid(id),guid(k),q);
  return res.header('content-type','application/json; charset=utf-8').header('cache-control','no-store').send(JSON.stringify(value));
 }
 @Post(':id/acknowledge')
 @HttpCode(200)
 @Header('cache-control','no-store')
 @SelfChecked('portal-session', INPUT_FIRST)
 ack(@Req() r:ClientRequest,@Param('id') id:string,@Body() body:unknown){return nativePortalLetterAck(token(r),csrf(r),guid(id),body);}
}
