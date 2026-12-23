import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { commercialRateCardDirect } from '../../typed-sql/generated/sql.js';
import { db } from '../../platform/db.js';
import { Decimal6 } from '../../platform/decimal6.js';
import { decimalInput, fitsScale, type ExactDecimal } from '../../platform/decimal-input.js';
import { firmCommercialAuthority } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { steCanonicalRole } from '../practice/public.js';
import { isCurrentUnconditionalAcceptance } from './client-acceptance-ui.js';
import { activeApprovalRules } from './commercial-settings-ui.js';
import { activePricingPolicy } from './pricing-policy-ui.js';
import { field, lockFirm, longText, PROPOSAL_DRAFT, proposalWorkspace, record } from './proposals-ui.js';
import { netTrim } from './net-trim.js';
import {
  calculateQuotation, quotationInputHash, requiredApprovals, validateQuotation,
  type QuotationLineInput, type QuotationPricingInput, type QuotationPricingResult,
} from './quotation.js';
import {
  QUOTATION_APPROVED, QUOTATION_DRAFT, QUOTATION_PENDING, QUOTATION_SUPERSEDED, requiredApprovalsStand, storedRequirements, type StoredRequirement,
} from './quotation-evidence.js';

/**
 * Versioned quotations in the source wire shape (source QuotationService and QuotationWorkspaceQuery):
 * GET /api/ui/proposals/{id}/quotation, POST .../quotation/preview and .../quotation, POST /api/ui/quotations/{id}/submit,
 * .../approve and /api/ui/quotations/approvals/{id}/revoke.
 *
 * The fee is calculated from the latest approved rate cards; every recalculation is a new immutable revision and the
 * approval matrix decides which approvals a discount or non-standard terms need. The source's matrix roles (Partner,
 * Manager, Administrator) are all held here by a firm-wide commercial approver; one person's standing approvals on a
 * revision may satisfy only one matrix role, so a two-role matrix still needs two people (docs/parity D-P12).
 */
type Client = Prisma.TransactionClient | typeof db;
const GUID_D = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const OPEN = [QUOTATION_PENDING, QUOTATION_APPROVED];
// QuotationVersion amounts, OpportunityProposal.fee and Opportunity.expectedFee all use numeric(19,6).
const MAX_STORED_AMOUNT = Decimal6.from('9999999999999.999999');
const authorized = (actor: StaffSessionActor, client: Client = db) => firmCommercialAuthority(actor, new Date(), client);
const refuse = (code: string) => new UiError(code === 'scope.denied' ? 403 : 400, code);
const upper = (left: string, right: string) => {
  const a = left.toUpperCase(), b = right.toUpperCase();
  return a < b ? -1 : a > b ? 1 : 0;
};

/** A typed decimal: its Decimal6 value, whether it held more than six decimals, and its exact text as .NET prints it. */
type Typed = { value: Decimal6; inexact: boolean; text: string };
/** Source DecimalInput: 1 to 60 characters, digits with an optional decimal point. */
function typedDecimal(value: unknown): Typed | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const exact: ExactDecimal | null | undefined = decimalInput(value);
  if (!exact) return null;
  const [whole, fraction = ''] = value.split('.');
  const text = (whole.replace(/^0+/, '') || '0') + (fraction ? `.${fraction}` : '');
  return { value: Decimal6.from(text), inexact: !fitsScale(exact, 6), text };
}

type HoursLine = { role: string; activity: string; hours: Typed; rateCardId: string };
type QuotationRequest = {
  proposalRevision: bigint; revision: bigint; lines: HoursLine[]; complexity: Typed; risk: Typed; discount: Typed;
  nonStandardTerms: boolean; note: string | null; requestId: string | null;
};

/** Source ParseQuotation: the endpoint's shape checks, refused as request.invalid. */
function parseQuotation(payload: unknown): QuotationRequest {
  const invalid = () => new UiError(400, 'request.invalid');
  const body = record(payload);
  if (!body) throw invalid();
  const revision = longText(field(body, 'revision')), proposalRevision = longText(field(body, 'proposalRevision'));
  const complexity = typedDecimal(field(body, 'complexity')), risk = typedDecimal(field(body, 'risk')), discount = typedDecimal(field(body, 'discount'));
  const lines = field(body, 'lines'), note = field(body, 'note'), terms = field(body, 'nonStandardTerms'), requestIdRaw = field(body, 'requestId');
  if (revision === null || proposalRevision === null || !complexity || !risk || !discount || !Array.isArray(lines) || lines.length < 1 || lines.length > 100 ||
      (note !== undefined && note !== null && (typeof note !== 'string' || note.length > 2000)) ||
      (terms !== undefined && typeof terms !== 'boolean') ||
      (requestIdRaw !== undefined && requestIdRaw !== null && typeof requestIdRaw !== 'string')) throw invalid();
  let requestId: string | null = null;
  if (typeof requestIdRaw === 'string' && netTrim(requestIdRaw).length > 0) {
    const text = netTrim(requestIdRaw);
    if (!GUID_D.test(text) || text === EMPTY_GUID) throw invalid();
    requestId = text.toLowerCase();
  }
  const parsed: HoursLine[] = [];
  for (const raw of lines) {
    const line = record(raw);
    if (!line) throw invalid();
    const role = field(line, 'role'), activity = field(line, 'activity'), rateCardId = field(line, 'rateCardId'), hours = typedDecimal(field(line, 'hours'));
    if (typeof role !== 'string' || !netTrim(role) || role.length > 100 || typeof activity !== 'string' || !netTrim(activity) || activity.length > 200 ||
        typeof rateCardId !== 'string' || !GUID_D.test(rateCardId) || rateCardId === EMPTY_GUID || !hours) throw invalid();
    parsed.push({ role, activity, hours, rateCardId: rateCardId.toLowerCase() });
  }
  return {
    proposalRevision, revision, lines: parsed, complexity, risk, discount, nonStandardTerms: terms === true,
    note: typeof note === 'string' ? note : null, requestId,
  };
}

const pricing = (currency: string, lines: QuotationLineInput[], request: QuotationRequest): QuotationPricingInput => ({
  currency, lines, complexityFactor: request.complexity.value, riskPremiumPercent: request.risk.value, discountPercent: request.discount.value,
});
const inexact = (request: QuotationRequest) => ({
  hours: request.lines.map(line => line.hours.inexact), adjustments: request.complexity.inexact || request.risk.inexact || request.discount.inexact,
});
/** Preview and save both check the complete persisted breakdown, not just the net fee after discount. */
function calculateStorableQuotation(input: QuotationPricingInput, request: QuotationRequest): QuotationPricingResult {
  if (validateQuotation(input, inexact(request)) !== null) throw refuse('quotation.invalid');
  const result = calculateQuotation(input);
  const { baseAmount, complexityAmount, riskPremiumAmount, discountAmount, fee } = result;
  if ([baseAmount, complexityAmount, riskPremiumAmount, discountAmount, fee].some(amount => amount.abs().compare(MAX_STORED_AMOUNT) > 0))
    throw new UiError(400, 'quotation.invalid', 'The calculated quotation amounts exceed the supported currency range.');
  return result;
}
const lineKey = (role: string, activity: string) => `${netTrim(role).toUpperCase()}\u0000${netTrim(activity).toUpperCase()}`;

/** The calculated lines as the source stores them: hours as typed, the rate at six decimals and the amount at two. */
function storedLines(result: QuotationPricingResult, request: QuotationRequest) {
  const typed = new Map(request.lines.map(line => [lineKey(line.role, line.activity), line.hours.text]));
  return result.lines.map(line => ({
    role: line.role, activity: line.activity, hours: typed.get(lineKey(line.role, line.activity))!, ratePerHour: line.ratePerHour.toFixed(6),
    amount: line.amount.toFixed(2), rateCardVersionId: line.rateCardVersionId,
  }));
}
type StoredLine = ReturnType<typeof storedLines>[number];
export function readLines(value: Prisma.JsonValue): StoredLine[] {
  if (!Array.isArray(value)) throw new Error('Stored quotation lines are unreadable.');
  return value.map(item => {
    const row = item as Record<string, unknown> | null;
    if (!row || ['role', 'activity', 'hours', 'ratePerHour', 'amount', 'rateCardVersionId'].some(key => typeof row[key] !== 'string'))
      throw new Error('Stored quotation lines are unreadable.');
    return row as unknown as StoredLine;
  });
}

/** Source ListRateOptionsAsync: the latest approved rate per role and activity in the currency. */
async function rateOptions(client: Client, firmId: string, currency: string) {
  const cards = await client.rateCardVersion.findMany({
    where: { firmId, status: 'APPROVED', currency: currency.trim().toUpperCase() },
    select: { id: true, role: true, activity: true, ratePerHour: true, version: true },
  });
  const latestExact = new Map<string, (typeof cards)[number]>();
  for (const card of cards) {
    const key = `${card.role}\u0000${card.activity}`;
    const held = latestExact.get(key);
    if (!held || card.version > held.version) latestExact.set(key, card);
  }
  const folded = new Map<string, (typeof cards)[number]>();
  for (const card of latestExact.values()) {
    const key = `${card.role.toUpperCase()}\u0000${card.activity.toUpperCase()}`;
    const held = folded.get(key);
    if (!held || card.version > held.version) folded.set(key, card);
  }
  return [...folded.values()].sort((a, b) => upper(a.role, b.role) || upper(a.activity, b.activity))
    .map(card => ({ id: card.id, role: card.role, activity: card.activity, rate: card.ratePerHour.toFixed(6) }));
}

/** GET /proposals/{id}/quotation (source QuotationWorkspaceQuery.GetAsync). */
export async function quotationWorkspace(actor: StaffSessionActor, proposalId: string) {
  const proposal = await proposalWorkspace(actor, proposalId).catch(error => {
    if (error instanceof UiError) throw refuse('scope.denied');
    throw error;
  });
  if (!(await authorized(actor))) throw refuse('scope.denied');
  const rates = await rateOptions(db, actor.firmId, proposal.currency);
  if (rates.length > 200) throw refuse('gate.blocked');
  const versions = await db.quotationVersion.findMany({ where: { firmId: actor.firmId, proposalId }, orderBy: { revision: 'desc' }, take: 100 });
  const approvals = await db.quotationApproval.findMany({
    where: { firmId: actor.firmId, quotationVersionId: { in: versions.map(v => v.id) } }, include: { revocation: true },
    orderBy: [{ approvedAt: 'asc' }, { id: 'asc' }],
  });
  const now = new Date();
  const rows = versions.map(version => {
    const lines = readLines(version.lines), required = storedRequirements(version.requiredApprovals);
    if (lines.length > 100 || required.length > 100) throw refuse('gate.blocked');
    const own = approvals.filter(a => a.quotationVersionId === version.id);
    const open = OPEN.includes(version.status);
    const rules = required.map(needed => {
      const approved = own.filter(a => a.ruleKey === needed.ruleKey && !a.revocation).at(-1) ?? null;
      const withdrawn = approved ? null : own.filter(a => a.ruleKey === needed.ruleKey && a.revocation)
        .map(a => a.revocation!).sort((a, b) => b.revokedAt.getTime() - a.revokedAt.getTime())[0] ?? null;
      // D-P12: holding the matrix role means firm-wide commercial authority and no standing approval of another role here.
      const holdsRole = !own.some(a => !a.revocation && a.approvedByUserId === actor.userId && a.requiredRole !== needed.role);
      return {
        key: needed.ruleKey, role: needed.role, requirement: needed.reason, approved: approved !== null,
        canApprove: approved === null && version.createdByUserId !== actor.userId && open && holdsRole,
        approvedBy: approved?.approvedByUserId ?? null, approvedAt: approved?.approvedAt.toISOString() ?? null, reason: approved?.reason ?? null,
        approvalId: approved?.id ?? null, canRevoke: approved !== null && open && approved.approvedByUserId !== actor.userId,
        revokedAt: withdrawn?.revokedAt.toISOString() ?? null, revocationReason: withdrawn?.reason ?? null,
      };
    });
    return {
      id: version.id, revision: version.revision.toString(), status: version.status, complexity: version.complexityFactor.toFixed(6),
      risk: version.riskPremiumPercent.toFixed(6), discount: version.discountPercent.toFixed(6), nonStandardTerms: version.nonStandardTerms,
      note: version.nonStandardTermsNote, validUntil: version.validUntil?.toISOString() ?? null,
      approvalsStand: version.status === QUOTATION_APPROVED && rules.every(rule => rule.approved),
      expired: !!version.validUntil && version.validUntil < now,
      amounts: {
        baseAmount: version.baseAmount.toFixed(6), complexityAmount: version.complexityAmount.toFixed(6), riskPremiumAmount: version.riskPremiumAmount.toFixed(6),
        discountAmount: version.discountAmount.toFixed(6), fee: version.fee.toFixed(6),
        lines: lines.map(line => ({ role: line.role, activity: line.activity, hours: line.hours, rate: line.ratePerHour, amount: line.amount, rateCardId: line.rateCardVersionId })),
      },
      rules,
    };
  });
  await proposalWorkspace(actor, proposalId).catch(error => {
    if (error instanceof UiError) throw refuse('scope.denied');
    throw error;
  });
  return { proposalId: proposal.id, proposalRevision: proposal.revision, currency: proposal.currency, editable: proposal.status === PROPOSAL_DRAFT, rates, versions: rows };
}

/** POST /proposals/{id}/quotation/preview (source QuotationWorkspaceQuery.PreviewAsync): amounts only, nothing stored. */
export async function previewQuotation(actor: StaffSessionActor, proposalId: string, payload: unknown) {
  const request = parseQuotation(payload);
  const workspace = await quotationWorkspace(actor, proposalId);
  if (!workspace.editable || request.proposalRevision.toString() !== workspace.proposalRevision ||
      request.revision.toString() !== (workspace.versions[0]?.revision ?? '0')) throw refuse('revision.stale');
  const lines: QuotationLineInput[] = [];
  for (const line of request.lines) {
    const rate = workspace.rates.find(r => r.id === line.rateCardId && r.role === line.role && r.activity === line.activity);
    if (!rate) throw refuse('revision.stale');
    lines.push({ role: line.role, activity: line.activity, hours: line.hours.value, ratePerHour: Decimal6.from(rate.rate), rateCardVersionId: rate.id });
  }
  const input = pricing(workspace.currency, lines, request);
  const result = calculateStorableQuotation(input, request);
  return {
    baseAmount: result.baseAmount.toFixed(2), complexityAmount: result.complexityAmount.toFixed(2), riskPremiumAmount: result.riskPremiumAmount.toFixed(2),
    discountAmount: result.discountAmount.toFixed(2), fee: result.fee.toFixed(2),
    lines: storedLines(result, request).map(line => ({
      role: line.role, activity: line.activity, hours: line.hours, rate: line.ratePerHour, amount: line.amount, rateCardId: line.rateCardVersionId,
    })),
  };
}

type RateCard = commercialRateCardDirect.Result;
/** The latest approved card in the currency matching case-insensitively, else the exact STE canonical alias. */
async function approvedCard(tx: Prisma.TransactionClient, firmId: string, currency: string, role: string, activity: string): Promise<RateCard | null> {
  const direct = await tx.$queryRawTyped(commercialRateCardDirect(firmId, currency, role, activity));
  if (direct[0]) return direct[0];
  const canonical = steCanonicalRole(role);
  if (!canonical || canonical === role) return null;
  return tx.rateCardVersion.findFirst({
    where: { firmId, status: 'APPROVED', currency, role: canonical, activity }, orderBy: { version: 'desc' }, select: { id: true, ratePerHour: true },
  });
}

/** Source ApplyValidityWindowAsync: an approved pricing policy gives the quotation its validity window. */
async function validUntil(tx: Prisma.TransactionClient, firmId: string, currency: string, at: Date): Promise<Date | null> {
  const policy = await activePricingPolicy(tx, firmId, currency);
  return policy ? new Date(at.getTime() + policy.validityDays * 86_400_000) : null;
}

/** POST /proposals/{id}/quotation (source QuotationService.SaveAsync): a new immutable quotation revision. */
export async function saveQuotation(actor: StaffSessionActor, proposalId: string, payload: unknown): Promise<{ id: string }> {
  const request = parseQuotation(payload);
  if (!(await authorized(actor))) throw refuse('scope.denied');
  const note = request.note === null || !netTrim(request.note) ? null : netTrim(request.note);
  if (request.nonStandardTerms && (note === null || note.length > 2000)) throw refuse('quotation.invalid');
  let writing = false;
  try {
    return await db.$transaction(async tx => {
      if (!(await lockFirm(tx, actor.firmId))) throw refuse('gate.blocked');
      if (!(await authorized(actor, tx))) throw refuse('scope.denied');
      const proposal = await tx.opportunityProposal.findFirst({ where: { id: proposalId, firmId: actor.firmId } });
      if (!proposal) throw refuse('scope.denied');
      if (request.proposalRevision !== proposal.revision) throw refuse('revision.stale');
      if (proposal.status !== PROPOSAL_DRAFT) throw refuse('protected-state.denied');

      // Fail closed: every line resolves to the latest approved rate card for its role, activity and currency.
      const currency = proposal.currency.toUpperCase();
      const priced: QuotationLineInput[] = [];
      for (const line of request.lines) {
        const role = netTrim(line.role), activity = netTrim(line.activity);
        const card = await approvedCard(tx, actor.firmId, currency, role, activity);
        if (!card || line.rateCardId !== card.id) throw refuse('revision.stale');
        priced.push({ role, activity, hours: line.hours.value, ratePerHour: Decimal6.from(card.ratePerHour.toString()), rateCardVersionId: card.id });
      }
      const input = pricing(currency, priced, request);
      const result = calculateStorableQuotation(input, request);
      // The approved pricing policy bounds the quotation (STE 4.1.2); without one nothing changes.
      const policy = await activePricingPolicy(tx, actor.firmId, currency);
      if (policy) {
        const bound = (value: Prisma.Decimal | null) => (value === null ? null : Decimal6.from(value.toString()));
        const maxDiscount = bound(policy.maxDiscountPercent), minimum = bound(policy.minimumFee), maximum = bound(policy.maximumFee);
        if ((maxDiscount && request.discount.value.compare(maxDiscount) > 0) || (minimum && result.fee.compare(minimum) < 0) ||
            (maximum && result.fee.compare(maximum) > 0)) throw refuse('quotation.limit');
      }
      const hash = quotationInputHash(input, request.nonStandardTerms, note);
      if (request.requestId) {
        const prior = await tx.quotationVersion.findUnique({ where: { id: request.requestId } });
        if (prior) {
          if (prior.firmId === actor.firmId && prior.proposalId === proposalId && prior.createdByUserId === actor.userId && prior.inputHash === hash)
            return { id: prior.id };
          throw refuse('idempotency.conflict');
        }
      }
      const latest = await tx.quotationVersion.findFirst({ where: { firmId: actor.firmId, proposalId }, orderBy: { revision: 'desc' } });
      if (latest && latest.status !== QUOTATION_SUPERSEDED && latest.inputHash === hash) return { id: latest.id };
      if (request.revision !== (latest?.revision ?? 0n)) throw refuse('revision.stale');
      if (!(await isCurrentUnconditionalAcceptance(tx, actor.firmId, proposal.opportunityId))) throw refuse('gate.blocked');
      const rules = (await activeApprovalRules(tx, actor.firmId)).map(rule => ({
        id: rule.id, kind: rule.kind, requiredRole: rule.requiredRole, active: true,
        thresholdPercent: rule.thresholdPercent === null ? null : Decimal6.from(rule.thresholdPercent.toString()),
      }));
      const required: StoredRequirement[] = requiredApprovals(rules, request.discount.value, request.nonStandardTerms);
      const opportunity = await tx.opportunity.findFirst({ where: { firmId: actor.firmId, id: proposal.opportunityId }, select: { id: true } });
      if (!opportunity) throw refuse('scope.denied');

      writing = true;
      if (latest && latest.status !== QUOTATION_SUPERSEDED)
        await tx.quotationVersion.update({ where: { id: latest.id }, data: { status: QUOTATION_SUPERSEDED } });
      const id = request.requestId ?? randomUUID();
      await tx.quotationVersion.create({
        data: {
          id, firmId: actor.firmId, proposalId, revision: (latest?.revision ?? 0n) + 1n, currency, lines: storedLines(result, request),
          complexityFactor: request.complexity.value.toFixed(6), riskPremiumPercent: request.risk.value.toFixed(6), discountPercent: request.discount.value.toFixed(6),
          nonStandardTerms: request.nonStandardTerms, nonStandardTermsNote: note, baseAmount: result.baseAmount.toFixed(6),
          complexityAmount: result.complexityAmount.toFixed(6), riskPremiumAmount: result.riskPremiumAmount.toFixed(6),
          discountAmount: result.discountAmount.toFixed(6), fee: result.fee.toFixed(6), inputHash: hash, status: QUOTATION_DRAFT,
          requiredApprovals: required, createdByUserId: actor.userId, createdAt: new Date(),
        },
      });
      // The proposal carries the calculated fee so it and the quotation never disagree while the proposal is a draft.
      await tx.opportunityProposal.update({ where: { id: proposal.id }, data: { fee: result.fee.toFixed(6) } });
      await tx.opportunity.update({ where: { id: opportunity.id }, data: { expectedFee: result.fee.toFixed(6), currency } });
      return { id };
    });
  } catch (error) {
    if (writing && !(error instanceof UiError) && (error instanceof Prisma.PrismaClientKnownRequestError || error instanceof Prisma.PrismaClientUnknownRequestError))
      throw refuse('quotation.conflict');
    throw error;
  }
}

/** POST /quotations/{id}/submit: with no required approval the revision is approved at once. */
export async function submitQuotation(actor: StaffSessionActor, versionId: string): Promise<void> {
  if (!(await authorized(actor))) throw refuse('scope.denied');
  await db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor.firmId))) throw refuse('gate.blocked');
    if (!(await authorized(actor, tx))) throw refuse('scope.denied');
    const version = await tx.quotationVersion.findFirst({ where: { id: versionId, firmId: actor.firmId }, include: { proposal: { select: { opportunityId: true } } } });
    if (!version) throw refuse('scope.denied');
    if (OPEN.includes(version.status)) return;
    if (version.status !== QUOTATION_DRAFT) throw refuse('protected-state.denied');
    if (!(await isCurrentUnconditionalAcceptance(tx, actor.firmId, version.proposal.opportunityId))) throw refuse('gate.blocked');
    if (storedRequirements(version.requiredApprovals).length === 0) {
      const approvedAt = new Date();
      await tx.quotationVersion.update({
        where: { id: version.id }, data: { status: QUOTATION_APPROVED, approvedAt, validUntil: await validUntil(tx, actor.firmId, version.currency, approvedAt) },
      });
    } else await tx.quotationVersion.update({ where: { id: version.id }, data: { status: QUOTATION_PENDING } });
  });
}

function reasonText(payload: unknown, required: { ruleKey: boolean; minimum: number }) {
  const invalid = () => new UiError(400, 'request.invalid');
  const body = record(payload);
  if (!body) throw invalid();
  const reason = field(body, 'reason'), ruleKey = required.ruleKey ? field(body, 'ruleKey') : '';
  if (typeof reason !== 'string' || !netTrim(reason) || reason.length < required.minimum || reason.length > 1000) throw invalid();
  if (required.ruleKey && (typeof ruleKey !== 'string' || !netTrim(ruleKey) || ruleKey.length > 200)) throw invalid();
  const trimmed = netTrim(reason);
  if (trimmed.length < 5 || trimmed.length > 1000) throw refuse('quotation.invalid');
  return { reason: trimmed, ruleKey: ruleKey as string };
}

/** POST /quotations/{id}/approve: one required approval, never by the preparer (D-P12 for the matrix role). */
export async function approveQuotation(actor: StaffSessionActor, versionId: string, payload: unknown): Promise<void> {
  const { reason, ruleKey } = reasonText(payload, { ruleKey: true, minimum: 0 });
  await db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor.firmId))) throw refuse('gate.blocked');
    const version = await tx.quotationVersion.findFirst({ where: { id: versionId, firmId: actor.firmId }, include: { proposal: { select: { opportunityId: true } } } });
    if (!version) throw refuse('scope.denied');
    if (!(await isCurrentUnconditionalAcceptance(tx, actor.firmId, version.proposal.opportunityId))) throw refuse('gate.blocked');
    const required = storedRequirements(version.requiredApprovals);
    const needed = required.find(rule => rule.ruleKey === ruleKey);
    if (!needed) throw refuse('scope.denied');
    if (!(await authorized(actor, tx))) throw refuse('scope.denied');
    if (version.createdByUserId === actor.userId) throw refuse('protected-state.denied');
    if (!OPEN.includes(version.status)) throw refuse('protected-state.denied');
    const standing = await tx.quotationApproval.findMany({ where: { firmId: actor.firmId, quotationVersionId: version.id, revocation: null } });
    if (standing.some(a => a.ruleKey === ruleKey)) return;
    if (standing.some(a => a.approvedByUserId === actor.userId && a.requiredRole !== needed.role)) throw refuse('protected-state.denied');
    const approvedAt = new Date();
    await tx.quotationApproval.create({
      data: { id: randomUUID(), firmId: actor.firmId, quotationVersionId: version.id, ruleKey, requiredRole: needed.role, approvedByUserId: actor.userId, reason, approvedAt },
    });
    if (version.status !== QUOTATION_APPROVED && (await requiredApprovalsStand(tx, actor.firmId, version.id, required))) {
      await tx.quotationVersion.update({
        where: { id: version.id }, data: { status: QUOTATION_APPROVED, approvedAt, validUntil: await validUntil(tx, actor.firmId, version.currency, approvedAt) },
      });
    }
  });
}

/** POST /quotations/approvals/{id}/revoke: an append-only withdrawal by someone other than the approver. */
export async function revokeQuotationApproval(actor: StaffSessionActor, approvalId: string, payload: unknown): Promise<void> {
  const { reason } = reasonText(payload, { ruleKey: false, minimum: 5 });
  await db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor.firmId))) throw refuse('gate.blocked');
    const approval = await tx.quotationApproval.findFirst({ where: { id: approvalId, firmId: actor.firmId }, include: { revocation: true } });
    if (!approval) throw refuse('scope.denied');
    if (!(await authorized(actor, tx))) throw refuse('scope.denied');
    if (approval.approvedByUserId === actor.userId) throw refuse('protected-state.denied');
    const version = await tx.quotationVersion.findFirst({ where: { id: approval.quotationVersionId, firmId: actor.firmId }, select: { status: true } });
    if (!version) throw refuse('scope.denied');
    if (approval.revocation) return;
    if (!OPEN.includes(version.status)) throw refuse('protected-state.denied');
    await tx.quotationApprovalRevocation.create({
      data: { id: randomUUID(), firmId: actor.firmId, quotationApprovalId: approval.id, reason, revokedByUserId: actor.userId, revokedAt: new Date() },
    });
  });
}
