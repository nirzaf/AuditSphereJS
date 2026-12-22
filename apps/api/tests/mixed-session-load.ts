import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { questionUpload } from './question-evidence-fixture.js';

export const sustainedLoad = process.env['RUN_SUSTAINED_SESSIONS'] === '1';

export async function mixedSessionLoad(origin: string, firmId: string) {
  const { db, fixtureUser, createStaffSession, staffXsrfToken } = await import('@auditsphere/server');
  const samples = { read: [] as number[], write: [] as number[] };
  async function measure(kind: keyof typeof samples, request: () => Promise<Response>, status = 200) {
    const start = performance.now();
    const response = await request();
    const body = await response.text();
    assert.equal(response.status, status, kind + ' returned ' + response.status);
    samples[kind].push(performance.now() - start);
    return body ? JSON.parse(body) : null;
  }
  const clients = Array.from({ length: 20 }, () => randomUUID());
  await db.client.createMany({ data: clients.map((id, i) => ({ id, firmId, name: 'Load ' + i, commercialStatus: 'PROSPECT' })) });
  // Five reviewers share the first five preparers' clients. All other staff grants are disjoint.
  const staff = [];
  const portal = [];
  for (let i = 0; i < 25; i++) {
    const clientId = clients[i % 20];
    const userId = randomUUID();
    const reviewer = i >= 20;
    await db.user.create({ data: { id: userId, email: 'staff-' + i + '@load.test', role: reviewer ? 'REVIEWER' : 'PREPARER' } });
    await db.roleGrant.createMany({ data: ['ENGAGEMENT_READ', reviewer ? 'RISK_MANAGE' : 'FIELDWORK_WRITE'].map(capability =>
      ({ userId, capability, firmId, clientId, grantedBy: fixtureUser, reason: 'AC-48' })) });
    const { sessionToken } = await createStaffSession(userId);
    const token = staffXsrfToken(sessionToken);
    const cookie = 'auditsphere_session=' + sessionToken + '; XSRF-TOKEN=' + token;
    const url = origin + '/api/ui/clients/' + clientId + '/acceptance';
    const read = () => measure('read', () => fetch(url, { headers: { cookie } }));
    const post = (path: string, body: object) => measure('write', () => fetch(url + path, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-xsrf-token': token }, body: JSON.stringify(body),
    }), 204);
    staff.push({ clientId, cookie, read, post, upload: questionUpload(origin, clientId, cookie, token) });
    if (reviewer) continue;
    const portalUserId = randomUUID();
    const secret = randomBytes(32).toString('hex');
    const engagement = await db.engagement.create({ data: { firmId, clientId, name: 'Load FY' } });
    await db.portalUser.create({ data: { id: portalUserId, mustChangePassword: false, email: 'portal-' + i + '@load.test' } });
    await db.portalMembership.create({ data: { firmId, clientId, engagementId: engagement.id, portalUserId, advanceClearedAt: new Date() } });
    await db.portalSession.create({ data: {
      portalUserId, tokenHash: createHash('sha256').update(secret).digest('hex'), csrfHash: randomBytes(32).toString('hex'),
      mustChangePassword: false, expiresAt: new Date(Date.now() + 600000),
    } });
    const headers = { cookie: 'auditsphere_portal_session=' + secret };
    portal.push(async (wave: number) => {
      const path = wave === 1 ? '/api/ui/portal/branding' : '/api/v1/portal/auth/me';
      const result = await measure('read', () => fetch(origin + path, { headers }));
      if (wave === 1) assert.equal(result.legalName, 'AuditSphere');
      else {
        assert.equal(result.id, portalUserId);
        assert.equal(result.mustChangePassword, false);
      }
    });
  }

  const started = performance.now();
  // One loopback IP. Pace at most three waves per minute under the real request limits.
  const cycles = sustainedLoad ? 4 : 1;
  for (let step = 0; step < 3 * cycles; step++) {
    if (sustainedLoad && step > 0) await delay(22_000);
    const wave = step % 3;
    const cycle = Math.floor(step / 3);
    const area = cycle === 0 ? 'AML' : 'Review ' + cycle;
    const screen = (i: number) => 'Screen ' + i + (cycle ? ' update ' + cycle : '');
    const results = await Promise.allSettled([...staff.map(async (actor, i) => {
      if (wave === 0 && i < 5) return actor.post('/reviews', { generation: '1', area, specialist: 'Specialist ' + i });
      if (wave === 1 && i >= 5 && i < 10) {
        const receipt = await measure('write', () => actor.upload('CE-001', String(cycle)));
        const row = await db.acceptanceQuestionEvidence.findUniqueOrThrow({ where: { id: receipt.id } });
        assert.equal(row.clientId, actor.clientId);
        assert.equal(createHash('sha256').update(row.content!).digest('hex'), row.contentSha256);
        return;
      }
      if (wave === 1 && i >= 10 && i < 20) {
        return actor.post('/answers/CE-031', { answer: 'yes', evidence: screen(i), generation: '1', revision: String(cycle) });
      }
      const view = await actor.read();
      assert.equal(view.clientId, actor.clientId);
      if (wave === 1 && i >= 20) {
        const review = view.clearances.find((item: { area: string }) => item.area === area);
        assert.equal(review.status, 'PENDING');
        return actor.post('/reviews/' + review.id, { status: 'CLEARED', evidence: 'Memo ' + i, expectedStatus: 'PENDING', generation: '1' });
      }
      if (wave === 2 && i < 5) assert.equal(view.clearances.find((item: { area: string }) => item.area === area).status, 'CLEARED');
      if (wave === 2 && i >= 10 && i < 20) {
        const answer = view.questions.find((q: { code: string }) => q.code === 'CE-031');
        assert.equal(answer.evidence, screen(i));
        assert.equal(answer.revision, String(cycle + 1));
      }
    }), ...portal.map(read => read(wave))]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  }
  const duration = performance.now() - started;
  for (const [i, actor] of staff.entries()) {
    const denied = await fetch(origin + '/api/ui/clients/' + clients[(i + 1) % 20] + '/acceptance', { headers: { cookie: actor.cookie } });
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).code, 'scope.denied');
  }
  const percentile = (values: number[], p: number) => Math.ceil(values[Math.ceil(values.length * p) - 1]);
  for (const [kind, values] of Object.entries(samples)) {
    values.sort((a, b) => a - b);
    const target = kind === 'read' ? 2000 : 3000;
    console.log('AC-48', kind, values.length, 'p50/p95/p99 ms', ...[0.5, 0.95, 0.99].map(p => percentile(values, p)),
      'proposed p95 target ms', target, percentile(values, 0.95) <= target ? 'met' : 'missed');
  }
  console.log('AC-48 mixed workload ms', Math.ceil(duration));
  assert.equal(samples.read.length, 115 * cycles);
  assert.equal(samples.write.length, 25 * cycles);
}
