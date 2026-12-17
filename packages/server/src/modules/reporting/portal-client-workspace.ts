import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { portalFinanceSnapshot } from '../../platform/portal-auth.js';
import { UiError } from '../../platform/ui-errors.js';
import { nativePbcDelegatedSummaries, nativeSharedPbcPortalWorkspace } from '../practice/public.js';
import { clientPackageWorkspace } from './portal-package.js';

const pageNumber = z.string().regex(/^(0|[1-9][0-9]{0,4})$/).transform(Number).refine(v => v <= 10_000);
const pageSize = z.enum(['10', '25', '50']).transform(Number);
const paging = z.strictObject({
  page: pageNumber.optional(), pageSize: pageSize.optional(),
  packagePage: pageNumber.optional(), packagePageSize: pageSize.optional(),
});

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
    if (grants.length !== 1 || !grant) throw new UiError(403, 'scope.denied');
    const { id, firmId, clientId, engagementId, version } = grant;
    return { scope: { id, firmId, clientId, engagementId, version, portalUserId: session.portalUserId }, sessionId: session.id, pbc, delegated };
  });
  const result = await readRequests();
  const packages = await clientPackageWorkspace(token, query);
  if (!isDeepStrictEqual(result, await readRequests())) throw new UiError(409, 'revision.stale');
  return {
    ...packages,
    nativeUnsignedManagementLettersAvailable: true,
    ...result.delegated,
    ...(result.pbc.nativePortalTextPbcAvailable ? result.pbc : { requests: null, hasMoreRequests: null }),
  };
}
