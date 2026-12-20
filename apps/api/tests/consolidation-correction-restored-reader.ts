import assert from 'node:assert/strict';
import { startConsolidationFixtureHttp } from './consolidation-fixture.js';

assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.AUDITSPHERE_C15_RESTORE_FIXTURE, '1');
const url = new URL(process.env.DATABASE_URL ?? '');
assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
assert.equal(url.pathname, '/auditsphere');
assert.equal(url.username, 'auditsphere_api');
const [readerId, groupId, originalId, correctionId] = process.argv.slice(2);
for (const id of [readerId, groupId, originalId, correctionId]) assert.match(id ?? '', /^[0-9a-f-]{36}$/i);

const { createStaffSession, db } = await import('@auditsphere/server');
const app = await startConsolidationFixtureHttp();
try {
  const [connection] = await db.$queryRaw<{ login: string; database: string }[]>`
    SELECT session_user::text AS login, current_database() AS database`;
  assert.deepEqual(connection, { login: 'auditsphere_api', database: 'auditsphere' });
  assert.ok(readerId && groupId && originalId && correctionId);
  const { sessionToken } = await createStaffSession(readerId);
  const origin = await app.getUrl();
  const read = async (path: string) => {
    const response = await fetch(origin + '/api/ui/consolidation' + path, {
      headers: { cookie: 'auditsphere_session=' + sessionToken },
    });
    assert.equal(response.status, 200, path + ' ' + await response.clone().text());
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  };
  const original = await read('/scopes/' + originalId);
  const correction = await read('/scopes/' + correctionId);
  const { existingScopes } = await read('/groups/' + groupId + '/scope-options');
  const successors = [];
  for (const scope of existingScopes) {
    if (scope.priorScopeVersionId !== correctionId) continue;
    const workspace = await read('/scopes/' + scope.id);
    const event = await db.securityEvent.findFirstOrThrow({ where: { action: 'consolidation.scope.created',
      detail: { path: ['scopeId'], equals: scope.id } }, select: { actorId: true, detail: true } });
    successors.push({ report: workspace.latestReport.value, event });
  }
  const receipt = await db.securityEvent.findFirstOrThrow({ where: { action: 'consolidation.scope.created',
    detail: { path: ['scopeId'], equals: correctionId } }, select: { actorId: true, createdAt: true, detail: true } });
  console.log('C15_RESTORED_CORRECTION ' + JSON.stringify({ original: original.latestReport.value,
    correction: correction.latestReport.value, scope: correction.scope, options: existingScopes, receipt, successors }));
} finally {
  try { await app.close(); } finally { await db.$disconnect(); }
}
