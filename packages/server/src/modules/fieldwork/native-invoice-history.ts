import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { nativeInvoiceAccess, nativeInvoiceReviewAccess } from './native-bookkeeping.js';

type Tx = Prisma.TransactionClient;
const deny = () => new UiError(403, 'scope.denied');
const blocked = () => new UiError(400, 'gate.blocked');
const unsupported = {
  nativeReturnOnly: true, posted: false, issued: false, issueStatus: 'NOT_REQUESTED',
  deliveryState: 'NOT_REQUESTED', hasOpenItem: false, openItemCreated: false,
} as const;

async function authorize(tx: Tx, actor: Actor, clientId: string) {
  await requireStaffSession(tx, actor);
  const [writer, reviewer] = await Promise.all([
    nativeInvoiceAccess(tx, actor, clientId), nativeInvoiceReviewAccess(tx, actor, clientId),
  ]);
  const maker = writer?.maySubmit ? writer : null;
  const access = maker ?? reviewer;
  if (!access) throw deny();
  return { maker: maker?.seat, reviewer: reviewer?.seat, mandateId: access.mandateId, periodId: access.period.id };
}
type Access = Awaited<ReturnType<typeof authorize>>;

async function history<T>(actor: Actor, clientId: string, query: unknown, project: (tx: Tx, access: Access) => Promise<T>) {
  if (!z.strictObject({}).safeParse(query).success) throw new UiError(400, 'request.invalid');
  const view = await db.$transaction(async tx => {
    const access = await authorize(tx, actor, clientId);
    return { access, data: await project(tx, access) };
  }, { isolationLevel: 'RepeatableRead' });
  if (!isDeepStrictEqual(view.access, await authorize(db, actor, clientId))) throw deny();
  return view.data;
}

const money = z.string().regex(/^(0|[1-9]\d{0,12})(\.\d{1,6})?$/);
const saleLines = z.array(z.looseObject({ lineNumber: z.number().int().positive(), description: z.string().min(1),
  accountCode: z.string().min(1), net: money })).min(1).max(100);

export function nativeSalesLifecycle(actor: Actor, clientId: string, invoiceId: string, query: unknown) {
  return history(actor, clientId, query, async (tx, access) => {
    const where = { firmId: actor.firmId, clientId, invoiceId, kind: 'SALES' };
    const latest = await tx.nativeOperationalInvoiceDraft.findFirst({ where: { ...where, periodId: access.periodId },
      select: { id: true, revision: true, actorId: true, periodId: true, currency: true, gross: true, mandateId: true },
      orderBy: { revision: 'desc' } });
    if (!latest) throw deny();
    const own = latest.actorId === actor.userId;
    if (own ? !access.maker : !access.reviewer) throw deny();
    const filed = await tx.nativeOperationalInvoiceSubmission.findFirst({ where,
      orderBy: { draftRevision: 'desc' }, include: { returned: true } });
    if (filed && (filed.actorId !== latest.actorId || filed.draftRevision > latest.revision ||
        !filed.returned && filed.draftId !== latest.id ||
        filed.returned && (filed.returned.actorId === latest.actorId ||
          filed.returned.journalRevision !== filed.journalSubmittedRevision + 1n))) throw blocked();
    const state = !filed || filed.draftRevision < latest.revision ? 'DRAFT' : filed.returned ? 'RETURNED' : 'SUBMITTED';
    if (!own && state === 'DRAFT') throw deny();
    // The lines behind a previously filed submission remain its exact retained
    // lines even when the maker has begun a newer private revision.
    const [evidence] = await tx.$queryRaw<{ verified: boolean; lines: unknown }[]>`
      SELECT (d."snapshotHash"=encode(sha256(convert_to(d.snapshot::text,'UTF8')),'hex')
        AND d.lines=d.snapshot->'lines' AND d.snapshot->>'version'='client-sales-draft-v1'
        AND (${filed?.id ?? null}::uuid IS NULL OR
          s."manifestHash"=encode(sha256(convert_to(s.manifest::text,'UTF8')),'hex')
          AND s.manifest->>'version'='client-sales-submission-v1'
          AND s.manifest->>'draftHash'=d."snapshotHash" AND s.manifest->>'draftId'=d.id::text)) AS verified, d.lines
      FROM "NativeOperationalInvoiceDraft" d LEFT JOIN "NativeOperationalInvoiceSubmission" s
        ON (s."firmId",s."clientId",s.kind,s."invoiceId",s."draftId",s."draftRevision")=
          (d."firmId",d."clientId",d.kind,d."invoiceId",d.id,d.revision) AND s.id=${filed?.id ?? null}::uuid
      WHERE d."firmId"=${actor.firmId}::uuid AND d."clientId"=${clientId}::uuid AND d.kind='SALES'
        AND d."invoiceId"=${invoiceId}::uuid AND d."periodId"=${access.periodId}::uuid
        AND d.id=${filed?.draftId ?? latest.id}::uuid AND d."actorId"=${latest.actorId}::uuid`;
    const lines = saleLines.safeParse(evidence?.lines);
    if (!evidence?.verified || !lines.success || lines.data.some((line,i) => line.lineNumber !== i + 1)) throw blocked();
    const active = !!access.mandateId;
    return { ...unsupported, clientId, invoiceId, draftRevision: latest.revision.toString(), state,
      bookkeepingActive: active, canRevise: active && own && state !== 'SUBMITTED',
      canSubmit: own && state === 'DRAFT' && access.mandateId === latest.mandateId && latest.gross.gt(0),
      canReview: active && !own && state === 'SUBMITTED' && !!access.reviewer,
      submissionId: filed?.id ?? null, journalId: filed?.journalId ?? null, makerId: latest.actorId,
      journalRevision: (filed?.returned?.journalRevision ?? filed?.journalSubmittedRevision)?.toString() ?? null,
      decision: filed?.returned ? 'RETURN' : null, decisionReason: filed?.returned?.reason ?? null,
      manifestHash: filed?.manifestHash ?? null, manifest: filed?.manifest ?? null,
      openAmount: null, dueDate: null, periodId: latest.periodId, currency: latest.currency,
      sourceLines: lines.data.map(l => ({ lineNumber: l.lineNumber, description: l.description,
        accountCode: l.accountCode, amount: l.net })) };
  });
}

type PurchaseSubmission = {
  invoiceId: string; supplierId: string; supplierInvoiceReference: string; voucherReference: string;
  currency: string; gross: string; dueDate: string; receiptDate: string; lateArrival: boolean;
  duplicateWarning: boolean; submissionId: string; journalId: string; makerId: string; verified: boolean;
  decisionReason: string | null; duplicateResolutionReason: string | null;
};

export function nativePurchaseHistory(actor: Actor, clientId: string, query: unknown) {
  return history(actor, clientId, query, async (tx, access) => {
    // One row per submission, never per invoice or per unsubmitted purchase
    // draft. Scope before the 101-row refusal, not after it.
    const rows = await tx.$queryRaw<PurchaseSubmission[]>`
      SELECT s."invoiceId", d."partyId" AS "supplierId", d."sourceReference" AS "supplierInvoiceReference",
        d.reference AS "voucherReference", d.currency, trunc(d.gross,6)::text AS gross,
        to_char(d."dueDate",'YYYY-MM-DD') AS "dueDate", to_char(d."receiptDate",'YYYY-MM-DD') AS "receiptDate",
        d."receiptDate">d."documentDate" AS "lateArrival", (d.snapshot->>'possibleDuplicateCount')::int>0 AS "duplicateWarning",
        s.id AS "submissionId",s."journalId",s."actorId" AS "makerId",r.reason AS "decisionReason",r."duplicateResolutionReason",
        (d."actorId"=s."actorId" AND d."snapshotHash"=encode(sha256(convert_to(d.snapshot::text,'UTF8')),'hex')
          AND s."manifestHash"=encode(sha256(convert_to(s.manifest::text,'UTF8')),'hex')
          AND d.snapshot->>'version'='client-purchase-invoice-v1' AND d.snapshot->>'voucherReference'=d.reference
          AND s.manifest->>'version'='client-purchase-submission-v1' AND s.manifest->>'draftId'=d.id::text
          AND s.manifest->>'draftHash'=d."snapshotHash"
          AND (r.id IS NULL OR r."actorId"<>s."actorId" AND r."journalRevision"=s."journalSubmittedRevision"+1)) AS verified
      FROM "NativeOperationalInvoiceSubmission" s JOIN "NativeOperationalInvoiceDraft" d
        ON (s."firmId",s."clientId",s.kind,s."invoiceId",s."draftId",s."draftRevision")=
           (d."firmId",d."clientId",d.kind,d."invoiceId",d.id,d.revision)
      LEFT JOIN "NativeOperationalInvoiceReturn" r ON
        (s."firmId",s."clientId",s.kind,s.id)=(r."firmId",r."clientId",r.kind,r."submissionId")
      WHERE s."firmId"=${actor.firmId}::uuid AND s."clientId"=${clientId}::uuid AND s.kind='PURCHASE'
        AND d."periodId"=${access.periodId}::uuid AND
         ((${!!access.reviewer}::boolean AND s."actorId"<>${actor.userId}::uuid)
          OR (${!!access.maker}::boolean AND s."actorId"=${actor.userId}::uuid))
      ORDER BY s."createdAt" DESC,s.id ASC LIMIT 101`;
    if (rows.length > 100 || rows.some(row => !row.verified || typeof row.duplicateWarning !== 'boolean')) throw blocked();
    return rows.map(({ verified: _verified, ...row }) => ({
      ...row, ...unsupported, clientId, state: row.decisionReason ? 'RETURNED' : 'SUBMITTED',
      decision: row.decisionReason ? 'RETURN' : null,
    }));
  });
}
