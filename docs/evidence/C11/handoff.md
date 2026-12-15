# C11 adjustment journals and plans

## 2026-12-15 · Reversal projection regression

Base ccc3057dbb6ee4c40d60de2985f8e7abb3cb362a and source cc146bdf4ff9c03e74a6d7a5c76453063ddd6092. In the target a reversal changes the original status to REVERSED and posts a second journal with opposite entries. The adjusted balance projection formerly selected only POSTED rows. Its existing test expected an expense of 650 after reversing two accruals of 150 and 200 on a published 1,000. This left a negative adjustment even though each pair of postings should cancel.

With stronger per-FSLI assertions and before the fix, `bun scripts/run-bun-tests.mjs --integration tests/adjustments.integration.ts` reproduced 850 instead of 1,000 after the first reversal. The projection now includes the original posted entries as well as their reversals. The first pair restores expenses to 1,000 and payables to zero. The next accrual increases expenses to 1,200 and its reversal restores the exact initial rows. Both references remain visible for each pair. The published row remains 1,000 and drafts are excluded.

`bun --bun run verify:task -- T104` and `bun --bun run verify:task -- T103` both passed with PostgreSQL. No migrations or contract changes. This is the existing engagement projection only. The .NET CreateReversalDraftAsync workflow creates a draft for independent review and requires further work in the source-bound journal workspace. Plan reconciliation, frozen adjusted balances and downstream reassessment remain open.

The clean tracked copy passed `bun --bun run verify:affected` (250 tests), `bun --bun run lint`, `bun --bun run contracts:check` and `bun scripts/verify-ci-workflow.mjs`. No browser change. The original untracked duplicate skills remain in place.
