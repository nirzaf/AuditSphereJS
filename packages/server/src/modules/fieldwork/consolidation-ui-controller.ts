import { previewComponentTranslation, submitComponentTranslation, readComponentTranslation, approveComponentTranslation } from './component-translation.js';
import { advancedWorkspace, submitSchedule, reviewSchedule, runAdvanced, reviewExecution } from './advanced-consolidation.js';
import { buildDeliverable, decideDelivery, readDelivery } from './group-deliverables.js';
import { createGroupJournal, decideJournal } from './group-journals.js';
import { addMatch, approveMatch } from './intercompany.js';
import { pinPack, approvePin, packPage, packDetail, submitPack, decidePack } from './external-packs.js';
import { pinInternal, calculateRun, approveRun, approvePerimeter, scopeWorkspace, ownershipWorkspace, addOwnership, matchOptions, scopeHistory } from './consolidation-workspace.js';
import { scopeOptions, createScope } from './consolidation-scopes.js';
import { consolidationOverview, createConsolidationGroup, groupMembers, addGroupMember } from './consolidation-groups.js';
import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StaffSessionGuard } from '../../platform/staff-session-controller.js';
import { UiErrorFilter } from '../../platform/ui-errors.js';
import { guid, respond, type Request, type Reply } from './ui-controller-support.js';

/** Consolidation groups, scopes, components, journals and deliverables. */
@ApiExcludeController()
@UseFilters(UiErrorFilter)
@UseGuards(StaffSessionGuard)
@Controller('api/ui')
export class ConsolidationUiController {
  @Post('consolidation/scopes/:scopeId/run')
  @HttpCode(200)
  calculateRun(@Req() request: Request, @Param('scopeId') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => calculateRun(request.staffActor, guid(id)));
  }

  @Post('consolidation/runs/:id/approve')
  @HttpCode(200)
  approveRun(@Req() request: Request, @Param('id') id: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => approveRun(request.staffActor, guid(id)));
  }

  @Get('consolidation/advanced/:scopeId')
  advancedWorkspace(@Req() request: Request, @Param('scopeId') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => advancedWorkspace(request.staffActor, guid(id)));
  }

  @Post('consolidation/advanced/:scopeId/schedules')
  @HttpCode(200)
  submitSchedule(@Req() request: Request, @Param('scopeId') id: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => submitSchedule(request.staffActor, guid(id), body));
  }

  @Post('consolidation/schedules/:id/approve')
  @HttpCode(200)
  reviewSchedule(@Req() request: Request, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => reviewSchedule(request.staffActor, guid(id)));
  }

  @Post('consolidation/advanced/:scopeId/executions')
  @HttpCode(200)
  runAdvanced(@Req() request: Request, @Param('scopeId') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => runAdvanced(request.staffActor, guid(id)));
  }

  @Post('consolidation/executions/:id/approve')
  @HttpCode(200)
  reviewExecution(@Req() request: Request, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => reviewExecution(request.staffActor, guid(id)));
  }

  @Post('consolidation/scopes/:id/approve')
  @HttpCode(200)
  approvePerimeter(@Req() request: Request, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => approvePerimeter(request.staffActor, guid(id)));
  }

  @Post('consolidation/scopes/:scopeId/journals')
  @HttpCode(200)
  createGroupJournal(@Req() request: Request, @Param('scopeId') id: string, @Body() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => createGroupJournal(request.staffActor, guid(id), input));
  }

  @Post('consolidation/journals/:id/approve')
  @HttpCode(200)
  approveGroupJournal(@Req() request: Request, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => decideJournal(request.staffActor, guid(id), 'APPROVE'));
  }

  @Post('consolidation/journals/:id/return')
  @HttpCode(200)
  returnGroupJournal(@Req() request: Request, @Param('id') id: string, @Body() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => decideJournal(request.staffActor, guid(id), 'RETURN', input));
  }

  @Post('consolidation/journals/:id/resubmit')
  @HttpCode(200)
  resubmitGroupJournal(@Req() request: Request, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => decideJournal(request.staffActor, guid(id), 'RESUBMIT'));
  }

  @Post('consolidation/scopes/:scopeId/components')
  @HttpCode(200)
  pinInternal(@Req() request: Request, @Param('scopeId') id: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => pinInternal(request.staffActor, guid(id), input));
  }

  @Post('consolidation/scopes/:scopeId/external-components')
  @HttpCode(200)
  pinPack(@Req() request: Request, @Param('scopeId') id: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => pinPack(request.staffActor, guid(id), input));
  }

  @Post('consolidation/scopes/:scopeId/components/:id/translation/preview')
  @HttpCode(200)
  previewComponentTranslation(@Req() request: Request, @Param('scopeId') scope: string, @Param('id') id: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => previewComponentTranslation(request.staffActor, guid(scope), guid(id), input));
  }

  @Post('consolidation/scopes/:scopeId/components/:id/translation')
  @HttpCode(200)
  submitComponentTranslation(@Req() request: Request, @Param('scopeId') scope: string, @Param('id') id: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => submitComponentTranslation(request.staffActor, guid(scope), guid(id), input));
  }

  @Get('consolidation/scopes/:scopeId/components/:id/translation/workspace')
  componentTranslationWorkspace(@Req() request: Request, @Param('scopeId') scope: string, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => readComponentTranslation(request.staffActor, guid(scope), guid(id), true));
  }

  @Get('consolidation/scopes/:scopeId/components/:id/translation')
  readComponentTranslation(@Req() request: Request, @Param('scopeId') scope: string, @Param('id') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => readComponentTranslation(request.staffActor, guid(scope), guid(id)));
  }

  @Post('consolidation/scopes/:scopeId/components/:id/translation/approve')
  @HttpCode(200)
  approveComponentTranslation(@Req() request: Request, @Param('scopeId') scope: string, @Param('id') id: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => approveComponentTranslation(request.staffActor, guid(scope), guid(id), input));
  }

  @Post('consolidation/components/:id/approve')
  @HttpCode(200)
  approvePin(@Req() request: Request, @Param('id') id: string, @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => approvePin(request.staffActor, guid(id), input));
  }

  @Get('consolidation/scopes/:scopeId/external-packs')
  packPage(@Req() request: Request, @Param('scopeId') id: string,
    @Query() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => packPage(request.staffActor, guid(id), input));
  }

  @Get('consolidation/scopes/:scopeId/external-packs/:packId')
  packDetail(@Req() request: Request, @Param('scopeId') id: string, @Param('packId') packId: string,
    @Query() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => packDetail(request.staffActor, guid(id), guid(packId), input));
  }

  @Post('consolidation/scopes/:scopeId/external-packs')
  @HttpCode(200)
  submitPack(@Req() request: Request, @Param('scopeId') id: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => submitPack(request.staffActor, guid(id), input));
  }

  @Post('consolidation/scopes/:scopeId/external-packs/:packId/reconcile')
  @HttpCode(200)
  reconcilePack(@Req() request: Request, @Param('scopeId') id: string, @Param('packId') packId: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => decidePack(request.staffActor, guid(id), guid(packId), 'RECONCILE', input));
  }

  @Post('consolidation/scopes/:scopeId/external-packs/:packId/return')
  @HttpCode(200)
  returnPack(@Req() request: Request, @Param('scopeId') id: string, @Param('packId') packId: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => decidePack(request.staffActor, guid(id), guid(packId), 'RETURN', input));
  }

  @Post('consolidation/scopes/:scopeId/external-packs/:packId/approve')
  @HttpCode(200)
  approvePack(@Req() request: Request, @Param('scopeId') id: string, @Param('packId') packId: string,
    @Body() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => decidePack(request.staffActor, guid(id), guid(packId), 'APPROVE', input));
  }

  @Get('consolidation/scopes/:scopeId')
  scopeWorkspace(@Req() request: Request, @Param('scopeId') id: string, @Query() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => scopeWorkspace(request.staffActor, guid(id), input));
  }

  @Get('consolidation/scopes/:scopeId/ownership-interests')
  ownershipWorkspace(@Req() request: Request, @Param('scopeId') id: string, @Query() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => ownershipWorkspace(request.staffActor, guid(id), input));
  }

  @Post('consolidation/scopes/:scopeId/ownership-interests')
  @HttpCode(200)
  addOwnership(@Req() request: Request, @Param('scopeId') id: string, @Body() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => addOwnership(request.staffActor, guid(id), input));
  }

  @Get('consolidation/scopes/:scopeId/intercompany-match-options')
  matchOptions(@Req() request: Request, @Param('scopeId') id: string, @Query() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => matchOptions(request.staffActor, guid(id), input));
  }

  @Post('consolidation/scopes/:scopeId/intercompany-matches')
  @HttpCode(200)
  addMatch(@Req() request: Request, @Param('scopeId') id: string, @Body() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => addMatch(request.staffActor, guid(id), input));
  }

  @Post('consolidation/intercompany-matches/:matchId/approve')
  @HttpCode(200)
  approveMatch(@Req() request: Request, @Param('matchId') id: string, @Body() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => approveMatch(request.staffActor, guid(id), input));
  }

  @Get('consolidation/scopes/:scopeId/intercompany-matches')
  scopeMatches(@Req() request: Request, @Param('scopeId') id: string, @Query() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => scopeHistory(request.staffActor, guid(id), input, 'matches'));
  }

  @Post('consolidation/scopes/:scopeId/deliverables/build')
  @HttpCode(200)
  buildDelivery(@Req() request: Request, @Param('scopeId') id: string,
    @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => buildDeliverable(request.staffActor, guid(id), body));
  }

  @Post('consolidation/scopes/:scopeId/deliverables/:deliverableId/issue')
  @HttpCode(200)
  issueDelivery(@Req() request: Request, @Param('scopeId') id: string,
    @Param('deliverableId') item: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => decideDelivery(request.staffActor, guid(id), guid(item), 'ISSUE', body));
  }

  @Post('consolidation/scopes/:scopeId/deliverables/:deliverableId/archive')
  @HttpCode(200)
  archiveDelivery(@Req() request: Request, @Param('scopeId') id: string,
    @Param('deliverableId') item: string, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => decideDelivery(request.staffActor, guid(id), guid(item), 'ARCHIVE', body));
  }

  @Get('consolidation/scopes/:scopeId/deliverables/issued')
  issuedDelivery(@Req() request: Request, @Param('scopeId') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => readDelivery(request.staffActor, guid(id), null));
  }

  @Get('consolidation/scopes/:scopeId/deliverables/issued/download')
  async downloadIssued(@Req() request: Request, @Param('scopeId') id: string,
    @Res({ passthrough: true }) reply: Reply) {
    const d = await respond(request, reply, () => readDelivery(request.staffActor, guid(id), null));
    return deliveryFile(d, reply);
  }

  @Get('consolidation/scopes/:scopeId/deliverables/:deliverableId')
  deliveryDetail(@Req() request: Request, @Param('scopeId') id: string,
    @Param('deliverableId') item: string, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => readDelivery(request.staffActor, guid(id), guid(item)));
  }

  @Get('consolidation/scopes/:scopeId/deliverables/:deliverableId/download')
  async downloadDelivery(@Req() request: Request, @Param('scopeId') id: string,
    @Param('deliverableId') item: string, @Res({ passthrough: true }) reply: Reply) {
    const d = await respond(request, reply, () => readDelivery(request.staffActor, guid(id), guid(item)));
    return deliveryFile(d, reply);
  }

  @Get('consolidation/scopes/:scopeId/deliverables')
  scopeDeliverables(@Req() request: Request, @Param('scopeId') id: string, @Query() input: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => scopeHistory(request.staffActor, guid(id), input, 'deliverables'));
  }

  @Get('consolidation/groups/:groupId/scope-options')
  scopeOptions(@Req() request: Request, @Param('groupId') groupId: string,
    @Query() input: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => scopeOptions(request.staffActor, guid(groupId), input));
  }

  @Post('consolidation/scopes')
  @HttpCode(200)
  createScope(@Req() request: Request, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => createScope(request.staffActor, body));
  }

  @Get('consolidation')
  consolidation(@Req() request: Request, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => consolidationOverview(request.staffActor));
  }

  @Post('consolidation/groups')
  @HttpCode(200)
  createGroup(@Req() request: Request, @Body() body: unknown, @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => createConsolidationGroup(request.staffActor, body));
  }

  @Get('consolidation/groups/:groupId/members')
  groupMembers(@Req() request: Request, @Param('groupId') groupId: string, @Query() query: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => groupMembers(request.staffActor, guid(groupId), query));
  }

  @Post('consolidation/groups/:groupId/members')
  @HttpCode(200)
  addGroupMember(@Req() request: Request, @Param('groupId') groupId: string, @Body() body: unknown,
    @Res({ passthrough: true }) reply: Reply) {
    return respond(request, reply, () => addGroupMember(request.staffActor, guid(groupId), body));
  }
}

function deliveryFile(d: Awaited<ReturnType<typeof readDelivery>>, reply: Reply) {
  const name = 'group-deliverable-' + d.scopeVersionId.replaceAll('-', '') + '-' + d.runHash.slice(0, 8) + '.json';
  reply.header('etag', '"' + d.deliverableSha256 + '"').header('content-type', 'application/json')
    .header('content-disposition', 'attachment; filename="' + name + '"');
  return Buffer.from(d.deliverableJson, 'utf8');
}
