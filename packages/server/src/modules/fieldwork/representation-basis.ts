// What the management representation letter says and who signs it (docs/parity D-P89). A manager or Partner prepares it here. The
// person who shares the letter with the client approves it, and that is somebody else.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { planningCapability, type Scope } from '../../platform/authorization.js';
import { UiError } from '../../platform/ui-errors.js';
import { uuidv7 } from '../../platform/uuid.js';
import { nativeDifferenceCompletionEvidence } from './completion-difference-evidence.js';
import { blocked, completionRead, completionWrite, denied, type CompletionActor, type CompletionAuthority, type CompletionTx } from './completion-authority.js';
import { currentDifferencePlanning } from './native-audit-differences.js';

type Reader = Pick<Prisma.TransactionClient, 'nativeRepresentationPolicy'>;
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
/** A letter is used within one audit. The database refuses anything older than this. */
const VALID_DAYS = 399;

const clean = (most: number, least = 1) => z.string().transform(value => value.replace(/\r\n?/g, '\n').trim())
  .pipe(z.string().min(least).max(most).refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|\p{Cs}/u.test(value)));
const line = (most: number, least: number) => clean(most, least).refine(value => !/[\n\t]/.test(value));
const sectionSchema = z.strictObject({ heading: line(140, 1), paragraphs: z.array(clean(2000)).min(1).max(12) });
const saveSchema = z.strictObject({
  expectedBasisId: z.guid().nullable(), membershipId: z.guid(), signatoryName: line(200, 2), signatoryPosition: line(200, 2),
  authorityStatement: clean(2000, 10), sections: z.array(sectionSchema).min(1).max(10), reviewed: z.literal(true),
});
export type RepresentationSection = z.output<typeof sectionSchema>;

/** The newest text written for this audit replaces every earlier one. */
export async function representationPolicyId(client: Reader, firmId: string, engagementId: string) {
  return (await client.nativeRepresentationPolicy.findFirst({ where: { firmId, engagementId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true } }))?.id ?? null;
}

/** Why no letter can rest on the audit file today. Said before anything is prepared, not after. */
export async function representationObstacle(tx: CompletionTx, context: CompletionAuthority) {
  if (context.obstacle) return context.obstacle;
  if (!await currentDifferencePlanning(tx, context)) return 'The letter names the materiality of this audit. Accept the trial balance, approve the mapping and approve the materiality first.';
  if ((await nativeDifferenceCompletionEvidence(tx, context.scope)).state === 'CURRENT_REVIEW_REQUIRED')
    return 'Differences are recorded, but their total is not reviewed. Finish the register of uncorrected differences first.';
  return null;
}

/** Proposed adjustments that management refused, or booked in part. What stays unbooked belongs in the register of uncorrected differences. */
export async function refusedAdjustments(tx: CompletionTx, scope: Scope) {
  const decisions = await tx.nativeJournalManagementDecision.findMany({ where: { firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId },
    distinct: ['journalId'], orderBy: [{ journalId: 'asc' }, { journalRevision: 'desc' }], select: { decision: true } });
  return decisions.filter(row => row.decision !== 'ACCEPTED').length;
}

const longDate = (date: Date) => date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** A starting point after ISA 580. The team changes it to fit the client. */
export function recommendedRepresentations(client: string, periodEnd: Date): RepresentationSection[] {
  return [
    { heading: 'Financial statements', paragraphs: [
      `This letter is given in connection with your audit of the financial statements of ${client} for the period ended ${longDate(periodEnd)}. We confirm, to the best of our knowledge and belief and after the enquiries we considered necessary, the following.`,
      'We have fulfilled our responsibility, set out in the engagement letter, for preparing financial statements that give a fair presentation under the applicable financial reporting framework.',
      'The methods, data and significant assumptions we used for accounting estimates are reasonable, and so are the related disclosures.',
      'Relationships and transactions with related parties are properly accounted for and disclosed.',
      'All events after the reporting date that require adjustment or disclosure have been adjusted or disclosed.',
      'All known actual or possible claims and litigation have been disclosed to you and are properly accounted for and disclosed.',
    ] },
    { heading: 'Information we gave you', paragraphs: [
      'We gave you access to all information that we know to be relevant for the financial statements, the further information you asked for, and unrestricted access to the people from whom you needed evidence.',
      'All transactions are recorded in the accounting records and reflected in the financial statements.',
      'We told you the result of our assessment of the risk that the financial statements may be materially misstated because of fraud.',
      'We told you everything we know about fraud or suspected fraud that affects the company and involves management, employees with a significant role in internal control, or others where it could have a material effect.',
      'We told you about all known or suspected breaches of laws and regulations that matter for the financial statements.',
      'We told you who the related parties of the company are and about all relationships and transactions with them that we know of.',
    ] },
    { heading: 'Going concern', paragraphs: [
      'We assessed the ability of the company to continue as a going concern for at least twelve months after the reporting date. We told you about all events and conditions that may cast significant doubt on it, and about our plans to deal with them.',
    ] },
  ];
}

async function canPrepare(tx: CompletionTx, actor: CompletionActor, scope: Scope) {
  if (!await planningCapability(tx, actor.userId, 'NATIVE_REPRESENTATION_PREPARE', scope)) return false;
  const [row] = await tx.$queryRaw<{ rank: number | null }[]>`SELECT (native_qualitative_risk_staff(
    ${scope.firmId}::uuid,${scope.clientId}::uuid,${scope.engagementId}::uuid,${actor.userId}::uuid)->>'rank')::int AS rank`;
  return (row?.rank ?? 0) >= 3;
}

/** Client contacts with access to this audit. The letter goes to one who has signed in and accepted the portal terms. */
async function contacts(tx: CompletionTx, scope: Scope) {
  const members = await tx.portalMembership.findMany({
    where: { ...scope, revokedAt: null, releasedAt: null, archivedAt: null, portalUser: { active: true } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, version: true, portalUserId: true, advanceClearedAt: true, portalUser: { select: { email: true, mustChangePassword: true } } },
  });
  const receipts = await tx.portalFirstSignInReceipt.findMany({
    where: { ...scope, membershipId: { in: members.map(member => member.id) }, identityPath: 'UNOBSERVED', nativeConsent: { isNot: null } },
    orderBy: [{ completedAt: 'desc' }, { id: 'desc' }], select: { id: true, membershipId: true, nativeConsent: { select: { membershipVersion: true, termsDigest: true } } },
  });
  return members.map(member => ({ ...member, consent: member.advanceClearedAt && !member.portalUser.mustChangePassword
    ? receipts.find(receipt => receipt.membershipId === member.id && receipt.nativeConsent?.membershipVersion === member.version) ?? null : null }));
}

async function currentBasis(tx: CompletionTx, scope: Scope) {
  const id = await representationPolicyId(tx, scope.firmId, scope.engagementId);
  if (!id) return null;
  const policy = await tx.nativeRepresentationPolicy.findUniqueOrThrow({ where: { id }, select: { templateText: true, authoredByUserId: true, createdAt: true } });
  const mandate = await tx.nativeRepresentationMandate.findUnique({ where: { policyId: id },
    select: { membershipId: true, signatoryName: true, signatoryPosition: true, authorityStatement: true } });
  return { id, policy, mandate };
}

export function representationBasis(actor: CompletionActor, engagementId: string) {
  return completionRead(actor, engagementId, async (tx, context) => {
    const { scope } = context, may = await canPrepare(tx, actor, scope);
    if (!may && !await planningCapability(tx, actor.userId, 'NATIVE_REPRESENTATION_DISCLOSE', scope)) throw denied();
    const [basis, people, client] = [await currentBasis(tx, scope), await contacts(tx, scope),
      await tx.client.findUniqueOrThrow({ where: { id: scope.clientId }, select: { name: true, legalName: true } })];
    const author = basis && await tx.user.findUnique({ where: { id: basis.policy.authoredByUserId }, select: { displayName: true, email: true } });
    return {
      engagementId, canEdit: may && !context.obstacle, obstacle: await representationObstacle(tx, context), refusedAdjustments: await refusedAdjustments(tx, scope),
      contacts: people.map(person => ({ membershipId: person.id, email: person.portalUser.email, ready: person.consent !== null })),
      suggested: recommendedRepresentations(client.legalName?.trim() || client.name, new Date(`${context.periodEnd}T00:00:00Z`)),
      basis: basis && { id: basis.id, sections: JSON.parse(basis.policy.templateText) as RepresentationSection[], preparedAt: basis.policy.createdAt,
        preparedBy: author?.displayName ?? author?.email ?? null, preparedByMe: basis.policy.authoredByUserId === actor.userId,
        membershipId: basis.mandate?.membershipId ?? null, signatoryName: basis.mandate?.signatoryName ?? null,
        signatoryPosition: basis.mandate?.signatoryPosition ?? null, authorityStatement: basis.mandate?.authorityStatement ?? null },
    };
  });
}

export function saveRepresentationBasis(actor: CompletionActor, engagementId: string, body: unknown) {
  const parsed = saveSchema.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'request.invalid', 'Fill in every field. A letter has up to ten sections with up to twelve paragraphs each.');
  const input = parsed.data;
  return completionWrite(actor, engagementId, async (tx, context) => {
    const { scope } = context;
    if (!await canPrepare(tx, actor, scope)) throw denied();
    const obstacle = await representationObstacle(tx, context);
    if (obstacle) throw new UiError(400, 'gate.blocked', obstacle);
    const before = await representationPolicyId(tx, scope.firmId, engagementId);
    if (before !== input.expectedBasisId) throw new UiError(409, 'revision.stale');
    const contact = (await contacts(tx, scope)).find(person => person.id === input.membershipId);
    if (!contact?.consent?.nativeConsent)
      throw new UiError(400, 'request.invalid', 'Choose a client contact who has signed in to the portal and accepted its terms.');
    const templateText = JSON.stringify(input.sections);
    if (Buffer.byteLength(templateText, 'utf8') > 16_000) throw new UiError(400, 'request.invalid', 'The letter is too long. Keep it below about five pages.');
    if (Buffer.byteLength(templateText, 'utf8') < 100) throw new UiError(400, 'request.invalid', 'Write out what management confirms.');
    const activation = await tx.engagementActivation.findFirst({ where: scope, select: { id: true } });
    if (!activation) throw blocked();

    // The database compares these moments with its own clock.
    const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    const validFrom = clock!.now, validUntil = new Date(validFrom.getTime() + VALID_DAYS * 86_400_000);
    const number = await tx.nativeRepresentationPolicy.count({ where: { firmId: scope.firmId, engagementId } }) + 1;
    const authority = sha(input.authorityStatement), policyId = uuidv7(), mandateId = uuidv7();
    await tx.nativeRepresentationPolicy.create({ data: { ...scope, id: policyId, activationId: activation.id, templateText, templateSha256: sha(templateText),
      templateVersion: `REPRESENTATION-V${number}`, approvalReference: 'APPROVED-BY-SHARING', approvalEvidenceSha256: sha(JSON.stringify(input)),
      authoredByUserId: actor.userId, validFrom, validUntil } });
    await tx.nativeRepresentationMandate.create({ data: { ...scope, id: mandateId, policyId, membershipId: contact.id, membershipVersion: contact.version,
      portalUserId: contact.portalUserId, termsReceiptId: contact.consent.id, termsDigest: contact.consent.nativeConsent.termsDigest,
      authorityReference: 'STATED-IN-FILE', authorityEvidenceSha256: authority, authorityStatement: input.authorityStatement,
      signatoryName: input.signatoryName, signatoryPosition: input.signatoryPosition, validFrom, validUntil } });
    await tx.nativeRepresentationScanPolicy.create({ data: { ...scope, id: uuidv7(), representationPolicyId: policyId, mandateId,
      authorizedSignatory: input.signatoryName, signatoryAuthorityDigest: authority, validFrom, validUntil } });
    await tx.auditEvent.create({ data: { engagementId, actorId: actor.userId, action: 'REPRESENTATION_LETTER_PREPARED', resourceType: 'NativeRepresentationPolicy',
      resourceId: policyId, payload: { replaces: before, signatoryName: input.signatoryName, signatoryPosition: input.signatoryPosition, templateSha256: sha(templateText) } } });
    return { value: policyId };
  });
}
