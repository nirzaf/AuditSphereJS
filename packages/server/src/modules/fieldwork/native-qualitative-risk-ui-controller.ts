import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { qualitativeRiskApply, qualitativeRiskList, qualitativeRiskPreview, qualitativeRiskReceipt } from './native-qualitative-risk.js';

type Request={headers:Record<string,string|string[]|undefined>;staffActor:StaffSessionActor};
type Reply={header(name:string,value:string):Reply};

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class NativeQualitativeRiskUiController {
  private async respond<T>(req:Request,reply:Reply,op:()=>Promise<T>) {
    reply.header('cache-control','no-store');
    const result=await op();
    await staffStillSignedIn(req,req.staffActor);
    return result;
  }

  @Get('engagements/:id/qualitative-risks')
  list(@Req() req:Request,@Res({passthrough:true}) reply:Reply,@Param('id') id:string,@Query() query:unknown) {
    return this.respond(req,reply,()=>qualitativeRiskList(req.staffActor,id,query));
  }

  @Get('engagements/:id/qualitative-risks/receipts/:requestId')
  receipt(@Req() req:Request,@Res({passthrough:true}) reply:Reply,@Param('id') id:string,@Param('requestId') requestId:string,@Query() query:unknown) {
    return this.respond(req,reply,()=>qualitativeRiskReceipt(req.staffActor,id,requestId,query));
  }

  @Post('engagements/:id/qualitative-risks/preview')
  @HttpCode(200)
  preview(@Req() req:Request,@Res({passthrough:true}) reply:Reply,@Param('id') id:string,@Body() body:unknown) {
    return this.respond(req,reply,()=>qualitativeRiskPreview(req.staffActor,id,body));
  }

  @Post('engagements/:id/audit-plan/risks')
  @HttpCode(200)
  create(@Req() req:Request,@Res({passthrough:true}) reply:Reply,@Param('id') id:string,@Body() body:unknown) {
    return this.respond(req,reply,()=>qualitativeRiskApply(req.staffActor,id,'CREATE',body));
  }

  @Post('risks/:id/band')
  @HttpCode(200)
  band(@Req() req:Request,@Res({passthrough:true}) reply:Reply,@Param('id') id:string,@Body() body:unknown) {
    return this.respond(req,reply,()=>qualitativeRiskApply(req.staffActor,id,'BAND',body));
  }

  @Post('risks/:id/owner')
  @HttpCode(200)
  owner(@Req() req:Request,@Res({passthrough:true}) reply:Reply,@Param('id') id:string,@Body() body:unknown) {
    return this.respond(req,reply,()=>qualitativeRiskApply(req.staffActor,id,'OWNER',body));
  }

  @Post('risks/:id/partner-review')
  @HttpCode(200)
  partner(@Req() req:Request,@Res({passthrough:true}) reply:Reply,@Param('id') id:string,@Body() body:unknown) {
    return this.respond(req,reply,()=>qualitativeRiskApply(req.staffActor,id,'PARTNER_REVIEW',body));
  }
}
