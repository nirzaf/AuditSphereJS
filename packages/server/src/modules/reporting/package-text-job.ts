import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockPeriodWork, packageContext, packageStatement, requireIntakeScope } from '../fieldwork/public.js';
import { packageDigest } from './package-calculation.js';
import { invalidPackage, packageRequestHash, readPackageRequest } from './package-request.js';
import { renderPackageText } from './package-text.js';

const version = 'financial-package-text.v1';
const invalid = () => invalidPackage('The current package artifact is unavailable or failed verification.');
const denied = () => new UiError(403, 'scope.denied');

export async function enqueueText(actor: StaffSessionActor, packageId: string) {
  if (!actor.staff) throw denied();
  return db.$transaction(async tx => {
    const pkg = await tx.financialPackage.findFirst({ where: { id: packageId, build: { firmId: actor.firmId,
      operation: { state: 'COMPLETED' } } }, select: { build: true } });
    if (!pkg) throw denied();
    const scope = await requireIntakeScope(tx, actor, pkg.build.engagementId, false);
    if (scope.clientId !== pkg.build.clientId) throw denied();
    await lockPeriodWork(tx, actor, scope);
    const current = await packageContext(tx, scope, actor.userId, readPackageRequest(pkg.build.request));
    if (current.generation !== pkg.build.generation) throw invalid();
    const prior = await tx.packageTextRender.findFirst({ where: { packageId, version, state: { not: 'FAILED' } }, select: { id: true } });
    const value = prior?.id ?? randomUUID();
    if (!prior) await tx.$executeRaw`INSERT INTO "PackageTextRender" (id,"packageId","actorId")
      VALUES (${value}::uuid,${packageId}::uuid,${actor.userId}::uuid)`;
    await requireStaffSession(tx, actor);
    return { value };
  });
}

export async function retainedText(packageId: string) {
  const row = await db.packageTextRender.findFirst({ where: { packageId, version, state: 'COMPLETED' },
    select: { bytes: true, digest: true } });
  if (!row) return null;
  if (!row.bytes?.length || createHash('sha256').update(row.bytes).digest('hex') !== row.digest) throw invalid();
  return { artifactSha256Hex: row.digest, byteCount: row.bytes.length, renderedText: Buffer.from(row.bytes).toString('utf8') };
}

const validations = z.array(z.object({ code: z.string(), passed: z.boolean(), detail: z.string() }));
const movements = z.array(z.object({ id: z.uuid() }));

export async function processPackageText() {
  return db.$transaction(async tx => {
    const [job] = await tx.$queryRaw<{ id: string; packageId: string; actorId: string }[]>`
      SELECT id,"packageId","actorId" FROM "PackageTextRender" WHERE state = 'QUEUED'
      ORDER BY "createdAt",id LIMIT 1 FOR UPDATE SKIP LOCKED`;
    if (!job) return false;
    const { id, actorId, packageId } = job;
    const pkg = await tx.financialPackage.findUniqueOrThrow({ where: { id: packageId },
      include: { build: { include: { snapshot: { select: { id: true } } } } } });
    const { firmId, clientId, engagementId, generation, snapshot } = pkg.build;
    const scope = { firmId, clientId, engagementId };
    try {
      const request = readPackageRequest(pkg.build.request);
      const checks = validations.safeParse(pkg.validations), cash = movements.safeParse(pkg.cashFlow);
      if (!checks.success || !cash.success || packageRequestHash(request) !== pkg.build.requestHash) throw invalid();
      const source = await packageStatement(tx, scope, actorId, request);
      if (source.generation !== generation || source.currency !== pkg.currency ||
          packageDigest(request, source, pkg.supplementaryHash) !== pkg.calculationHash) throw invalid();
      const artifact = renderPackageText({ ...scope, id: packageId, snapshotId: snapshot.id, request,
        currency: pkg.currency, calculationHash: pkg.calculationHash, supplementaryHash: pkg.supplementaryHash,
        lines: source.lines, taxonomy: source.taxonomy, validations: checks.data, movementIds: cash.data.map(m => m.id) });
      if ((await packageContext(tx, scope, actorId, request)).generation !== generation) throw invalid();
      await tx.packageTextRender.update({ where: { id }, select: { id: true }, data: { state: 'COMPLETED',
        digest: artifact.artifactSha256Hex, bytes: Buffer.from(artifact.renderedText), finishedAt: new Date() } });
    } catch (error) {
      if (!(error instanceof UiError)) throw error;
      await tx.packageTextRender.update({ where: { id }, select: { id: true }, data: { state: 'FAILED', finishedAt: new Date() } });
    }
    return true;
  }, { timeout: 60000 });
}
