// Child process of quality-partner-ui.integration.ts: the same commands with only the API login's rights.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db, getEqrApplicability, qualityReviewList, PublicInterestService, recordEqrApplicabilityDecision } from '@auditsphere/server';

const [firmId, clientId, engagementId, qualityId, firstReviewer, secondReviewer] = process.argv.slice(2);
assert.ok(firmId && clientId && engagementId && qualityId && firstReviewer && secondReviewer);
assert.equal(process.env.NODE_ENV, 'test');
assert.ok(['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL!).hostname));
try {
  const [login] = await db.$queryRaw<{ login: string }[]>`SELECT current_user::text AS login`;
  assert.equal(login!.login, 'auditsphere_api');
  const actor = { userId: qualityId, firmId };
  await new PublicInterestService(db).record(actor, clientId, { publicInterest: false, category: null, rationale: 'Family-owned trading company.',
    requestKey: randomUUID(), expectedVersion: 0 });
  const appoint = (reviewerUserId: string | null, expectedVersion: number) => recordEqrApplicabilityDecision(qualityId, engagementId, {
    required: reviewerUserId !== null, criteria: reviewerUserId ? ['FEE_CONCENTRATION'] : [], rationale: 'Recorded with the restricted login.',
    reviewerUserId, reviewerBasis: reviewerUserId ? 'FIRM_PARTNER' : null, requestKey: randomUUID(), expectedVersion });
  await appoint(firstReviewer, 0);
  await appoint(secondReviewer, 1);
  const open = () => db.membership.findMany({ where: { engagementId, userId: { in: [firstReviewer, secondReviewer] } }, select: { userId: true } });
  assert.deepEqual(await open(), [{ userId: secondReviewer }]);
  assert.equal((await getEqrApplicability(secondReviewer, engagementId)).current?.version, 2);
  await appoint(null, 2);
  assert.deepEqual(await open(), []);
  assert.equal((await qualityReviewList(actor, undefined)).items.find(item => item.engagementId === engagementId)?.status, 'NOT_REQUIRED');
  console.log(JSON.stringify({ ok: true }));
} finally { await db.$disconnect(); }
