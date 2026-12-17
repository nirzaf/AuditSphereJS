import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { nativeSupplementalPoints,nativeSupplementalPointRaise,nativeSupplementalPointRaiseReceipt,
  nativeSupplementalPointState,nativeSupplementalPointAction,nativeSupplementalPointDispositionReceipt } from './native-supplemental-review-points.js';

type Request={headers:Record<string,string|string[]|undefined>;staffActor:StaffSessionActor};
async function reply<T>(req:Request,action:()=>Promise<T>){
  const result=await action();
  await staffStillSignedIn(req,req.staffActor);
  return result;
}
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/audit/native-supplemental-workpapers/:id/review-points')
export class NativeSupplementalReviewPointOriginController {
  @Get()
  @Header('cache-control','no-store')
  list(@Req() req:Request,@Param('id') id:string,@Query() query:unknown){
    return reply(req,()=>nativeSupplementalPoints(req.staffActor,id,query));
  }

  @Post('preview')
  @HttpCode(200)
  @Header('cache-control','no-store')
  preview(@Req() req:Request,@Param('id') id:string,@Body() body:unknown){
    return reply(req,()=>nativeSupplementalPointRaise(req.staffActor,id,body,false));
  }

  @Post()
  @HttpCode(200)
  @Header('cache-control','no-store')
  raise(@Req() req:Request,@Param('id') id:string,@Body() body:unknown){
    return reply(req,()=>nativeSupplementalPointRaise(req.staffActor,id,body,true));
  }

  @Get('receipts/:requestId')
  @Header('cache-control','no-store')
  receipt(@Req() req:Request,@Param('id') id:string,@Param('requestId') requestId:string,@Query() query:unknown){
    return reply(req,()=>nativeSupplementalPointRaiseReceipt(req.staffActor,id,requestId,query));
  }
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/reviews/:id')
export class NativeSupplementalReviewPointController {
  @Get()
  @Header('cache-control','no-store')
  detail(@Req() req:Request,@Param('id') id:string,@Query() query:unknown){
    return reply(req,()=>nativeSupplementalPointState(req.staffActor,id,query,true));
  }

  @Get('commands/state')
  @Header('cache-control','no-store')
  state(@Req() req:Request,@Param('id') id:string,@Query() query:unknown){
    return reply(req,()=>nativeSupplementalPointState(req.staffActor,id,query,false));
  }

  @Post('commands/preview')
  @HttpCode(200)
  @Header('cache-control','no-store')
  preview(@Req() req:Request,@Param('id') id:string,@Body() body:unknown){
    return reply(req,()=>nativeSupplementalPointAction(req.staffActor,id,body,false));
  }

  @Post('commands/actions')
  @HttpCode(200)
  @Header('cache-control','no-store')
  execute(@Req() req:Request,@Param('id') id:string,@Body() body:unknown){
    return reply(req,()=>nativeSupplementalPointAction(req.staffActor,id,body,true));
  }

  @Post('disposition')
  @HttpCode(200)
  @Header('cache-control','no-store')
  direct(@Req() req:Request,@Param('id') id:string,@Body() body:unknown){
    return reply(req,()=>nativeSupplementalPointAction(req.staffActor,id,body,true,true));
  }

  @Get('commands/receipts/:requestId')
  @Header('cache-control','no-store')
  receipt(@Req() req:Request,@Param('id') id:string,@Param('requestId') requestId:string,@Query() query:unknown){
    return reply(req,()=>nativeSupplementalPointDispositionReceipt(req.staffActor,id,requestId,query));
  }
}
