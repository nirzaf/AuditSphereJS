import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { layoutCatalogue, layoutCommand, layoutDetail, layoutReceipt, standardLayoutLines } from './layout-workspace.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };
function guid(value: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) throw new UiError(404, 'not.found');
  return value.toLowerCase();
}

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/accounting/clients/:clientId')
export class StatementLayoutController {
  private async respond<T>(request: Request, operation: Promise<T>) {
    const result = await operation;
    await staffStillSignedIn(request, request.staffActor);
    return result;
  }

  @Get('statement-layouts')
  @Header('cache-control', 'no-store')
  catalogue(@Req() req: Request, @Param('clientId') client: string, @Query('page') page = '0') {
    return this.respond(req, layoutCatalogue(req.staffActor, guid(client), page));
  }

  @Get('statement-layouts/standard')
  @Header('cache-control', 'no-store')
  standard(@Req() req: Request, @Param('clientId') client: string) {
    return this.respond(req, standardLayoutLines(req.staffActor, guid(client)));
  }

  @Get('statement-layouts/:layoutId')
  @Header('cache-control', 'no-store')
  detail(@Req() req: Request, @Param('clientId') client: string, @Param('layoutId') id: string) {
    return this.respond(req, layoutDetail(req.staffActor, guid(client), guid(id)));
  }

  @Get('statement-layouts/receipts/:requestId')
  @Header('cache-control', 'no-store')
  receipt(@Req() req: Request, @Param('clientId') client: string, @Param('requestId') id: string) {
    return this.respond(req, layoutReceipt(req.staffActor, guid(client), guid(id)));
  }

  @Post('statement-layouts/drafts')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  save(@Req() req: Request, @Param('clientId') client: string, @Body() body: unknown) {
    return this.respond(req, layoutCommand(req.staffActor, guid(client), body));
  }

  @Post('statement-layouts/:layoutId/publish')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  publish(@Req() req: Request, @Param('clientId') client: string, @Param('layoutId') id: string, @Body() body: unknown) {
    return this.respond(req, layoutCommand(req.staffActor, guid(client), body, guid(id)));
  }
}
