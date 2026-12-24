import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { StatementLineService } from './statement-lines.js';
import { respond, type Reply, type Request } from './ui-controller-support.js';

/** The firm's list of statement lines, prepared by one person and approved by another. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/accounting/statement-lines')
export class StatementLinesUiController {
  constructor(@Inject(StatementLineService) private readonly lines: StatementLineService) {}

  @Get()
  read(@Req() request: Request, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => this.lines.read(request.staffActor));
  }

  @Post()
  @HttpCode(200)
  prepare(@Req() request: Request, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => this.lines.prepare(request.staffActor, body));
  }

  @Post('approval')
  @HttpCode(200)
  approve(@Req() request: Request, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => this.lines.approve(request.staffActor, body));
  }
}
