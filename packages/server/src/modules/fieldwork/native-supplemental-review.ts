import { procedureReviewQueue } from './procedure-review-queue.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { planningCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { blocked, completionAuthority, denied, stale, type CompletionActor as Actor,
  type CompletionAuthority as Context, type CompletionTx as Tx } from './completion-authority.js';
import { identifier, parse } from './manual-audit-access.js';
import { supplementalPlanning } from './manual-result-planning.js';

const noteBody = z.object({ reference:z.string().min(1).max(500),observation:z.string().min(1).max(4000) }).strict();
const instant = z.iso.datetime({ offset:true }).refine(t =>
  /T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-](?:0[0-9]|1[0-3]):[0-5][0-9]|[+-]14:00)$/.test(t));
const inboxQuery = z.strictObject({
  afterSubmittedAt: instant.optional(), afterResultId: identifier.optional(),
  pageSize:z.preprocess(x=>typeof x==='string' && /^[1-9][0-9]{0,2}$/.test(x) ? Number(x) : x,
    z.number().int().min(1).max(100).default(50)),
}).refine(q=>!!q.afterSubmittedAt===!!q.afterResultId);
const reviewStages = new Set(['PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION','MANAGERIAL_REVIEW']);
const stamp = (x: Date) => x.toISOString();

type Planning = NonNullable<Awaited<ReturnType<typeof supplementalPlanning>>>;
type Allowed = { ctx:Context; planning:Planning };
type Candidate = { firmId:string; clientId:string; engagementId:string };

async function exactAuthority(tx:Tx, actor:Actor, g:string) {
  const ctx=await completionAuthority(tx,actor,g);
  if (ctx.staffRole==='PREPARER' || !ctx.prepare || !ctx.review ||
      !await planningCapability(tx,actor.userId,'NATIVE_MANUAL_RESULT_REVIEW',ctx.scope)) throw denied();
  if (ctx.obstacle || !reviewStages.has(ctx.stage)) throw blocked();
  return ctx;
}

async function firmInbox(tx:Tx, actor:Actor) {
  if (!actor.staff) throw denied();
  await requireStaffSession(tx,actor);
  const user=await tx.user.findUnique({where:{id:actor.userId},select:{active:true,role:true}});
  const now=new Date();
  if (!user?.active || !['REVIEWER','APPROVER'].includes(user.role) || !await tx.roleGrant.findFirst({
    where:{firmId:actor.firmId,userId:actor.userId,clientId:null,engagementId:null,capability:'NATIVE_PROCEDURE_INBOX',
      grantedAt:{lte:now},revokedAt:null,OR:[{expiresAt:null},{expiresAt:{gt:now}}]},select:{id:true},
  })) throw denied();
}

// The candidate scope scan reads role/member metadata only, not workpaper records. Completion
// authority and the approved planning replay run inside that same read snapshot before any record scan.
async function allowedInbox(tx:Tx,actor:Actor):Promise<Allowed[]> {
  await firmInbox(tx,actor);
  const now=new Date();
  const memberships=await tx.$queryRaw<Candidate[]>`
    SELECT m."firmId",m."clientId",m."engagementId"
    FROM "Membership" m JOIN "Engagement" e ON (e."firmId",e."clientId",e.id)=(m."firmId",m."clientId",m."engagementId")
    WHERE (m."firmId",m."userId")=(${actor.firmId}::uuid,${actor.userId}::uuid) AND m.role IN ('REVIEWER','APPROVER')
      AND e."serviceRoute"='FinancialStatementAudit'
      AND NOT EXISTS (
        SELECT FROM unnest(ARRAY['ENGAGEMENT_READ','FIELDWORK_WRITE','REVIEW_RESOLVE','NATIVE_MANUAL_RESULT_REVIEW']) power(cap)
        WHERE NOT EXISTS(SELECT FROM "RoleGrant" h WHERE (h."firmId",h."userId",h.capability)=(m."firmId",m."userId",power.cap)
          AND (h."clientId"=m."clientId" OR (h."clientId" IS NULL AND h."engagementId" IS NULL))
          AND (h."engagementId" IS NULL OR h."engagementId"=m."engagementId")
          AND h."grantedAt"<=${now} AND h."revokedAt" IS NULL AND (h."expiresAt" IS NULL OR h."expiresAt">${now})))
    ORDER BY m."engagementId" LIMIT 101`;
  if (memberships.length>100) throw blocked('The native review inbox exceeds its bounded scope.');
  const result:Allowed[]=[];
  for (const m of memberships) {
    try {
      const ctx=await exactAuthority(tx,actor,m.engagementId);
      if (ctx.scope.firmId!==m.firmId || ctx.scope.clientId!==m.clientId) throw denied();
      const planning=await supplementalPlanning(tx,ctx);
      if (planning) result.push({ctx,planning});
    } catch (err) {
      // Historical, unavailable and unactivated cohorts are not advertised by this bounded native inbox.
      if (!(err instanceof UiError) || ![403,409].includes(err.getStatus())) throw err;
    }
  }
  return result;
}

const level = (alias: 'gr' | 'gp') => {
  // The alias is not passed as SQL text by a caller. These are fixed CASE expressions
  // rather than casts or user-provided identifiers.
  return alias==='gr' ? Prisma.sql`CASE gr.grade WHEN 'ENGAGEMENT_PARTNER' THEN 4 WHEN 'AUDIT_MANAGER' THEN 3
    WHEN 'AUDIT_SUPERVISOR' THEN 2 WHEN 'AUDIT_SENIOR' THEN 2 WHEN 'AUDIT_ASSOCIATE' THEN 1 WHEN 'AUDIT_JUNIOR' THEN 1 ELSE 0 END`
    : Prisma.sql`CASE gp.grade WHEN 'ENGAGEMENT_PARTNER' THEN 4 WHEN 'AUDIT_MANAGER' THEN 3
    WHEN 'AUDIT_SUPERVISOR' THEN 2 WHEN 'AUDIT_SENIOR' THEN 2 WHEN 'AUDIT_ASSOCIATE' THEN 1 WHEN 'AUDIT_JUNIOR' THEN 1 ELSE 0 END`;
};

type Row = {
  resultId:string; procedureId:string; engagementId:string; clientName:string;
  serviceRoute:string; periodStart:string; periodEnd:string; sourceProcedureId:string; procedureTitle:string;
  preparedByDisplayName:string|null; submittedAt:string; actorUserId:string; workpaperId:string;
  workPerformed:string; conclusion:string; manualEvidence:unknown; evidenceDigest:string; sourceCommandId:string;
  applicabilityId:string; publicationId:string; activationId:string;
};
type Page = z.infer<typeof inboxQuery>;

async function rows(tx:Tx,actor:Actor,allowed:Allowed[],query:Page,procedureId?:string):Promise<Row[]> {
  if (!allowed.length) return [];
  const cohorts=allowed.map(({ctx,planning})=>Prisma.sql`(${ctx.scope.firmId}::uuid,${ctx.scope.clientId}::uuid,
    ${ctx.scope.engagementId}::uuid,${ctx.activationId}::uuid,${ctx.engagementVersion}::integer,
    ${String(ctx.inputGeneration)}::bigint,${JSON.stringify(planning)}::jsonb)`);
  const date=new Date().toISOString().slice(0,10);
  const cursor=query.afterSubmittedAt ? Prisma.sql`AND (w."submittedAt",r.id)<(${query.afterSubmittedAt}::timestamptz,${query.afterResultId}::uuid)` : Prisma.empty;
  const specific=procedureId ? Prisma.sql`AND d.id=${procedureId}::uuid` : Prisma.empty;
  return tx.$queryRaw<Row[]>`
    WITH authorized(firm,client,engagement,activation,version,generation,planning) AS (VALUES ${Prisma.join(cohorts)})
    SELECT r.id AS "resultId",d.id AS "procedureId",r."engagementId",client.name AS "clientName",
      en."serviceRoute",en."periodStart"::date::text AS "periodStart",en."periodEnd"::date::text AS "periodEnd",
      d.code AS "sourceProcedureId",d.title AS "procedureTitle",staff."displayName" AS "preparedByDisplayName",
      to_char(w."submittedAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "submittedAt",
      r."actorUserId",w.id AS "workpaperId",r."workPerformed",r.conclusion,r."manualEvidence",r."evidenceDigest",
      r."sourceCommandId",r."applicabilityId",r."publicationId",a.activation AS "activationId"
    FROM authorized a JOIN "NativeManualProcedureDefinition" d
      ON (d."firmId",d."clientId",d."engagementId",d."activationId",d."engagementVersion",d."inputGeneration")=
         (a.firm,a.client,a.engagement,a.activation,a.version,a.generation)
    JOIN "NativeManualProcedureResult" r ON (r."firmId",r."clientId",r."engagementId",r."definitionId",r."contentHash")=
        (a.firm,a.client,a.engagement,d.id,d."contentHash") AND r."previewJson"->'planningBasis'=a.planning
    JOIN "NativeSupplementalProcedureCommand" c ON (c."firmId",c."clientId",c."engagementId",c."definitionId",c.id,c."resultId",c.action)=
        (a.firm,a.client,a.engagement,d.id,r."sourceCommandId",r.id,'SUBMIT_RESULT')
    JOIN "NativeSupplementalWorkpaper" w ON (w."firmId",w."clientId",w."engagementId",w."definitionId",w."submissionCommandId",w.id,w."resultId")=
        (a.firm,a.client,a.engagement,d.id,c.id,c."workpaperId",r.id)
    JOIN "NativeManualProcedureDecision" ap ON (ap."firmId",ap."clientId",ap."engagementId",ap."definitionId",ap.id,ap."publicationId",ap.kind)=
        (a.firm,a.client,a.engagement,d.id,r."applicabilityId",r."publicationId",'APPLICABLE')
     AND (ap."activationId",ap."engagementVersion",ap."inputGeneration",ap."contentHash")=(a.activation,a.version,a.generation,d."contentHash")
    JOIN "NativeManualProcedureDecision" pub ON (pub."firmId",pub."clientId",pub."engagementId",pub."definitionId",pub.id,pub.kind)=
        (a.firm,a.client,a.engagement,d.id,r."publicationId",'PUBLISH')
     AND (pub."activationId",pub."engagementVersion",pub."inputGeneration",pub."contentHash")=(a.activation,a.version,a.generation,d."contentHash")
    JOIN "Client" client ON (client."firmId",client.id)=(a.firm,a.client)
    JOIN "Engagement" en ON (en."firmId",en."clientId",en.id)=(a.firm,a.client,a.engagement)
    JOIN "User" staff ON staff.id=r."actorUserId" AND staff.active AND staff.role='PREPARER'
    JOIN "Membership" member ON (member."firmId",member."clientId",member."engagementId",member."userId",member.role)=
        (a.firm,a.client,a.engagement,staff.id,'PREPARER')
    JOIN LATERAL (
      SELECT min(x.grade) AS grade FROM "PracticeStaffGradeAssignment" x
      WHERE (x."firmId",x."userId")=(a.firm,${actor.userId}::uuid) AND x."effectiveFrom"<=${date}::date
        AND (x."effectiveTo" IS NULL OR x."effectiveTo">${date}::date)
      HAVING count(*)=1
    ) gr ON true
    JOIN LATERAL (
      SELECT min(x.grade) AS grade FROM "PracticeStaffGradeAssignment" x
      WHERE (x."firmId",x."userId")=(a.firm,r."actorUserId") AND x."effectiveFrom"<=${date}::date
        AND (x."effectiveTo" IS NULL OR x."effectiveTo">${date}::date)
      HAVING count(*)=1
    ) gp ON true
    WHERE r."actorUserId"<>${actor.userId}::uuid AND ${level('gp')}>0 AND ${level('gr')}>${level('gp')}
      AND d."actorUserId" NOT IN (ap."actorUserId",pub."actorUserId")
      AND w."evidenceDigest"=r."evidenceDigest" AND w."resultRevision"=1 AND w.status='SUBMITTED_SNAPSHOT'
      AND NOT EXISTS(SELECT FROM "NativeManualProcedureResultReview" v WHERE (v."firmId",v."clientId",v."engagementId",v."resultId")=
        (a.firm,a.client,a.engagement,r.id))
      ${cursor} ${specific}
    ORDER BY w."submittedAt" DESC,r.id DESC LIMIT ${query.pageSize+1}`;
}

async function stable<T>(load:(tx:Tx)=>Promise<T>) {
  const original=await db.$transaction(load,{isolationLevel:'RepeatableRead',timeout:20000});
  const fresh=await db.$transaction(load,{isolationLevel:'RepeatableRead',timeout:20000});
  if (dotnetJsonHash(original)!==dotnetJsonHash(fresh)) throw stale();
  return original;
}

export function nativeSupplementalReviewInbox(actor:Actor, rawQuery:unknown) {
  const q=inboxQuery.safeParse(rawQuery);
  if(!q.success) throw new UiError(400,'workflow.review-inbox-invalid','Choose a page size from 1 to 100 and provide both review cursor values together.');
  return stable(async tx=>{
    const scope=await allowedInbox(tx,actor);
    const records=await rows(tx,actor,scope,q.data);
    const hasMore=records.length>q.data.pageSize;
    const reviews=records.slice(0,q.data.pageSize).map(r=>({
      resultId:r.resultId,procedureId:r.procedureId,engagementId:r.engagementId,
      clientName:r.clientName,serviceRoute:r.serviceRoute,engagementPeriod:r.periodStart+' – '+r.periodEnd,
      sourceProcedureId:r.sourceProcedureId,procedureTitle:r.procedureTitle,revision:1,
      preparedByDisplayName:r.preparedByDisplayName?.trim() || 'Staff member',submittedAt:r.submittedAt,
    }));
    const last=reviews.at(-1);
    return {reviews,hasMore,nextCursor:hasMore&&last?{submittedAt:last.submittedAt,resultId:last.resultId}:null,nativeSupplementalOnly:true};
  });
}

type Note = { id:string; field:string; excerpt:string; startOffset:number; body:string; actorUserId:string; authorName:string|null; createdAt:Date };
type Event = { id:string; noteId:string; kind:string; body:string; createdAt:Date };
type Physical = { linkId:string; itemId:string; fileIndex:string; boxReference:string; description:string; currentLocation:string; linkedAt:Date };

export function nativeSupplementalProcedureReview(actor:Actor,rawId:string,rawQuery:unknown) {
  const id=parse(identifier,rawId);
  parse(z.strictObject({}),rawQuery);
  return stable(async tx=>{
    // This locator returns only candidate scope metadata; no workpaper or procedure content is selected
    // until the exact scoped reviewing seat, FIELDWORK_WRITE, ENGAGEMENT_READ and REVIEW_RESOLVE check.
    const [location]=await tx.$queryRaw<Candidate[]>`
      SELECT d."firmId",d."clientId",d."engagementId" FROM "NativeManualProcedureDefinition" d
      JOIN "Membership" m ON (m."firmId",m."clientId",m."engagementId",m."userId")=
       (d."firmId",d."clientId",d."engagementId",${actor.userId}::uuid) AND m.role IN ('REVIEWER','APPROVER')
      WHERE (d."firmId",d.id)=(${actor.firmId}::uuid,${id}::uuid)`;
    if (!location) throw denied();
    const ctx=await exactAuthority(tx,actor,location.engagementId);
    if (ctx.scope.clientId!==location.clientId || ctx.scope.firmId!==location.firmId) throw denied();
    const planning=await supplementalPlanning(tx,ctx);
    if (!planning) throw blocked('Approved planning is required to review this workpaper.');
    const [r]=await rows(tx,actor,[{ctx,planning}],{pageSize:1},id);
    if (!r) throw blocked('There is no eligible current submitted supplemental workpaper.');
    const {firmId,clientId,engagementId}=ctx.scope;
    const notes=await tx.$queryRaw<Note[]>`
      SELECT n.id,n.field,n.excerpt,n."startOffset",n.body,n."actorUserId",staff."displayName" AS "authorName",n."createdAt"
      FROM "NativeManualResultNote" n JOIN "User" staff ON staff.id=n."actorUserId"
      WHERE (n."firmId",n."clientId",n."engagementId",n."resultId",n."resultRevision")=
       (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${r.resultId}::uuid,1)
      ORDER BY n."createdAt",n.id LIMIT 51`;
    if(notes.length>50) throw blocked('The retained note history exceeds this view.');
    const events=notes.length ? await tx.$queryRaw<Event[]>`
      SELECT x.id,x."noteId",x.kind,x.body,x."createdAt" FROM "NativeManualResultNoteEvent" x
      WHERE (x."firmId",x."clientId",x."engagementId",x."resultId")=
        (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${r.resultId}::uuid)
       AND x."noteId" IN (${Prisma.join(notes.map(n=>Prisma.sql`${n.id}::uuid`))})
      ORDER BY x."noteId",x.ordinal LIMIT 5001` : [];
    if(events.length>5000) throw blocked('The retained note history exceeds this view.');
    const physicalAssociationsAvailable=await planningCapability(tx,actor.userId,'NATIVE_PHYSICAL_CUSTODY',ctx.scope) &&
      await planningCapability(tx,actor.userId,'NATIVE_MANUAL_PROCEDURE_PUBLISH',ctx.scope);
    const physical=physicalAssociationsAvailable ? await tx.$queryRaw<Physical[]>`
      SELECT l.id AS "linkId",i.id AS "itemId",i."fileIndex",i."boxReference",i.description,m."toLocation" AS "currentLocation",l."createdAt" AS "linkedAt"
      FROM "NativePhysicalProcedureLink" l JOIN "NativePhysicalItem" i
       ON (i."firmId",i."clientId",i."engagementId",i.id,i."activationId")=(l."firmId",l."clientId",l."engagementId",l."itemId",l."activationId")
      JOIN LATERAL (SELECT y."toLocation" FROM "NativePhysicalMovement" y
       WHERE (y."firmId",y."clientId",y."engagementId",y."itemId",y."activationId")=(l."firmId",l."clientId",l."engagementId",i.id,l."activationId")
       ORDER BY y.revision DESC LIMIT 1) m ON true
      WHERE (l."firmId",l."clientId",l."engagementId",l."definitionId",l."activationId",l."publicationId",l."applicabilityId")=
       (${firmId}::uuid,${clientId}::uuid,${engagementId}::uuid,${id}::uuid,${r.activationId}::uuid,${r.publicationId}::uuid,${r.applicabilityId}::uuid)
      ORDER BY l."createdAt",l.id LIMIT 1001` : [];
    if(physical.length>1000) throw blocked('The physical association register exceeds this view.');
    const entries=z.array(noteBody).min(1).max(50).safeParse(r.manualEvidence);
    if(!entries.success) throw blocked('The retained manual evidence is unavailable.');
    const submittedEvidenceJson=JSON.stringify({version:1,selections:entries.data.map(e=>({kind:'MANUAL_REFERENCE',
      manualReference:e.reference,observation:e.observation,recordedByUserId:r.actorUserId,recordedAt:r.submittedAt})),legacyReferences:[]});
    if(Buffer.byteLength(submittedEvidenceJson)>50_000) throw blocked('The retained evidence exceeds the compatible review view.');
    const stats=new Map<string,Event[]>();
    for(const e of events) {
      const thread=stats.get(e.noteId)??[];
      if (thread.length>=100) throw blocked('The retained note thread exceeds this view.');
      thread.push(e);
      stats.set(e.noteId,thread);
    }
    const result={
      procedureId:id,
      currentResult:{id:r.resultId,revision:1,workPerformed:r.workPerformed,conclusion:r.conclusion,
        submittedEvidenceJson,evidenceDigest:createHash('sha256').update(submittedEvidenceJson).digest('hex'),
        evidenceReferencesJson:JSON.stringify(entries.data.map(e=>e.reference)),nativeEvidenceDigest:r.evidenceDigest,workpaperId:r.workpaperId},
      notes:notes.map(n=>{
        const thread=stats.get(n.id)??[];
        return {noteId:n.id,resultRevision:1,field:n.field,excerpt:n.excerpt,startOffset:n.startOffset,body:n.body,
          authorName:n.authorName?.trim() || 'Reviewer',createdAt:stamp(n.createdAt),open:!thread.some(x=>x.kind==='RESOLVED'),
          events:thread.map(e=>({id:e.id,kind:e.kind,body:e.body,createdAt:stamp(e.createdAt)}))};
      }),
      evidence:[],
      physicalEvidence:physical.map(x=>({...x,linkedAt:stamp(x.linkedAt)})),
      nativeSupplementalOnly:true,storedEvidenceAvailable:false,physicalAssociationsOnly:true,physicalAssociationsAvailable,
    };
    if(Buffer.byteLength(JSON.stringify(result))>800_000) throw blocked('The complete retained review exceeds the response bound.');
    return result;
  });
}

export const procedureReviews = (actor: StaffSessionActor, query: unknown) =>
  db.$transaction(tx => procedureReviewQueue(tx, actor, query), { isolationLevel: 'RepeatableRead' });
