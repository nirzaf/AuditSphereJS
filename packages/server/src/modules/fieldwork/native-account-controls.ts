import type { Prisma } from '../../generated/prisma/client.js';
import { UiError } from '../../platform/ui-errors.js';

type Tx = Prisma.TransactionClient;
type Scope = { firmId: string; clientId: string };
type Configuration = { role: string; chartVersionId: string; accountId: string; effectiveFrom: Date; effectiveTo: Date | null };
const controls = ['AR','AP'];
const blocked = () => new UiError(400, 'gate.blocked');

// An opening carries into every later interval. The first native period has
// no opening subledger reconciliation, so it cannot seed a control balance.
export async function assertManualAccounts(tx: Tx, scope: Scope, chartVersionId: string,
  accounts: readonly { id: string }[], postingDate?: Date) {
  const conflict = await tx.nativeClientAccountRoleConfiguration.findFirst({
    where: { ...scope, chartVersionId, role: { in: controls }, accountId: { in: accounts.map(a => a.id) },
      decision: { is: { decision: 'APPROVE' } },
      ...(postingDate ? { effectiveFrom: { lte: postingDate },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: postingDate } }] } : {}),
    }, select: { id: true },
  });
  if (conflict) throw blocked();
}

// Preflight the same client-locked predicates as the storage owner. Before
// approval, ordinary roles can have competing proposals. An existing control
// reservation excludes every overlapping designation of that account.
export async function assertRoleInterval(tx: Tx, scope: Scope, config: Configuration, approving: boolean) {
  const { chartVersionId, accountId, role, effectiveFrom, effectiveTo } = config;
  const reservesControl = controls.includes(role);
  const candidates: Prisma.NativeClientAccountRoleConfigurationWhereInput[] = [
    reservesControl ? { accountId } : { accountId, role: { in: controls } },
  ];
  if (reservesControl || approving) candidates.push({ role });
  const overlap = await tx.nativeClientAccountRoleConfiguration.findFirst({ where: {
    ...scope, chartVersionId, decision: { is: { decision: 'APPROVE' } },
    ...(effectiveTo ? { effectiveFrom: { lte: effectiveTo } } : {}),
    AND: [{ OR: [{ effectiveTo: null }, { effectiveTo: { gte: effectiveFrom } }] }, { OR: candidates }],
  }, select: { id: true } });
  if (overlap) throw blocked();
  if (!reservesControl) return;
  const [result] = await tx.$queryRaw<{ occupied: boolean }[]>`
    SELECT EXISTS (
      SELECT FROM public."NativeOperationalPostedLedgerLine" l
      WHERE (l."firmId",l."clientId",l."accountId")=(${scope.firmId}::uuid,${scope.clientId}::uuid,${accountId}::uuid)
      AND l."postingDate">=${effectiveFrom}::date
      AND (${effectiveTo}::date IS NULL OR l."postingDate"<=${effectiveTo}::date)
    ) OR EXISTS (
      SELECT FROM public."NativeOperationalOpeningBalance" o
      CROSS JOIN LATERAL jsonb_array_elements(o.lines) line(row_value)
      WHERE (o."firmId",o."clientId")=(${scope.firmId}::uuid,${scope.clientId}::uuid)
      AND (line.row_value->>'accountId')::uuid=${accountId}::uuid
      AND (line.row_value->>'debit')::numeric<>(line.row_value->>'credit')::numeric
    ) AS occupied`;
  if (!result || result.occupied) throw blocked();
}
