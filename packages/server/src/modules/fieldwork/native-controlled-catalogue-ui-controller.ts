import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { readNativeControlledCatalogue, readNativeControlledCatalogueReceipt, writeNativeControlledCatalogue } from './native-controlled-catalogue.js';
type Request={headers:Record<string,string|string[]|undefined>;staffActor?:StaffSessionActor};
type Reply={header(name:string,value:string):Reply};
function actorOf(req:Request,reply:Reply) {
  reply.header('cache-control','no-store');
  if (!req.staffActor) throw new UiError(401,'session.unavailable');
  return req.staffActor;
}
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/audit/library')
export class NativeControlledCatalogueUiController {
  @Get()
  async library(@Req() req:Request,@Res({passthrough:true}) reply:Reply,@Query() q:Record<string,unknown>) {
    const actor=actorOf(req,reply); const r=await readNativeControlledCatalogue(actor,q);
    await staffStillSignedIn(req,actor); return r;
  }
  @Get(':versionId/sections/:section')
  async section(@Req() req:Request,@Res({passthrough:true}) reply:Reply,@Param('versionId') v:string,@Param('section') s:string,@Query() q:Record<string,unknown>) {
    const actor=actorOf(req,reply); const r=await readNativeControlledCatalogue(actor,q,v,s);
    await staffStillSignedIn(req,actor); return r;
  }
  @Post('versions/prepare')
  @HttpCode(200)
  async prepare(@Req() req:Request,@Res({passthrough:true}) reply:Reply,@Body() body:unknown) {
    const actor=actorOf(req,reply); const value=await writeNativeControlledCatalogue(actor,body);
    await staffStillSignedIn(req,actor); return {value};
  }
  @Post('versions/:versionId/publish')
  @HttpCode(200)
  async publish(@Req() req:Request,@Res({passthrough:true}) reply:Reply,@Param('versionId') v:string,@Body() body:unknown) {
    const actor=actorOf(req,reply); const value=await writeNativeControlledCatalogue(actor,body,v);
    await staffStillSignedIn(req,actor); return {value};
  }
  @Get('receipts/:commandId')
  async receipt(@Req() req:Request,@Res({passthrough:true}) reply:Reply,@Param('commandId') id:string,@Query() q:Record<string,unknown>) {
    const actor=actorOf(req,reply); const r=await readNativeControlledCatalogueReceipt(actor,id,q);
    await staffStillSignedIn(req,actor); return r;
  }
}
