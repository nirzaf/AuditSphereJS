import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('proposal and quotation evidence is enforced by the database', { timeout: 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_proposal_guards').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const { db } = await import('@auditsphere/server');
    disconnect = () => db.$disconnect();

    const firmId = randomUUID(), preparer = randomUUID(), reviewer = randomUUID(), third = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Guard firm' } });
    for (const [id, email] of [[preparer, 'p@example.test'], [reviewer, 'r@example.test'], [third, 't@example.test']])
      await db.user.create({ data: { id, email, displayName: email, role: 'APPROVER' } });
    const leadId = (await db.lead.create({ data: { firmId, legalName: 'Guard LLC', source: 'EMAIL', status: 'QUALIFIED', createdBy: preparer } })).id;
    const opportunityId = randomUUID();
    await db.opportunity.create({
      data: { id: opportunityId, firmId, leadId, serviceRoute: 'Statutory audit', entityScope: 'Guard LLC', periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31') },
    });

    const refused = async (work: Promise<unknown>, message: RegExp) => {
      await assert.rejects(work, (error: unknown) => message.test(String((error as { message?: string })?.message ?? error)));
    };
    const proposal = (overrides: Record<string, unknown> = {}) => ({
      id: randomUUID(), firmId, opportunityId, revision: 1n, status: 'DRAFT', serviceProfileId: 'Statutory audit', scope: 'Guard LLC',
      exclusions: '', deliverables: 'Audit opinion', dependencies: '', fee: '1000', currency: 'QAR',
      periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), preparedByUserId: preparer, createdAt: new Date(), ...overrides,
    });

    // Checks: content, currency, revision, review pairing.
    await refused(db.opportunityProposal.create({ data: proposal({ scope: '  ' }) }), /OpportunityProposal_content_check/);
    await refused(db.opportunityProposal.create({ data: proposal({ currency: 'qar' }) }), /OpportunityProposal_content_check/);
    await refused(db.opportunityProposal.create({ data: proposal({ revision: 0n }) }), /OpportunityProposal_state_check/);
    await refused(db.opportunityProposal.create({ data: proposal({ approvedByUserId: preparer, approvedAt: new Date() }) }), /OpportunityProposal_review_check/);
    await refused(db.opportunityProposal.create({ data: proposal({ status: 'INTERNAL_REVIEW' }) }), /OpportunityProposal_review_check/);

    const first = proposal();
    await db.opportunityProposal.create({ data: first });
    // A draft is repriced; its terms never change.
    await db.opportunityProposal.update({ where: { id: first.id }, data: { fee: '1200' } });
    await refused(db.opportunityProposal.update({ where: { id: first.id }, data: { scope: 'Other' } }), /Proposal terms are immutable/);
    await refused(db.opportunityProposal.update({ where: { id: first.id }, data: { status: 'SENT' } }), /Proposal status moves forward only/);
    await refused(db.opportunityProposal.update({ where: { id: first.id }, data: { approvedByUserId: reviewer, approvedAt: new Date() } }),
      /recorded as it enters internal review/);
    await db.opportunityProposal.update({ where: { id: first.id }, data: { status: 'INTERNAL_REVIEW', approvedByUserId: reviewer, approvedAt: new Date() } });
    await refused(db.opportunityProposal.update({ where: { id: first.id }, data: { fee: '1300' } }), /Only a draft proposal is repriced/);
    await refused(db.opportunityProposal.update({ where: { id: first.id }, data: { approvedByUserId: third } }), /proposal review is recorded once/);
    await refused(db.opportunityProposal.update({ where: { id: first.id }, data: { status: 'DRAFT' } }), /moves forward only/);
    await refused(db.opportunityProposal.delete({ where: { id: first.id } }), /Proposals are retained/);
    await db.opportunityProposal.update({ where: { id: first.id }, data: { status: 'SUPERSEDED' } });
    await refused(db.opportunityProposal.create({ data: proposal({ id: randomUUID(), revision: 1n }) }), /OpportunityProposal_revision_key|Unique constraint/);

    const second = proposal({ revision: 2n, supersedesId: first.id });
    await db.opportunityProposal.create({ data: second });

    const quotation = (overrides: Record<string, unknown> = {}) => ({
      id: randomUUID(), firmId, proposalId: second.id, revision: 1n, currency: 'QAR',
      lines: [{ role: 'Audit Manager', activity: 'General', hours: '10', ratePerHour: '750.000000', amount: '7500.00', rateCardVersionId: randomUUID() }],
      complexityFactor: '1', riskPremiumPercent: '0', discountPercent: '12', nonStandardTerms: false,
      baseAmount: '7500', complexityAmount: '0', riskPremiumAmount: '0', discountAmount: '900', fee: '6600',
      inputHash: 'a'.repeat(64), requiredApprovals: [{ ruleKey: 'DEFAULT:DISCOUNT', role: 'Partner', reason: 'Discount 12% exceeds the default 10% (no rule configured).' }],
      createdByUserId: preparer, createdAt: new Date(), ...overrides,
    });
    await refused(db.quotationVersion.create({ data: quotation({ fee: '6601' }) }), /QuotationVersion_values_check/);
    await refused(db.quotationVersion.create({ data: quotation({ discountPercent: '12.00001', discountAmount: '900.00', fee: '6600' }) }), /QuotationVersion_values_check/);
    await refused(db.quotationVersion.create({ data: quotation({ nonStandardTerms: true }) }), /QuotationVersion_values_check/);
    await refused(db.quotationVersion.create({ data: quotation({ complexityFactor: '3.5' }) }), /QuotationVersion_values_check/);
    await refused(db.quotationVersion.create({ data: quotation({ lines: [] }) }), /QuotationVersion_values_check/);
    await refused(db.quotationVersion.create({ data: quotation({ status: 'APPROVED' }) }), /QuotationVersion_values_check/);

    const version = quotation();
    await db.quotationVersion.create({ data: version });
    await refused(db.quotationVersion.update({ where: { id: version.id }, data: { fee: '6000' } }), /Quotation calculations are immutable/);
    await refused(db.quotationVersion.update({ where: { id: version.id }, data: { validUntil: new Date() } }), /quotation approval is recorded once/);
    await db.quotationVersion.update({ where: { id: version.id }, data: { status: 'PENDING_APPROVAL' } });

    // Approvals: never by the preparer; reasons of 5 to 1000 characters; append-only.
    const approval = (approvedByUserId: string, reason = 'Discount agreed with the Partner') => ({
      id: randomUUID(), firmId, quotationVersionId: version.id, ruleKey: 'DEFAULT:DISCOUNT', requiredRole: 'Partner', approvedByUserId, reason, approvedAt: new Date(),
    });
    await refused(db.quotationApproval.create({ data: approval(preparer) }), /preparer of a quotation cannot approve it/);
    await refused(db.quotationApproval.create({ data: approval(reviewer, 'ok') }), /QuotationApproval_values_check/);
    const granted = approval(reviewer);
    await db.quotationApproval.create({ data: granted });
    await refused(db.quotationApproval.update({ where: { id: granted.id }, data: { reason: 'Changed reason text' } }), /append-only/);
    await refused(db.quotationApproval.delete({ where: { id: granted.id } }), /append-only/);

    const approvedAt = new Date();
    await refused(db.quotationVersion.update({ where: { id: version.id }, data: { status: 'APPROVED' } }), /QuotationVersion_values_check/);
    await db.quotationVersion.update({ where: { id: version.id }, data: { status: 'APPROVED', approvedAt, validUntil: new Date(approvedAt.getTime() + 30 * 86_400_000) } });
    await refused(db.quotationVersion.update({ where: { id: version.id }, data: { validUntil: null } }), /quotation approval is recorded once/);
    await refused(db.quotationVersion.update({ where: { id: version.id }, data: { status: 'PENDING_APPROVAL' } }), /moves forward only/);

    // Revocations: never by the approver; one per approval; append-only.
    const revocation = (revokedByUserId: string) => ({ id: randomUUID(), firmId, quotationApprovalId: granted.id, reason: 'Terms changed after review', revokedByUserId, revokedAt: new Date() });
    await refused(db.quotationApprovalRevocation.create({ data: revocation(reviewer) }), /cannot revoke their own approval/);
    const withdrawn = revocation(third);
    await db.quotationApprovalRevocation.create({ data: withdrawn });
    await refused(db.quotationApprovalRevocation.create({ data: revocation(preparer) }), /QuotationApprovalRevocation_approval_key|Unique constraint/);
    await refused(db.quotationApprovalRevocation.delete({ where: { id: withdrawn.id } }), /append-only/);

    await db.quotationVersion.update({ where: { id: version.id }, data: { status: 'SUPERSEDED' } });
    await refused(db.quotationVersion.delete({ where: { id: version.id } }), /Quotation versions are retained/);
  } finally {
    await disconnect?.();
    await container.stop();
  }
});
