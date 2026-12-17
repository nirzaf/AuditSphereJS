import { createHash,createHmac,timingSafeEqual } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { portalFinanceSnapshot } from '../../platform/portal-auth.js';
import { UiError } from '../../platform/ui-errors.js';

import { requireNativePortalTerms } from './native-portal-first-sign-in.js';

const pageSize = 25;
const bad = () => new UiError(400,'request.invalid','The client activity continuation is invalid.');
const stale = () => new UiError(409,'revision.stale','Client activity changed. Refresh it from the beginning.');
const query = z.strictObject({pageSize:z.string().regex(/^0*25$/).max(10).optional(),cursor:z.string().min(1).max(4096).optional()});
const iso = z.string().regex(/^(?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}0\+00:00$/);
const cursorShape = z.tuple([z.literal(1),iso,iso,z.union([z.literal(8),z.literal(9),z.literal(10)]),z.guid(),z.string().regex(/^[a-f0-9]{64}$/)]);
type Cursor = z.infer<typeof cursorShape>;
type Row = {id:string;rank:8|9|10;at:string;title:string;clientLegalName:string;serviceRoute:string|null;periodStart:string|null;periodEnd:string|null};

function sign(token:string, encoded:string) {
  return createHmac('sha256',token).update('audit.portal.finance-activity.v1\0').update(encoded).digest();
}
function encode(token:string, fields:Cursor) {
  const encoded=Buffer.from(JSON.stringify(fields)).toString('base64url');
  return encoded+sign(token,encoded).toString('base64url');
}
function decode(token:string,raw:string):Cursor {
  const payload=raw.slice(0,-43),signature=raw.slice(-43);
  if (!payload || !signature || !/^[a-zA-Z0-9_-]+$/.test(payload) ||
      !/^[a-zA-Z0-9_-]{43}$/.test(signature)) throw bad();
  const expected=sign(token,payload), sent=Buffer.from(signature,'base64url');
  if (sent.length!==expected.length || sent.toString('base64url')!==signature || !timingSafeEqual(sent,expected)) throw bad();
  try {
    const fields=cursorShape.parse(JSON.parse(Buffer.from(payload,'base64url').toString('utf8')));
    if (fields[2]>fields[1] || encode(token,fields)!==raw) throw bad();
    return fields;
  } catch { throw bad(); }
}

export async function nativePortalActivity(token:string,rawQuery:unknown) {
  const parsed=query.safeParse(rawQuery);
  if (!parsed.success) throw bad();
  const raw=parsed.data.cursor;
  const cursor=raw ? decode(token,raw) : null;
  const read=(fixed?:string)=>portalFinanceSnapshot(token, async (tx,grants,session)=>{
    await requireNativePortalTerms(tx,grants,session.portalUserId);
    const mark=createHash('sha256').update(JSON.stringify([session.id,session.portalUserId,grants])).digest('hex');
    if (cursor && cursor[5]!==mark) throw stale();
    const marks=await tx.$queryRaw<{now:string}[]>`
      SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') || '0+00:00' AS now`;
    const now=iso.parse(marks[0]?.now);
    const watermark=fixed??cursor?.[1]??now;
    if (watermark>now) throw stale();
    const scopes=Prisma.join(grants.map(g=>Prisma.sql`(${g.firmId}::uuid,${g.clientId}::uuid,${g.engagementId}::uuid)`));
    const after=cursor?Prisma.sql`AND (ev.at < ${cursor[2]}::timestamptz OR
      (ev.at = ${cursor[2]}::timestamptz AND (ev.rank,ev.id) > (${cursor[3]}::int,${cursor[4]}::uuid)))`:Prisma.empty;
    const rows=await tx.$queryRaw<Row[]>(Prisma.sql`
      WITH scopes(f,c,g) AS (VALUES ${scopes}), bound AS (
        SELECT DISTINCT i.id,i."firmId",i."billingAccountId",i."invoiceNumber",i.currency,
          i.status,i."postedAt",i."sentAt", e."clientId",e.id AS engagement,
          e."serviceRoute",e."periodStart",e."periodEnd"
        FROM scopes s
        JOIN "Engagement" e ON (e."firmId",e."clientId",e.id)=(s.f,s.c,s.g)
        JOIN "EngagementFeeAgreement" a ON (a."firmId",a."practiceClientId",a."engagementId")=(s.f,s.c,s.g)
        JOIN "OpportunityProposal" p ON (p."firmId",p."practiceClientId",p.id)=(s.f,s.c,a."proposalId")
        JOIN "FeeMilestone" m ON (m."firmId",m."agreementId")=(s.f,a.id) AND m.kind IN ('ADVANCE','BALANCE')
        JOIN "BillingInvoice" i ON (i."firmId",i.id)=(s.f,m."invoiceId") AND i.currency=a.currency
        JOIN "BillingAccount" ba ON (ba."firmId",ba."clientId",ba.id)=(s.f,s.c,i."billingAccountId") AND ba.currency=i.currency
        WHERE (SELECT count(*) FROM "BillingInvoiceLine" l
          JOIN "BillingSourceAllocation" src ON (src."firmId",src."invoiceLineId")=(l."firmId",l.id)
          WHERE (l."firmId",l."invoiceId")=(s.f,i.id))=1
          AND EXISTS(SELECT 1 FROM "BillingInvoiceLine" l
            JOIN "BillingSourceAllocation" src ON (src."firmId",src."invoiceLineId")=(l."firmId",l.id)
            WHERE (l."firmId",l."invoiceId",l."sourceKind",l."sourceId",src."sourceKind",src."sourceId")=
              (s.f,i.id,'FEE_MILESTONE',m.id,'FEE_MILESTONE',m.id))
      ), ev AS (
        SELECT b.id,8 AS rank,b."postedAt" AS at,b."invoiceNumber" AS title,b."firmId",b."clientId",
          b."serviceRoute",b."periodStart",b."periodEnd"
          FROM bound b WHERE b.status IN ('POSTED','SENT') AND b."postedAt" IS NOT NULL
        UNION ALL
        SELECT b.id,9 AS rank,b."sentAt",b."invoiceNumber",b."firmId",b."clientId",b."serviceRoute",b."periodStart",b."periodEnd"
          FROM bound b WHERE b.status='SENT' AND b."sentAt" IS NOT NULL
        UNION ALL
        SELECT DISTINCT r.id,10 AS rank,r."receivedAt",'Payment receipt',r."firmId",b."clientId",NULL::varchar,NULL::date,NULL::date
          FROM bound b
          JOIN "BillingReceiptAllocation" al ON (al."firmId",al."invoiceId")=(b."firmId",b.id)
          JOIN "BillingReceipt" r ON (r."firmId",r."billingAccountId",r.id)=(al."firmId",b."billingAccountId",al."receiptId")
          WHERE r.status='RECORDED' AND r.currency=b.currency AND al."createdAt" <= ${watermark}::timestamptz
      )
      SELECT ev.id,ev.rank,to_char(ev.at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') || '0+00:00' AS at,
        ev.title,coalesce(nullif(btrim(c."legalName"),''),c.name) AS "clientLegalName",ev."serviceRoute",
        to_char(ev."periodStart",'YYYY-MM-DD') AS "periodStart",to_char(ev."periodEnd",'YYYY-MM-DD') AS "periodEnd"
      FROM ev JOIN "Client" c ON (c."firmId",c.id)=(ev."firmId",ev."clientId")
      WHERE ev.at <= ${watermark}::timestamptz ${after}
      ORDER BY ev.at DESC,ev.rank,ev.id LIMIT ${pageSize+1}`);
    const kinds={8:'INVOICE_POSTED',9:'INVOICE_SENT',10:'PAYMENT_RECEIPT'} as const;
    const labels={8:'Invoice posted',9:'Invoice marked sent',10:'Payment receipt date recorded'} as const;
    const hasMore=rows.length>pageSize, last=rows[pageSize-1];
    return {snapshotAtUtc:watermark,pageSize,hasMore,nativeFinanceActivityOnly:true as const,
      items:rows.slice(0,pageSize).map(r=>({key:`${kinds[r.rank]}:${r.id}`,at:r.at,kind:kinds[r.rank],label:labels[r.rank],title:r.title,
        actorLabel:null,targetKind:r.rank===10?'payment-receipt':'invoice',targetId:r.id,
        context:{clientLegalName:r.clientLegalName,serviceRoute:r.serviceRoute,periodStart:r.periodStart,periodEnd:r.periodEnd}})),
      nextCursor:hasMore&&last?encode(token,[1,watermark,last.at,last.rank,last.id,mark]):null,
    };
  });
  const first=await read();
  const current=await read(first.snapshotAtUtc);
  if (!isDeepStrictEqual(first,current)) throw stale();
  return current;
}
