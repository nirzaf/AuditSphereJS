import { ConflictException } from '@nestjs/common';
import { z } from 'zod';
import { planningCapability, type Scope } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { runUnitOfWork, type TransactionClient } from '../../platform/unit-of-work.js';
import { draftBalanceOnRelease } from '../commercial/public.js';
import { applyLifecycleCommand, workflowEvidenceGate } from './lifecycle.js';
import { isPlanningReviewer, partnerAssignmentAt } from './partner-authority.js';
import { lock } from './planning-commands.js';

/** The steps after fieldwork. The plan has its own approval, renewal, submission and return; the archive its own lock. */
const decisions = ['APPROVE_MANAGER_REVIEW', 'AUTHORIZE_FINAL_REPORT', 'RELEASE_FINAL_PACKAGE'] as const;
type Decision = typeof decisions[number];
const input = z.strictObject({ command: z.enum(decisions), expectedVersion: z.number().int().positive(), idempotencyKey: z.uuid(), reviewed: z.literal(true) });

/** The staffed manager or Partner ends the manager review. The report and the final package need the assigned Partner. */
async function mayDecide(tx: TransactionClient, scope: Scope, userId: string, command: Decision) {
  if (command === 'APPROVE_MANAGER_REVIEW') return isPlanningReviewer(tx, scope, userId);
  const at = new Date();
  return await planningCapability(tx, userId, 'LIFECYCLE_COMMAND', scope, at) && !!await partnerAssignmentAt(tx, scope, userId, at);
}

/** The open evidence of the next step, and the version to decide on when nothing is open and this person may decide. */
export async function workflowDecisionGate(tx: TransactionClient, scope: Scope, userId: string) {
  const gate = await workflowEvidenceGate(tx, scope, userId);
  const command = decisions.find(item => item === gate?.command);
  if (!gate || !command || gate.unmet.length || !await mayDecide(tx, scope, userId, command)) return gate;
  const { version } = await tx.engagement.findUniqueOrThrow({ where: { id: scope.engagementId }, select: { version: true } });
  return { ...gate, decision: { expectedVersion: version } };
}

export async function decideWorkflow(actor: StaffSessionActor, engagementId: string, raw: unknown) {
  const parsed = input.safeParse(raw);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  const { command, expectedVersion, idempotencyKey } = parsed.data;
  const result = await runUnitOfWork(async work => {
    const { scope } = await lock(work.client, actor, engagementId);
    if (!await mayDecide(work.client, scope, actor.userId, command)) throw new UiError(403, 'scope.denied');
    const moved = await applyLifecycleCommand(engagementId, actor.userId, { command, expectedVersion, idempotencyKey }, work);
    await requireStaffSession(work.client, actor);
    return moved;
  }).catch(error => {
    // The page shows this text. A gate refusal starts with its code, which says nothing to a person.
    if (error instanceof ConflictException) throw new UiError(400, 'gate.blocked', error.message.replace(/^[A-Z_]+: /, ''));
    throw error;
  });
  // R23-D01: the release stands even when no balance invoice can be drafted yet.
  if (command === 'AUTHORIZE_FINAL_REPORT') await draftBalanceOnRelease(actor.userId, engagementId);
  return result;
}
