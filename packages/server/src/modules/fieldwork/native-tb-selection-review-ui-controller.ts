import { Body,Controller,Get,HttpCode,Param,Post,Query,Req,Res,UseFilters,UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { guid,respond,type Reply,type Request } from './native-audit-differences-ui-controller.js';
import { nativeTbSelectionReview,nativeTbSelectionReviewReceipt } from './native-tb-selection-review.js';

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/selections/:id')
export class NativeTbSelectionReviewUiController {
  @Post('native-review/preview') @HttpCode(200)
  preview(@Req() r:Request,@Param('id') s:string,@Body() b:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeTbSelectionReview(r.staffActor,guid(s),b,false));
  }
  @Post('review') @HttpCode(200)
  execute(@Req() r:Request,@Param('id') s:string,@Body() b:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeTbSelectionReview(r.staffActor,guid(s),b,true));
  }
  @Get('native-review/receipts/:requestId')
  receipt(@Req() r:Request,@Param('id') s:string,@Param('requestId') k:string,@Query() q:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeTbSelectionReviewReceipt(r.staffActor,guid(s),guid(k),q));
  }
}
