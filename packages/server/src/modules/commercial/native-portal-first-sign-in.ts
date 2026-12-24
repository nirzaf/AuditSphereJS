import { createHash,randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { financeIdentity, portalFinanceSnapshot, type PortalFinanceGrant, requirePortalCsrf } from '../../platform/portal-auth.js';
import { UiError } from '../../platform/ui-errors.js';
import { commercialOnboardingCleared } from './activation-evidence.js';

type Tx = Prisma.TransactionClient;
const deny = () => new UiError(403,'scope.denied','Portal unavailable.');
const unavailable = () => new UiError(409,'gate.blocked','The current local portal terms cannot be accepted.');
const changed = () => new UiError(409,'revision.stale','The portal terms have changed. Refresh and review them again.');
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const request = z.strictObject({acknowledged:z.literal(true),termsDigest:digest,engagementId:z.guid().toLowerCase().optional()});
const empty = z.strictObject({});
const validFirstTermsVersion = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/;

function terms() {
  const version = process.env.NATIVE_PORTAL_TERMS_VERSION;
  const sha = process.env.NATIVE_PORTAL_TERMS_SHA256;
  const text = process.env.NATIVE_PORTAL_TERMS_TEXT;
  if (!version || !validFirstTermsVersion.test(version) || !sha || !digest.safeParse(sha).success ||
      !text || !text.trim().length || Buffer.byteLength(text,'utf8') > 32_768 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|\p{Cs}/u.test(text) ||
      createHash('sha256').update(text,'utf8').digest('hex') !== sha) return null;
  return {version,sha,text};
}

/** The engagement the client works in: `financeIdentity` puts it first. */
function currentGrant(grants:readonly PortalFinanceGrant[]) {
  const [current] = grants;
  if (!current) throw deny();
  return current;
}

/** Terms are accepted for one place on one engagement, its version and the exact text. */
async function acceptance(tx:Tx, grant:PortalFinanceGrant, portalUserId:string, policy:ReturnType<typeof terms>) {
  const receipt = policy && await tx.portalFirstSignInReceipt.findFirst({where:{
    firmId:grant.firmId,clientId:grant.clientId,engagementId:grant.engagementId,membershipId:grant.id,portalUserId,
    identityPath:'UNOBSERVED',observedSignInAt:null,termsVersion:policy.version,
    nativeConsent:{termsDigest:policy.sha,membershipVersion:grant.version},
  },select:{id:true}});
  const rotated = !!await tx.nativePortalPasswordRotation.findUnique({where:{portalUserId},select:{portalUserId:true}});
  return {receipt:receipt?.id ?? null, rotated};
}

export function nativePortalTermsState(token:string, query:unknown) {
  if (!empty.safeParse(query).success) throw new UiError(400,'request.invalid');
  const policy = terms();
  return portalFinanceSnapshot(token, async (tx,grants,session) => {
    const {receipt,rotated} = await acceptance(tx,currentGrant(grants),session.portalUserId,policy);
    const visible = !!policy && rotated;
    return {available:visible && !receipt,completed:!!receipt,
      termsVersion:visible ? policy.version : null, termsDigest:visible ? policy.sha : null,
      termsText:visible ? policy.text : null};
  });
}

export async function nativeAcceptPortalTerms(token:string, csrf:string, body:unknown) {
  const decoded = request.safeParse(body);
  if (!decoded.success) throw new UiError(400,'request.invalid','Explicit acceptance of the current portal terms is required.');
  await requirePortalCsrf(token,csrf);
  const policy = terms();
  if (!policy) throw unavailable();
  if (policy.sha !== decoded.data.termsDigest) throw changed();

  return db.$transaction(async tx=>{
    const first = await financeIdentity(tx,token);
    const g = currentGrant(first.grants);
    // Another window can have switched the portal to a different engagement since this text was shown.
    if ((decoded.data.engagementId ?? g.engagementId) !== g.engagementId) throw changed();
    // Existing portal-package lock order: firm, client, engagement, portal user, membership, session.
    await tx.$queryRaw`SELECT id FROM "Firm" WHERE id=${g.firmId}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "Client" WHERE id=${g.clientId}::uuid AND "firmId"=${g.firmId}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id=${g.engagementId}::uuid AND "firmId"=${g.firmId}::uuid
      AND "clientId"=${g.clientId}::uuid FOR SHARE`;
    // Serialize every terms acceptance for this user, including retries.
    await tx.$queryRaw`SELECT id FROM "PortalUser" WHERE id=${first.session.portalUserId}::uuid FOR UPDATE`;
    const [membership]=await tx.$queryRaw<{active:boolean}[]>`SELECT public.lock_local_portal_terms_membership(
      ${g.firmId}::uuid,${g.clientId}::uuid,${g.engagementId}::uuid,${first.session.portalUserId}::uuid,
      ${g.id}::uuid,${g.version}::integer) AS active`;
    if (!membership?.active) throw deny();
    const csrfDigest = createHash('sha256').update(csrf,'utf8').digest('hex');
    const locked = await tx.$queryRaw<{id:string}[]>`SELECT id FROM "PortalSession" WHERE id=${first.session.id}::uuid
      AND "portalUserId"=${first.session.portalUserId}::uuid AND "csrfHash"=${csrfDigest} AND "revokedAt" IS NULL
      AND "expiresAt">clock_timestamp() AT TIME ZONE 'UTC' AND NOT "mustChangePassword" FOR SHARE`;
    if (locked.length!==1) throw deny();
    const live = await financeIdentity(tx,token);
    const fresh = currentGrant(live.grants);
    if (live.session.id!==first.session.id || live.session.portalUserId!==first.session.portalUserId ||
        fresh.id!==g.id || fresh.version!==g.version || fresh.firmId!==g.firmId || fresh.clientId!==g.clientId ||
        fresh.engagementId!==g.engagementId) throw deny();
    const policyNow = terms();
    if (!policyNow || policyNow.sha!==policy.sha || policyNow.version!==policy.version) throw changed();

    const portalUserId = live.session.portalUserId;
    const state = await acceptance(tx,fresh,portalUserId,policy);
    if (!state.rotated) throw unavailable();
    if (state.receipt) return {value:true as const};
    // Names only the columns the API login may insert: the database sets the identity path and the completion time.
    const receiptId=randomUUID();
    await tx.$executeRaw`
      INSERT INTO "PortalFirstSignInReceipt" (id, "firmId", "clientId", "engagementId", "membershipId", "portalUserId", "termsVersion")
      VALUES (${receiptId}::uuid, ${fresh.firmId}::uuid, ${fresh.clientId}::uuid, ${fresh.engagementId}::uuid, ${fresh.id}::uuid,
        ${portalUserId}::uuid, ${policy.version})`;
    await tx.nativePortalTermsConsent.create({data:{receiptId,portalUserId,portalSessionId:live.session.id,
      membershipVersion:fresh.version,termsDigest:policy.sha}});
    return {value:true as const};
  },{isolationLevel:'ReadCommitted',timeout:15000});
}

export type AcceptedPortalTerms = {grant:PortalFinanceGrant; receipt:string; digest:string};

async function accepted(tx:Tx, grant:PortalFinanceGrant, portalUserId:string):Promise<AcceptedPortalTerms> {
  const policy = terms();
  const {receipt,rotated} = await acceptance(tx,grant,portalUserId,policy);
  if (!policy || !receipt || !rotated) throw deny();
  return {grant,receipt,digest:policy.sha};
}

/** The engagement the client works in, once its terms are accepted. */
export function requireNativePortalTerms(tx:Tx, grants:readonly PortalFinanceGrant[], userId:string) {
  return accepted(tx,currentGrant(grants),userId);
}

/**
 * The same proof for a client contact chosen by staff. It holds for exactly this place on this engagement, whichever
 * engagement that person has open in the portal.
 */
export async function portalContactTerms(tx:Tx, scope:{firmId:string;clientId:string;engagementId:string}, membershipId:string) {
  const {firmId,clientId,engagementId} = scope;
  const live = {revokedAt:null,releasedAt:null,archivedAt:null,advanceClearedAt:{lte:new Date()}};
  const contact = await tx.portalMembership.findFirst({where:{...live,id:membershipId,firmId,clientId,engagementId,
    engagement:{state:{notIn:['COMPLIANCE_COUNTDOWN','ARCHIVED_READ_ONLY']}},portalUser:{active:true,mustChangePassword:false}},
    select:{id:true,version:true,firmId:true,clientId:true,engagementId:true,advanceClearedAt:true,portalUserId:true,
      portalUser:{select:{email:true}}}});
  if (!contact || !await commercialOnboardingCleared(tx,scope)) throw deny();
  const {portalUserId,portalUser,...grant} = contact;
  // A person known to two firms cannot use the portal, so nothing can be shared with them.
  if (await tx.portalMembership.findFirst({where:{...live,portalUserId,firmId:{not:firmId}},select:{id:true}})) throw deny();
  return {...await accepted(tx,grant,portalUserId),portalUserId,name:portalUser.email};
}
