// SPK-07 characterization: the TypedSQL pilot queries return exactly what the raw queries they
// replace returned, keep money exact (Decimal or decimal text, never a JS number) and keep their
// row locks. Each raw query below is a verbatim copy of the call site before the pilot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

test('TypedSQL pilot queries match the raw queries they replace', { timeout: 180_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('typed_sql_pilot').withUsername('owner').withPassword(randomBytes(24).toString('hex')).start();
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server');
    const { db } = server;
    const { Prisma } = await import('../packages/server/src/generated/prisma/client.js');
    const typed = await import('../packages/server/src/typed-sql/generated/sql.js');
    try {
      const firmId = randomUUID(), otherFirmId = randomUUID(), author = randomUUID(), approver = randomUUID();
      await db.firm.create({ data: { id: firmId, name: 'Pilot firm' } });
      await db.firm.create({ data: { id: otherFirmId, name: 'Other firm' } });
      await db.user.create({ data: { id: author, email: 'pilot-author@example.test', role: 'APPROVER' } });
      await db.user.create({ data: { id: approver, email: 'pilot-approver@example.test', role: 'APPROVER' } });

      // Rate cards: the newest approved version wins, role and activity match case-insensitively,
      // drafts, other currencies and other firms never match, and the rate keeps all six decimals.
      const card = (firm: string, version: bigint, role: string, currency: string, ratePerHour: string, status = 'APPROVED') => db.rateCardVersion.create({
        data: { id: randomUUID(), firmId: firm, version, role, activity: 'General', currency, ratePerHour, status, createdByUserId: author, createdAt: new Date(),
          ...(status === 'DRAFT' ? {} : { approvedByUserId: approver, approvedAt: new Date() }) },
      });
      await card(firmId, 1n, 'Audit Manager', 'QAR', '750.000000');
      const newest = await card(firmId, 2n, 'Audit Manager', 'QAR', '760.123456');
      await card(firmId, 3n, 'Audit Manager', 'QAR', '999.000000', 'DRAFT');
      await card(firmId, 4n, 'Audit Manager', 'USD', '210.500000');
      await card(otherFirmId, 5n, 'Audit Manager', 'QAR', '1.000000');
      const rawCard = (currency: string, role: string, activity: string) => db.$queryRaw<{ id: string; ratePerHour: InstanceType<typeof Prisma.Decimal> }[]>`
    SELECT id, "ratePerHour" FROM "RateCardVersion"
     WHERE "firmId" = ${firmId}::uuid AND status = 'APPROVED' AND currency = ${currency}
       AND upper(role) = upper(${role}) AND upper(activity) = upper(${activity})
     ORDER BY version DESC LIMIT 1`;
      const cards = await rawCard('QAR', 'audit manager', 'GENERAL');
      assert.equal(cards.length, 1);
      assert.equal(cards[0]!.id, newest.id);
      assert.ok(cards[0]!.ratePerHour instanceof Prisma.Decimal, 'the rate is a Prisma Decimal, never a JS number');
      assert.equal(cards[0]!.ratePerHour.toFixed(6), '760.123456');
      assert.deepEqual(await rawCard('EUR', 'Audit Manager', 'General'), []);
      for (const [currency, role, activity] of [['QAR', 'audit manager', 'GENERAL'], ['QAR ', 'Audit Manager', 'General'], ['USD', 'AUDIT MANAGER', 'general'], ['EUR', 'Audit Manager', 'General'], ['QAR', 'Partner', 'General']] as const) {
        const rows = await db.$queryRawTyped(typed.commercialRateCardDirect(firmId, currency, role, activity));
        assert.deepEqual(rows, await rawCard(currency, role, activity), `${currency}/${role}/${activity}`);
        for (const row of rows) assert.ok(row.ratePerHour instanceof Prisma.Decimal);
      }

      // Client identity: the legal name matches case-insensitively, falling back to the name; a
      // registration and jurisdiction match only when both are given; at most two rows, by id.
      const generation = { inputGeneration: 7n };
      const gulf = await db.client.create({ data: { id: '00000000-0000-4000-8000-0000000000a1', firmId, name: 'Gulf Trading WLL', legalName: 'Gulf Trading WLL', commercialStatus: 'PROSPECT', ...generation } });
      const named = await db.client.create({ data: { id: '00000000-0000-4000-8000-0000000000a2', firmId, name: 'gulf trading wll', commercialStatus: 'ACCEPTED' } });
      const registered = await db.client.create({ data: { id: '00000000-0000-4000-8000-0000000000a3', firmId, name: 'Other Holding', legalName: 'Other Holding', registrationNumber: 'CR-77', jurisdiction: 'QA', commercialStatus: 'PROSPECT' } });
      await db.client.create({ data: { id: '00000000-0000-4000-8000-0000000000a4', firmId: otherFirmId, name: 'Gulf Trading WLL', legalName: 'Gulf Trading WLL' } });
      type ClientMatch = { id: string; legalName: string; registrationNumber: string | null; jurisdiction: string | null; commercialStatus: string; inputGeneration: bigint };
      const rawMatches = (legalName: string, registration: string | null, jurisdiction: string | null) => db.$queryRaw<ClientMatch[]>`
    SELECT id, COALESCE("legalName", name) AS "legalName", "registrationNumber", jurisdiction, "commercialStatus", "inputGeneration"
    FROM "Client"
    WHERE "firmId" = ${firmId}::uuid AND (upper(COALESCE("legalName", name)) = upper(${legalName}::text) OR
      (${registration}::text IS NOT NULL AND ${jurisdiction}::text IS NOT NULL AND "registrationNumber" IS NOT NULL AND jurisdiction IS NOT NULL AND
       upper("registrationNumber") = upper(${registration}::text) AND upper(jurisdiction) = upper(${jurisdiction}::text)))
    ORDER BY id LIMIT 2`;
      const byName = await rawMatches('GULF TRADING WLL', null, null);
      assert.deepEqual(byName.map(row => [row.id, row.legalName, row.commercialStatus, row.inputGeneration]),
        [[gulf.id, 'Gulf Trading WLL', 'PROSPECT', 7n], [named.id, 'gulf trading wll', 'ACCEPTED', named.inputGeneration]]);
      assert.deepEqual((await rawMatches('Nobody', 'cr-77', 'qa')).map(row => [row.id, row.registrationNumber, row.jurisdiction]), [[registered.id, 'CR-77', 'QA']]);
      assert.deepEqual(await rawMatches('Nobody', 'cr-77', null), []);
      assert.deepEqual(await rawMatches('Nobody', null, 'qa'), []);
      for (const [legalName, registration, jurisdiction] of [['GULF TRADING WLL', null, null], ['Nobody', 'cr-77', 'qa'], ['Nobody', 'cr-77', null], ['Nobody', null, 'qa'], ['other holding', 'CR-77', 'QA']] as const)
        assert.deepEqual(await db.$queryRawTyped(typed.commercialClientIdentityMatches(firmId, legalName, registration, jurisdiction)), await rawMatches(legalName, registration, jurisdiction));

      // The client generation lock returns the bigint generation and holds the row until commit.
      const rawGeneration = (tx: typeof db | Parameters<Parameters<typeof db.$transaction>[0]>[0], clientId: string) =>
        tx.$queryRaw<{ inputGeneration: bigint }[]>`SELECT "inputGeneration" FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
      const locked = async (clientId: string) => {
        try {
          await db.$transaction(async tx => { await tx.$executeRaw`SET LOCAL lock_timeout = '200ms'`; await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId}::uuid FOR UPDATE`; });
          return false;
        } catch (error) {
          assert.match(String((error as Error).message), /lock timeout|55P03/);
          return true;
        }
      };
      await db.$transaction(async tx => {
        assert.deepEqual(await rawGeneration(tx, gulf.id), [{ inputGeneration: 7n }]);
        assert.equal(await locked(gulf.id), true, 'the row stays locked until the transaction ends');
      });
      assert.equal(await locked(gulf.id), false);
      assert.deepEqual(await rawGeneration(db, randomUUID()), []);
      await db.$transaction(async tx => {
        assert.deepEqual(await tx.$queryRawTyped(typed.commercialClientGenerationLock(gulf.id, firmId)), [{ inputGeneration: 7n }]);
        assert.equal(await locked(gulf.id), true, 'the typed query keeps the row lock inside the interactive transaction');
      });
      assert.equal(await locked(gulf.id), false);
      assert.deepEqual(await db.$queryRawTyped(typed.commercialClientGenerationLock(randomUUID(), firmId)), []);

      // Practice account balances: posted lines only, summed as exact decimal text; an account
      // with no posted lines reads '0'.
      const actorId = randomUUID(), clientId = randomUUID(), engagementId = randomUUID();
      await db.client.create({ data: { id: clientId, firmId, name: 'Ledger client' } });
      await db.engagement.create({ data: { id: engagementId, firmId, clientId, name: 'Audit engagement' } });
      await db.user.create({ data: { id: actorId, email: 'pilot-ledger@example.test', role: 'BILLING' } });
      await db.membership.create({ data: { userId: actorId, firmId, clientId, engagementId, role: 'BILLING' } });
      for (const capability of ['PRACTICE_MANAGE', 'PRACTICE_POST', 'PRACTICE_READ']) await db.roleGrant.create({ data: { userId: actorId, capability, firmId, grantedBy: actorId } });
      const cash = await server.createPracticeAccount(actorId, engagementId, { code: '100', name: 'Cash', kind: 'ASSET' });
      const rent = await server.createPracticeAccount(actorId, engagementId, { code: '500', name: 'Rent', kind: 'EXPENSE' });
      await server.createPracticeAccount(actorId, engagementId, { code: '900', name: 'Unused', kind: 'EXPENSE' });
      const period = await server.createPracticePeriod(actorId, engagementId, { startsOn: '2026-01-01', endsOn: '2026-12-31' });
      await server.approveFirmPostingPolicy(actorId, engagementId, { policyVersion: 'TEST-SPK07', revenueTreatment: 'DEFERRED_UNTIL_RELEASE', taxTreatment: 'NO_TAX', idempotencyKey: randomUUID() });
      const journal = (reference: string, amount: string) => server.createPracticeJournal(actorId, engagementId, {
        periodId: period.id, accountingDate: '2026-10-02', reference, memo: 'Rent', idempotencyKey: randomUUID(),
        lines: [{ accountId: rent.id, debit: amount, credit: '0' }, { accountId: cash.id, debit: '0', credit: amount }],
      });
      for (const [reference, amount] of [['R-1', '0.10'], ['R-2', '0.20'], ['R-3', '1234567890123.456789']] as const) {
        const draft = await journal(reference, amount);
        await server.postPracticeJournal(actorId, engagementId, draft.id, { expectedVersion: 1, idempotencyKey: randomUUID() });
      }
      await journal('DRAFT-ONLY', '5.00');
      const rawBalances = () => db.$queryRaw<Array<{ accountId: string; code: string; name: string; kind: string; debit: string; credit: string; balance: string }>>`SELECT a.id AS "accountId", a.code, a.name, a.kind, coalesce(sum(l.debit),0)::text AS debit, coalesce(sum(l.credit),0)::text AS credit, coalesce(sum(l.debit-l.credit),0)::text AS balance FROM "PracticeAccount" a LEFT JOIN ("PracticeJournalLine" l JOIN "PracticeJournal" j ON j.id = l."journalId" AND j.status = 'POSTED') ON l."accountId" = a.id WHERE a."firmId" = ${firmId}::uuid GROUP BY a.id ORDER BY a.code`;
      const balances = await rawBalances();
      assert.deepEqual(balances.map(row => [row.code, row.kind, row.debit, row.credit, row.balance]), [
        ['100', 'ASSET', '0.000000', '1234567890123.756789', '-1234567890123.756789'],
        ['500', 'EXPENSE', '1234567890123.756789', '0.000000', '1234567890123.756789'],
        ['900', 'EXPENSE', '0', '0', '0'],
      ]);
      assert.deepEqual(await db.$queryRawTyped(typed.practiceAccountBalances(firmId)), balances);
      assert.deepEqual((await server.practiceLedger(actorId, engagementId)).balances, balances);
      for (const row of balances) for (const amount of [row.debit, row.credit, row.balance]) assert.equal(typeof amount, 'string');
    } finally {
      await db.$disconnect();
    }
  } finally {
    await container.stop();
  }
});
