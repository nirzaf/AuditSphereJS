// Child process of the library and communication register integration tests.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { communicationReceipt, communicationRegister, createLibraryEntry, db, draftLibraryVersion, libraryCatalogue,
  openLibraryEntry, publishLibraryVersion, recordCommunication, searchLibrary } from '@auditsphere/server';

const [area, firmId, authorId, ...rest] = process.argv.slice(2);
assert.ok(area && firmId && authorId);
assert.equal(process.env.NODE_ENV, 'test');
assert.ok(['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL!).hostname));
const author = { userId: authorId, firmId };
try {
  const [login] = await db.$queryRaw<{ login: string }[]>`SELECT current_user::text AS login`;
  assert.equal(login!.login, 'auditsphere_api');
  if (area === 'library') {
    const [publisherId] = rest;
    assert.ok(publisherId);
    const publisher = { userId: publisherId, firmId };
    const documentId = await createLibraryEntry(author, { code: 'ROLE-1', title: 'Restricted login entry',
      category: 'FIRM_GUIDANCE', audience: 'ALL_STAFF', body: 'Restricted login content', sourceReference: 'Fixture' });
    const first = (await openLibraryEntry(author, documentId, null)).version.id;
    await publishLibraryVersion(publisher, first);
    const next = await draftLibraryVersion(author, documentId, { body: 'Revised restricted content', sourceReference: 'Fixture' },
      new Date().toISOString().slice(0, 10));
    await publishLibraryVersion(publisher, next);
    assert.ok((await libraryCatalogue(author)).some(item => item.id === documentId));
    assert.equal((await searchLibrary(author, 'Revised restricted')).length, 1);
    assert.equal((await openLibraryEntry(author, documentId, 1)).history.length, 2);
  } else {
    assert.equal(area, 'communications');
    const [engagementId] = rest;
    assert.ok(engagementId);
    assert.equal((await communicationRegister(author, engagementId, 0)).canRecord, true);
    const request = { requestId: randomUUID(), kind: 'MEETING', occurredOn: Math.floor(Date.now() / 86_400_000) - 1,
      subject: 'Restricted login meeting', notes: 'Recorded under the API login', correspondenceReference: null,
      commitment: null, followUpOn: null, responsibleUserId: null };
    const receipt = await recordCommunication(author, engagementId, request);
    assert.deepEqual(await recordCommunication(author, engagementId, request), receipt);
    assert.deepEqual(await communicationReceipt(author, engagementId, request.requestId), receipt);
  }
  console.log(JSON.stringify({ ok: true }));
} finally { await db.$disconnect(); }
