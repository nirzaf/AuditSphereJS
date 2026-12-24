import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { portalFinanceSnapshot, portalReleasedBundleSnapshot } from '../../platform/portal-auth.js';
import { UiError } from '../../platform/ui-errors.js';
import { nativePbcDelegatedSummaries, nativeSharedPbcPortalWorkspace } from '../practice/public.js';
import { auditBundleSelection, buildAuditBundleZip } from './audit-bundle-archive.js';
import { clientPackageWorkspace } from './portal-package.js';

const pageNumber = z.string().regex(/^(0|[1-9][0-9]{0,4})$/).transform(Number).refine(v => v <= 10_000);
const pageSize = z.enum(['10', '25', '50']).transform(Number);
const paging = z.strictObject({
  page: pageNumber.optional(), pageSize: pageSize.optional(),
  packagePage: pageNumber.optional(), packagePageSize: pageSize.optional(),
});

const day = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;
const engagementNames = { id: true, serviceRoute: true, periodStart: true, periodEnd: true, client: { select: { name: true, legalName: true } } } satisfies Prisma.EngagementSelect;
const named = ({ id, serviceRoute, periodStart, periodEnd, client }: Prisma.EngagementGetPayload<{ select: typeof engagementNames }>) => ({
  id, clientName: client.legalName?.trim() || client.name, serviceRoute, periodStart: day(periodStart), periodEnd: day(periodEnd),
});
const person = (firmId: string, session: { portalUserId: string; createdAt: Date }) => ({
  userId: session.portalUserId, firmId, staff: false, nativePortalAccount: true,
  generation: String(session.createdAt.getTime()), microsoftAccount: false,
});

/**
 * Who is signed in, the engagements open to them and the one the portal shows. After the release of the last one, the
 * portal has no engagement to show and still opens for the released documents.
 */
export async function portalClientSession(token: string) {
  const working = await portalFinanceSnapshot(token, async (tx, grants, session) => {
    const [shown] = grants;
    if (!shown) return null;
    const engagements = await tx.engagement.findMany({
      where: { firmId: shown.firmId, id: { in: grants.map(grant => grant.engagementId) } },
      select: engagementNames, orderBy: [{ periodEnd: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
    });
    return { ...person(shown.firmId, session), engagementId: shown.engagementId, engagements: engagements.map(named) };
  });
  return working ?? portalReleasedBundleSnapshot(token, async (tx, grants, session) => {
    const release = await tx.auditDeliverableRelease.findFirst({
      where: { engagementId: { in: grants.map(grant => grant.engagementId) } }, select: { firmId: true },
    });
    if (!release) throw new UiError(403, 'scope.denied');
    return { ...person(release.firmId, session), engagements: [] };
  });
}

/** The final documents a client can download now: every released bundle until the file of its engagement closes. The latest first. */
export function portalFinalDocuments(token: string) {
  return portalReleasedBundleSnapshot(token, async (tx, grants, { portalUserId }) => {
    const engagementIds = grants.map(grant => grant.engagementId);
    const engagements = await tx.engagement.findMany({ where: { id: { in: engagementIds } }, select: engagementNames });
    const releases = await tx.auditDeliverableRelease.findMany({
      where: { engagementId: { in: engagementIds } }, orderBy: [{ issuedAt: 'desc' }, { id: 'asc' }],
      select: { ...auditBundleSelection, portalAcknowledgments: { where: { portalUserId }, select: { acknowledgedAt: true } } },
    });
    return { bundles: releases.map(release => ({
      id: release.id, sha256: buildAuditBundleZip(release).sha256, manifestSha256: release.bundleManifestSha256,
      releasedAt: release.issuedAt.toISOString(), acknowledgedAt: release.portalAcknowledgments[0]?.acknowledgedAt.toISOString() ?? null,
      engagement: named(engagements.find(engagement => engagement.id === release.engagementId)!),
    })) };
  });
}

/**
 * The package projection retains its own full two-pass policy and is never an
 * authorization for client correspondence. Fence that read with matching,
 * independently scoped request snapshots without returning internal grant IDs.
 */
export async function portalClientWorkspace(token: string, query: unknown) {
  const parsed = paging.safeParse(query);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  const readRequests = () => portalFinanceSnapshot(token, async (tx, grants, session) => {
    const delegated = await nativePbcDelegatedSummaries(tx, grants, session);
    const pbc = await nativeSharedPbcPortalWorkspace(tx, grants, session, parsed.data.page ?? 0, parsed.data.pageSize ?? 25);
    const [grant] = grants;
    if (!grant) throw new UiError(403, 'scope.denied');
    const { id, firmId, clientId, engagementId, version } = grant;
    // The two letters appear once the audit team shared one with this contact.
    const where = { firmId, clientId, engagementId, membershipId: id };
    const letters = { nativeUnsignedManagementLettersAvailable: !!await tx.nativeManagementLetterDisclosure.findFirst({ where: { ...where, action: 'SHARE' }, select: { id: true } }),
      representationLetterAvailable: !!await tx.nativeRepresentationDisclosure.findFirst({ where, select: { id: true } }) };
    return { scope: { id, firmId, clientId, engagementId, version, portalUserId: session.portalUserId }, sessionId: session.id, pbc, delegated, letters };
  });
  const result = await readRequests();
  const packages = await clientPackageWorkspace(token, query);
  if (!isDeepStrictEqual(result, await readRequests())) throw new UiError(409, 'revision.stale');
  return {
    ...packages,
    ...result.letters,
    ...result.delegated,
    ...(result.pbc.nativePortalTextPbcAvailable ? result.pbc : { requests: null, hasMoreRequests: null }),
  };
}
