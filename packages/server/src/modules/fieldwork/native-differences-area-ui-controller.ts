import { Controller,Get,Param,Query,Req,Res,UseFilters,UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { guid,respond,type Reply,type Request } from './native-audit-differences-ui-controller.js';
import { nativeDifferencesArea } from './native-differences-area.js';

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class NativeDifferencesAreaUiController {
  @Get('engagements/:id/fieldwork/areas/:areaCode/summary')
  read(@Req() r:Request,@Param('id') g:string,@Param('areaCode') area:string,@Query() q:unknown,@Res({passthrough:true}) p:Reply){
    return respond(r,p,()=>nativeDifferencesArea(r.staffActor,guid(g),area,q));
  }
}
