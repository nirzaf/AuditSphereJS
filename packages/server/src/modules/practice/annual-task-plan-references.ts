import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';

type Reader = Prisma.TransactionClient | typeof db;
type ScopedSource = { firmId: string; clientId: string; engagementId: string };
export type AnnualTemplateReference = { templateId: string; revisionId: string; version: number; name: string; contentDigest: string };

const legitimatePlans = (scope: ScopedSource) => Prisma.sql`
  p."firmId" = ${scope.firmId}::uuid AND p."clientId" = ${scope.clientId}::uuid AND p."engagementId" = ${scope.engagementId}::uuid
  AND NOT EXISTS (
    SELECT 1 FROM "NativeSimulatedConditionalTaskPlan" s
    WHERE s."firmId" = p."firmId" AND s."clientId" = p."clientId" AND s."engagementId" = p."engagementId" AND s."receiptId" = p.id
  )`;

/** Current published revisions of previously applied templates, not the historical revision that was applied. */
async function currentAnnualTemplates(reader: Reader, scope: ScopedSource, serviceRoute: string, revisionId?: string) {
  const selection = revisionId === undefined ? Prisma.empty : Prisma.sql`AND r.id = ${revisionId}::uuid`;
  return reader.$queryRaw<AnnualTemplateReference[]>`
    SELECT t.id AS "templateId", r.id AS "revisionId", r.version, r.name, r."contentDigest"
    FROM "WorkflowTemplate" t
    JOIN "WorkflowTemplateRevision" r ON r."firmId" = t."firmId" AND r."templateId" = t.id
    WHERE t."firmId" = ${scope.firmId}::uuid AND t."archivedAt" IS NULL
      AND r.status = 'PUBLISHED' AND r."serviceRoute" = ${serviceRoute} ${selection}
      AND EXISTS (
        SELECT 1 FROM "WorkflowTaskPlanReceipt" p
        WHERE ${legitimatePlans(scope)} AND p."templateId" = t.id
      )
    ORDER BY r.id LIMIT 3`;
}

/** A single snapshot of historical discovery hints. Simulated plans never supply annual references. */
export async function annualTaskPlanReferences(scope: ScopedSource, serviceRoute: string) {
  return db.$transaction(async tx => {
    const templates = await currentAnnualTemplates(tx, scope, serviceRoute);
    const rows = await tx.$queryRaw<{ date: Date }[]>`
      SELECT DISTINCT p."scheduleBasisDate" AS date FROM "WorkflowTaskPlanReceipt" p
      WHERE ${legitimatePlans(scope)} AND p."scheduleBasisDate" IS NOT NULL
      ORDER BY date DESC LIMIT 3`;
    return { templates, dates: rows.map(row => row.date) };
  }, { isolationLevel: 'RepeatableRead' });
}

/** Publication and archive write-lock this root before they can change any revision. */
export async function lockAnnualTemplateRoot(reader: Reader, firmId: string, revisionId: string) {
  const rows = await reader.$queryRaw<{ id: string }[]>`
    SELECT t.id FROM "WorkflowTemplate" t WHERE t."firmId" = ${firmId}::uuid
      AND t.id = (SELECT r."templateId" FROM "WorkflowTemplateRevision" r WHERE r."firmId" = ${firmId}::uuid AND r.id = ${revisionId}::uuid)
    FOR SHARE`;
  return rows.length === 1;
}

export async function isCurrentAnnualTemplate(reader: Reader, scope: ScopedSource, serviceRoute: string, revisionId: string) {
  return (await currentAnnualTemplates(reader, scope, serviceRoute, revisionId)).length === 1;
}
