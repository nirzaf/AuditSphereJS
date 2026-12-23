import { createHash,randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { financeIdentity, portalFinanceSnapshot, type PortalFinanceGrant, requirePortalCsrf } from '../../platform/portal-auth.js';
import { UiError } from '../../platform/ui-errors.js';

type Tx = Prisma.TransactionClient;
const deny = () => new UiError(403,'scope.denied','Portal unavailable.');
const unavailable = () => new UiError(409,'gate.blocked','The current local portal terms cannot be accepted.');
const changed = () => new UiError(409,'revision.stale','The portal terms have changed. Refresh and review them again.');
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const request = z.strictObject({acknowledged:z.literal(true),termsDigest:digest});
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

function currentGrant(grants:readonly PortalFinanceGrant[]) {
  // No firm switcher or arbitrary client membership selection. Terms are unique per firm/user.
  if (grants.length !== 1) throw deny();
  const [g] = grants;
  if (!g || !g.advanceClearedAt || g.advanceClearedAt > new Date()) throw deny();
  return g;
}

async function consentState(tx:Tx, g:PortalFinanceGrant, portalUserId:string, policy:ReturnType<typeof terms>) {
  const where = {firmId_portalUserId:{firmId:g.firmId,portalUserId}};
  const saved = await tx.portalFirstSignInReceipt.findUnique({where,select:{
    id:true, termsVersion:true, identityPath:true, clientId:true, engagementId:true,membershipId:true,
    nativeConsent:{select:{termsDigest:true,membershipVersion:true}},
  }});
  const same = !!policy && saved?.identityPath === 'UNOBSERVED' &&
    saved.clientId === g.clientId && saved.engagementId === g.engagementId && saved.membershipId === g.id &&
    saved.termsVersion === policy.version && saved.nativeConsent?.termsDigest === policy.sha && saved.nativeConsent.membershipVersion === g.version;
  const rotated = !!await tx.nativePortalPasswordRotation.findUnique({where:{portalUserId},select:{portalUserId:true}});
  return {saved, same, rotated};
}

export function nativePortalTermsState(token:string, query:unknown) {
  if (!empty.safeParse(query).success) throw new UiError(400,'request.invalid');
  const policy = terms();
  return portalFinanceSnapshot(token, async (tx,grants,session) => {
    const g = currentGrant(grants);
    const state = await consentState(tx,g,session.portalUserId,policy);
    const visible = !!policy && state.rotated && (!state.saved || state.same);
    return {available:visible && !state.same,completed:state.same,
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
    const state = await consentState(tx,fresh,portalUserId,policy);
    if (!state.rotated) throw unavailable();
    if (state.saved) {
      if (!state.same) throw unavailable();
      return {value:true as const};
    }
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

export async function requireNativePortalTerms(tx:Tx, grants:readonly PortalFinanceGrant[], userId:string) {
  const current = await consentState(tx,currentGrant(grants),userId,terms());
  if (!current.same || !current.rotated) throw deny();
}
