# Firm trial-balance activity order

The integration maintainer is taking one C22/T145 read-only firm-books slice on `9a6c51e7`. Scope: `packages/server/src/modules/practice/firm-trial-balance.ts`, `apps/api/tests/firm-trial-balance-ui.integration.ts` and this task's evidence. Keep the client intake, ledger writes, UI, migrations, approvals and provider setup unchanged. Test the first activity page, continuation and CSV against balanced synthetic postings that share a millisecond but differ in stored microseconds. Check the exact regular gates and defer to any newer collaborator work.

The baseline was reproduced across the normal signed-in HTTP page boundary. The implementation keeps scoped reporting, display timestamps and posting controls unchanged and is not part of the concurrent intake lane. See the [focused evidence](../../evidence/T145/firm-books-activity-microseconds-2026-12-21.md).
