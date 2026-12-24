// What the firm still has to fill in before the first live engagement (D33, docs/parity D-P81).
import { Inject, Injectable } from '@nestjs/common';
import { firmAdministrator } from '../../platform/authorization.js';
import { CLOCK } from '../../platform/clock.js';
import type { Clock } from '../../platform/clock.js';
import { DATABASE } from '../../platform/data.module.js';
import type { Database } from '../../platform/data.module.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { firmPartnerAuthority } from '../../platform/ui-scope.js';
import { currentPortalTerms } from './portal-terms.js';

@Injectable()
export class FirmSetupService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Only whether each item is there. The screens that hold the items keep their own access rules. */
  async read(actor: StaffSessionActor) {
    const { firmId } = actor, now = this.clock.now();
    return this.database.$transaction(async tx => {
      if (!await firmPartnerAuthority(actor, true, now, tx) && !await firmAdministrator(actor, tx))
        throw new UiError(403, 'scope.denied', 'Only firm-wide Partners and administrators read the firm setup.');
      const people = async (role: string, capability?: string) => (await tx.roleGrant.findMany({
        where: { firmId, ...(capability && { capability }), clientId: null, engagementId: null, grantedAt: { lte: now }, revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }], user: { active: true, role } },
        distinct: ['userId'], select: { userId: true }, take: 2 })).length;
      const signerPartners = await tx.reportSigner.findMany({ where: { firmId, endedAt: null, confirmedAt: { not: null }, certificate: { not: null }, notAfter: { gt: now } }, select: { id: true }, take: 1 });
      const items: [string, boolean][] = [
        ['LETTERHEAD', await tx.firmCommercialProfile.count({ where: { firmId } }) > 0],
        ['PRICING', await tx.firmPricingPolicy.count({ where: { firmId, status: 'APPROVED' } }) > 0],
        ['DATA_PLACE', await tx.clientDataPlace.count({ where: { firmId } }) > 0],
        ['PORTAL_TERMS', await currentPortalTerms(tx, firmId) !== null],
        ['STAFF_GRADES', await tx.practiceStaffGradeAssignment.count({ where: { firmId, grade: 'ENGAGEMENT_PARTNER', effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }], user: { active: true, role: 'APPROVER' } } }) > 0],
        ['STATEMENT_LINES', await tx.taxonomyVersion.count({ where: { firmId, status: 'APPROVED' } }) > 0],
        ['QUALITY_PARTNER', await people('APPROVER', 'EQR_DECIDE') > 0],
        ['SECOND_PARTNER', await people('APPROVER', 'COMMERCIAL_MANAGE') > 1],
        ['SECOND_ADMINISTRATOR', await people('ADMIN') > 1],
        ['CERTIFICATE_AUTHORITY', await tx.reportCertificateAuthority.count({ where: { firmId, endedAt: null, notAfter: { gt: now } } }) > 0],
        ['REPORT_SIGNER', signerPartners.length > 0],
        ['FINANCE_PROFILE', await tx.firmFinanceProfile.count({ where: { firmId, approved: true } }) > 0],
        ['INVOICE_SETTINGS', await tx.firmInvoicePolicy.count({ where: { firmId, confirmedAt: { not: null } } }) > 0],
        ['MICROSOFT_365', await tx.m365ConnectionRevision.count({ where: { firmId, state: 'ACTIVE' } }) > 0],
        ['EMAIL', process.env.NOTIFICATION_PROVIDER === 'graph'],
      ];
      return { items: items.map(([code, done]) => ({ code, done })) };
    }, { isolationLevel: 'RepeatableRead' });
  }
}
