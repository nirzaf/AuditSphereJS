import { Controller, Get, Header, Param, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard, staffStillSignedIn } from '../../platform/staff-session-controller.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError, UiErrorFilter } from '../../platform/ui-errors.js';
import { workflowEvidenceSources } from './workflow-evidence-sources.js';
import { workflowExperience } from '../../platform/feature-switches.js';

type Request = { headers: Record<string, string | string[] | undefined>; staffActor: StaffSessionActor };

@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui/engagements')
export class WorkflowEvidenceSourcesController {
  @Get(':engagementId/workflow-evidence-sources')
  @Header('cache-control', 'no-store')
  async sources(@Req() request: Request, @Param('engagementId') engagementId: string, @Query() query: Record<string, unknown>) {
    if (!workflowExperience() || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(engagementId))
      throw new UiError(404, 'not.found');
    const result = await workflowEvidenceSources(request.staffActor, engagementId.toLowerCase(), query);
    await staffStillSignedIn(request, request.staffActor);
    return result;
  }
}
