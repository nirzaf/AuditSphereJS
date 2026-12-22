import { z } from 'zod';
import { hasCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import { fieldworkCompletionSnapshot } from '../fieldwork/public.js';
import { latestHoldingNotice, verifiedHoldingNotice } from './holding-letter.js';
import { hasIssuedAuditRelease } from './public.js';

const line = (value: string) => value.replace(/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim();
const date = (value: Date) => value.toISOString().slice(0, 10);

/** Recheck the current scope and notice on download, independently of the page's earlier read. */
export async function managementReviewCopy(actorId: string, engagementId: string, noticeId: string) {
  if (!z.uuid().safeParse(engagementId).success || !z.uuid().safeParse(noticeId).success)
    throw new UiError(400, 'request.invalid');
  return db.$transaction(async tx => {
    const engagement = await tx.engagement.findUnique({
      where: { id: engagementId },
      select: { id: true, firmId: true, clientId: true, state: true, serviceRoute: true, periodStart: true, periodEnd: true,
        client: { select: { name: true, legalName: true, status: true } } },
    });
    if (!engagement) throw new UiError(404, 'not.found');
    const scope = { engagementId: engagement.id, firmId: engagement.firmId, clientId: engagement.clientId };
    const member = await tx.membership.findFirst({
      where: { ...scope, userId: actorId, role: { in: ['REVIEWER', 'APPROVER'] }, user: { active: true } },
      select: { user: { select: { role: true } } },
    });
    if (!member || member.user.role === 'ADMIN' || !await hasCapability(tx, actorId, 'ENGAGEMENT_READ', scope) ||
        !await hasCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope)) throw new UiError(403, 'access.denied');
    const notice = await latestHoldingNotice(tx, scope);
    if (!notice || notice.deliverableId !== noticeId.toLowerCase()) throw new UiError(404, 'not.found');
    const { periodStart, periodEnd, client } = engagement;
    const name = line(client.legalName ?? '') || line(client.name);
    if (!name || !periodStart || !periodEnd || periodStart > periodEnd || client.status === 'ARCHIVED' ||
        engagement.serviceRoute !== 'FinancialStatementAudit' || engagement.state === 'COMPLIANCE_COUNTDOWN' ||
        engagement.state === 'ARCHIVED_READ_ONLY' || await hasIssuedAuditRelease(tx, scope) ||
        await tx.engagementHold.findFirst({ where: { ...scope, releasedAt: null }, select: { id: true } }))
      throw new UiError(409, 'HOLDING_LETTER_UNAVAILABLE');
    const snapshot = await fieldworkCompletionSnapshot(tx, scope);
    if (!verifiedHoldingNotice(engagement.id, notice, snapshot)) throw new UiError(409, 'HOLDING_LETTER_STALE');
    const outstanding = new Set(snapshot.outstandingConfirmationIds);
    const items = snapshot.confirmations.filter(item => outstanding.has(item.caseId));
    if (items.length !== notice.outstandingCount || items.some(item => !line(item.respondent)))
      throw new UiError(409, 'HOLDING_LETTER_INCOMPLETE');
    return [
      'PENDING CONFIRMATIONS | REVIEW COPY',
      'Notice recorded ' + date(notice.issuedAt) + ' UTC',
      '',
      'To the management of ' + name,
      '',
      'Financial statement audit for ' + date(periodStart) + ' to ' + date(periodEnd),
      '',
      'The following third-party confirmations remain outstanding for this audit.',
      'Please direct questions to the audit team. Respondents should reply directly to the auditors.',
      '',
      ...items.map((item, index) => (index + 1) + '. ' + line(item.type) + ' — ' + line(item.respondent)),
      '',
      'The audit team',
      '',
      'Prepared for review only. This copy does not establish dispatch or receipt.',
      '',
    ].join('\r\n');
  }, { isolationLevel: 'RepeatableRead' });
}
