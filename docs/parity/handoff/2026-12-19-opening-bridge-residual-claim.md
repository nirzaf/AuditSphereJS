# Claim: AC-16 opening-bridge residual (2026-12-19)

Status: implemented locally; AC-16 remains Partial pending package/comparative evidence.
Base: `84fd1804`. Writer: lead. Write scope: `prisma/schema.prisma`, migration `202612190002_opening_bridge_residual`, `packages/server/src/modules/fieldwork/accounting-period-maintenance.ts`, `packages/server/src/modules/fieldwork/client-period-lifecycle.ts`, and the two period integration tests.

Closed: the explicit residual is persisted (residual/status with database checks), a differing opening is allowed rather than silently equalised, and approval of an UNEXPLAINED bridge is refused. See [the evidence](../../evidence/C17/opening-bridge-residual-2026-12-19.md) and the earlier [gap note](2026-12-19-opening-bridge-residual-gap.md).

Remaining: package/comparative proof that bridged/restated figures are not substituted silently; the accounting-workspace read model still lists no opening bridges. No decision or external provider acceptance is claimed.
