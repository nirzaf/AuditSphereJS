import { Body,Controller,Get,HttpCode,Param,Post,Query,Req,Res,UseFilters,UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { guid,respond,type Reply,type Request } from './native-audit-differences-ui-controller.js';
import { nativeAggregateList,nativeAggregatePrepare,nativeAggregateReceipt,nativeAggregateReview } from './native-difference-aggregate.js';

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class NativeDifferenceAggregateUiController{
  @Get('engagements/:id/native-audit-differences/aggregate')
  list(@Req() r:Request,@Param('id') g:string,@Query() q:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeAggregateList(r.staffActor,guid(g),q));
  }
  @Post('engagements/:id/native-audit-differences/aggregate/preview') @HttpCode(200)
  preparePreview(@Req() r:Request,@Param('id') g:string,@Body() b:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeAggregatePrepare(r.staffActor,guid(g),b,false));
  }
  @Post('engagements/:id/fieldwork/aggregate') @HttpCode(200)
  prepare(@Req() r:Request,@Param('id') g:string,@Body() b:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeAggregatePrepare(r.staffActor,guid(g),b,true));
  }
  @Post('engagements/:id/native-audit-differences/aggregate/:assessmentId/review/preview') @HttpCode(200)
  reviewPreview(@Req() r:Request,@Param('id') g:string,@Param('assessmentId') a:string,@Body() b:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeAggregateReview(r.staffActor,guid(g),guid(a),b,false));
  }
  @Post('area-assessments/:id/review') @HttpCode(200)
  review(@Req() r:Request,@Param('id') a:string,@Body() b:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeAggregateReview(r.staffActor,null,guid(a),b,true));
  }
  @Get('engagements/:id/native-audit-differences/aggregate/receipts/:requestId')
  receipt(@Req() r:Request,@Param('id') g:string,@Param('requestId') id:string,@Query() q:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeAggregateReceipt(r.staffActor,guid(g),guid(id),q));
  }
}
