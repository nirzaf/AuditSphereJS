import { Body, Controller, Get, Header, HttpCode, Param, Post, Req, Res, StreamableFile, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { portalSessionTokenFromCookieHeader, requirePortalCsrf } from '../../platform/portal-auth.js';
import { csrfCookie, requireSameOrigin } from '../../platform/portal-auth-controller.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { nativePbcPdfStart,nativePbcPdfResume,nativePbcPdfChunk,nativePbcPdfComplete,nativePbcPdfDecide,nativePbcPdfDownload,
  PDF_TRANSPORT_COOKIE,PDF_TRANSPORT_PATH } from './native-pbc-pdf.js';
import { SelfChecked } from '../../platform/access-policy.js';
import { PortalSession } from '../../platform/portal-session-guard.js';

const UPLOAD = 'The portal session cookie is not sent to this path: origin, CSRF, the upload transport cookie and the upload capability.';

type PortalRequest={portalToken?:string;headers:{cookie?:string;origin?:string;'x-csrf-token'?:string;'x-upload-offset'?:string;'x-content-sha256'?:string;
  'x-pbc-upload-capability'?:string;'content-type'?:string;'content-length'?:string}};
type StaffRequest={headers:Record<string,string|string[]|undefined>;staffActor:StaffSessionActor};
type Reply={header(name:string,value:string):Reply};
function requireCsrf(req:PortalRequest) {
  requireSameOrigin(req);
  try{return csrfCookie(req);}catch{throw new UiError(403,'access.denied','Invalid portal security token.');}
}
async function clientToken(req:PortalRequest){
  const token=portalSessionTokenFromCookieHeader(req.headers.cookie);
  if(!token)throw new UiError(401,'session.unavailable');
  await requirePortalCsrf(token,requireCsrf(req));
  return token;
}
function transportCookie(req:PortalRequest){
  const prefix=PDF_TRANSPORT_COOKIE+'=';
  const items=(req.headers.cookie??'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(prefix));
  if(items.length!==1)throw new UiError(403,'scope.denied');
  return items[0]!.slice(prefix.length);
}
function setTransport(reply:Reply,transport:string|null){
  if(transport)reply.header('set-cookie',PDF_TRANSPORT_COOKIE+'='+transport+'; Path='+PDF_TRANSPORT_PATH+
    '; Max-Age=3600; HttpOnly; SameSite=Strict'+(process.env.NODE_ENV==='production'?'; Secure':''));
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@Controller('api/ui/portal/requests/:id/uploads')
export class NativePbcPdfPortalController {
  @Post()
  @HttpCode(200)
  @Header('cache-control','no-store')
  @PortalSession(clientToken)
  async start(@Req() req:PortalRequest,@Param('id') id:string,@Body() body:unknown,@Res({passthrough:true}) reply:Reply){
    const r=await nativePbcPdfStart(req.portalToken!,id,body);
    setTransport(reply,r.transport);
    return {value:r.value};
  }

  @Post(':uploadId/resume')
  @HttpCode(200)
  @Header('cache-control','no-store')
  @PortalSession(clientToken)
  async resume(@Req() req:PortalRequest,@Param('id') id:string,@Param('uploadId') uploadId:string,@Body() body:unknown,
    @Res({passthrough:true}) reply:Reply){
    const r=await nativePbcPdfResume(req.portalToken!,id,uploadId,body);
    setTransport(reply,r.transport);
    return {value:r.value};
  }
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@Controller('api/pbc/uploads')
export class NativePbcPdfTransferController {
  @Post(':uploadId/chunks/:chunkIndex')
  @HttpCode(200)
  @Header('cache-control','no-store')
  @Header('x-content-type-options','nosniff')
  @SelfChecked('portal-upload', UPLOAD)
  chunk(@Req() req:PortalRequest,@Param('uploadId') id:string,@Param('chunkIndex') index:string,@Body() bytes:unknown){
    const csrf=requireCsrf(req);
    if(req.headers['content-type']!=='application/octet-stream')throw new UiError(415,'request.invalid');
    return nativePbcPdfChunk(id,index,req.headers['x-upload-offset'],req.headers['x-content-sha256'],req.headers['x-pbc-upload-capability'],
      transportCookie(req),csrf,bytes,req.headers['content-length']);
  }

  @Get(':uploadId/download')
  @UseGuards(StaffSessionGuard)
  @Header('cache-control','no-store')
  @Header('x-content-type-options','nosniff')
  async download(@Req() req:StaffRequest,@Param('uploadId') id:string,@Res({passthrough:true}) reply:Reply){
    const data=await nativePbcPdfDownload(req.staffActor,id);
    await staffStillSignedIn(req,req.staffActor);
    reply.header('x-pbc-upload-id',data.id).header('x-content-sha256',data.sha256);
    return new StreamableFile(data.bytes,{type:'application/pdf',length:data.bytes.byteLength,
      disposition:'attachment; filename="'+data.fileName+'"'});
  }
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/pbc-uploads')
export class NativePbcPdfStaffController {
  @Post(':id/complete')
  @HttpCode(200)
  @Header('cache-control','no-store')
  async complete(@Req() req:StaffRequest,@Param('id') id:string,@Body() body:unknown){
    const data=await nativePbcPdfComplete(req.staffActor,id,body);
    await staffStillSignedIn(req,req.staffActor);
    return data;
  }

  @Post(':id/decision')
  @HttpCode(200)
  @Header('cache-control','no-store')
  async decide(@Req() req:StaffRequest,@Param('id') id:string,@Body() body:unknown){
    const data=await nativePbcPdfDecide(req.staffActor,id,body);
    await staffStillSignedIn(req,req.staffActor);
    return data;
  }
}
