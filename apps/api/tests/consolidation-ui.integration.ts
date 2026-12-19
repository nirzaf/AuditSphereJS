import { test } from 'bun:test';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { RATE_LIMIT_WINDOW_MS } from '../src/security-controls.js';
import { consolidationFixture } from './consolidation-fixture.js';

test('[AC-36] consolidation grants isolate effective membership history and serialize competing submissions', async () => {
  const { db, fixtureUser, firmId, other, clientId, member, maker, peer, foreign, origin, close } = await consolidationFixture();
  try {
    const group = { code: ' SYN ', name: ' Synthetic group ' };
    for (const denied of [await member('REVIEWER', firmId, true), await member('PREPARER'), await member('ADMIN')])
      assert.equal((await denied.request('/groups', group)).status, 403);
    assert.equal((await maker.request('/groups', group, false)).status, 403);
    assert.equal((await maker.request('/groups', { ...group, code: ' ' })).status, 400);
    const race = await Promise.all([maker.request('/groups', group), maker.request('/groups', group)]);
    assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
    const groupId: string = (await race.find(r => r.ok)!.json()).value;
    assert.deepEqual(await maker.ok(''), { canCreateGroup: true, groups: [
      { id: groupId, code: 'SYN', name: 'Synthetic group', scopes: [], accessMode: 'OPERATIONAL' },
    ] });
    const path = '/groups/' + groupId + '/members';
    for (const user of [peer, foreign]) {
      assert.deepEqual((await user.ok('')).groups, []);
      assert.equal((await user.request(path)).status, 403);
    }
    await foreign.ok('/groups', group);
    const outside = await db.client.create({ data: { firmId: other, name: 'Other client' } });
    assert.deepEqual((await maker.ok(path)).eligibleClients, [{ id: clientId, legalName: 'Restricted client' }]);
    const grant = await db.consolidationGrant.create({ data: { firmId, groupId, userId: peer.id,
      grantedByUserId: maker.id, role: 'READ' } });
    const input = { clientId, effectiveFrom: '2026-01-01', effectiveTo: '2026-06-30', controlMethod: ' controlled ',
      ownershipPercent: '75.123456', economicInterestPercent: 90, evidenceReference: ' Signed terms ' };
    assert.equal((await peer.request(path, input)).status, 403);
    assert.equal((await maker.request(path, { ...input, clientId: outside.id })).status, 403);
    for (const patch of [{ effectiveFrom: '2026-02-29' }, { effectiveTo: '2025-12-31' }, { ownershipPercent: '100.000001' },
      { economicInterestPercent: '-1' }, { ownershipPercent: '0.1234567' }, { evidenceReference: ' ' }, { controlMethod: '' }])
      assert.equal((await maker.request(path, { ...input, ...patch })).status, 400);
    const attempts = await Promise.all([maker.request(path, input), maker.request(path, input)]);
    assert.deepEqual(attempts.map(r => r.status).sort(), [200, 400]);
    assert.equal((await maker.request(path, { ...input, effectiveFrom: '2026-06-30', effectiveTo: null })).status, 400);
    const options = '/groups/' + groupId + '/scope-options';
    const period = (code: string, start: string, end: string, client: string = clientId, firm: string = firmId) =>
      db.clientReportingPeriod.create({ data: { firmId: firm, clientId: client, periodCode: code, basis: 'IFRS', currency: 'QAR',
        startDate: new Date(start), endDate: new Date(end), createdAt: new Date(), createdByUserId: maker.id } });
    const current = await period('H1', '2026-01-01', '2026-06-30');
    const before = await period('PRE', '2025-01-01', '2025-12-31');
    const after = await period('H2', '2026-07-01', '2026-12-31');
    const otherPeriod = await period('OTHER', '2026-01-01', '2026-06-30', outside.id, other);
    const initial = await maker.ok(options);
    assert.deepEqual(initial.periods.map((p: { id: string }) => p.id), [current.id]);
    assert.deepEqual(initial.currencies, ['QAR']);
    assert.equal(initial.methods[1].enabled, false);
    assert.equal(initial.groupRevision, 2);
    const draft = { groupId, periodId: current.id, method: 'FULLY_OWNED_SAME_CURRENCY', reportingCurrency: 'QAR',
      openingBasis: 'INITIAL_CONSOLIDATION', expectedGroupRevision: initial.groupRevision };
    for (const user of [foreign, peer]) {
      assert.equal((await user.request(options)).status, 403);
      assert.equal((await user.request('/scopes', draft)).status, 403);
    }
    assert.equal((await maker.request('/scopes', draft, false)).status, 403);
    for (const patch of [{ expectedGroupRevision: 0 }, { periodId: before.id }, { periodId: after.id }, { periodId: otherPeriod.id },
      { priorScopeVersionId: randomUUID() }, { supersedesComponentId: randomUUID() }, { method: 'UNKNOWN' }])
      assert.equal((await maker.request('/scopes', { ...draft, ...patch })).status, 400);
    const preparer = await member('PREPARER');
    const prepare = await db.consolidationGrant.create({ data: { firmId, groupId, role: 'PREPARE',
      userId: preparer.id, grantedByUserId: maker.id } });
    assert.equal((await preparer.request(path, input)).status, 403);
    const firstScope = (await preparer.ok('/scopes', draft)).value;
    const concurrent = await Promise.all([maker.ok('/scopes', draft), preparer.ok('/scopes', draft)]);
    assert.notEqual(concurrent[0].value, concurrent[1].value);
    assert.deepEqual((await maker.ok('')).groups[0].scopes.map((s: { version: number }) => s.version), [3, 2, 1]);
    assert.equal((await maker.ok(options)).existingScopes[2].id, firstScope);
    await db.consolidationRevocation.create({ data: { grantId: prepare.id, revokedByUserId: maker.id } });
    assert.equal((await preparer.request('/scopes', draft)).status, 403);
    const configuration = { firmId, createdByUserId: maker.id };
    const policy = await db.currencyConfiguration.create({ data: { ...configuration, kind: 'POLICY', code: 'USD',
      functionalCurrency: 'QAR', presentationCurrency: 'USD' } });
    const set = await db.currencyConfiguration.create({ data: { ...configuration, kind: 'SET', code: 'BANK', version: 1, source: 'Fixture' } });
    const fx = { ...draft, reportingCurrency: 'USD', method: 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1',
      translationRateDate: '2026-06-30', translationRateType: 'CLOSING', exchangeRateSetVersionId: set.id,
      translationPolicyVersionId: policy.id };
    assert.equal((await maker.request('/scopes', fx)).status, 400);
    await db.currencyObservation.create({ data: { configurationId: set.id, createdByUserId: maker.id, rateType: 'CLOSING',
      rateDate: new Date(fx.translationRateDate), rate: '0.274725', fromCurrency: 'QAR', toCurrency: 'USD' } });
    await db.currencyApproval.createMany({ data: [policy, set].map(c => ({ configurationId: c.id,
      approvedByUserId: peer.id, revision: 'a'.repeat(64) })) });
    assert.equal((await maker.ok(options)).methods[1].enabled, true);
    for (const patch of [{ reportingCurrency: 'QAR' }, { translationRateType: 'SPOT' }, { exchangeRateSetVersionId: policy.id }])
      assert.equal((await maker.request('/scopes', { ...fx, ...patch })).status, 400);
    const translated = (await maker.ok('/scopes', fx)).value;
    const saved = await db.consolidationScope.findUniqueOrThrow({ where: { id: translated } });
    assert.equal(saved.version, 4);
    assert.equal(saved.translationRateDate?.toISOString().slice(0, 10), fx.translationRateDate);
    assert.equal(saved.translationPolicyVersionId, policy.id);
    assert.equal(saved.exchangeRateSetVersionId, set.id);
    await assert.rejects(db.consolidationScope.update({ where: { id: translated }, data: { groupRevision: 6 } }));
    await assert.rejects(db.consolidationScope.create({ data: { ...saved, id: randomUUID(), version: 5, reportingCurrency: 'QAR' } }),
      /Invalid consolidation currency basis/);
    assert.deepEqual(await maker.ok(path, { ...input, effectiveFrom: '2026-07-01', effectiveTo: null }), { value: true });
    const stale = await maker.request('/scopes', draft);
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, 'generation.stale');
    const updated = await maker.ok(options);
    assert.equal(updated.groupRevision, 3);
    assert.equal(updated.existingScopes[0].groupRevision, 2);
    assert.equal(updated.periods[0].id, after.id);
    assert.equal(await db.securityEvent.count({ where: { action: 'consolidation.scope.created' } }), 4);
    const view = await peer.ok(path + '?page=1&pageSize=1');
    assert.equal(view.groupRevision, 3);
    assert.equal(view.total, 2);
    assert.equal(view.canAddMember, false);
    assert.deepEqual(view.eligibleClients, []);
    assert.deepEqual(view.members, [{ ...input, id: view.members[0].id, clientName: 'Restricted client', status: 'APPROVED',
      controlMethod: 'CONTROLLED', evidenceReference: 'Signed terms', economicInterestPercent: '90', revision: 1 }]);
    const exact = await maker.ok(path + '?clientId=' + clientId + '&effectiveFrom=2026-01-01');
    assert.equal(exact.total, 1);
    assert.equal(exact.groupRevision, 3);
    assert.deepEqual(exact.members, view.members);
    for (const query of ['pageSize=101', 'page=-1', 'page=2147483647', 'clientId=' + clientId, 'effectiveFrom=2026-01-01'])
      assert.equal((await maker.request(path + '?' + query)).status, 400);
    const row = await db.consolidationMember.findUniqueOrThrow({ where: { id: view.members[0].id } });
    await assert.rejects(db.consolidationMember.create({ data: { ...row, id: randomUUID() } }), /member_interval_exclusive|exclusion constraint/i);
    await assert.rejects(db.consolidationMember.create({ data: { ...row, id: randomUUID(), clientId: outside.id } }), /foreign key/i);
    await assert.rejects(db.consolidationMember.delete({ where: { id: row.id } }));
    await db.consolidationRevocation.create({ data: { grantId: grant.id, revokedByUserId: maker.id } });
    await db.consolidationGrant.create({ data: { firmId, groupId, userId: peer.id, grantedByUserId: maker.id, role: 'MANAGE',
      grantedAt: new Date(0), expiresAt: new Date(1) } });
    assert.equal((await peer.request(path)).status, 403);
    assert.deepEqual((await peer.ok('')).groups, []);
    await db.roleGrant.update({ where: { id: maker.permission.id }, data: { revokedAt: new Date(), revokedBy: peer.id } });
    assert.equal((await maker.ok('')).canCreateGroup, false);
    assert.equal((await maker.ok(path)).canAddMember, true);
    assert.equal(await db.securityEvent.count({ where: { actorId: maker.id, action: 'consolidation.member.added' } }), 2);
    const earlier = '/scopes/' + firstScope;
    const history = await maker.ok(earlier + '?eligiblePackagesPage=2&journalsPage=3&runsPage=4&componentsPage=2&readinessPage=2&selectedComponentId=' + randomUUID());
    assert.equal(history.eligiblePackages.page, 2);
    assert.equal(history.journals.page, 3);
    assert.equal(history.runs.page, 4);
    assert.equal(history.componentPaging.page, 2);
    assert.equal(history.resolvedComponent, null);
    assert.deepEqual(history.readinessPaging, { totalCount: 1, page: 2, pageSize: 100 });
    assert.deepEqual(history.componentReadiness.value, []);
    assert.match(history.scopeApprovalBlocker, /perimeter changed/);
    assert.equal(history.canApproveScope, false);
    assert.equal(history.intercompanyExceptions.value.currentGroupRevision, 3);
    assert.equal(history.intercompanyExceptions.value.pinnedGroupRevision, 2);
    const routes = ['', '/intercompany-matches', '/intercompany-match-options', '/ownership-interests', '/deliverables'];
    for (const suffix of routes) {
      assert.equal((await foreign.request(earlier + suffix)).status, 403);
      assert.equal((await peer.request(earlier + suffix)).status, 403);
    }
    for (const key of ['eligiblePackagesPage', 'journalsPage', 'runsPage', 'componentsPage', 'readinessPage'])
      for (const value of ['0', '-1', '2147483647'])
        assert.equal((await maker.request(earlier + '?' + key + '=' + value)).status, 400);
    const secondClient = await db.client.create({ data: { firmId, name: 'Subsidiary 50%_A' } });
    const thirdClient = await db.client.create({ data: { firmId, name: 'Third firm entity' } });
    for (const client of [secondClient, thirdClient])
      await maker.ok(path, { ...input, clientId: client.id, effectiveFrom: '2026-02-01' });
    const version = (await maker.ok('/scopes', { ...draft, expectedGroupRevision: 5 })).value;
    const base = '/scopes/' + version;
    const detail = await maker.ok(base);
    assert.equal(detail.readinessPaging.totalCount, 3);
    assert.equal(detail.latestReport.value.state, 'NO_RUN');
    assert.match(detail.scopeApprovalBlocker, /separate reviewer/);
    assert.equal(detail.componentReadiness.value[0].componentState, 'NONE');
    const picker = base + '/intercompany-match-options';
    const filtered = await maker.ok(picker + '?memberSearch=%25_&membersPageSize=1&selectedSellerClientId=' + clientId +
      '&selectedBuyerClientId=' + outside.id);
    assert.equal(filtered.memberPaging.totalCount, 1);
    assert.equal(filtered.members[0].clientId, secondClient.id);
    assert.equal(filtered.resolvedSeller.clientId, clientId);
    assert.equal(filtered.resolvedBuyer, null);
    assert.equal((await maker.ok(picker + '?memberSearch=THIRD')).members[0].clientId, thirdClient.id);
    assert.equal((await maker.ok(base + '/deliverables?page=2')).page, 2);
    assert.equal((await maker.ok(base + '/intercompany-matches?unresolvedOnly=true&pageSize=500')).pageSize, 500);
    for (const suffix of ['/deliverables?pageSize=101', '/intercompany-matches?pageSize=501',
      '/intercompany-match-options?memberSearch=%0A', '/ownership-interests?parentClientId=' + clientId])
      assert.equal((await maker.request(base + suffix)).status, 400);
    const ownership = base + '/ownership-interests';
    const edge = { parentClientId: clientId, childClientId: secondClient.id, effectiveFrom: '2026-02-01',
      effectiveTo: '2026-06-30', ownershipPercent: '91.123456', economicInterestPercent: '80.123456',
      controlAssessment: ' controlled ', method: 'direct', evidenceReference: 'Ownership decision', reviewed: true,
      expectedGroupRevision: 5 };
    assert.equal((await maker.request(earlier + '/ownership-interests', edge)).status, 409);
    assert.equal((await maker.request(ownership, edge, false)).status, 403);
    for (const patch of [{ effectiveFrom: '2026-01-31' }, { effectiveTo: null }, { childClientId: outside.id },
      { ownershipPercent: 99 }, { ownershipPercent: '99.0000001' }, { economicInterestPercent: '101' }, { reviewed: false }])
      assert.equal((await maker.request(ownership, { ...edge, ...patch })).status, 400);
    const opposite = { ...edge, parentClientId: secondClient.id, childClientId: clientId };
    const raceEdges = await Promise.all([maker.request(ownership, edge), maker.request(ownership, opposite)]);
    assert.deepEqual(raceEdges.map(r => r.status).sort(), [200, 400]);
    const winner = raceEdges[0]!.ok ? edge : opposite;
    assert.equal((await maker.request(ownership, winner)).status, 409);
    const receipt = await maker.ok(ownership + '?parentClientId=' + winner.parentClientId + '&childClientId=' + winner.childClientId);
    assert.equal(receipt.total, 1);
    assert.equal(receipt.interests[0].ownershipPercent, edge.ownershipPercent);
    assert.equal(receipt.interests[0].controlAssessment, 'CONTROLLED');
    await maker.ok(ownership, { ...edge, parentClientId: winner.childClientId, childClientId: thirdClient.id });
    assert.equal((await maker.request(ownership, { ...edge, parentClientId: thirdClient.id, childClientId: winner.parentClientId })).status, 400);
    const retained = await db.consolidationOwnership.findUniqueOrThrow({ where: { id: receipt.interests[0].id } });
    await assert.rejects(db.consolidationOwnership.create({ data: { ...retained, id: randomUUID(),
      parentClientId: thirdClient.id, childClientId: winner.parentClientId } }), /Circular ownership/);
    await assert.rejects(db.consolidationOwnership.delete({ where: { id: retained.id } }));
    assert.equal(await db.securityEvent.count({ where: { action: 'consolidation.ownership.added' } }), 2);
    assert.equal((await maker.ok('')).groups[0].scopes[0].ownershipEdges, 2);
    const engagement = await db.engagement.create({ data: { firmId, clientId, name: 'Component audit', serviceRoute: 'AUDIT',
      periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-06-30') } });
    const packs = base + '/external-packs';
    const lines = Array.from({ length: 205 }, (_, i) => ({ taxonomyCode: 'CASH', amount: '0.000001', currency: 'QAR',
      sourceLineReference: 'SOURCE-' + String(i + 1).padStart(3, '0') }));
    const sha = (s: string) => createHash('sha256').update(s).digest('hex');
    const review = { expectedGroupRevision: 5, reviewed: true };
    const pack = { ...review, clientId, engagementId: engagement.id, lines, periodStart: '2026-01-01', periodEnd: '2026-06-30',
      framework: 'IFRS', reportingCurrency: 'QAR', periodBasis: 'H1', taxonomyVersion: 'T1', mappingVersion: 'M1',
      sourceReference: 'Fixture', rawSourceHash: sha(JSON.stringify({ lines })), declaredSignedTotal: '0.000205',
      normalizedSourceDigest: sha(lines.map(l => 'CASH|0.000001|QAR|' + l.sourceLineReference).join('\n')) };
    for (const actor of [peer, foreign]) assert.equal((await actor.request(packs)).status, 403);
    await db.consolidationGrant.create({ data: { firmId, groupId, userId: peer.id, role: 'MANAGE', grantedByUserId: maker.id } });
    // [AC-36] A perimeter with recorded ownership hierarchy is an unsupported case for this profile: the reviewer sees the
    // precise reason and cannot approve it, rather than consolidating on an ownership-only assumption.
    const ownershipView = await peer.ok(base);
    assert.match(ownershipView.scopeApprovalBlocker, /Ownership hierarchy data is recorded but intermediate and nested consolidation is not enabled/);
    assert.equal(ownershipView.canApproveScope, false);
    assert.equal((await maker.request(packs, pack, false)).status, 403);
    assert.equal((await maker.request(packs, { ...pack, engagementId: randomUUID() })).status, 403);
    assert.equal((await maker.request(packs, { ...pack, expectedGroupRevision: 4 })).status, 409);
    for (const patch of [{ normalizedSourceDigest: '0'.repeat(64) }, { declaredSignedTotal: '0.000204' },
      { declaredSignedTotal: '0.0002050' }, { lines: null }, { reportingCurrency: 'USD' }, { reviewed: false }])
      assert.equal((await maker.request(packs, { ...pack, ...patch })).status, 400);
    const pair = await Promise.all([maker.request(packs, pack), maker.request(packs, pack)]);
    assert.deepEqual(pair.map(r => r.status).sort(), [200, 409]);
    const first = (await pair.find(r => r.ok)!.json()).value;
    const selected = await maker.ok(packs + '?clientSearch=absent&engagementSearch=absent&selectedClientId=' + clientId +
      '&selectedEngagementId=' + engagement.id);
    assert.equal(selected.resolvedClient.clientId, clientId);
    assert.equal(selected.resolvedEngagement.engagementId, engagement.id);
    const item = packs + '/' + first;
    assert.equal((await foreign.request(item)).status, 403);
    const pages = await Promise.all([1, 2, 3].map(n => maker.ok(item + '?linePage=' + n)));
    assert.deepEqual(pages.map(p => p.lines.length), [100, 100, 5]);
    assert.equal(pages[0].pack.packDigest, sha(JSON.stringify(['external-pack-v1', firmId, groupId, version,
      clientId, engagement.id, null, 1, '2026-01-01', '2026-06-30', 'IFRS', 'QAR', 'H1', 'T1', 'M1', 'Fixture',
      pack.rawSourceHash, pack.normalizedSourceDigest, '0.000205', '', false, maker.id,
      lines.map(l => ['CASH', '0.000001', 'QAR', l.sourceLineReference])])));
    assert.deepEqual(pages.flatMap(p => p.lines.map((l: { sourceLineReference: string }) => l.sourceLineReference)),
      lines.map(l => l.sourceLineReference));
    await assert.rejects(db.externalPack.delete({ where: { id: first } }));
    const reconcile = { ...review, evidenceReference: 'Tie out' };
    const sendBack = { ...review, reason: 'Revise basis' };
    assert.equal((await maker.request(item + '/reconcile', reconcile)).status, 400);
    assert.equal((await peer.request(item + '/approve', review)).status, 400);
    await peer.ok(item + '/return', sendBack);
    assert.equal((await maker.request(packs, pack)).status, 409);
    const next = { ...pack, priorPackId: first, periodBasis: 'Restated' };
    assert.equal((await maker.request(packs, next)).status, 400);
    const bridged = { ...next, compatibilityBridgeReference: 'Basis reconciliation' };
    let latest = packs + '/' + (await maker.ok(packs, bridged)).value;
    await peer.ok(latest + '/reconcile', reconcile);
    const decisionRace = await Promise.all([peer.request(latest + '/approve', review), peer.request(latest + '/return', sendBack)]);
    assert.deepEqual(decisionRace.map(r => r.status).sort(), [200, 409]);
    if (decisionRace[1]!.ok) {
      latest = packs + '/' + (await maker.ok(packs, { ...bridged, priorPackId: latest.split('/').at(-1), periodBasis: 'Final' })).value;
      await peer.ok(latest + '/reconcile', reconcile);
      await peer.ok(latest + '/approve', review);
    }
    const approvedPack = (await maker.ok(latest)).pack;
    assert.equal(approvedPack.status, 'APPROVED');
    assert.equal(approvedPack.compatibilityBridgeStatus, 'APPROVED');
    assert.equal(approvedPack.reconciledSignedTotal, pack.declaredSignedTotal);
    assert.equal((await maker.ok(item)).pack.status, 'RETURNED');
    assert.equal((await maker.ok('')).groups[0].scopes[0].approvedExternalPackCount, 1);
    assert.equal(await db.securityEvent.count({ where: { action: 'consolidation.pack.approve' } }), 1);
    const pinPath = base + '/external-components';
    const pinBody = { ...review, externalComponentPackId: approvedPack.id, ownershipPercent: '100.000000', controlMethod: 'CONTROLLED' };
    assert.equal(approvedPack.canPin, true);
    assert.equal((await foreign.request(pinPath, pinBody)).status, 403);
    assert.equal((await maker.request(pinPath, pinBody, false)).status, 403);
    assert.equal((await maker.request(pinPath, { ...pinBody, expectedGroupRevision: 4 })).status, 409);
    for (const patch of [{ reviewed: false }, { ownershipPercent: '99.999999' }, { ownershipPercent: 100 },
      { controlMethod: 'EQUITY' }, { externalComponentPackId: first }])
      assert.equal((await maker.request(pinPath, { ...pinBody, ...patch })).status, 400);
    const pins = await Promise.all([maker.request(pinPath, pinBody), maker.request(pinPath, pinBody)]);
    assert.deepEqual(pins.map(r => r.status).sort(), [200, 409]);
    const componentId = (await pins.find(r => r.ok)!.json()).value;
    assert.equal((await maker.ok(latest)).pack.canPin, false);
    const pending = await peer.ok(base + '?componentsPage=2&selectedComponentId=' + componentId);
    assert.equal(pending.components.length, 0);
    assert.equal(pending.resolvedComponent.canApprove, true);
    assert.equal(pending.componentReadiness.value.find((c: { clientId: string }) => c.clientId === clientId).currencyCompatible, false);
    assert.equal(pending.resolvedComponent.packageHash, approvedPack.packDigest);
    assert.equal(pending.resolvedComponent.currentnessBlockerCode, 'COMPONENT_APPROVAL_REQUIRED');
    assert.equal((await maker.ok(base)).components[0].canApprove, false);
    const approvePath = '/components/' + componentId + '/approve';
    assert.equal((await foreign.request(approvePath, {})).status, 403);
    assert.equal((await maker.request(approvePath, {})).status, 400);
    await assert.rejects(db.pinApproval.create({ data: { componentId, actorId: maker.id } }), /independent review/);
    const reviews = await Promise.all([peer.request(approvePath, {}), peer.request(approvePath, {})]);
    assert.deepEqual(reviews.map(r => r.status).sort(), [200, 400]);
    const reviewed = await maker.ok(base);
    assert.equal(reviewed.components[0].currentnessState, 'CURRENT');
    assert.equal(reviewed.components[0].approvedByUserId, peer.id);
    assert.equal(reviewed.componentReadiness.value.find((c: { clientId: string }) => c.clientId === clientId).componentState, 'APPROVED');
    assert.equal((await maker.ok(picker + '?selectedSellerClientId=' + clientId)).resolvedSeller.hasApprovedComponent, true);
    assert.equal((await maker.ok('')).groups[0].scopes[0].approvedComponentCount, 1);
    await assert.rejects(db.componentPin.delete({ where: { id: componentId } }));
    await assert.rejects(db.pinApproval.delete({ where: { componentId } }));
    for (const action of ['consolidation.component.pinned', 'consolidation.component.approved'])
      assert.equal(await db.securityEvent.count({ where: { action } }), 1);
    if (process.env['RUN_GROUP_BROWSER'] === '1') {
      const secondAudit = await db.engagement.create({ data: { firmId, clientId: secondClient.id, name: 'Subsidiary audit',
        serviceRoute: 'AUDIT', periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-06-30') } });
      const secondPack = (await maker.ok(packs, { ...pack, clientId: secondClient.id, engagementId: secondAudit.id })).value;
      await peer.ok(packs + '/' + secondPack + '/reconcile', reconcile);
      await peer.ok(packs + '/' + secondPack + '/approve', review);
      // The browser shares the loopback rate budget with the API scenarios.
      await delay(RATE_LIMIT_WINDOW_MS);
      await member('APPROVER', firmId, false, fixtureUser);
      await db.consolidationGrant.create({ data: { firmId, groupId, userId: fixtureUser, role: 'MANAGE', grantedByUserId: maker.id } });
      await db.client.create({ data: { firmId, name: 'New member' } });
      await new Promise<void>((done, reject) => {
        const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/visual.config.ts',
          '--grep', 'Compare consolidation membership', '--output', 'dist/parity-groups'], {
          env: { ...process.env, INTAKE_FIXTURE_ORIGIN: origin, INTAKE_FIXTURE_ID: groupId, PIN_SCOPE: version }, stdio: 'inherit',
        });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? done() : reject(new Error('Group browser verification failed')));
      });
    }
    const additional = await db.client.create({ data: { firmId, name: 'Later member' } });
    await maker.ok(path, { ...input, clientId: additional.id });
    const outdated = (await peer.ok(base + '?selectedComponentId=' + componentId)).resolvedComponent;
    assert.equal(outdated.currentnessState, 'STALE');
    assert.equal(outdated.currentnessBlockerCode, 'PERIMETER_STALE');
    assert.equal((await peer.request(approvePath, {})).status, 409);
  } finally {
    await close();
  }
}, 180_000);

test('[AC-36] incompatible component periods are refused at pin and at run with a precise run-screen blocker', async () => {
  const { db, firmId, clientId, maker, peer, close } = await consolidationFixture();
  try {
    const groupId = (await maker.ok('/groups', { code: 'AC36P', name: 'Period alignment group' })).value;
    const memberInput = { clientId, effectiveFrom: '2026-01-01', controlMethod: 'CONTROLLED', ownershipPercent: '100',
      economicInterestPercent: '100', evidenceReference: 'Control agreement' };
    await maker.ok('/groups/' + groupId + '/members', memberInput);
    await db.consolidationGrant.create({ data: { firmId, groupId, userId: peer.id, role: 'MANAGE', grantedByUserId: maker.id } });
    const period = await db.clientReportingPeriod.create({ data: { firmId, clientId, periodCode: 'H1-PERIOD', basis: 'IFRS', currency: 'QAR',
      startDate: new Date('2026-01-01'), endDate: new Date('2026-06-30'), createdAt: new Date(), createdByUserId: maker.id } });
    const review = { reviewed: true, expectedGroupRevision: 2 };
    const scopeId = (await maker.ok('/scopes', { groupId, periodId: period.id, method: 'FULLY_OWNED_SAME_CURRENCY', reportingCurrency: 'QAR',
      openingBasis: 'INITIAL_CONSOLIDATION', expectedGroupRevision: 2 })).value;
    const scope = '/scopes/' + scopeId;
    const engagement = await db.engagement.create({ data: { firmId, clientId, name: 'AC-36 component', serviceRoute: 'AUDIT',
      periodStart: period.startDate, periodEnd: period.endDate } });
    const sha = (s: string) => createHash('sha256').update(s).digest('hex');
    const lines = [{ taxonomyCode: 'CASH', amount: '10.000000', currency: 'QAR', sourceLineReference: 'ROW-1' }];
    const pack = { ...review, clientId, engagementId: engagement.id, lines, periodStart: '2026-07-01', periodEnd: '2026-12-31',
      framework: 'IFRS', reportingCurrency: 'QAR', periodBasis: 'H2', taxonomyVersion: 'T1', mappingVersion: 'M1',
      sourceReference: 'Period alignment fixture', rawSourceHash: sha(JSON.stringify({ lines })), declaredSignedTotal: '10.000000',
      normalizedSourceDigest: sha('CASH|10.000000|QAR|ROW-1') };
    const packs = scope + '/external-packs';
    const h2Pack = (await maker.ok(packs, pack)).value;
    await peer.ok(packs + '/' + h2Pack + '/reconcile', { ...review, evidenceReference: 'Tie out' });
    await peer.ok(packs + '/' + h2Pack + '/approve', review);
    // [AC-36] an external component whose period is not the scope period is refused, not consolidated.
    const pinRefusal = await maker.request(scope + '/external-components', { ...review, externalComponentPackId: h2Pack,
      ownershipPercent: '100.000000', controlMethod: 'CONTROLLED' });
    assert.equal(pinRefusal.status, 400);
    const refusal = await pinRefusal.json();
    assert.equal(refusal.code, 'gate.blocked');
    assert.match(refusal.message, /Component "Restricted client" has an incompatible reporting period/);
    assert.match(refusal.message, /2026-07-01 to 2026-12-31 instead of 2026-01-01 to 2026-06-30/);
    assert.match(refusal.message, /No professionally approved alignment evidence is recorded/);
    assert.equal(await db.componentPin.count({ where: { scopeId } }), 0);
    const approvedH2 = (await maker.ok(packs + '/' + h2Pack)).pack;
    await assert.rejects(db.componentPin.create({ data: { scopeId, clientId, packId: h2Pack, packageHash: approvedH2.packDigest,
      submittedByUserId: maker.id } }), /Incompatible component period/);
    // Simulate a component pin recorded before the period preflight: the run preflight must still refuse
    // it with a precise input reason (never a late internal failure), and the database must agree.
    await db.$executeRawUnsafe('ALTER TABLE "ComponentPin" DISABLE TRIGGER USER');
    await db.$executeRawUnsafe('ALTER TABLE "PinApproval" DISABLE TRIGGER USER');
    try {
      const legacyPin = await db.componentPin.create({ data: { scopeId, clientId, packId: h2Pack,
        packageHash: approvedH2.packDigest, submittedByUserId: maker.id } });
      await db.pinApproval.create({ data: { componentId: legacyPin.id, actorId: peer.id } });
    } finally {
      await db.$executeRawUnsafe('ALTER TABLE "ComponentPin" ENABLE TRIGGER USER');
      await db.$executeRawUnsafe('ALTER TABLE "PinApproval" ENABLE TRIGGER USER');
    }
    const { createGroupProfile, acceptGroupProfile } = await import('@auditsphere/server');
    const profileId = await createGroupProfile(maker.actor, { groupId, method: 'FULLY_OWNED_SAME_CURRENCY', currency: 'QAR',
      framework: 'IFRS', edition: '2026', periodRule: 'HALF_YEAR', accountingMethod: 'STATUTORY', reviewHierarchy: 'PARTNER',
      templateFamily: 'GROUP' });
    await acceptGroupProfile(peer.actor, { profileId, stage: 'METHOD_OWNER_APPROVAL', evidence: 'AC-36 fixture only' });
    const approved = await peer.request(scope + '/approve', {});
    assert.equal(approved.status, 200, await approved.clone().text());
    const workspace = await maker.ok(scope);
    assert.match(workspace.runBlocker, /incompatible reporting period/);
    assert.match(workspace.runBlocker, /2026-07-01 to 2026-12-31 instead of 2026-01-01 to 2026-06-30/);
    assert.equal(workspace.componentReadiness.value[0].currencyCompatible, false);
    assert.match(workspace.componentReadiness.value[0].mismatchReason, /incompatible reporting period/);
    const run = await maker.request(scope + '/run', {});
    assert.equal(run.status, 400);
    const runBody = await run.json();
    assert.equal(runBody.code, 'gate.blocked');
    assert.equal(runBody.message, workspace.runBlocker);
    assert.equal(await db.consolidationRun.count({ where: { scopeId } }), 0);
    const inputManifest = 'ac36-period-misaligned-run';
    await assert.rejects(db.consolidationRun.create({ data: { scopeId, engineVersion: 'auditsphere.consolidation-engine.v1',
      runHash: sha(inputManifest), inputManifest, lines: [{ amount: '0.000000', taxonomyCode: 'CASH' }], signedTotal: '0',
      createdByUserId: maker.id } }), /Incompatible component period/);
    // [AC-36] the same alignment check compares the accounting basis/framework, not only the dates.
    const basisGroupId = (await maker.ok('/groups', { code: 'AC36B', name: 'Basis alignment group' })).value;
    await maker.ok('/groups/' + basisGroupId + '/members', memberInput);
    await db.consolidationGrant.create({ data: { firmId, groupId: basisGroupId, userId: peer.id, role: 'MANAGE', grantedByUserId: maker.id } });
    const basisScope = '/scopes/' + (await maker.ok('/scopes', { groupId: basisGroupId, periodId: period.id,
      method: 'FULLY_OWNED_SAME_CURRENCY', reportingCurrency: 'QAR', openingBasis: 'INITIAL_CONSOLIDATION', expectedGroupRevision: 2 })).value;
    const basisPacks = basisScope + '/external-packs';
    const basisPackId = (await maker.ok(basisPacks, { ...pack, framework: 'US_GAAP', periodStart: '2026-01-01',
      periodEnd: '2026-06-30', periodBasis: 'H1' })).value;
    await peer.ok(basisPacks + '/' + basisPackId + '/reconcile', { ...review, evidenceReference: 'Tie out' });
    await peer.ok(basisPacks + '/' + basisPackId + '/approve', review);
    const basisRefusal = await maker.request(basisScope + '/external-components', { ...review,
      externalComponentPackId: basisPackId, ownershipPercent: '100.000000', controlMethod: 'CONTROLLED' });
    assert.equal(basisRefusal.status, 400);
    assert.match((await basisRefusal.json()).message, /accounting basis "US_GAAP" instead of "IFRS"/);
  } finally {
    await close();
  }
}, 180_000);
