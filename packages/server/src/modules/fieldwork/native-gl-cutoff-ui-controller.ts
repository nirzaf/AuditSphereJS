import { Body,Controller,Get,HttpCode,Param,Post,Query,Req,Res,UseFilters,UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { guid,respond,type Request,type Reply } from './native-audit-differences-ui-controller.js';
import { nativeGlCutOffState,nativeGlCutOffCommand,nativeGlCutOffOriginal,nativeGlCutOffReceipt } from './native-gl-cutoff.js';

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class NativeGlCutOffUiController {
 @Get('engagements/:id/native-gl-cutoff')
 state(@Req() r:Request,@Res({passthrough:true}) b:Reply,@Param('id') id:string,@Query() q:unknown){return respond(r,b,()=>nativeGlCutOffState(r.staffActor,guid(id),q));}
 @Post('engagements/:id/native-gl-cutoff/preview')
 @HttpCode(200)
 preview(@Req() r:Request,@Res({passthrough:true}) b:Reply,@Param('id') id:string,@Body() q:unknown){return respond(r,b,()=>nativeGlCutOffCommand(r.staffActor,guid(id),q,false));}
 @Post('engagements/:id/native-gl-cutoff/actions')
 @HttpCode(200)
 execute(@Req() r:Request,@Res({passthrough:true}) b:Reply,@Param('id') id:string,@Body() q:unknown){return respond(r,b,()=>nativeGlCutOffCommand(r.staffActor,guid(id),q,true));}
 @Get('engagements/:id/native-gl-cutoff/receipts/:requestId')
 receipt(@Req() r:Request,@Res({passthrough:true}) b:Reply,@Param('id') id:string,@Param('requestId') k:string,@Query() q:unknown){return respond(r,b,()=>nativeGlCutOffReceipt(r.staffActor,guid(id),guid(k),q));}
 @Post('selection-items/:id/cut-off-test')
 @HttpCode(200)
 cutOff(@Req() r:Request,@Res({passthrough:true}) b:Reply,@Param('id') id:string,@Body() q:unknown){return respond(r,b,()=>nativeGlCutOffOriginal(r.staffActor,guid(id),q));}
}
