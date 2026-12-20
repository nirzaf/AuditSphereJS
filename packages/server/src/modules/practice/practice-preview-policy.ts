import { randomUUID } from 'node:crypto';
import type { Prisma, PracticeReportingPreviewMode } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { financeAuthority, lockFirm } from './billing.js';

type Client = Prisma.TransactionClient | typeof db;
const DEFAULT_MODE: PracticeReportingPreviewMode = 'SHOW_PREVIEW';
const MAX_VERSION = 9223372036854775807n;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const selectCurrent = { mode: true, version: true, approvedAt: true } as const;
const refuseScope = () => new UiError(403, 'scope.denied', 'Firm-wide Finance authority is required.');
const stale = () => new UiError(409, 'revision.stale', 'The effective policy changed. Refresh and review the current version.');
const invalid = () => new UiError(400, 'request.invalid', 'Review the exact revision and enter a reason of 10 to 500 characters.');

function fields(body: unknown, names: readonly string[]): Record<string, unknown> {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw invalid();
  const input = body as Record<string, unknown>;
  const keys = Object.keys(input);
  if (keys.length !== names.length || keys.some(key => !names.includes(key))) throw invalid();
  return input;
}

function reviewed(input: Record<string, unknown>) {
  if (input.reviewed !== true || typeof input.reason !== 'string') throw invalid();
  const reason = input.reason.trim();
  if (reason.length < 10 || reason.length > 500) throw invalid();
  return reason;
}

function revision(value: unknown, refuse = invalid) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(value)) throw refuse();
  const numeric = BigInt(value);
  if (numeric > MAX_VERSION) throw refuse();
  return numeric;
}

function mode(value: unknown): PracticeReportingPreviewMode {
  if (value === 'SHOW_PREVIEW' || value === 'HIDE_PREVIEW') return value;
  throw invalid();
}

async function readCurrent(client: Client, firmId: string) {
  return client.practiceReportingPreviewApproval.findFirst({ where: { firmId }, orderBy: { version: 'desc' }, select: selectCurrent });
}

/** Applied once per analytics response: old observed revisions and approved records cannot be rewritten. */
export async function practicePreviewPolicy(client: Client, firmId: string) {
  const current = await readCurrent(client, firmId);
  return { mode: current?.mode ?? DEFAULT_MODE, version: (current?.version ?? 0n).toString(), effectiveAt: current?.approvedAt.toISOString() ?? null };
}

async function previewPolicyAuthority(tx: Prisma.TransactionClient, actor: StaffSessionActor) {
  const [canPropose, canApprove] = await Promise.all([
    financeAuthority(actor, 'MANAGER', null, tx), financeAuthority(actor, 'REVIEWER', null, tx),
  ]);
  if (!canPropose && !canApprove) throw refuseScope();
  return { canPropose, canApprove };
}

/** Resolve the exact policy applied by a report, independently of the proposal list's recent-history window. */
export async function approvedPreviewPolicyRevision(actor: StaffSessionActor, rawVersion: string) {
  return db.$transaction(async tx => {
    await previewPolicyAuthority(tx, actor);
    const version = revision(rawVersion, () => new UiError(400, 'policy.version-invalid', 'Enter an exact policy version from the report.'));
    const current = await readCurrent(tx, actor.firmId);
    if (version === 0n) return { version: '0', mode: DEFAULT_MODE, currentlyEffective: current === null,
      effectiveAt: null, decision: null };

    const scope = { firmId: actor.firmId, version };
    const approval = await tx.practiceReportingPreviewApproval.findFirst({ where: scope,
      select: { proposalId: true, mode: true, proposedByUserId: true, approvedByUserId: true, approvedAt: true, reason: true } });
    if (!approval) throw new UiError(404, 'policy.not-found', 'No approved preview policy with that version is available in this firm.');
    const proposal = await tx.practiceReportingPreviewProposal.findFirst({
      where: { ...scope, id: approval.proposalId, mode: approval.mode, proposedByUserId: approval.proposedByUserId },
      select: { proposedAt: true, reason: true },
    });
    if (!proposal || approval.proposedByUserId === approval.approvedByUserId)
      throw new UiError(409, 'policy.evidence-unavailable', 'Independent approval evidence could not be verified for this version.');
    return { version: version.toString(), mode: approval.mode, currentlyEffective: current?.version === version,
      effectiveAt: approval.approvedAt.toISOString(),
      decision: { proposalId: approval.proposalId, proposedByUserId: approval.proposedByUserId,
        proposedAt: proposal.proposedAt.toISOString(), proposalReason: proposal.reason,
        approvedByUserId: approval.approvedByUserId, approvalReason: approval.reason } };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function previewPolicyWorkspace(actor: StaffSessionActor) {
  return db.$transaction(async tx => {
    const { canPropose, canApprove } = await previewPolicyAuthority(tx, actor);
    const [effective, proposals] = await Promise.all([
      practicePreviewPolicy(tx, actor.firmId),
      tx.practiceReportingPreviewProposal.findMany({ where: { firmId: actor.firmId }, orderBy: { version: 'desc' }, take: 50 }),
    ]);
    const approvals = await tx.practiceReportingPreviewApproval.findMany({
      where: { firmId: actor.firmId, proposalId: { in: proposals.map(p => p.id) } },
    });
    const byProposal = new Map(approvals.map(approval => [approval.proposalId, approval]));
    return {
      effective, canPropose,
      proposals: proposals.map(p => {
        const approval = byProposal.get(p.id);
        const currentBasis = p.baseApprovedVersion.toString() === effective.version;
        return {
          id: p.id, version: p.version.toString(), mode: p.mode, proposalReason: p.reason, proposedAt: p.proposedAt.toISOString(),
          status: approval ? 'APPROVED' : currentBasis ? 'AWAITING_REVIEW' : 'STALE',
          canApprove: canApprove && !approval && currentBasis && p.proposedByUserId !== actor.userId,
          approvedAt: approval?.approvedAt.toISOString() ?? null, approvalReason: approval?.reason ?? null,
        };
      }),
    };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function proposePreviewPolicy(actor: StaffSessionActor, body: unknown) {
  const input = fields(body, ['mode', 'expectedEffectiveVersion', 'reviewed', 'reason']);
  const requested = mode(input.mode);
  const expected = revision(input.expectedEffectiveVersion);
  const reason = reviewed(input);
  if (!(await financeAuthority(actor, 'MANAGER', null))) throw refuseScope();
  return db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    if (!(await financeAuthority(actor, 'MANAGER', null, tx))) throw refuseScope();
    const current = await readCurrent(tx, actor.firmId);
    if ((current?.version ?? 0n) !== expected) throw stale();
    if ((current?.mode ?? DEFAULT_MODE) === requested) throw new UiError(409, 'policy.unchanged', 'That setting is already effective.');
    const latest = await tx.practiceReportingPreviewProposal.findFirst({ where: { firmId: actor.firmId }, orderBy: { version: 'desc' } });
    if (latest && latest.baseApprovedVersion === expected && latest.mode === requested && latest.proposedByUserId === actor.userId &&
        latest.reason === reason) return { id: latest.id };
    const version = (latest?.version ?? 0n) + 1n;
    if (version > MAX_VERSION) throw new UiError(409, 'policy.version-limit', 'A new policy version cannot be recorded.');
    const result = await tx.practiceReportingPreviewProposal.create({ data: {
      id: randomUUID(), firmId: actor.firmId, version, baseApprovedVersion: expected, mode: requested,
      proposedByUserId: actor.userId, proposedAt: new Date(), reason,
    }, select: { id: true } });
    return result;
  });
}

export async function approvePreviewPolicy(actor: StaffSessionActor, id: string, body: unknown) {
  const input = fields(body, ['expectedProposalVersion', 'reviewed', 'reason']);
  const expected = revision(input.expectedProposalVersion);
  const reason = reviewed(input);
  if (!UUID.test(id)) throw invalid();
  if (!(await financeAuthority(actor, 'REVIEWER', null))) throw refuseScope();
  return db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    if (!(await financeAuthority(actor, 'REVIEWER', null, tx))) throw refuseScope();
    const proposal = await tx.practiceReportingPreviewProposal.findFirst({ where: { firmId: actor.firmId, id } });
    if (!proposal) throw new UiError(404, 'policy.not-found', 'The proposal is unavailable in this firm.');
    if (proposal.version !== expected) throw stale();
    if (proposal.proposedByUserId === actor.userId) throw new UiError(403, 'policy.independent-review', 'Another Finance reviewer must approve this proposal.');
    const [current, prior] = await Promise.all([
      readCurrent(tx, actor.firmId), tx.practiceReportingPreviewApproval.findFirst({ where: { firmId: actor.firmId, proposalId: id } }),
    ]);
    if (prior) throw new UiError(409, 'policy.already-approved', 'This exact proposal was already approved.');
    if (proposal.baseApprovedVersion !== (current?.version ?? 0n)) throw stale();
    if (!(await financeAuthority({ userId: proposal.proposedByUserId, firmId: actor.firmId }, 'MANAGER', null, tx))) {
      throw new UiError(409, 'policy.proposer-unavailable', 'The proposer no longer has current Finance authority.');
    }
    const confirmation = await tx.practiceReportingPreviewApproval.create({ data: {
      proposalId: id, firmId: actor.firmId, version: proposal.version, mode: proposal.mode,
      proposedByUserId: proposal.proposedByUserId, approvedByUserId: actor.userId, approvedAt: new Date(), reason,
    }, select: { version: true } });
    return { version: confirmation.version.toString() };
  });
}
